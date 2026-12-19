// Helpers compartidos para parsear ordenes de Tienda Nube

const CP_P = {"1601":"La Plata","1607":"San Isidro","1608":"Tigre","1609":"San Isidro","1610":"Tigre","1611":"Tigre","1612":"Malvinas Argentinas","1613":"Malvinas Argentinas","1614":"Malvinas Argentinas","1615":"Malvinas Argentinas","1616":"Malvinas Argentinas","1617":"Tigre","1618":"Tigre","1619":"Escobar","1620":"Escobar","1621":"Tigre","1622":"Escobar","1623":"Escobar","1624":"Tigre","1625":"Escobar","1626":"Escobar","1627":"Escobar","1628":"Escobar","1629":"Pilar","1630":"Pilar","1631":"Pilar","1632":"Pilar","1633":"Pilar","1634":"Pilar","1635":"Pilar","1636":"Vicente Lopez","1637":"Vicente Lopez","1638":"Vicente Lopez","1640":"San Isidro","1641":"San Isidro","1642":"San Isidro","1643":"San Isidro","1644":"San Fernando","1645":"San Fernando","1646":"San Fernando","1647":"Zarate","1648":"Tigre","1649":"San Fernando","1650":"San Martin","1651":"San Martin","1653":"San Martin","1655":"San Martin","1657":"San Martin","1659":"San Miguel","1660":"Jose C Paz","1661":"San Miguel","1662":"San Miguel","1663":"San Miguel","1664":"Pilar","1665":"Jose C Paz","1666":"Jose C Paz","1667":"Pilar","1669":"Pilar","1670":"Tigre","1671":"Tigre","1672":"San Martin","1674":"Tres de Febrero","1675":"Tres de Febrero","1676":"Tres de Febrero","1678":"Tres de Febrero","1682":"Tres de Febrero","1683":"Tres de Febrero","1684":"Moron","1685":"Moron","1686":"Hurlingham","1687":"Tres de Febrero","1688":"Hurlingham","1689":"La Matanza Norte","1692":"Tres de Febrero","1702":"Tres de Febrero","1703":"Tres de Febrero","1704":"La Matanza Norte","1706":"Moron","1707":"Moron","1708":"Moron","1712":"Moron","1713":"Ituzaingo","1714":"Ituzaingo","1715":"Ituzaingo","1716":"Merlo","1718":"Merlo","1721":"Merlo","1722":"Merlo","1723":"Merlo","1724":"Merlo","1727":"Marcos Paz","1736":"Moreno","1738":"Moreno","1740":"Moreno","1742":"Moreno","1743":"Moreno","1744":"Moreno","1745":"Moreno","1746":"Moreno","1748":"Gral. Rodriguez","1749":"Gral. Rodriguez","1751":"La Matanza Norte","1752":"La Matanza Norte","1753":"La Matanza Norte","1754":"La Matanza Norte","1755":"La Matanza Norte","1757":"La Matanza Sur","1758":"La Matanza Sur","1759":"La Matanza Sur","1761":"La Matanza Norte","1763":"La Matanza Sur","1764":"La Matanza Sur","1765":"La Matanza Sur","1766":"La Matanza Norte","1768":"La Matanza Norte","1770":"La Matanza Norte","1771":"La Matanza Norte","1772":"La Matanza Norte","1774":"La Matanza Norte","1778":"La Matanza Norte","1785":"La Matanza Norte","1786":"La Matanza Sur","1801":"Ezeiza","1802":"Ezeiza","1803":"Ezeiza","1804":"Ezeiza","1805":"Esteban Echeverria","1806":"Ezeiza","1807":"Ezeiza","1808":"Canuelas","1812":"Canuelas","1813":"Ezeiza","1814":"Canuelas","1815":"Canuelas","1816":"Canuelas","1821":"Lomas de Zamora","1822":"Lanus","1823":"Lanus","1824":"Lanus","1825":"Lanus","1826":"Lanus","1827":"Lomas de Zamora","1828":"Lomas de Zamora","1829":"Lomas de Zamora","1831":"Lomas de Zamora","1832":"Lomas de Zamora","1833":"Lomas de Zamora","1834":"Lomas de Zamora","1835":"Lomas de Zamora","1836":"Lomas de Zamora","1837":"Berazategui","1838":"Esteban Echeverria","1839":"Esteban Echeverria","1840":"Quilmes","1841":"Esteban Echeverria","1842":"Esteban Echeverria","1843":"Almirante Brown","1844":"Almirante Brown","1845":"Almirante Brown","1846":"Almirante Brown","1847":"Almirante Brown","1848":"Almirante Brown","1849":"Almirante Brown","1851":"Almirante Brown","1852":"Almirante Brown","1853":"Florencio Varela","1854":"Almirante Brown","1855":"Almirante Brown","1856":"Almirante Brown","1858":"Presidente Peron","1859":"Florencio Varela","1860":"Berazategui","1861":"Berazategui","1862":"Presidente Peron","1863":"Florencio Varela","1864":"San Vicente","1865":"San Vicente","1867":"Florencio Varela","1868":"Avellaneda","1869":"Avellaneda","1870":"Avellaneda","1871":"Avellaneda","1872":"Avellaneda","1873":"Avellaneda","1874":"Avellaneda","1875":"Avellaneda","1876":"Quilmes","1877":"Quilmes","1878":"Quilmes","1879":"Quilmes","1880":"Berazategui","1881":"Quilmes","1882":"Quilmes","1883":"Quilmes","1884":"Berazategui","1885":"Berazategui","1886":"Berazategui","1887":"Florencio Varela","1888":"Florencio Varela","1889":"Florencio Varela","1890":"Berazategui","1891":"Florencio Varela","1893":"Berazategui","1894":"La Plata","1895":"La Plata","1896":"La Plata","1897":"La Plata","1900":"La Plata","1901":"La Plata","1902":"La Plata","1903":"La Plata","1904":"La Plata","1905":"La Plata","1906":"La Plata","1907":"La Plata","1908":"La Plata","1909":"La Plata","1910":"La Plata","1912":"La Plata","1914":"La Plata","1923":"Berisso","1924":"Berisso","1925":"Ensenada","1926":"Ensenada","1927":"Ensenada","1929":"Berisso","1931":"Ensenada","1984":"San Vicente","2800":"Zarate","2801":"Zarate","2802":"Zarate","2804":"Campana","2805":"Campana","2806":"Zarate","2808":"Zarate","2812":"Campana","2814":"Ex.de la Cruz","2816":"Campana","6700":"Lujan","6701":"Lujan","6702":"Lujan","6703":"Ex.de la Cruz","6706":"Lujan","6708":"Lujan","6712":"Lujan"};

export function cpAPartido(cp) {
  const s = String(cp || "").replace(/\D/g, "");
  const n = parseInt(s);
  if (n >= 1000 && n <= 1499) return "CABA";
  return CP_P[s] || "";
}

export function parsearDatepicker(notas) {
  if (!notas) return { fecha: "", turno: "", datepickerRaw: "" };
  const match = notas.match(/(\d{1,2})\/(\d{1,2})\/(\d{4}),\s*entre las (\d{1,2}):(\d{2})/i);
  if (!match) return { fecha: "", turno: "", datepickerRaw: "" };
  const [, dia, mes, anio, hora] = match;
  const fecha = `${anio}-${String(mes).padStart(2,"0")}-${String(dia).padStart(2,"0")}`;
  const turno = parseInt(hora) < 15 ? "AM" : "PM";
  const datepickerRaw = notas.match(/\[Smile Datepicker\][^\n]*/i)?.[0] || "";
  return { fecha, turno, datepickerRaw };
}

export function getNombreCliente(order) {
  // TN devuelve el nombre en contact_name o en shipping_address.name
  return order.contact_name || order.shipping_address?.name || "";
}

export function getFormaPago(order) {
  const gw     = (order.gateway || "").toLowerCase();
  const gwName = order.gateway_name || "";
  if (gwName) return gwName;
  if (gw === "mercadopago") return "Mercado Pago";
  if (gw === "pago-nube")   return "Pago Nube";
  return gw || "Online";
}

export function esEfectivo(order) {
  // Solo es efectivo si gateway=offline Y gateway_name contiene "EFECTIVO"
  const gw     = (order.gateway || "").toLowerCase();
  const gwName = (order.gateway_name || "").toUpperCase();
  return gw === "offline" && gwName.includes("EFECTIVO");
}

// ¿Está empaquetado en Tienda Nube? (shipping_status: unpacked = por empaquetar; unshipped/shipped/delivered = ya empaquetado)
export function tnEmpaquetado(order) {
  const st = String(order.shipping_status || "").toLowerCase();
  return ["unshipped", "shipped", "delivered", "partially_fulfilled"].includes(st);
}

// Versión con consulta a TN: si shipping_status no alcanza (pedidos con pago pendiente, por ejemplo),
// mira los fulfillment orders del pedido, cuyo estado PACKED/DISPATCHED/... es la fuente más confiable.
export async function tnEmpaquetadoApi(order, storeId, token) {
  if (tnEmpaquetado(order)) return true;
  try {
    const r = await fetch(`https://api.tiendanube.com/v1/${storeId}/orders/${order.id}/fulfillment-orders`, {
      headers: { "Authentication": `bearer ${token}`, "User-Agent": "EnviosHub (maxidottori@gmail.com)" }
    });
    if (!r.ok) { console.log("TN_EMPAQ_CHECK", order.id, "fulfillment-orders HTTP " + r.status); return false; }
    const fos = await r.json();
    const estados = Array.isArray(fos) ? fos.map(f => String(f.status || "")) : [];
    const ok = estados.some(st => ["PACKED", "DISPATCHED", "DELIVERED", "READY_FOR_PICKUP"].includes(st.toUpperCase()));
    console.log("TN_EMPAQ_CHECK", order.id, { shippingStatus: order.shipping_status || "", paymentStatus: order.payment_status || "", fulfillmentOrders: estados, empaquetado: ok });
    return ok;
  } catch (e) { console.log("TN_EMPAQ_CHECK", order.id, "error " + e.message); return false; }
}

// Huella de la dirección tal como la tiene TN: sirve para detectar que el cliente o el comercio la cambió en TN
// (distinto de una corrección manual hecha en EnviosHub).
export function firmaDireccionTN(e) {
  return [e.direccion, e.cp, e.ciudad, e.localidad].map(x => String(x || "").trim().toLowerCase()).join("|");
}

export function getPagoEstadoInicial(order) {
  // Pagado explícito
  if (order.payment_status === "paid") return "pagado";
  // Autorizado (Pago Nube aprobado, pendiente de acreditación al comercio)
  if (order.payment_status === "authorized") return "pagado";
  // Pagos offline: distinguir Efectivo (se cobra a la entrega → pagado) de A convenir u otros (pago no confirmado → pendiente)
  const gw     = (order.gateway || "").toLowerCase();
  const gwName = (order.gateway_name || "").toUpperCase();
  if (gw === "offline" && gwName.includes("EFECTIVO")) return "pagado";
  // Orden cerrada en TN → pago confirmado
  if (order.status === "closed") return "pagado";
  // Todo lo demás: pendiente
  return "pendiente";
}

// Clasifica un pedido no-UMP en tipoOtro + carrier
export function clasificarOtro(shipping_option) {
  const s = (shipping_option || "").toUpperCase();
  if (s.includes("UMPAPEL DISTRIBUIDORA") || s.includes("RETIRADO EN PUNTO DE VENTA")) {
    return { tipoOtro: "retiro_deposito", carrier: null };
  }
  if (s.includes("A CONVENIR") || s.includes("CONVENIR")) {
    return { tipoOtro: "a_convenir", carrier: null };
  }
  // courier — detectar transportista; fallback = nombre real del método de envío
  let carrier = null;
  if      (s.includes("OCA"))                                                        carrier = "OCA";
  else if (s.includes("ANDREANI"))                                                    carrier = "Andreani";
  else if (s.includes("RÁPIDA") || s.includes("RAPIDA") || s.includes("EPICK") || s.includes("E-PICK")) carrier = "E-pick";
  else if (s.includes("CORREO"))                                                      carrier = "Correo Arg.";
  else if (s.includes("VIA CARGO") || s.includes("VIACARGO"))                        carrier = "Via Cargo";
  else if (s.includes("URBANO"))                                                      carrier = "Urbano";
  else if (s.includes("LIQEN"))                                                       carrier = "Liqen";
  // Si no se detectó, usar el nombre del método de envío directamente (sin "Otro")
  if (!carrier) carrier = shipping_option || "Courier";
  return { tipoOtro: "courier", carrier };
}

// Mapea una orden de TN → documento para la colección otrosPedidos
export function ordenAOtroPedido(order) {
  const ship = order.shipping_address || {};
  const cp   = String(ship.zipcode || order.billing_zipcode || "").replace(/\D/g, "");
  const calleNum  = [ship.address, ship.number].filter(Boolean).join(" ");
  const pisoDepto = ship.floor ? "Piso/Dto " + ship.floor : "";
  const dir       = [calleNum, pisoDepto].filter(Boolean).join(", ");
  const ciudad    = ship.city     || order.billing_city     || "";
  const localidad = ship.locality || order.billing_locality || "";
  const partido   = cpAPartido(cp) || localidad || ciudad;
  const alertaSinDireccion = !dir || !cp;
  const { tipoOtro, carrier } = clasificarOtro(order.shipping_option);

  return {
    id:             String(order.id),
    origen:         "Tienda Nube",
    idTN:           order.id,
    nroOrdenTN:     String(order.number || order.id),
    linkTN:         `https://umpapeldistribuidora.mitiendanube.com/admin/orders/${order.id}`,
    clienteNombre:  getNombreCliente(order),
    telefono:       order.contact_phone || ship.phone || "",
    direccion:      dir || "SIN DIRECCION",
    ciudad,
    localidad,
    cp,
    partido,
    provincia:      ship.province || order.billing_province || "",
    alertaDireccion: alertaSinDireccion,
    formaPago:      getFormaPago(order),
    importeOrden:   parseFloat(order.total) || 0,
    notasOrden:     order.owner_note || "",
    notasCliente:   order.note      || "",
    fechaVenta:     (order.created_at || "").split("T")[0],
    tipoOtro,
    carrier:        carrier || null,
    empresa:        "",
    metodEnvio:     order.shipping_option || "",
    fulfillmentId:  order.fulfillments?.[0]?.id || null,
    estado:         "pendiente",
    pagoEstado:     getPagoEstadoInicial(order),
    observaciones:  alertaSinDireccion ? "ALERTA: sin direccion o CP" : "",
  };
}

export function ordenAEnvio(order) {
  const ship = order.shipping_address || {};
  const cp   = String(ship.zipcode || order.billing_zipcode || "").replace(/\D/g, "");
  // Armado de direccion completa
  const calleNum = [ship.address, ship.number].filter(Boolean).join(" ");
  const pisoDepto = ship.floor ? "Piso/Dto " + ship.floor : "";
  const dir  = [calleNum, pisoDepto].filter(Boolean).join(", ");
  const ciudad   = ship.city || order.billing_city || "";
  const localidad = ship.locality || order.billing_locality || ""; // barrio
  const partido  = cpAPartido(cp) || localidad || ciudad;
  const alertaSinDireccion = !dir || !cp;

  // En TN: note = nota manual del cliente (instrucciones de entrega, etc.)
  //         customer_note = nota estructurada del cliente (donde Smile Datepicker escribe)
  //         owner_note = nota interna del dueño de la tienda
  const notasOrden   = order.owner_note || "";   // nota del dueño — Smile Datepicker escribe aquí
  const notasCliente = order.note || "";          // nota manual del cliente (instrucciones de entrega)
  // Smile Datepicker escribe en owner_note (verificado con API real de TN)
  const { fecha, turno, datepickerRaw } = parsearDatepicker(notasOrden);
  const formaPago  = getFormaPago(order);
  const efectivo   = esEfectivo(order);
  const importeOrden = parseFloat(order.total) || 0;

  return {
    id:            String(order.id),
    tipo:          "TN",
    origen:        "Tienda Nube",  // deprecated — usar tipo
    nroOrdenTN:    String(order.number || order.id),
    nroSeguimiento: "",
    linkTN:        `https://umpapeldistribuidora.mitiendanube.com/admin/orders/${order.id}`,
    clienteNombre: getNombreCliente(order),
    telefono:      order.contact_phone || ship.phone || "",
    direccion:     dir || "SIN DIRECCION",
    ciudad,
    localidad,
    cp,
    partido,
    provincia:     ship.province || order.billing_province || "",
    alertaDireccion: alertaSinDireccion,
    direccionTN:   firmaDireccionTN({ direccion: dir || "SIN DIRECCION", cp, ciudad, localidad }),
    formaPago,
    importeOrden,
    cobranza:      efectivo ? importeOrden : null,
    notasOrden,
    notasCliente,
    fechaVenta:    (order.created_at || "").split("T")[0],
    fecha,
    turno,
    datepickerRaw,
    trans:         "",
    pagoEstado:    getPagoEstadoInicial(order),
    tnEmpaquetado: tnEmpaquetado(order),
    estado:        "sin_asignar",
    tarifaLog:     0,
    bultos:        0,
    retiro:        null,
    observaciones: alertaSinDireccion ? "ALERTA: sin direccion o CP" : "",
    metodEnvio:    order.shipping_option || "",
    fulfillmentId: order.fulfillments?.[0]?.id || null,
  };
}

/**
 * Extrae la zona logística del nombre del método de envío TN.
 * Formato esperado: "LOGISTICA UMP - NORTE-G - descripcion - ..."
 * Retorna el segmento entre el 1er y 2do " - ", en mayúsculas y trimmeado.
 * Devuelve "" si el formato no coincide.
 */
export function extraerZona(shippingOption) {
  if (!shippingOption) return "";
  const parts = shippingOption.split(" - ");
  if (parts.length < 2) return "";
  return parts[1].trim().toUpperCase();
}
