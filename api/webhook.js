import { initDb } from "./_firebase.js";
import { ordenAEnvio, ordenAOtroPedido, parsearDatepicker, getPagoEstadoInicial, clasificarOtro, esEfectivo, tnEmpaquetado, tnEmpaquetadoApi, firmaDireccionTN } from "./_tn.js";

const TN_TOKEN   = process.env.TN_ACCESS_TOKEN;
const TN_STOREID = process.env.TN_STORE_ID;

import crypto from "node:crypto";
import { safeEqual } from "./_auth.js";

// Necesitamos el body CRUDO para verificar la firma HMAC de Tienda Nube.
export const config = { api: { bodyParser: false } };

async function leerRaw(req) {
  const chunks = [];
  for await (const c of req) chunks.push(typeof c === "string" ? Buffer.from(c) : c);
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  // Body: se lee PRIMERO el crudo desde el stream (sin tocar req.body, que en Vercel se parsea de forma perezosa al accederlo
  // y consume el stream). Los bytes originales son los que firma TN. Si el stream ya fue consumido, se usa req.body.
  let raw = null, order = null;
  try { raw = await leerRaw(req); } catch { raw = null; }
  if (raw && raw.length) {
    try { order = JSON.parse(raw.toString("utf8") || "{}"); } catch { order = null; }
  } else {
    raw = null;
    if (req.body && typeof req.body === "object" && Object.keys(req.body).length) order = req.body;
    else if (typeof req.body === "string") { try { order = JSON.parse(req.body); } catch { order = null; } }
  }

  // Verificación de firma HMAC-SHA256 (header x-linkedstore-hmac-sha256) con TN_WEBHOOK_SECRET.
  // Vercel ya entrega el body parseado, así que no tenemos los bytes originales: probamos las
  // serializaciones JSON más habituales (TN firma con PHP: barras escapadas y unicode \uXXXX).
  // MODO OBSERVACIÓN: si la firma no coincide solo se registra en el log y se procesa igual.
  // Para rechazar firmas inválidas, definir TN_WEBHOOK_ENFORCE=1 (solo después de ver
  // "WEBHOOK_FIRMA_OK" de forma consistente en los logs).
  const secret = (process.env.TN_WEBHOOK_SECRET || "").trim(); // trim: un espacio o salto de línea pegado junto a la clave rompe la firma
  const firma = String(req.headers["x-linkedstore-hmac-sha256"] || "");
  if (secret) {
    const base = raw ? raw.toString("utf8") : JSON.stringify(order);
    const conBarras = base.replace(/\//g, "\\/");
    const aUnicode = t => t.replace(/[\u0080-\uffff]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
    const variantes = { base, barras: conBarras, unicode: aUnicode(base), barras_unicode: aUnicode(conBarras) };
    let ok = null;
    for (const [nombre, texto] of Object.entries(variantes)) {
      const calc = crypto.createHmac("sha256", secret).update(texto).digest("hex");
      if (safeEqual(firma, calc)) { ok = nombre; break; }
    }
    // Diagnóstico (sin mostrar claves): si no coincide con TN_WEBHOOK_SECRET, se prueba con el access token para saber si se cargó la clave equivocada
    if (!ok && process.env.TN_ACCESS_TOKEN) {
      const t = process.env.TN_ACCESS_TOKEN.trim();
      for (const [nombre, texto] of Object.entries(variantes)) {
        if (safeEqual(firma, crypto.createHmac("sha256", t).update(texto).digest("hex"))) { console.warn("WEBHOOK_FIRMA_DIAG: coincide con TN_ACCESS_TOKEN (variante " + nombre + "): TN_WEBHOOK_SECRET tiene cargada la clave equivocada"); break; }
      }
    }
    if (ok) {
      console.log("WEBHOOK_FIRMA_OK variante=" + ok + (raw ? " (body crudo)" : " (body reconstruido)"));
    } else {
      console.warn("WEBHOOK_FIRMA_NO_COINCIDE firmaRecibida=" + (firma ? "sí" : "no") + (raw ? " (body crudo)" : " (body reconstruido)"));
      if (process.env.TN_WEBHOOK_ENFORCE === "1") return res.status(401).json({ error: "Firma inválida" });
    }
  } else {
    console.warn("WEBHOOK_SIN_VERIFICAR (falta TN_WEBHOOK_SECRET). Firma recibida:", firma ? "sí" : "no");
  }

  if (!order || !order.id) return res.status(200).json({ ok: true, skipped: "no order data" });

  const topic = req.headers["x-linkedstore-topic"]
    || req.headers["x-tiendanube-topic"]
    || req.headers["x-topic"]
    || req.headers["topic"]
    || order?.event
    || "";

  let topicFinal = topic.startsWith("order/") ? topic : "order/created";
  const topicOrig = topicFinal;
  // Eventos que traen la orden con otro estado (empaquetado, etc.) se procesan como actualización
  if (["order/packed", "order/unpacked", "order/in_preparation", "order/fulfilled", "order/edited", "order/paid"].includes(topicFinal)) topicFinal = "order/updated";
  if (!topic) console.log("WEBHOOK_NO_TOPIC - defaulting to order/created", order.id);

  console.log("WEBHOOK_IN", JSON.stringify({ topic: topicFinal, orderId: order.id, shipping: order.shipping_option || "" }));

  // TN manda el webhook con body reducido — buscar orden completa si faltan datos clave
  if (!order.shipping_option || !order.fulfillments) {
    try {
      const resp = await fetch(`https://api.tiendanube.com/v1/${TN_STOREID}/orders/${order.id}`, {
        headers: { "Authentication": `bearer ${TN_TOKEN}`, "User-Agent": "EnviosHub (maxidottori@gmail.com)" }
      });
      if (resp.ok) {
        order = await resp.json();
        console.log("WEBHOOK_FETCHED", JSON.stringify({ orderId: order.id, shipping: order.shipping_option || "", fulfillStatus: order.fulfillments?.[0]?.status || "", packagingStatus: order.packaging_status || order.fulfillment_status || "", orderStatus: order.status || "", paymentStatus: order.payment_status || "" }));
      } else {
        console.log("WEBHOOK_FETCH_FAIL", resp.status);
      }
    } catch(e) {
      console.log("WEBHOOK_FETCH_ERROR", e.message);
    }
  }

  const metodo = (order.shipping_option || order.shipping?.name || "").toUpperCase();
  const esUMP  = metodo.includes("LOGISTICA UMP");

  let db;
  try { db = initDb(); } catch(e) { return res.status(500).json({ error: "Firebase init failed", detail: e.message }); }

  // ── LOGISTICA UMP → colección "envios" ────────────────────────────────────
  if (esUMP) {
    const docRef  = db.collection("envios").doc(String(order.id));
    const existing = await docRef.get();

    if (topicFinal === "order/created") {
      if (existing.exists) return res.status(200).json({ ok: true, skipped: "already exists" });
      const envio = ordenAEnvio(order);
      await docRef.set(envio);
      console.log("WEBHOOK CREATED", order.id);
      return res.status(200).json({ ok: true, action: "created", id: envio.id });
    }

    if (topicFinal === "order/updated" || topicFinal === "order/cancelled") {
      const notasOrden   = order.owner_note || "";
      const notasCliente = order.note || "";
      // Smile Datepicker escribe en owner_note (verificado con API real de TN)
      const { fecha, turno, datepickerRaw } = parsearDatepicker(notasOrden);

      if (!existing.exists) {
        const envio = ordenAEnvio(order);
        await docRef.set(envio);
        console.log("WEBHOOK CREATED_ON_UPDATE", order.id);
        return res.status(200).json({ ok: true, action: "created_on_update", id: envio.id });
      }

      const data = existing.data();

      if (data.trans) {
        console.log("WEBHOOK SKIP_SET - already assigned", order.id, "trans:", data.trans);
      }
      if (data.estado === "cancelado") return res.status(200).json({ ok: true, skipped: "cancelled" });

      if (order.status === "cancelled") {
        await docRef.update({ estado: "cancelado" });
        console.log("WEBHOOK CANCELLED", order.id);
        return res.status(200).json({ ok: true, action: "cancelled", id: String(order.id) });
      }

      const update = { notasOrden, notasCliente };

      if (datepickerRaw) {
        update.datepickerRaw = datepickerRaw;
        if (!data.fecha) update.fecha = fecha;
        if (!data.turno) update.turno = turno;
      }

      // Envíos por transporte: la dirección del envío es la del transporte, no la del pedido; TN no la pisa
      const esTransporte = !!data.envioTransporte;
      if (!data.trans && !esTransporte) {
        const ship = order.shipping_address || {};
        const calleNum  = [ship.address, ship.number].filter(Boolean).join(" ");
        const pisoDepto = ship.floor ? "Piso/Dto " + ship.floor : "";
        const newDir    = [calleNum, pisoDepto].filter(Boolean).join(", ");
        const newCp     = String(ship.zipcode || order.billing_zipcode || "").replace(/\D/g, "");
        const newCiudad    = ship.city     || order.billing_city     || "";
        const newLocalidad = ship.locality || order.billing_locality || "";
        if (newDir) {
          update.direccion = newDir    || data.direccion;
          update.cp        = newCp     || data.cp;
          update.ciudad    = newCiudad    || data.ciudad;
          update.localidad = newLocalidad || data.localidad;
          console.log("WEBHOOK DIR_UPDATED", order.id, newDir);
        }
      }

      // Cambio de dirección hecho en TN. Se compara contra la última dirección que TN tenía (direccionTN), no contra la de EnviosHub,
      // para no pisar correcciones manuales. Si el pedido ya está asignado se actualiza igual, salvo que ya haya salido (despachado).
      try {
        if (esTransporte) throw new Error("envio por transporte: se omite control de direccion");
        const fresco = ordenAEnvio(order);
        const firmaNueva = firmaDireccionTN(fresco);
        const firmaPrev = data.direccionTN;
        if (firmaPrev === undefined) {
          update.direccionTN = firmaNueva; // pedido anterior a este control: toma la foto actual
          // No sabemos qué tenía TN antes: si la dirección de TN difiere de la de EnviosHub en un pedido asignado,
          // solo se avisa (no se pisa, podría ser una corrección manual).
          if (data.trans && !data.despachado && fresco.direccion && fresco.direccion !== "SIN DIRECCION") {
            const n = x => String(x || "").trim().toLowerCase();
            if (n(fresco.direccion) !== n(data.direccion) || n(fresco.cp) !== n(data.cp)) {
              update.dirCambiadaTN = true; update.dirCambiadaTNTs = new Date().toISOString(); update.dirCambiadaTNAviso = fresco.direccion + (fresco.cp ? " (" + fresco.cp + ")" : "");
              console.log("WEBHOOK DIR_DISTINTA_TN", order.id, { enviosHub: data.direccion, tn: fresco.direccion });
            }
          }
        } else if (firmaPrev !== firmaNueva) {
          update.direccionTN = firmaNueva;
          if (data.trans && !data.despachado && fresco.direccion && fresco.direccion !== "SIN DIRECCION") {
            update.direccion = fresco.direccion; update.cp = fresco.cp; update.ciudad = fresco.ciudad;
            update.localidad = fresco.localidad; update.partido = fresco.partido || data.partido; update.provincia = fresco.provincia || data.provincia;
            update.alertaDireccion = fresco.alertaDireccion;
            update.dirCambiadaTN = true; update.dirCambiadaTNTs = new Date().toISOString(); update.dirCambiadaTNAviso = null;
            console.log("WEBHOOK DIR_CAMBIADA_TN", order.id, { antes: data.direccion, ahora: fresco.direccion });
          }
        }
      } catch (e) { if (!esTransporte) console.log("WEBHOOK dir TN error", e.message); }

      // Empaquetado en TN: el evento packed/unpacked manda; si no, se consulta a TN (shipping_status + fulfillment orders)
      if (topicOrig === "order/packed") update.tnEmpaquetado = true;
      else if (topicOrig === "order/unpacked") update.tnEmpaquetado = false;
      else {
        // Evento genérico (pago, edición, etc.): puede llegar desordenado respecto de "packed". Solo puede MARCAR empaquetado;
        // desmarcarlo lo hace únicamente el evento "unpacked" (o la sincronización manual).
        let emp = await tnEmpaquetadoApi(order, TN_STOREID, TN_TOKEN);
        if (!emp) {
          // TN a veces avisa antes de terminar de aplicar el cambio: se vuelve a mirar a los 2 segundos
          await new Promise(r => setTimeout(r, 2000));
          try {
            const r2 = await fetch(`https://api.tiendanube.com/v1/${TN_STOREID}/orders/${order.id}`, {
              headers: { "Authentication": `bearer ${TN_TOKEN}`, "User-Agent": "EnviosHub (maxidottori@gmail.com)" }
            });
            if (r2.ok) emp = await tnEmpaquetadoApi(await r2.json(), TN_STOREID, TN_TOKEN);
          } catch (e) { console.log("WEBHOOK EMPAQUETADO recheck error", e.message); }
        }
        if (emp) update.tnEmpaquetado = true;
        else if (data.tnEmpaquetado !== true) update.tnEmpaquetado = false;
      }
      console.log("WEBHOOK EMPAQUETADO", order.id, { topic: topicOrig, shippingStatus: order.shipping_status || "", tnEmpaquetado: update.tnEmpaquetado ?? "sin cambio (ya estaba empaquetado)" });

      const nuevoEstadoPago = getPagoEstadoInicial(order);
      if (data.pagoEstado !== "cuenta_corriente") {
        update.pagoEstado = nuevoEstadoPago;
      }

      const efectivo = esEfectivo(order);

      // Si la venta se editó en TN (productos agregados/quitados), el total cambia: actualizar el importe
      // y, si la cobranza era igual al total anterior (nadie la tocó a mano) y aún no se cobró, acompañarla.
      const totalNuevo = parseFloat(order.total) || 0;
      if (totalNuevo > 0 && totalNuevo !== (data.importeOrden || 0)) {
        update.importeOrden = totalNuevo;
        if (efectivo && !data.cobranzaRecibida && data.cobranza > 0 && data.importeOrden > 0
            && Math.abs(data.cobranza - data.importeOrden) < 1) {
          update.cobranza = totalNuevo;
        }
        console.log("WEBHOOK TOTAL_ACTUALIZADO", order.id, data.importeOrden, "->", totalNuevo, "cobranza:", update.cobranza ?? "sin cambio");
      }

      if (efectivo) {
        // Efectivo: el importe se cobra al entregar, NO por TN.
        // Nunca borrar cobranza por un webhook de actualización genérica.

        // Restaurar cobranza si fue borrada por el bug anterior
        if (!data.cobranza && !data.cobranzaRecibida) {
          update.cobranza = parseFloat(order.total) || 0;
          console.log("WEBHOOK COBRANZA_RESTORED", order.id, update.cobranza);
        }

        // Marcar como cobrado solo cuando TN confirma payment_status=paid
        // (alguien lo marcó como cobrado en el panel de TN)
        if (order.payment_status === "paid" && !data.cobranzaRecibida) {
          update.cobranzaRecibida = true;
          update.cobranzaFecha = new Date().toISOString().split("T")[0];
          // Asegurarse de que el importe quede registrado aunque haya sido borrado
          if (!data.cobranza && !update.cobranza) update.cobranza = parseFloat(order.total) || 0;
          console.log("WEBHOOK EFECTIVO_COBRADO", order.id, data.cobranza || order.total);
        }
      } else {
        // Pago online (Pago Nube, MP, etc.): limpiar cobranza cuando TN confirma el pago
        if ((order.payment_status === "paid" || order.payment_status === "authorized") && !data.cobranzaRecibida) {
          update.cobranza = null;
          console.log("WEBHOOK COBRANZA_CLEARED", order.id, "pago online confirmado");
        }
      }

      await docRef.update(update);
      console.log("WEBHOOK UPDATED", order.id);

      // Si el pedido era CC y TN lo marca como pagado (pago online real), registrar en pagosCC.
      // Excluir efectivo: en esos casos el cobro es en mano, no un pago automático de TN.
      if (nuevoEstadoPago === "pagado" && !esEfectivo(order) && (data.pagoEstado === "cuenta_corriente" || data.esCC === true)) {
        const monto = data.cobranza > 0 ? data.cobranza
          : data.importeCC > 0 ? data.importeCC
          : data.importeOrden || parseFloat(order.total) || 0;
        const clienteKey = (data.clienteNombre || "").toLowerCase().trim().replace(/\s+/g, "_") || null;
        if (monto > 0 && clienteKey) {
          const existing = await db.collection("pagosCC")
            .where("envioIds", "array-contains", String(order.id))
            .limit(1).get();
          if (existing.empty) {
            await db.collection("pagosCC").add({
              clienteKey,
              clienteNombre: data.clienteNombre || "",
              monto,
              nota: "Pago automático TN",
              envioIds: [String(order.id)],
              montosPorEnvio: { [String(order.id)]: monto },
              fechaCobro: new Date().toISOString().split("T")[0],
              creadoEn: new Date(),
              autoSync: true,
            });
            console.log("WEBHOOK CC_PAGO_REGISTRADO", order.id, monto, clienteKey);
          }
        }
      }

      return res.status(200).json({ ok: true, action: "updated", id: String(order.id) });
    }

    return res.status(200).json({ ok: true, skipped: "unhandled topic", topic: topicFinal });
  }

  // ── NO UMP → solo "retiro_deposito" entra a otrosPedidos ────────────────
  const { tipoOtro: tipoOtroPreview } = clasificarOtro(order.shipping_option);
  if (tipoOtroPreview !== "retiro_deposito" && tipoOtroPreview !== "a_convenir") {
    console.log("WEBHOOK OTRO SKIPPED (courier)", order.id, order.shipping_option?.slice(0, 60));
    return res.status(200).json({ ok: true, skipped: "courier", tipoOtro: tipoOtroPreview });
  }

  const otroRef     = db.collection("otrosPedidos").doc(String(order.id));
  const otroExisting = await otroRef.get();
  const fulfillStatus = order.fulfillments?.[0]?.status || "";

  console.log("WEBHOOK OTRO", JSON.stringify({ orderId: order.id, metodo: metodo.slice(0, 60), fulfillStatus, topic: topicFinal }));

  if (topicFinal === "order/created") {
    if (otroExisting.exists) return res.status(200).json({ ok: true, skipped: "otro already exists" });
    const otro = ordenAOtroPedido(order);
    await otroRef.set(otro);
    console.log("WEBHOOK OTRO CREATED", order.id, otro.tipoOtro);
    return res.status(200).json({ ok: true, action: "otro_created", tipoOtro: otro.tipoOtro });
  }

  if (topicFinal === "order/updated" || topicFinal === "order/cancelled") {
    // El pedido actualizó su método de envío a LOGISTICA UMP → moverlo a envios
    if (metodo.includes("LOGISTICA UMP")) {
      const envioRef = db.collection("envios").doc(String(order.id));
      const envioExisting = await envioRef.get();
      if (!envioExisting.exists) {
        const envio = ordenAEnvio(order);
        await envioRef.set(envio);
        console.log("WEBHOOK OTRO→UMP MIGRADO", order.id);
      }
      if (otroExisting.exists) {
        await otroRef.update({ estado: "convertido_a_ump" });
      }
      return res.status(200).json({ ok: true, action: "otro_migrado_a_ump" });
    }

    if (!otroExisting.exists) {
      // Llegó un updated antes que el created — crear el documento
      const otro = ordenAOtroPedido(order);
      // Si ya viene empaquetado, arrancar en en_expedicion
      const shippingStatusNew = order.shipping_status || "";
      const fulfillStatusNew = order.fulfillments?.[0]?.status || "";
      if (["shipped","fulfilled"].includes(fulfillStatusNew) || shippingStatusNew === "shipped") {
        otro.estado = "enviado";
        otro.enviadoTs = new Date().toISOString();
      } else if (["ready_for_pickup", "packed"].includes(fulfillStatusNew) || shippingStatusNew === "unshipped") {
        otro.estado = "en_expedicion";
      }
      await otroRef.set(otro);
      console.log("WEBHOOK OTRO CREATED_ON_UPDATE", order.id, otro.tipoOtro);
      return res.status(200).json({ ok: true, action: "otro_created_on_update", tipoOtro: otro.tipoOtro });
    }

    const otroData = otroExisting.data();

    // Convertido a UMP: redirigir actualización de pago al doc de envios (mismo ID)
    if (otroData.estado === "convertido_a_ump") {
      const envioRef = db.collection("envios").doc(String(order.id));
      const envioSnap = await envioRef.get();
      // Estado de empaquetado en TN del envío convertido: packed/unpacked mandan; si no, se consulta a TN solo cuando falta el dato
      if (envioSnap.exists) {
        const d0 = envioSnap.data();
        let empNuevo = topicOrig === "order/packed" ? true : topicOrig === "order/unpacked" ? false : null;
        // Retiros: TN los marca como "ready_for_pickup" en los fulfillment orders aunque shipping_status siga en "unpacked", por eso se consulta siempre.
        if (empNuevo === null) {
          const emp = await tnEmpaquetadoApi(order, TN_STOREID, TN_TOKEN);
          if (emp) empNuevo = true;                                   // un aviso genérico solo puede marcar empaquetado
          else if (typeof d0.tnEmpaquetado !== "boolean") empNuevo = false; // y completa el dato si faltaba
        }
        if (empNuevo !== null && d0.tnEmpaquetado !== empNuevo) await envioRef.update({ tnEmpaquetado: empNuevo });
      }
      if (envioSnap.exists && order.payment_status === "paid") {
        const envioData = envioSnap.data();
        const update = {};
        if (envioData.pagoEstado !== "pagado") update.pagoEstado = "pagado";
        // Limpiar cobranza (igual que el path normal UMP) y registrar pagosCC si es CC
        if (!envioData.cobranzaRecibida) update.cobranza = null;
        if (Object.keys(update).length > 0) await envioRef.update(update);
        // Registrar pago en pagosCC si era CC o esCC
        const wasCC = envioData.pagoEstado === "cuenta_corriente" || envioData.esCC === true;
        if (wasCC) {
          const monto = envioData.cobranza > 0 ? envioData.cobranza
            : envioData.importeCC > 0 ? envioData.importeCC
            : envioData.importeOrden || parseFloat(order.total) || 0;
          const clienteKey = (envioData.clienteNombre || "").toLowerCase().trim().replace(/\s+/g, "_") || null;
          if (monto > 0 && clienteKey) {
            const existing = await db.collection("pagosCC")
              .where("envioIds", "array-contains", String(order.id))
              .limit(1).get();
            if (existing.empty) {
              await db.collection("pagosCC").add({
                clienteKey,
                clienteNombre: envioData.clienteNombre || "",
                monto,
                nota: "Pago automático TN (retiro→UMP)",
                envioIds: [String(order.id)],
                montosPorEnvio: { [String(order.id)]: monto },
                fechaCobro: new Date().toISOString().split("T")[0],
                creadoEn: new Date(),
                autoSync: true,
              });
              console.log("WEBHOOK OTRO→UMP CC_PAGO_REGISTRADO", order.id, monto, clienteKey);
            }
          }
        }
        console.log("WEBHOOK OTRO→UMP PAGO ACTUALIZADO", order.id, update);
        return res.status(200).json({ ok: true, action: "ump_pago_actualizado" });
      }
      return res.status(200).json({ ok: true, skipped: "convertido_a_ump", envioExists: envioSnap.exists });
    }

    // TN archiva → archivado (tiene prioridad sobre el check de terminal)
    if (order.status === "closed" && otroData.estado !== "archivado") {
      await otroRef.update({ estado: "archivado", archivadoTs: new Date().toISOString() });
      console.log("WEBHOOK OTRO CLOSED→ARCHIVADO", order.id);
      return res.status(200).json({ ok: true, action: "otro_archivado" });
    }

    // Estados terminales: no tocar
    if (["cancelado", "archivado", "despachado"].includes(otroData.estado)) {
      return res.status(200).json({ ok: true, skipped: "otro terminal state", estado: otroData.estado });
    }

    // TN cancela
    if (order.status === "cancelled") {
      await otroRef.update({ estado: "cancelado" });
      console.log("WEBHOOK OTRO CANCELLED", order.id);
      return res.status(200).json({ ok: true, action: "otro_cancelled" });
    }

    const update = { notasOrden: order.owner_note || "", notasCliente: order.note || "" };

    const shippingStatus = order.shipping_status || "";

    // Enviado por TN (Nube Envíos despacha) → enviado
    // fulfillment status "shipped" o "fulfilled", o shipping_status "shipped"
    const esEnviado = ["shipped", "fulfilled"].includes(fulfillStatus)
      || shippingStatus === "shipped";
    if (esEnviado && ["pendiente","en_expedicion","por_preparar","preparado"].includes(otroData.estado)) {
      update.estado = "enviado";
      update.enviadoTs = new Date().toISOString();
      console.log("WEBHOOK OTRO ENVIADO", order.id, { fulfillStatus, shippingStatus });
    }

    // Empaquetado en TN → en_expedicion (solo si todavía está pendiente)
    // retiro_deposito: fulfillments[0].status = "ready_for_pickup"
    // courier (Envio Nube): fulfillments son IDs (strings), no objetos
    //   → usar shipping_status: "unshipped" = empaquetado, "unpacked" = no empaquetado
    const esEmpaquetado = !esEnviado && (
      ["ready_for_pickup", "packed"].includes(fulfillStatus)
      || shippingStatus === "unshipped"
    );
    if (esEmpaquetado && otroData.estado === "pendiente") {
      update.estado = "en_expedicion";
      console.log("WEBHOOK OTRO EN_EXPEDICION", order.id, { fulfillStatus, shippingStatus });
    }
    // Si desmarcan empaquetado en TN → volver a pendiente
    if (shippingStatus === "unpacked" && ["en_expedicion","por_preparar"].includes(otroData.estado)) {
      update.estado = "pendiente";
      console.log("WEBHOOK OTRO VUELVE_PENDIENTE", order.id, shippingStatus);
    }

    // Pago actualizado desde TN
    if (order.payment_status === "paid") {
      update.pagoEstado = "pagado";
    } else if (otroData.pagoEstado !== "cuenta_corriente") {
      update.pagoEstado = getPagoEstadoInicial(order);
    }

    await otroRef.update(update);
    console.log("WEBHOOK OTRO UPDATED", order.id);
    return res.status(200).json({ ok: true, action: "otro_updated" });
  }

  return res.status(200).json({ ok: true, skipped: "unhandled topic", topic: topicFinal });
}
