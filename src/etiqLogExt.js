// Planillas de carga para logísticas externas ("Etiq. Log. Ext").
// Cada logística tiene su formato. Hoy: Express. Para sumar otra, agregar una entrada en FORMATOS_LOG_EXT.

// Mayúsculas y sin tildes (la Ñ se conserva), como en el modelo de Express
const MAY = s => String(s ?? "").replace(/\s+/g, " ").trim().toUpperCase()
  .replace(/Ñ/g, "\u0001").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\u0001/g, "Ñ");

const soloDigitos = s => String(s ?? "").replace(/\D/g, "");

// +54 9 11 6247-5295 -> 1162475295 (sin +54 ni el 9)
export function limpiarTelefono(t) {
  let d = soloDigitos(t);
  if (d.startsWith("54")) d = d.slice(2);
  if (d.length === 11 && d.startsWith("9")) d = d.slice(1);
  return d;
}

// "8 a 19", "de 9 a 20hs", "9-18 hs" -> "DE 8 A 19HS"
export function normalizarHorario(texto) {
  return String(texto || "").replace(
    /\b(?:de\s+)?(\d{1,2}(?:[:.]\d{2})?)\s*(?:a|hasta|-)\s*(?:las\s+)?(\d{1,2}(?:[:.]\d{2})?)(?:\s*(?:hs?\.?|horas))?(?![\d:])/gi,
    (m, a, b) => (parseInt(a) < parseInt(b) && parseInt(b) <= 24 ? `DE ${a} A ${b}${/[:.]/.test(b) ? "" : "HS"}` : m)
  );
}

// Separa "calle + altura" del resto. Devuelve { calle, resto, sinAltura }.
// Las calles numeradas van como "CALLE 139 N 1624".
export function separarDireccion(dirOriginal) {
  let txt = String(dirOriginal || "").replace(/\bN[°º]\s*/gi, "N ").replace(/\s+/g, " ").trim();
  const extra = [];
  // "Piso/Dto 3", "PH", entre calles, etc.: lo que viene después de la coma o de " - " / "entre" va a observaciones
  const mPiso = txt.match(/,\s*(piso\/dto.*)$/i);
  if (mPiso) { extra.push(mPiso[1]); txt = txt.slice(0, mPiso.index).trim(); }
  const mCorte = txt.match(/\s(?:-|entre|e\/)\s.*$/i);
  if (mCorte) { extra.push(mCorte[0].replace(/^\s*-\s*/, "").trim()); txt = txt.slice(0, mCorte.index).trim(); }
  // altura = último número del texto que queda (salvo rutas con KM)
  const nums = [...txt.matchAll(/\d+/g)];
  if (!nums.length || /\bkm\b/i.test(txt)) return { calle: txt, resto: extra, sinAltura: !nums.length };
  const ult = nums[nums.length - 1];
  let calle = txt.slice(0, ult.index + ult[0].length).trim();
  const tras = txt.slice(ult.index + ult[0].length).trim();
  if (tras) extra.unshift(tras);
  const mNum = calle.match(/^(\d+)\s+(\d+)$/);        // "880 4427" -> CALLE 880 N 4427
  if (mNum) calle = `CALLE ${mNum[1]} N ${mNum[2]}`;
  else {
    const mN = calle.match(/^(?:calle\s+)?(\d+)\s+N\s+(\d+)$/i);
    if (mN) calle = `CALLE ${mN[1]} N ${mN[2]}`;
  }
  return { calle, resto: extra, sinAltura: false };
}

const esEfectivo = e => String(e.formaPago || "").toUpperCase().includes("EFECTIVO");

// Monto a cobrar en la puerta: solo efectivo (o sin forma de pago pero con cobranza); cuenta corriente = 0
export function montoCobrar(e) {
  if (e.pagoEstado === "cuenta_corriente") return 0;
  if (esEfectivo(e)) return e.importeOrden || e.cobranza || 0;
  if (!e.formaPago && e.cobranza > 0) return e.cobranza;
  return 0;
}

const fechaISO = e => (e.fechaVenta || "").slice(0, 10) || new Date().toISOString().slice(0, 10);

export const dd_mm_yyyy = iso => { const [y, m, d] = String(iso).slice(0, 10).split("-"); return d && m && y ? `${d}/${m}/${y}` : String(iso || ""); };

// ─────────── EXPRESS ───────────
export const COLS_EXPRESS = [
  "Numero de tracking", "Fecha de venta", "Valor declarado", "Peso declarado", "Destinatario", "Teléfono de contacto",
  "Dirección", "Localidad", "Código postal", "Observaciones", "1 Logistica Inversa", "4 Total a cobrar", "1 Logistica Inversa",
];

export const esExpress = e => /^EXPRESS/i.test(String(e.trans || ""));

// Devuelve { fila: [13 celdas de texto], dudosa: [motivos] }
export function filaExpress(e) {
  const motivos = [];
  const { calle, resto, sinAltura } = separarDireccion(e.direccion);
  if (sinAltura) motivos.push("Dirección sin altura");
  const nota = normalizarHorario(MAY(e.notasCliente || e.nota || ""));
  const bultos = e.preparado && (e.bultos || 0) > 0 ? `${e.bultos} BULTO${e.bultos > 1 ? "S" : ""}` : "";
  const retira = typeof e.retiro === "string" ? "RETIRAR DEVOLUCION" : ""; // post venta / retiro pendiente
  const obs = [...resto.map(MAY), retira, nota, bultos].filter(Boolean).join(" - ");
  if (resto.length) motivos.push("Se movió texto de la dirección a observaciones");
  let tel = limpiarTelefono(e.telefono);
  if (!tel) tel = "-";
  else if (tel.length !== 10) motivos.push("Teléfono no tiene 10 dígitos");
  const cp = soloDigitos(e.cp);
  if (!cp) motivos.push("Sin código postal");
  const localidad = MAY(e.localidad || e.ciudad || e.partido);
  if (!localidad) motivos.push("Sin localidad");
  const cobrar = montoCobrar(e);
  const valor = e.importeOrden || e.cobranza || 0;
  const fila = [
    String(e.nroOrdenTN || e.nroSeguimiento || e.id || ""),
    dd_mm_yyyy(fechaISO(e)),
    String(valor), "",
    MAY(e.clienteNombre), tel,
    MAY(calle), localidad, cp, obs, "", String(cobrar), "",
  ];
  return { fila, dudosa: motivos };
}

const primerNumero = t => { const m = String(t).match(/\d+/); return m ? parseInt(m[0], 10) : 0; };

// Arma las filas (ordenadas de la orden más alta a la más baja) y separa los que no corresponden a la logística
export function armarFormatoExpress(envios) {
  const incluidos = [], excluidos = [];
  envios.forEach(e => (esExpress(e) ? incluidos : excluidos).push(e));
  const filas = incluidos.map(e => ({ id: e.id, ...filaExpress(e) }));
  filas.sort((a, b) => primerNumero(b.fila[0]) - primerNumero(a.fila[0]));
  return { filas, excluidos };
}

export const FORMATOS_LOG_EXT = {
  Express: { cols: COLS_EXPRESS, armar: armarFormatoExpress, hoja: "Simple", prefijo: "envios_express", numericas: [0, 2, 5, 8, 11], fecha: 1 },
};

const aNumero = v => {
  if (String(v ?? "").trim() === "-") return "-";
  const t = String(v ?? "").trim().replace(/\s/g, "");
  if (!t) return "";
  if (/^\d+$/.test(t)) return Number(t);
  if (/^\d{1,3}(\.\d{3})*(,\d+)?$/.test(t)) return Number(t.replace(/\./g, "").replace(",", "."));
  if (/^\d+([.,]\d+)?$/.test(t)) return Number(t.replace(",", "."));
  return String(v);
};

// Convierte las filas (texto, ya editadas) a la matriz que se escribe en el .xls
export function matrizParaExcel(formato, filas) {
  const f = FORMATOS_LOG_EXT[formato];
  const data = filas.map(fila => fila.map((v, i) => {
    if (i === f.fecha) {
      const m = String(v).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      if (!m) return String(v);
      const serial = Math.round((Date.UTC(+m[3], +m[2] - 1, +m[1]) - Date.UTC(1899, 11, 30)) / 86400000);
      return { t: "n", v: serial, z: "dd/mm/yyyy" };
    }
    if (f.numericas.includes(i)) return aNumero(v);
    return v === "" ? "" : String(v);
  }));
  return [f.cols, ...data];
}
