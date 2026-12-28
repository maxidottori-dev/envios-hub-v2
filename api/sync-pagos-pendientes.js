import { exigirAuth } from "./_auth.js";
import { monitorArmado, snapshotArmado } from "./_monitor-armado.js";
import { initDb } from "./_firebase.js";
import { getPagoEstadoInicial, esEfectivo } from "./_tn.js";

const TN_TOKEN   = process.env.TN_ACCESS_TOKEN;
const TN_STOREID = process.env.TN_STORE_ID;

// Sincroniza el estado de pago de envíos TN que pueden estar desactualizados.
// Cubre dos casos:
//   1. Pago online pendiente que TN ya confirmó como pagado.
//   2. Efectivo cobrado en TN (payment_status=paid) pero sin cobranzaRecibida en Firestore.
// Se llama automáticamente desde el frontend al cargar la app.
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  if (req.body?.modo === "alertas-armado-snapshot") return snapshotArmado(req, res);
  if (req.body?.modo === "alertas-armado") return monitorArmado(req, res);
  if (!(await exigirAuth(req, res, ["admin","colaborador"]))) return;

  let db;
  try { db = initDb(); } catch(e) { return res.status(500).json({ error: "Firebase init failed", detail: e.message }); }

  // Modo liviano: reconciliar el estado "empaquetado en TN" (red de seguridad por si un aviso de TN se pierde o llega desordenado).
  if (req.body?.modo === "empaquetado") return reconciliarEmpaquetado(db, res);

  // Caso 1: pagos online pendientes
  let snapPendientes;
  try {
    snapPendientes = await db.collection("envios")
      .where("pagoEstado", "==", "pendiente")
      .where("origen", "==", "Tienda Nube")
      .get();
  } catch(e) {
    return res.status(500).json({ error: "Firestore query failed", detail: e.message });
  }

  // Caso 2: efectivo con cobranza pendiente.
  // NO usamos cobranzaRecibida===false porque el campo puede no existir (undefined).
  // En cambio buscamos cobranza > 0, que identifica pedidos efectivo con cobro pendiente.
  let snapEfectivo;
  try {
    snapEfectivo = await db.collection("envios")
      .where("origen", "==", "Tienda Nube")
      .where("cobranza", ">", 0)
      .get();
  } catch(e) {
    snapEfectivo = { docs: [] };
  }

  // Solo revisar pedidos de los últimos 30 días (los más viejos ya no cambian)
  const limite = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split("T")[0];
  const esReciente = (data) => !data.fechaVenta || data.fechaVenta >= limite;

  // Combinar sin duplicados, salteando los ya cobrados, cancelados y los viejos
  // (así no consultamos a TN por pedidos que ya están resueltos)
  const vistos = new Set();
  const todos = [];
  for (const d of [...snapPendientes.docs, ...snapEfectivo.docs]) {
    if (vistos.has(d.id)) continue;
    vistos.add(d.id);
    const data = d.data();
    if (data.cobranzaRecibida === true) continue;
    if (data.estado === "cancelado") continue;
    if (!esReciente(data)) continue;
    todos.push(d);
  }

  if (todos.length === 0) return res.status(200).json({ ok: true, actualizados: 0, revisados: 0 });

  let actualizados = 0;
  const hoy = new Date().toISOString().split("T")[0];
  const ts  = new Date().toISOString();

  await Promise.all(todos.map(async (docSnap) => {
    const e = { docId: docSnap.id, ...docSnap.data() };
    // Usar el ID interno de TN (docId/e.id = ID largo como 2103747096)
    // NO usar nroOrdenTN (= número de orden como "39214") porque la API de TN
    // espera el ID interno en /orders/:id, no el número visible al usuario.
    const tnId = e.docId || e.id;
    if (!tnId || isNaN(Number(tnId))) return;
    try {
      const resp = await fetch(
        `https://api.tiendanube.com/v1/${TN_STOREID}/orders/${tnId}`,
        { headers: { "Authentication": `bearer ${TN_TOKEN}`, "User-Agent": "EnviosHub (maxidottori@gmail.com)" } }
      );
      if (!resp.ok) return;
      const order = await resp.json();

      const update = { pagoSyncTs: ts };
      let cambio = false;

      // Cancelado en TN → marcar cancelado en Firestore
      if (order.status === "cancelled" && e.estado !== "cancelado") {
        update.estado = "cancelado";
        cambio = true;
        console.log("SYNC_PAGOS CANCELADO", tnId);
      }

      if (esEfectivo(order)) {
        // Efectivo: marcar cobrado si TN confirma payment_status=paid
        if (order.payment_status === "paid" && !e.cobranzaRecibida) {
          update.cobranzaRecibida = true;
          update.cobranzaFecha = hoy;
          // Restaurar importe si fue borrado por el bug anterior
          if (!e.cobranza) update.cobranza = parseFloat(order.total) || 0;
          cambio = true;
          console.log("SYNC_EFECTIVO_COBRADO", tnId);
        } else if (!e.cobranza && !e.cobranzaRecibida) {
          // Restaurar importe borrado sin que esté cobrado aún
          update.cobranza = parseFloat(order.total) || 0;
          cambio = true;
          console.log("SYNC_COBRANZA_RESTORED", tnId, update.cobranza);
        }
      } else {
        // Pago online: actualizar pagoEstado si cambió
        const nuevoEstado = getPagoEstadoInicial(order);
        if (nuevoEstado !== "pendiente" && e.pagoEstado === "pendiente") {
          update.pagoEstado = nuevoEstado;
          if (!e.cobranzaRecibida) update.cobranza = null;
          cambio = true;
          console.log("SYNC_PAGOS PAGADO", tnId);
        }
      }

      if (cambio) {
        await db.collection("envios").doc(e.docId).update(update);
        actualizados++;
      }
    } catch(err) {
      console.warn("SYNC_PAGOS error", tnId, err.message);
    }
  }));

  return res.status(200).json({ ok: true, revisados: todos.length, actualizados });
}


// Pide a TN los pedidos abiertos ya empaquetados (shipping_status "unfulfilled" = empaquetado, sin despachar) con UNA consulta
// paginada, y marca tnEmpaquetado=true en los envíos de EnviosHub que todavía figuran sin procesar.
// (La vuelta a "sin empaquetar" la maneja el aviso order/unpacked y el botón manual "Actualizar desde TN".)
async function reconciliarEmpaquetado(db, res) {
  const empaquetados = new Set();
  try {
    for (let page = 1; page <= 5; page++) {
      const r = await fetch(`https://api.tiendanube.com/v1/${TN_STOREID}/orders?status=open&shipping_status=unfulfilled&per_page=200&page=${page}&fields=id`, {
        headers: { "Authentication": `bearer ${TN_TOKEN}`, "User-Agent": "EnviosHub (maxidottori@gmail.com)" }
      });
      if (!r.ok) break;
      const lista = await r.json();
      if (!Array.isArray(lista) || !lista.length) break;
      lista.forEach(o => empaquetados.add(String(o.id)));
      if (lista.length < 200) break;
    }
  } catch (e) {
    return res.status(502).json({ error: "TN no respondió", detail: e.message });
  }
  if (!empaquetados.size) return res.status(200).json({ ok: true, empaquetadosTN: 0, actualizados: 0 });

  let snap;
  try {
    snap = await db.collection("envios").where("origen", "==", "Tienda Nube").where("tnEmpaquetado", "==", false).get();
  } catch (e) {
    return res.status(500).json({ error: "Firestore query failed", detail: e.message });
  }
  let actualizados = 0;
  for (const d of snap.docs) {
    if (!empaquetados.has(String(d.id))) continue;
    await d.ref.update({ tnEmpaquetado: true });
    actualizados++;
    console.log("RECONCILIAR_EMPAQUETADO", d.id);
  }
  return res.status(200).json({ ok: true, empaquetadosTN: empaquetados.size, pendientesFirestore: snap.size, actualizados });
}
