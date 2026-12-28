import { useState, useCallback, useEffect, useRef, useMemo } from "react";
import * as XLSXLib from "xlsx";
import jsQR from "jsqr";
import { jsPDF } from "jspdf";
import { db, auth } from "./firebase.js";
import { signInWithCustomToken, signOut, onAuthStateChanged } from "firebase/auth";
import qrcode from "qrcode-generator";
import { FORMATOS_LOG_EXT, matrizParaExcel } from "./etiqLogExt.js";
import { imprimirEtiquetasUmpapel, imprimirHtmlOculto, snapEtiqueta, cambiosEtiqueta } from "./etiquetaUmpapel.js";
import { collection, onSnapshot, doc, getDoc, setDoc, deleteDoc, updateDoc, query, where, getDocs, addDoc, serverTimestamp, limit, orderBy, writeBatch, runTransaction } from "firebase/firestore";

const VERSION = "2.1";
// eslint-disable-next-line no-undef
const BUILD_HASH = typeof __BUILD_HASH__ !== "undefined" ? __BUILD_HASH__ : "dev";
const BUILD_TIME = typeof __BUILD_TIME__ !== "undefined" ? __BUILD_TIME__ : "";
// Fecha y hora (Argentina) en que se compiló esta versión; se ve debajo de la versión para saber si el dispositivo tiene lo último
const fmtBuildTime=()=>{if(!BUILD_TIME)return"";try{return new Date(BUILD_TIME).toLocaleString("es-AR",{timeZone:"America/Argentina/Buenos_Aires",day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit",hour12:false}).replace(",","");}catch{return"";}};
function VersionChip(){return <span title={"Versión "+VERSION+" · build "+BUILD_HASH} style={{display:"inline-block",marginLeft:"6px",verticalAlign:"middle",background:"#1e2540",color:"#a5b4fc",border:"1px solid #3730a3",borderRadius:"5px",padding:"1px 7px",fontSize:"0.66rem",fontWeight:700,letterSpacing:"0.02em",fontFamily:"ui-monospace,Menlo,Consolas,monospace"}}>v{VERSION} · {BUILD_HASH}</span>;}
function BuildTime(){const t=fmtBuildTime();return t?<div style={{color:"#6b7280",fontSize:"0.6rem",marginTop:"1px"}}>Actualizado {t}</div>:null;}

// Estado derivado: si tiene trans asignado = asignado, si fue cancelado = cancelado, sino = sin_asignar
function getEstado(e) {
  if (e.estado === "cancelado") return "cancelado";
  if (e.trans) return "asignado";
  return "sin_asignar";
}


// ════════════════════════════════════════════════════════════════════
// AUTH — sistema de usuarios simple con Firebase
// ════════════════════════════════════════════════════════════════════
const AUTH_KEY = "envhub_session";

function getSession() {
  try { return JSON.parse(localStorage.getItem(AUTH_KEY) || "null"); } catch { return null; }
}
function setSession(u) { localStorage.setItem(AUTH_KEY, JSON.stringify(u)); }
function clearSession() { localStorage.removeItem(AUTH_KEY); try { signOut(auth); } catch(e) {} }

// Llamada a /api/* con el ID token de Firebase (las funciones protegidas lo exigen).
async function apiFetch(path, opts = {}) {
  const token = auth.currentUser ? await auth.currentUser.getIdToken() : null;
  return fetch(path, { ...opts, headers: { ...(opts.headers || {}), ...(token ? { Authorization: "Bearer " + token } : {}) } });
}
// Utilidad de mantenimiento para el admin desde la consola del navegador (requiere sesión iniciada).
if (typeof window !== "undefined") window.envhubApi = (path, opts) => apiFetch(path, opts);

// ════════════════════════════════════════════════════════════════════
// SISTEMA DE PERMISOS — features por usuario
// ════════════════════════════════════════════════════════════════════
const FEATURES=[
  // ── Tabs ─────────────────────────────────────────────────────────
  {key:"tab_tablero",     grupo:"tabs",    label:"Tablero",           desc:"Dashboard principal: métricas, resumen de envíos del día y estadísticas rápidas"},
  {key:"tab_noflex",      grupo:"tabs",    label:"NO FLEX",           desc:"Lista de envíos NO FLEX: Tienda Nube y manuales. Permite editar, filtrar y exportar"},
  {key:"tab_flex",        grupo:"tabs",    label:"FLEX",              desc:"Lista de envíos FLEX (Mercado Libre). Permite editar, filtrar y exportar"},
  {key:"tab_despacho",    grupo:"tabs",    label:"Despacho",          desc:"Preparar despachos del día: ver los envíos por logística, generar hojas de ruta (PDF/Excel) y ver la aceptación de lotes"},
  {key:"tab_manual",      grupo:"tabs",    label:"+ Manual",          desc:"Formulario para agregar envíos manualmente al sistema"},
  {key:"tab_tarifas",     grupo:"tabs",    label:"Tarifas / Log.",    desc:"Configurar logísticas activas, zonas de reparto y tarifas por zona y bultos"},
  {key:"tab_informe",     grupo:"tabs",    label:"Informe",           desc:"Informes y estadísticas de envíos por período, logística y zona"},
  {key:"tab_cobranzaslog",grupo:"tabs",    label:"Cobranzas Log.",    desc:"Gestionar cobranzas de envíos y ver pagos de logísticas a clientes"},
  {key:"tab_ctasctes",    grupo:"tabs",    label:"Ctas. Ctes.",       desc:"Estado de cuenta corriente por cliente: saldo pendiente, deuda y pagos"},
  {key:"tab_localidades", grupo:"tabs",    label:"Localidades",       desc:"Administrar localidades y partidos: agregar CPs y reglas de mapeo"},
  {key:"tab_expedicion",  grupo:"tabs",    label:"Expedición",        desc:"Vista de expedición para preparar bultos y controlar salidas"},
  {key:"tab_statsarmado",    grupo:"tabs",    label:"Stats Armado",      desc:"Estadísticas de armado: ranking de velocidad por armador, actividad por hora y log detallado de escaneos"},
  {key:"tab_consultaarmado", grupo:"tabs",    label:"Consulta Armado",   desc:"Consultar pedidos armados por rango de fecha; busca por nro de seguimiento, orden, venta, pack id, dirección, usuario o nombre"},
  {key:"tab_salida",      grupo:"tabs",    label:"Salida",            desc:"Escanear pedidos al entregarlos a la logística: despacho controlado por logística"},
  {key:"tab_usuarios",    grupo:"tabs",    defaultOff:true, label:"Usuarios",          desc:"Administrar usuarios del sistema, sus roles, contraseñas y permisos. Viene apagado: solo el admin o quien él habilite explícitamente"},
  {key:"tab_pendientes",  grupo:"tabs",    label:"Pendientes",         desc:"Alertas operativas: retiros vencidos, fechas pasadas, devoluciones y pedidos sin pago"},
  {key:"tab_postventa",   grupo:"tabs",    label:"Post Venta",         desc:"Casos de post venta: faltantes, cambios y reclamos. Crear, editar, imprimir formularios y etiquetas, y ver estadísticas"},
  {key:"tab_clientes",    grupo:"tabs",    label:"Clientes",           desc:"Ficha de clientes: datos de contacto, historial de pedidos y facturación"},
  {key:"tab_otros",       grupo:"tabs",    label:"Otros Pedidos",      desc:"Pedidos fuera del sistema (retiro en local u otros canales): carga, armado y seguimiento"},
  // ── Acciones ─────────────────────────────────────────────────────
  {key:"accion_cargaexcel",   grupo:"acciones", label:"Cargar Excel",       desc:"Importar envíos desde un archivo Excel con fecha de entrega seleccionable"},
  {key:"accion_asignartN",    grupo:"acciones", label:"Asignar TN",         desc:"Asignar logística a pedidos de Tienda Nube que aún no tienen transportista"},
  {key:"accion_editarenvio",  grupo:"acciones", label:"Editar envío",       desc:"Abrir el panel de edición de un envío: cambiar logística, turno, zona, cobranza, etc."},
  {key:"accion_cancelarenvio",grupo:"acciones", label:"Cancelar envíos",    desc:"Cancelar envíos seleccionados en modo selección múltiple"},
  {key:"accion_verimportes",  grupo:"acciones", label:"Ver importes",       desc:"Ver el importe calculado de cada envío en la lista"},
  {key:"accion_exportar",     grupo:"acciones", label:"Exportar Excel",     desc:"Exportar la lista filtrada de envíos o informes a un archivo Excel descargable"},
  {key:"accion_imprimir",     grupo:"acciones", label:"Imprimir etiquetas", desc:"Imprimir etiquetas de envíos individuales con código QR y datos de entrega"},
  {key:"accion_autorizarcc",  grupo:"acciones", label:"Autorizar Cta. Corriente", desc:"Autorizar que un pedido de Tienda Nube con pago pendiente de acreditación pase a Cuenta Corriente, para poder asignarlo a una logística sin esperar el pago"},
  {key:"accion_verhistorialdespacho", grupo:"acciones", label:"Ver historial de despacho", desc:"Ver el registro histórico de envíos despachados, agrupado por fecha y logística"},
  {key:"accion_reasignardespachado", grupo:"acciones", defaultOff:true, label:"Reasignar envío despachado", desc:"Cambiar la logística de un envío que ya fue despachado. Por defecto solo el admin puede; se habilita por usuario"},
];

// Devuelve true si la sesión puede usar esa feature
// Admin: siempre true. Colaborador: true por defecto, salvo que permisos[key]===false.
// CONVENCIÓN DE SEGURIDAD: toda función NUEVA que se agregue a FEATURES debe llevar defaultOff:true
// (nace apagada y el admin la habilita por usuario). Una clave que no exista en FEATURES se niega siempre al colaborador.
function puedeVer(sesion,feature){
  if(!sesion)return false;
  if(sesion.rol==="admin")return true;
  if(sesion.rol!=="colaborador")return false;
  const p=sesion.permisos||{};
  const def=FEATURES.find(f=>f.key===feature);
  if(!def)return false; // clave desconocida: denegado
  // Features "defaultOff": solo habilitadas si el admin las activó explícitamente
  if(def.defaultOff)return p[feature]===true;
  return p[feature]!==false;
}
// Reasignar la logística de un envío ya despachado: solo admin o usuario habilitado
function puedeReasignarDespachado(sesion){return puedeVer(sesion,"accion_reasignardespachado");}
const MSG_DESPACHADO_BLOQ="Este envío ya fue despachado: no se puede reasignar la logística. Solo el administrador o un usuario habilitado puede hacerlo.";


// ════════════════════════════════════════════════════════════════════
// IMPORTAR ETIQUETAS FLEX (PDF)
// ════════════════════════════════════════════════════════════════════
const cargarPDFLib=()=>new Promise(resolve=>{
  if(window.pdfjsLib){resolve(window.pdfjsLib);return;}
  const s=document.createElement("script");
  s.src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
  s.onload=()=>{
    window.pdfjsLib.GlobalWorkerOptions.workerSrc="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    resolve(window.pdfjsLib);
  };
  document.head.appendChild(s);
});


// ════════════════════════════════════════════════════════════════════
// ML ARMADO — helper para procesar PDF y descargar resultado
// ════════════════════════════════════════════════════════════════════
const ML_ARMADO_URL = "https://ml-armado.onrender.com";

async function procesarConMLArmado(file, envioType, onProgress, logisticaMap = {}) {
  // 1. Obtener estado actual (para continuar numeracion del dia)
  let startNumber = 1;
  let prevOutput = ""; // último archivo generado antes de procesar (para detectar el nuevo si la respuesta se corta)
  try {
    const stateRes = await fetch(ML_ARMADO_URL + "/api/state");
    if (stateRes.ok) {
      const state = await stateRes.json();
      prevOutput = state.history?.[0]?.output || "";
      startNumber = envioType === "Flex"
        ? (state.flex_next || 1)
        : (state.colecta_next || 1);
    }
  } catch(e) { /* Si no responde usar 1 */ }

  if (onProgress) onProgress("Procesando con ML Armado (puede tardar ~1 min)...");

  // 2. Enviar PDF a ML Armado
  const formData = new FormData();
  formData.append("file", file);
  formData.append("start_number", String(startNumber));
  formData.append("header_offset", "20");
  formData.append("font_size_num", "30");
  formData.append("font_size_lbl", "25");
  // Colecta no usa logística: se manda un mapa no vacío para que el servidor no consulte todos los envíos en Firestore
  formData.append("logistica_map", JSON.stringify(envioType === "Colecta" && !Object.keys(logisticaMap || {}).length ? {_: ""} : logisticaMap));
  // Keywords se toman del estado guardado en Firebase, no hace falta enviarlas

  const controller=new AbortController();
  const tId=setTimeout(()=>controller.abort(),300000); // timeout 5 min
  let data=null;
  try{
    const res=await fetch(ML_ARMADO_URL+"/api/process",{method:"POST",body:formData,signal:controller.signal});
    if(!res.ok)throw new Error("ML Armado error: "+res.status);
    data=await res.json();
  }catch(errProc){
    // La respuesta pudo cortarse (timeout/red) aunque el servidor haya terminado: se busca el archivo nuevo en el historial.
    if(onProgress)onProgress("Esperando el archivo de ML Armado...");
    for(let i=0;i<24&&!data;i++){
      await new Promise(r=>setTimeout(r,5000));
      try{
        const sr=await fetch(ML_ARMADO_URL+"/api/state");
        if(!sr.ok)continue;
        const st=await sr.json();
        const h=st.history?.[0];
        if(h&&h.output&&h.output!==prevOutput&&h.filename===file.name)data={...h,filename:h.output};
      }catch(e){/* seguir intentando */}
    }
    if(!data)throw errProc;
  }finally{clearTimeout(tId);}

  // 3. Descargar el PDF anotado
  const dlUrl = ML_ARMADO_URL + "/api/download/" + data.filename;
  const a = document.createElement("a");
  a.href = dlUrl;
  a.download = data.filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  return data;
}

const MESES_ES={"ENE":"01","FEB":"02","MAR":"03","ABR":"04","MAY":"05","JUN":"06","JUL":"07","AGO":"08","SEP":"09","OCT":"10","NOV":"11","DIC":"12"};
const parsarFechaFlex=(txt)=>{
  const m=txt.match(/FLEX\s+(\d{1,2})\s+([A-Z]{3})/i);
  if(!m)return"";
  const dia=String(m[1]).padStart(2,"0");
  const mes=MESES_ES[(m[2]||"").toUpperCase()]||"01";
  const now=new Date();
  const anio=(now.getMonth()>=10&&parseInt(mes)<=2)?now.getFullYear()+1:now.getFullYear();
  return`${anio}-${mes}-${dia}`;
};
const parsearEtiquetasPDF=async(file)=>{
  const lib=await cargarPDFLib();
  const buf=await file.arrayBuffer();
  const pdf=await lib.getDocument({data:buf}).promise;
  // Paso 1: recolectar páginas de etiqueta y construir mapa packId→ventaId desde páginas de armado.
  // Las etiquetas Flex tienen "FLEX" + "Destinatario:"; las de armado tienen "Venta:".
  // El Pack ID es el campo común que las une.
  const labelTxts=[];
  const packToVenta={};
  const packToAlpha={}; // packId → 26-char alphanumeric id (nuevo formato ML en col AV Excel)
  const ventaToPackId={}; // mapa inverso: ventaId → packId para labels que muestran Venta: sin Pack ID:
  for(let i=1;i<=pdf.numPages;i++){
    const page=await pdf.getPage(i);
    const tc=await page.getTextContent();
    const txt=tc.items.map(x=>x.str).join("\n");
    // Clasificar página: etiqueta FLEX tiene "FLEX" + "Envio:" (o "Envío:" con acento, o "Envio" y ":" separados por pdfjs)
    const isFlexLabel=txt.includes("FLEX")&&/(Env[ií]o\s*:)/i.test(txt);
    if(isFlexLabel){
      labelTxts.push(txt);
    } else if(txt.includes("Venta:")){
      // Página de armado: puede tener MÚLTIPLES pedidos — usar matchAll para iterar todos
      const packRe=/Pack\s*ID:\s*(\d+)(?:[\s\n]+(\d+))?/gi;
      const ventaRe=/Venta:\s*(\d+)/gi;
      const packMatches=[...txt.matchAll(packRe)];
      const ventaMatches=[...txt.matchAll(ventaRe)];
      for(let j=0;j<packMatches.length;j++){
        const pm=packMatches[j];
        const raw1=pm[1].trim(),raw2=(pm[2]||"").trim();
        const packId=(raw2&&raw1.length<13?raw1+raw2:raw1);
        if(ventaMatches[j])packToVenta[packId]=ventaMatches[j][1].trim();
        // Buscar alphaId: último token [A-Z0-9]{20,30} ANTES de este Pack ID en el texto
        const before=txt.substring(0,pm.index);
        const alphas=[...before.matchAll(/\b([A-Z0-9]{20,30})\b/g)];
        if(alphas.length>0)packToAlpha[packId]=alphas[alphas.length-1][1];
      }
      // Mapa inverso ventaId→packId: para cada Venta en armado, el packId es el último Pack ID anterior
      // Esto permite matchear labels que muestran "Venta: SUB-ITEM-ID" sin Pack ID explícito
      for(const vm of ventaMatches){
        const vi=vm[1].trim();
        let curPackId="";
        for(const pm of packMatches){if(pm.index<vm.index){const r1=pm[1].trim(),r2=(pm[2]||"").trim();curPackId=(r2&&r1.length<13?r1+r2:r1);}}
        if(curPackId)ventaToPackId[vi]=curPackId;
      }
    }
  }
  // Paso 2: procesar páginas de etiqueta
  const etiquetas=[];
  for(const txt of labelTxts){
    // Soportar formato dividido ("48272\n235036") y formato unificado ("48294075310")
    // Regex robusta: soporta "Envio:" / "Envío:" / "Envio :" / "Envio\n:" (pdfjs puede separar "Envio" y ":" como items distintos)
    const nroMFinal=txt.match(/Env[ií]o\s*:\s*(\d+)(?:\s+(\d+))?/i);
    if(!nroMFinal){continue;}
    // Si group1 ya tiene 10+ dígitos es el número completo (nuevo formato ML: token unificado).
    // Si tiene menos (ej 7 dígitos = formato viejo), combinar con group2.
    const nroSeguimiento=nroMFinal[1].length>=10?nroMFinal[1].trim():(nroMFinal[2]?(nroMFinal[1]+nroMFinal[2]).trim():nroMFinal[1].trim());
    // Extraer Pack ID para buscar el ventaId (# de venta del Excel) desde armado
    const packM=txt.match(/Pack\s*ID:\s*(\d+)(?:[\s\n]+(\d+))?/i);
    const packId=packM?(packM[2]&&packM[1].length<13?packM[1]+packM[2]:packM[1]).trim():null;
    const ventaIdFromPack=packId?(packToVenta[packId]||""):"";
    // Fallback 1: etiquetas con "Venta:" explícito — el nro puede estar partido en dos líneas (igual que Envio:)
    const ventaIdDirect=(()=>{
      const vm=txt.match(/\bVenta:\s*(\d+)(?:\s+(\d+))?/i);
      if(!vm)return"";
      const combined=vm[2]?(vm[1].trim()+vm[2].trim()):vm[1].trim();
      return combined.length>=10?combined:"";
    })();
    // Fallback 2: buscar nro de venta ML directo (empieza con 200001, ~16 dígitos) — aparece en etiquetas Flex aunque no haya páginas de armado
    const ventaIdFallback=(()=>{const vm=txt.match(/\b(200001\d{8,12})\b/);return vm?vm[1].trim():"";})();
    // packId ES el # de venta del Excel para pedidos pack → usarlo primero
    // Para sub-artículos sin Pack ID: intentar match directo primero (si está en Firestore);
    // si no, usar el pack padre como fallback (parentPackId) — el dedup prueba ambos en orden
    const ventaFromLabel=ventaIdDirect||ventaIdFallback;
    const packIdViaVenta=(!packId&&ventaFromLabel)?(ventaToPackId[ventaFromLabel]||""):"";
    // ventaId: match primario; parentPackId: fallback si ventaId no existe en Firestore
    const ventaId=packId||ventaFromLabel;
    const parentPackId=packIdViaVenta; // pack padre para sub-artículos que NO están en Firestore individualmente
    if(!ventaId&&!parentPackId)console.warn("[debug-label-sin-venta] nro:",nroSeguimiento,"\n---LABEL TEXT---\n",txt.substring(0,500));
    const alphaId=packId?(packToAlpha[packId]||""):""; // id 26-char de la página de armado
    const cpM=txt.match(/CP:\s*(\d{4,5})/);
    const tipoM=txt.match(/(COMERCIAL|RESIDENCIAL)/);
    const dirM=txt.match(/Direccion:\s*([^\n]+)/i);
    const barrioM=txt.match(/Barrio:\s*([^\n]+)/i);
    const refM=txt.match(/Referencia:\s*([\s\S]+?)(?=Destinatario:|$)/i);
    const destM=txt.match(/Destinatario:\s*([^\n]+)/i);
    etiquetas.push({
      nroSeguimiento,
      ventaId,
      ventaIdFromPack, // ventaNumber del armado para pedidos pack (packId→ventaNum), usado en dedup m8/m9
      parentPackId,
      alphaId,
      cp:cpM?cpM[1].trim():"",
      tipoEntrega:tipoM?tipoM[1]:"",
      direccion:dirM?dirM[1].trim():"",
      localidad:barrioM?barrioM[1].trim():"",
      referencia:refM?refM[1].replace(/\n/g," ").trim():"",
      destinatario:destM?destM[1].trim():"",
      fecha:parsarFechaFlex(txt),
    });
  }
  return etiquetas;
};

// ════════════════════════════════════════════════════════════════════
// IMPORTAR ETIQUETAS COLECTA (PDF) — formato distinto a FLEX:
// cada página trae "Pack ID:" (colecta) en vez de "Venta:" (flex/venta individual).
// ════════════════════════════════════════════════════════════════════
const parsarFechaColecta=(txt)=>{
  const m=txt.match(/Despachar:\s*\S+\s+(\d{1,2})\/([a-zA-Z]{3})/);
  if(!m)return"";
  const dia=String(m[1]).padStart(2,"0");
  const mes=MESES_ES[(m[2]||"").toUpperCase()]||"01";
  const now=new Date();
  const anio=(now.getMonth()>=10&&parseInt(mes)<=2)?now.getFullYear()+1:now.getFullYear();
  return`${anio}-${mes}-${dia}`;
};
const parsearEtiquetasColectaPDF=async(file)=>{
  const lib=await cargarPDFLib();
  const buf=await file.arrayBuffer();
  const pdf=await lib.getDocument({data:buf}).promise;
  const etiquetas=[];
  const noProcesadas=[]; // páginas que parecían etiqueta de colecta pero no se pudo extraer el nro de envío
  for(let i=1;i<=pdf.numPages;i++){
    const page=await pdf.getPage(i);
    const tc=await page.getTextContent();
    const txt=tc.items.map(x=>x.str).join("\n");
    if(/\bFLEX\b/.test(txt))continue; // etiqueta de Flex real (palabra FLEX a la izq. de la fecha), no es Colecta
    const idxDesp=txt.indexOf("Despachar:");
    const idxValida=txt.indexOf("Etiqueta válida para envíos");
    if(idxDesp<0&&idxValida<0)continue; // no es etiqueta individual (ej. página resumen "Identificación/Productos")
    // Nro de envío: el número impreso debajo del código de barras.
    // Formato A ("Despachar:"): dos grupos de 4-6 dígitos justo después del label (ej. "473609"+"22937").
    // Formato B ("Etiqueta válida para envíos"): número único de 8-15 dígitos en línea propia
    //   inmediatamente después de esa frase; en PDF.js puede llegar partido en dos items por cambio
    //   de fuente bold, por eso se intenta primero el número único y luego el par de chunks.
    let nroSeguimiento="";
    if(idxDesp>=0){
      const winDesp=txt.slice(idxDesp,idxDesp+200);
      // Formato nuevo: número completo (8-15 dígitos) en línea propia
      const mSingle=winDesp.match(/\n(\d{8,15})\n/);
      if(mSingle){nroSeguimiento=mSingle[1];}
      else{
        // Fallback formato viejo: dos chunks de 4-6 dígitos separados (partido por bold en PDF)
        const mBarra=winDesp.match(/(\d{4,6})\D+(\d{4,6})/);
        nroSeguimiento=mBarra?(mBarra[1]+mBarra[2]):"";
      }
    } else {
      // Formato B: buscar número del código de barras después de "Etiqueta válida para envíos"
      const winValida=txt.slice(idxValida,idxValida+150);
      const mSingle=winValida.match(/\n(\d{8,15})\n/);        // número único
      if(mSingle){nroSeguimiento=mSingle[1];}
      else{
        const mDouble=winValida.match(/\n(\d{4,6})\n(\d{4,6})/); // partido en dos por bold
        if(mDouble)nroSeguimiento=mDouble[1]+mDouble[2];
      }
    }
    if(!nroSeguimiento){
      const packIdM0=txt.match(/Pack ID:\s*(\d{3,6})\s*(\d{6,})/);
      noProcesadas.push({pagina:i,packId:packIdM0?(packIdM0[1]+packIdM0[2]):""});
      continue;
    }
    // Nro de Venta y/o Nro de Pack ID: secundarios, puede haber uno, el otro, o ambos.
    const ventaM=txt.match(/Venta:\s*(\d{3,6})\s*(\d{6,})/);
    const nroVenta=ventaM?(ventaM[1]+ventaM[2]):"";
    const packIdM=txt.match(/Pack ID:\s*(\d{3,6})\s*(\d{6,})/);
    const nroPackId=packIdM?(packIdM[1]+packIdM[2]):"";
    // Destinatario y Usuario: el usuario siempre va entre paréntesis, a veces en la misma línea
    // que el nombre ("Juan Perez (JUANP123)") y a veces en la línea siguiente
    // ("Juan Perez" / "(JUANP123)"). Se buscan como dos campos separados.
    const lineas=txt.split("\n").map(s=>s.trim()).filter(Boolean);
    let destinatario="",usuario="";
    for(let li=0;li<lineas.length;li++){
      const soloUsuario=lineas[li].match(/^\(([A-Za-z0-9_ ]{4,})\)$/);
      if(soloUsuario){usuario=soloUsuario[1].trim();destinatario=(lineas[li-1]||"").trim();break;}
      const mismaLinea=lineas[li].match(/^(.+?)\s*\(([A-Za-z0-9_ ]{4,})\)$/);
      if(mismaLinea){destinatario=mismaLinea[1].trim();usuario=mismaLinea[2].trim();break;}
    }
    // Domicilio/CP/Ciudad/Referencia: opcionales — algunas colectas no traen dirección.
    const dirM=txt.match(/Domicilio:\s*([^\n]+)/);
    const cpM=txt.match(/CP:\s*(\d{3,5})/);
    const ciudadM=txt.match(/Ciudad de destino:\s*([^\n]+)/);
    const refM=txt.match(/Referencia:\s*([\s\S]*)/);
    etiquetas.push({
      nroSeguimiento,
      nroVenta,
      nroPackId,
      destinatario,
      usuario,
      direccion:dirM?dirM[1].trim():"",
      cp:cpM?cpM[1].trim():"",
      localidad:ciudadM?ciudadM[1].trim():"",
      referencia:refM?refM[1].replace(/\n/g," ").replace(/\s+/g," ").trim().slice(0,200):"",
      fecha:parsarFechaColecta(txt),
    });
  }
  return {etiquetas,noProcesadas};
};
function cargarXLSX() { return Promise.resolve(XLSXLib); }

const CP_P = {"1601":"La Plata","1607":"San Isidro","1608":"Tigre","1609":"San Isidro","1610":"Tigre","1611":"Tigre","1612":"Malvinas Argentinas","1613":"Malvinas Argentinas","1614":"Malvinas Argentinas","1615":"Malvinas Argentinas","1616":"Malvinas Argentinas","1617":"Tigre","1618":"Tigre","1619":"Escobar","1620":"Escobar","1621":"Tigre","1622":"Escobar","1623":"Escobar","1624":"Tigre","1625":"Escobar","1626":"Escobar","1627":"Escobar","1628":"Escobar","1629":"Pilar","1630":"Pilar","1631":"Pilar","1632":"Pilar","1633":"Pilar","1634":"Pilar","1635":"Pilar","1636":"Vicente Lopez","1637":"Vicente Lopez","1638":"Vicente Lopez","1640":"San Isidro","1641":"San Isidro","1642":"San Isidro","1643":"San Isidro","1644":"San Fernando","1645":"San Fernando","1646":"San Fernando","1647":"Zarate","1648":"Tigre","1649":"San Fernando","1650":"San Martin","1651":"San Martin","1653":"San Martin","1655":"San Martin","1657":"San Martin","1659":"San Miguel","1660":"Jose C Paz","1661":"San Miguel","1662":"San Miguel","1663":"San Miguel","1664":"Pilar","1665":"Jose C Paz","1666":"Jose C Paz","1667":"Pilar","1669":"Pilar","1670":"Tigre","1671":"Tigre","1672":"San Martin","1674":"Tres de Febrero","1675":"Tres de Febrero","1676":"Tres de Febrero","1678":"Tres de Febrero","1682":"Tres de Febrero","1683":"Tres de Febrero","1684":"Moron","1685":"Moron","1686":"Hurlingham","1687":"Tres de Febrero","1688":"Hurlingham","1689":"La Matanza Norte","1692":"Tres de Febrero","1702":"Tres de Febrero","1703":"Tres de Febrero","1704":"La Matanza Norte","1706":"Moron","1707":"Moron","1708":"Moron","1712":"Moron","1713":"Ituzaingo","1714":"Ituzaingo","1715":"Ituzaingo","1716":"Merlo","1718":"Merlo","1721":"Merlo","1722":"Merlo","1723":"Merlo","1724":"Merlo","1727":"Marcos Paz","1736":"Moreno","1738":"Moreno","1740":"Moreno","1742":"Moreno","1743":"Moreno","1744":"Moreno","1745":"Moreno","1746":"Moreno","1748":"Gral. Rodriguez","1749":"Gral. Rodriguez","1751":"La Matanza Norte","1752":"La Matanza Norte","1753":"La Matanza Norte","1754":"La Matanza Norte","1755":"La Matanza Norte","1757":"La Matanza Sur","1758":"La Matanza Sur","1759":"La Matanza Sur","1761":"La Matanza Norte","1763":"La Matanza Sur","1764":"La Matanza Sur","1765":"La Matanza Sur","1766":"La Matanza Norte","1768":"La Matanza Norte","1770":"La Matanza Norte","1771":"La Matanza Norte","1772":"La Matanza Norte","1774":"La Matanza Norte","1778":"La Matanza Norte","1785":"La Matanza Norte","1786":"La Matanza Sur","1801":"Ezeiza","1802":"Ezeiza","1803":"Ezeiza","1804":"Ezeiza","1805":"Esteban Echeverria","1806":"Ezeiza","1807":"Ezeiza","1808":"Canuelas","1812":"Canuelas","1813":"Ezeiza","1814":"Canuelas","1815":"Canuelas","1816":"Canuelas","1821":"Lomas de Zamora","1822":"Lanus","1823":"Lanus","1824":"Lanus","1825":"Lanus","1826":"Lanus","1827":"Lomas de Zamora","1828":"Lomas de Zamora","1829":"Lomas de Zamora","1831":"Lomas de Zamora","1832":"Lomas de Zamora","1833":"Lomas de Zamora","1834":"Lomas de Zamora","1835":"Lomas de Zamora","1836":"Lomas de Zamora","1837":"Berazategui","1838":"Esteban Echeverria","1839":"Esteban Echeverria","1840":"Quilmes","1841":"Esteban Echeverria","1842":"Esteban Echeverria","1843":"Almirante Brown","1844":"Almirante Brown","1845":"Almirante Brown","1846":"Almirante Brown","1847":"Almirante Brown","1848":"Almirante Brown","1849":"Almirante Brown","1851":"Almirante Brown","1852":"Almirante Brown","1853":"Florencio Varela","1854":"Almirante Brown","1855":"Almirante Brown","1856":"Almirante Brown","1858":"Presidente Peron","1859":"Florencio Varela","1860":"Berazategui","1861":"Berazategui","1862":"Presidente Peron","1863":"Florencio Varela","1864":"San Vicente","1865":"San Vicente","1867":"Florencio Varela","1868":"Avellaneda","1869":"Avellaneda","1870":"Avellaneda","1871":"Avellaneda","1872":"Avellaneda","1873":"Avellaneda","1874":"Avellaneda","1875":"Avellaneda","1876":"Quilmes","1877":"Quilmes","1878":"Quilmes","1879":"Quilmes","1880":"Berazategui","1881":"Quilmes","1882":"Quilmes","1883":"Quilmes","1884":"Berazategui","1885":"Berazategui","1886":"Berazategui","1887":"Florencio Varela","1888":"Florencio Varela","1889":"Florencio Varela","1890":"Berazategui","1891":"Florencio Varela","1893":"Berazategui","1894":"La Plata","1895":"La Plata","1896":"La Plata","1897":"La Plata","1900":"La Plata","1901":"La Plata","1902":"La Plata","1903":"La Plata","1904":"La Plata","1905":"La Plata","1906":"La Plata","1907":"La Plata","1908":"La Plata","1909":"La Plata","1910":"La Plata","1912":"La Plata","1914":"La Plata","1923":"Berisso","1924":"Berisso","1925":"Ensenada","1926":"Ensenada","1927":"Ensenada","1929":"Berisso","1931":"Ensenada","1984":"San Vicente","2800":"Zarate","2801":"Zarate","2802":"Zarate","2804":"Campana","2805":"Campana","2806":"Zarate","2808":"Zarate","2812":"Campana","2814":"Ex.de la Cruz","2816":"Campana","6700":"Lujan","6701":"Lujan","6702":"Lujan","6703":"Ex.de la Cruz","6706":"Lujan","6708":"Lujan","6712":"Lujan"};

// Provincia por CP (config/cp_provincias): se nutre sola con lo que se carga en envíos manuales y en el panel de edición.
// (El partido por CP vive en config/cp_extra y se administra también desde la pestaña Localidades.)
let CP_PROV = {};
// Base nacional (GeoNames, src/cpAR.json): CP -> [provincia, localidad]. Se carga sola al iniciar la app.
let CP_AR = {}, CP_AR_KEYS = [];
function provinciaAprox(s){
  // CP que no está exacto en la base: se toma la provincia del CP numéricamente más cercano (mismo prefijo de 2 dígitos)
  const n=parseInt(s);if(!CP_AR_KEYS.length||!n)return"";
  let best="",bd=1e9;
  for(const k of CP_AR_KEYS){const d=Math.abs(k-n);if(d<bd){bd=d;best=k;}else if(k>n)break;}
  return bd<=150&&String(best).slice(0,2)===s.slice(0,2)?CP_AR[String(best)][0]:"";
}
function cpAPartido(cp) {
  const s = String(cp||"").replace(/\D/g,"");
  const n = parseInt(s);
  if (n >= 1000 && n <= 1499) return "CABA";
  if (CP_P[s]) return CP_P[s];
  try {
    const extra = JSON.parse(localStorage.getItem("envhub_cp_extra") || "{}");
    if (extra[s]) return extra[s];
  } catch(e) {}
  return CP_AR[s]?CP_AR[s][1]:"";
}

const PROVINCIAS_AR=["Capital Federal","Buenos Aires","Catamarca","Chaco","Chubut","Córdoba","Corrientes","Entre Ríos","Formosa","Jujuy","La Pampa","La Rioja","Mendoza","Misiones","Neuquén","Río Negro","Salta","San Juan","San Luis","Santa Cruz","Santa Fe","Santiago del Estero","Tierra del Fuego","Tucumán"];
// Provincia que se deduce sola del CP: CABA (1000-1499) y los CPs de la tabla de GBA/Buenos Aires. El resto se completa con el historial o a mano.
function provinciaDeCp(cp){const s=String(cp||"").replace(/\D/g,"");const n=parseInt(s);if(s.length>=4&&n>=1000&&n<=1499)return"Capital Federal";if(CP_P[s])return"Buenos Aires";return CP_PROV[s]||(CP_AR[s]?CP_AR[s][0]:"")||(s.length>=4?provinciaAprox(s):"");}
// Guarda en la base el partido y la provincia de un CP nuevo (no toca los de CABA/GBA de la tabla original)
function aprenderCp(cp,partido,provincia){
  const s=String(cp||"").replace(/\D/g,"");
  const n=parseInt(s);
  if(s.length<4||(n>=1000&&n<=1499)||(typeof CP_P_INIT!=="undefined"&&CP_P_INIT[s]))return;
  const p=String(partido||"").trim(),pv=String(provincia||"").trim();
  if(p&&CP_P[s]!==p){
    CP_P[s]=p;
    setDoc(doc(db,"config","cp_extra"),{[s]:p},{merge:true}).catch(err=>console.warn("No se pudo guardar el partido del CP",err));
  }
  if(pv&&CP_PROV[s]!==pv){
    CP_PROV={...CP_PROV,[s]:pv};
    setDoc(doc(db,"config","cp_provincias"),{[s]:pv},{merge:true}).catch(err=>console.warn("No se pudo guardar la provincia del CP",err));
  }
}

// ZONA: agrupación única para toda la app (igual a Tienda Nube). Se usa en filtros, agrupados, lotes y Excel. NO define costos:
// el costo lo calcula cada logística con sus GRUPOS DE TARIFA (config/zonas), que son independientes de esta tabla.
// La tabla es editable desde Tarifas / Log. > Zonas (TN) y se guarda en config/zonasApp; si no existe se usa esta.
const ZONAS_ML_LIST = ["CABA","PL","LOMAS","QUILMES","SUR","NORTE","OESTE","GBA2"];
const ZONAS_APP_INIT = {
  "CABA":["CABA"],
  "PL":["Avellaneda","Lanus"],
  "LOMAS":["Lomas de Zamora"],
  "QUILMES":["Quilmes"],
  "SUR":["Almirante Brown","Berazategui","Esteban Echeverria","Florencio Varela"],
  "NORTE":["San Isidro","Vicente Lopez","San Fernando","Tigre","San Martin","San Miguel","Malvinas Argentinas","Jose C Paz"],
  "OESTE":["Tres de Febrero","Hurlingham","Ituzaingo","Moron","Merlo","Moreno","La Matanza Norte","La Matanza Sur"],
  "GBA2":["La Plata","Zarate","Ensenada","Berisso","Escobar","Marcos Paz","Pilar","Presidente Peron","Canuelas","Lujan","Gral. Rodriguez","Ex.de la Cruz","San Vicente","Campana","Ezeiza"],
};
const ZONA_ML_COLOR = {CABA:"#84cc16",PL:"#10b981",LOMAS:"#ec4899",QUILMES:"#06b6d4",SUR:"#ef4444",NORTE:"#f59e0b",OESTE:"#38bdf8",GBA2:"#8b5cf6"};
const ZONA_ML_BG    = {CABA:"#0d1c04",PL:"#021a0e",LOMAS:"#1c0514",QUILMES:"#021a1c",SUR:"#1c0404",NORTE:"#1c1400",OESTE:"#04141c",GBA2:"#130d2a"};
function mapaDeZonas(zonas){const m={};Object.entries(zonas||{}).forEach(([z,ps])=>{if(!ZONAS_ML_LIST.includes(z))return;(ps||[]).forEach(p=>{if(p&&!m[p])m[p]=z;});});return m;}
let ZONA_ML = mapaDeZonas(ZONAS_APP_INIT);
// Aplica la configuración guardada (config/zonasApp) sobre la tabla original: nunca queda un partido conocido sin zona
function aplicarZonasApp(zonas){const base=mapaDeZonas(ZONAS_APP_INIT);ZONA_ML={...base,...mapaDeZonas(zonas)};}
function getZonaML(p) { return ZONA_ML[p] || ""; }
// Zona de un envío: partido primero y, si no se reconoce, el partido derivado del CP. Cualquier otro partido va a GBA2 ("el resto").
function getZonaMLExt(partido, cp) { const cpP=cp?cpAPartido(cp):""; return getZonaML(partido) || getZonaML(cpP) || ((partido||cpP)?"GBA2":""); }
// Fondo de "avance": la parte hecha se pinta con el color; al llegar al 100% se pone verde.
const progBg=(pct,color,base)=>{
  const c=pct>=100?"#22c55e":color;
  if(!/^#[0-9a-fA-F]{6}$/.test(c||""))return base;
  if(pct<=0)return base;
  if(pct>=100)return `linear-gradient(90deg,${c}47,${c}47)`;
  // zona hecha + línea sólida de 3px que marca dónde termina el avance
  return `linear-gradient(90deg,${c}47 0,${c}47 calc(${pct}% - 3px),${c} calc(${pct}% - 3px),${c} ${pct}%,${base} ${pct}%)`;
};
// Hora de asignación del envío (lote). Los viejos sin dato usan la hora de creación.
const loteTs=e=>e.loteImportacion||e.asignadoTs||e.creadoTs||"";
// Despachado "vigente": un reprogramado cuyo despacho es anterior a la fecha nueva vuelve a estar pendiente
const despVigente=e=>{
  if(!e.despachado)return false;
  if(!e.reprogramado||!e.despachoTs||!e.fecha)return true;
  const dia=new Date(e.despachoTs).toLocaleDateString("sv-SE");
  return dia>=e.fecha;
};
const fmtDespAnterior=e=>e.despachoTs?new Date(e.despachoTs).toLocaleString("es-AR",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false}):"";
const horaLote=e=>{const t=loteTs(e);return t?new Date(t).toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit",hour12:false}):"";};
// Columna "Tipo": COM/RES si viene de Flex con tipo de entrega; si no, el origen (Tienda / Manual / PostVenta)
const tipoInfo=e=>{
  if(e.tipoEntrega){const c=e.tipoEntrega==="COMERCIAL";return{l:c?"COM":"RES",fg:c?"#38bdf8":"#86efac",bg:c?"#0c1a40":"#0a1a0a",fgL:c?"#1d4ed8":"#15803d",bgL:c?"#dbeafe":"#dcfce7"};}
  if(e.pvCasoId)return{l:"PostVenta",fg:"#e879f9",bg:"#2a0a2e",fgL:"#a21caf",bgL:"#fae8ff"};
  if(e.origen==="Tienda Nube")return{l:"Tienda",fg:"#38bdf8",bg:"#0c1a40",fgL:"#0369a1",bgL:"#e0f2fe"};
  if(e.origen==="ML")return{l:"Flex",fg:"#84cc16",bg:"#0d1c04",fgL:"#3f6212",bgL:"#ecfccb"};
  return{l:"Manual",fg:"#f59e0b",bg:"#2a1c00",fgL:"#b45309",bgL:"#fef3c7"};
};

function fechaLocal()  { const d=new Date();return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().split("T")[0]; }
function fechaHoy()    { return fechaLocal(); }
function mkAudit(sesion){return sesion?{id:sesion.id,nombre:sesion.nombre||sesion.usuario||sesion.email||sesion.id,fecha:new Date().toISOString()}:null;}
function fechaAyer()   { const d=new Date();d.setDate(d.getDate()-1);return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().split("T")[0]; }
function fechaManana() { const d=new Date();d.setDate(d.getDate()+1);return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().split("T")[0]; }
function fechaInicioSemana() { const d=new Date();d.setDate(d.getDate()-((d.getDay()||7)-1));return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().split("T")[0]; }
function fechaFinSemana()   { const d=new Date();d.setDate(d.getDate()-((d.getDay()||7)-1)+5);return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().split("T")[0]; }
function fmtCorta(ds) { if(!ds)return"";const[,m,d]=ds.split("-");return d+"/"+m; }
const norm=s=>s?String(s).normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase():"";

// Genera el HTML completo del PDF de despacho a partir de datos serializados
function generarHTMLDespacho({logistica,fecha,envios:lista,pdfOrient="landscape",pdfFontSize:fs=14,pdfVersion="completa"}){
  const ahora=new Date();
  const ts=ahora.toLocaleDateString("es-AR",{weekday:"long",day:"numeric",month:"long",year:"numeric"})+" "+ahora.toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit",hour12:false});
  const totalImp=lista.reduce((s,e)=>s+(getTarifaLog(e)),0);
  const cobTotal=lista.filter(e=>e.cobranza>0).reduce((s,e)=>s+(e.cobranza||0),0);
  const hayCobro=lista.some(e=>e.cobranza>0);
  const esSimple=pdfVersion==="simple";
  const thPDF="background:#e8e8e8;padding:3px 4px;text-align:left;font-size:"+(fs-2)+"px;font-weight:700;text-transform:uppercase;color:#555;border-bottom:1.5px solid #333;";
  const rows=lista.map((e,i)=>{
    const esFlex=e.origen==="ML";
    const dir=[e.direccion,e.localidad,e.partido,e.cp].filter(Boolean).join(" · ");
    const dirCorta=(e.direccion||"").split("/")[0].split("-")[0].split(",")[0].trim();
    const nroRef=esFlex?(e.nroSeguimiento||e.id||""):("#"+(e.nroOrdenTN||""));
    const zml=getZonaMLExt(e.partido,e.cp)||"";
    const refExtra=(e.referencia&&!e.direccion.toLowerCase().includes((e.referencia||"").toLowerCase().slice(0,20)))?" — "+e.referencia:"";
    const cobrar=e.cobranza?"$"+Number(e.cobranza).toLocaleString("es-AR"):"—";
    const loteCell=e.loteImportacion?new Date(e.loteImportacion).toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit",hour12:false}):"—";
    const tipoColor=e.tipoEntrega==="COMERCIAL"?"#1d4ed8":"#15803d";
    const tipoBg=e.tipoEntrega==="COMERCIAL"?"#dbeafe":"#dcfce7";
    const tipoCell=e.tipoEntrega?`<span style="background:${tipoBg};color:${tipoColor};border-radius:3px;padding:0 4px;font-size:${fs-2}px;font-weight:700;">${e.tipoEntrega==="COMERCIAL"?"COM":"RES"}</span>`:"—";
    if(esSimple)return`<tr style="background:${i%2===0?"#fff":"#f9f9f9"};border-bottom:0.5px solid #e5e7eb;page-break-inside:avoid;break-inside:avoid;">
      <td style="padding:3px 4px;text-align:center;color:#888;width:20px;">${i+1}</td>
      <td style="padding:3px 4px;width:50px;color:#16a34a;font-weight:700;font-size:${fs-1}px;">${loteCell}</td>
      <td style="padding:3px 4px;font-family:monospace;font-size:${fs-1}px;color:#444;width:100px;">${nroRef}</td>
      <td style="padding:3px 4px;text-align:center;width:35px;">${tipoCell}</td>
      <td style="padding:3px 4px;text-align:center;width:25px;font-weight:${(e.bultos||1)>1?700:400};">${e.bultos||1}</td>
      <td style="padding:3px 4px;text-align:center;width:18px;"><div style="width:11px;height:11px;border:1px solid #aaa;border-radius:1px;display:inline-block;"></div></td>
      <td style="padding:3px 4px;font-weight:700;"><strong>${dirCorta}</strong></td>
      <td style="padding:3px 4px;color:#555;">${(e.localidad&&!/referencia/i.test(e.localidad))?e.localidad:""}</td>
      <td style="padding:3px 4px;color:#555;">${e.partido||""}</td>
      <td style="padding:3px 4px;white-space:nowrap;font-size:${fs-1}px;">${zml}</td>
      <td style="padding:3px 4px;width:30px;text-align:center;">${e.turno||"—"}</td>
      <td style="padding:3px 4px;width:40px;text-align:center;">${e.fecha?fmtCorta(e.fecha):"—"}</td>
      ${hayCobro?`<td style="padding:3px 4px;width:70px;text-align:right;font-weight:${e.cobranza?"600":"400"};color:${e.cobranza?"#b45309":"#aaa"};">${cobrar}</td>`:""}
    </tr>`;
    const td=(w,extra,val)=>`<td style="border-bottom:0.5px solid #ddd;padding:3px 4px;${w?"width:"+w+"px;":""}${extra||""}">${val}</td>`;
    const dirHTML=(e.direccion?`<strong>${e.direccion}</strong>`:"")+[e.localidad,e.partido,e.cp].filter(Boolean).map(v=>" · "+v).join("")+refExtra;
    return`<tr style="background:${i%2===0?"#fff":"#f9f9f9"};page-break-inside:avoid;break-inside:avoid;">
      ${td(20,"text-align:center;color:#888;",i+1)}
      ${td(55,"text-align:center;font-size:"+(fs-2)+"px;font-weight:700;color:#16a34a;",loteCell)}
      ${td(110,"font-family:monospace;font-size:"+(fs-1)+"px;color:#444;",nroRef)}
      ${e.tipoEntrega?`<td style="border-bottom:0.5px solid #ddd;padding:3px 4px;width:38px;text-align:center;font-size:${fs-2}px;font-weight:700;color:${tipoColor};background:${tipoBg};">${e.tipoEntrega==="COMERCIAL"?"COM":"RES"}</td>`:`<td style="border-bottom:0.5px solid #ddd;padding:3px 4px;width:38px;text-align:center;color:#aaa;">—</td>`}
      ${td(28,"text-align:center;font-weight:"+(((e.bultos||1)>1)?700:400)+";",e.bultos||1)}
      <td style="border-bottom:0.5px solid #ddd;padding:3px 4px;width:18px;text-align:center;"><div style="width:11px;height:11px;border:1px solid #aaa;border-radius:1px;display:inline-block;"></div></td>
      ${td("","",dirHTML)}
      ${td("","white-space:nowrap;font-size:"+(fs-1)+"px;",zml)}
      ${td(32,"text-align:center;",e.turno||"—")}
      ${td(42,"text-align:center;",e.fecha?fmtCorta(e.fecha):"—")}
      ${hayCobro?td(72,"text-align:right;font-weight:"+(e.cobranza?600:400)+";color:"+(e.cobranza?"#b45309":"#aaa")+";",cobrar):""}
    </tr>`;
  }).join("");
  const headerRow=esSimple
    ?`<tr><th style="${thPDF}width:20px;">#</th><th style="${thPDF}width:50px;">Lote</th><th style="${thPDF}width:100px;">Nro envio</th><th style="${thPDF}width:35px;text-align:center;">Tipo</th><th style="${thPDF}width:25px;text-align:center;">Blts</th><th style="${thPDF}width:18px;text-align:center;">Chk</th><th style="${thPDF}">Direccion</th><th style="${thPDF}">Ciudad</th><th style="${thPDF}">Partido</th><th style="${thPDF}white-space:nowrap;">Zona</th><th style="${thPDF}width:30px;text-align:center;">Turno</th><th style="${thPDF}width:40px;text-align:center;">Fecha</th>${hayCobro?`<th style="${thPDF}width:70px;text-align:right;">Cobrar</th>`:""}</tr>`
    :`<tr><th style="${thPDF}width:20px;">#</th><th style="${thPDF}width:55px;text-align:center;">Lote</th><th style="${thPDF}width:100px;">Nro envio / orden</th><th style="${thPDF}width:38px;text-align:center;">Tipo</th><th style="${thPDF}width:28px;text-align:center;">Blts</th><th style="${thPDF}width:18px;text-align:center;">Chk</th><th style="${thPDF}">Direccion · Localidad · Partido · CP · Referencia</th><th style="${thPDF}white-space:nowrap;">Zona</th><th style="${thPDF}width:32px;text-align:center;">Turno</th><th style="${thPDF}width:42px;text-align:center;">Fecha</th>${hayCobro?`<th style="${thPDF}width:72px;text-align:right;">Cobrar</th>`:""}</tr>`;
  return`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Envios ${fecha||"hoy"}</title><style>
    @page{size:A4 ${pdfOrient};margin:8mm 10mm;}
    body{font-family:Arial,sans-serif;font-size:${fs}px;margin:0;color:#111;}
    table{width:100%;border-collapse:collapse;}
    th{${thPDF}}
    td{font-size:${fs}px;}
    thead{display:table-header-group;}
    .page-header{margin-bottom:4px;}
    @media print{button{display:none!important;}.page-header{page-break-inside:avoid;}}
  </style></head><body>
  <div class="page-header" style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:4px;">
    <span style="font-weight:700;font-size:${fs+2}px;">${logistica} · ${ts}</span>
    <span style="font-size:${fs-1}px;color:#888;">${lista.length} envios · Total: $${Math.round(totalImp).toLocaleString("es-AR")}${cobTotal?" · A cobrar: $"+cobTotal.toLocaleString("es-AR"):""}</span>
  </div>
  <table><thead>${headerRow}</thead><tbody>${rows}</tbody></table>
  <div style="border-top:1.5px solid #333;margin-top:4px;padding-top:3px;font-size:${fs-2}px;color:#555;">${lista.length} envios</div>
  <script>window.onload=function(){window.print();};<\/script>
  </body></html>`;
}
// Valor de referencia que paga ML por envío (por partido) — fallback hardcodeado
const ML_FINAL={"CABA":6490,"Lomas de Zamora":6490,"Avellaneda":4490,"Lanus":4490,"Quilmes":4490,"Almirante Brown":8490,"Berazategui":8490,"Berisso":8490,"Campana":8490,"Canuelas":8490,"Ensenada":8490,"Escobar":8490,"Esteban Echeverria":8490,"Ezeiza":8490,"Florencio Varela":8490,"Gral. Rodriguez":8490,"Hurlingham":8490,"Ituzaingo":8490,"Jose C Paz":8490,"La Matanza Norte":8490,"La Matanza Sur":8490,"La Plata":8490,"Lujan":8490,"Malvinas Argentinas":8490,"Marcos Paz":8490,"Merlo":8490,"Moreno":8490,"Moron":8490,"Pilar":8490,"Presidente Peron":8490,"San Fernando":8490,"San Isidro":8490,"San Martin":8490,"San Miguel":8490,"San Vicente":8490,"Tigre":8490,"Tres de Febrero":8490,"Vicente Lopez":8490,"Zarate":8490};
const ML_TARIFAS_INIT={vigenciaDesde:"2026-03-12",grupos:[
  {id:"ml_pl",nombre:"PL",precio:4490,color:"#10b981",partidos:["Avellaneda","Lanus","Quilmes"]},
  {id:"ml_caba",nombre:"CABA / Lomas",precio:6490,color:"#6366f1",partidos:["CABA","Lomas de Zamora"]},
  {id:"ml_gba",nombre:"GBA",precio:8490,color:"#f59e0b",partidos:Object.keys(ML_FINAL).filter(p=>ML_FINAL[p]===8490).sort()},
],historial:[]};
// getMLRate: usa Firestore si ya cargó, fallback a ML_FINAL hardcodeado
function getMLRate(partido,mlTarifas){
  if(!partido)return 0;
  if(mlTarifas?.grupos){
    const g=mlTarifas.grupos.find(g=>(g.partidos||[]).includes(partido));
    if(g)return g.precio||0;
  }
  // fallback formato viejo (tarifas planas)
  if(mlTarifas?.tarifas&&partido in mlTarifas.tarifas)return mlTarifas.tarifas[partido]||0;
  return ML_FINAL[partido]||0;
}
const MESES={enero:1,febrero:2,marzo:3,abril:4,mayo:5,junio:6,julio:7,agosto:8,septiembre:9,octubre:10,noviembre:11,diciembre:12};
function parseFechaES(str){const m=String(str||"").toLowerCase().match(/(\d+)\s+de\s+(\w+)\s+de\s+(\d{4})/);if(!m)return"";const mes=MESES[m[2]];if(!mes)return"";return m[3]+"-"+String(mes).padStart(2,"0")+"-"+String(m[1]).padStart(2,"0");}

// Columnas esperadas en el template propio
const TEMPLATE_COLS=["nro_seguimiento","direccion","ciudad","cp","fecha"];

function descargarTemplate(){
  const ws=XLSXLib.utils.aoa_to_sheet([
    ["nro_seguimiento","direccion","ciudad","cp","fecha"],
    ["42186559870","Corrientes 1820","CABA","1037","06/04/2026"],
    ["42186891240","Boyaca 340","Floresta","1407","06/04/2026"],
  ]);
  ws["!cols"]=[{wch:18},{wch:35},{wch:20},{wch:8},{wch:12}];
  const wb=XLSXLib.utils.book_new();
  XLSXLib.utils.book_append_sheet(wb,ws,"Envios");
  XLSXLib.writeFile(wb,"template_envios_flex.xlsx");
}

function parsearExcel(file) {
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Error al leer el archivo"));
    reader.onload = async (ev) => {
      try {
        const XLSX = await cargarXLSX();
        const wb = XLSX.read(new Uint8Array(ev.target.result),{type:"array",raw:false});
        const sheet = wb.Sheets[wb.SheetNames[0]];
        const filas = XLSX.utils.sheet_to_json(sheet,{header:1,raw:false,defval:""});

        // Detectar si es template propio o formato ML
        let esTemplate=false;
        let hFila=-1;
        for(let i=0;i<Math.min(filas.length,5);i++){
          if(filas[i].some(c=>typeof c==="string"&&c.toLowerCase().includes("nro_seguimiento"))){hFila=i;esTemplate=true;break;}
        }
        if(!esTemplate){
          for(let i=0;i<Math.min(filas.length,15);i++){
            if(filas[i].some(c=>typeof c==="string"&&c.includes("# de venta"))){hFila=i;break;}
          }
        }
        if(hFila<0) throw new Error("Formato no reconocido. Usa el reporte de ML o la plantilla de EnviosHub.");

        const h=filas[hFila];
        const col=t=>h.findIndex(c=>typeof c==="string"&&c.toLowerCase().includes(t.toLowerCase()));
        const envios=[];

        if(esTemplate){
          // Formato template propio
          const iSeg=col("nro_seguimiento"),iDir=col("direccion"),iCiudad=col("ciudad"),iCP=col("cp"),iFecha=col("fecha");
          if(iDir<0||iSeg<0) throw new Error("El template no tiene las columnas correctas.");
          for(let i=hFila+1;i<filas.length;i++){
            const r=filas[i];
            const nroSeguimientoRaw=String(r[iSeg]||"").trim();
            const nroSeguimiento=/^\d{11}$/.test(nroSeguimientoRaw)?nroSeguimientoRaw:"";
            if(!nroSeguimiento) continue;
            const dir=String(r[iDir]||"").trim(); if(!dir) continue;
            const cp=String(r[iCP]||"").replace(/\D/g,"");
            const ciudad=String(r[iCiudad]||"").trim();
            const partido=cpAPartido(cp)||ciudad;
            const fechaVenta=parseFechaES(r[iFecha])||fechaHoy();
            const orden=nroSeguimiento;
            envios.push({id:orden,direccion:dir,ciudad,cp,fechaVenta,
              fecha:"",turno:"",trans:"",partido,tarifaLog:0,estado:"sin_asignar",
              nroSeguimiento,linkML:"https://www.mercadolibre.com.ar/ventas/"+orden+"/detalle",
              cobranza:null,cambio:null,retiro:null,observaciones:"",bultos:1,origen:"ML"});
          }
        } else {
          // Formato ML original
          const iOrden=col("# de venta"),iFecha=col("fecha"),iDir=col("domicilio");
          // ML puede exportar la ciudad como "Ciudad" o "Localidad" según la versión del reporte
          const iCiudadRaw=col("ciudad");const iLocalidad=col("localidad");
          const iCiudad=iCiudadRaw>=0?iCiudadRaw:iLocalidad;
          const iCP=col("postal");
          // ML renombró la columna: buscar "Identificador de envío" primero, fallback a "seguimiento"
          const iSeg=col("identificador de env")>=0?col("identificador de env"):col("seguimiento");
          if(iDir<0) throw new Error("No se encontro la columna Domicilio.");
          for(let i=hFila+1;i<filas.length;i++){
            const r=filas[i];
            const orden=String(r[iOrden]||"").trim();
            if(!orden||orden.length<5||!/^\d/.test(orden)) continue;
            const dir=String(r[iDir]||"").trim(); if(!dir) continue;
            const cp=String(r[iCP]||"").replace(/\D/g,"");
            const fechaVenta=parseFechaES(r[iFecha]); if(!fechaVenta) continue;
            const ciudadVal=String(r[iCiudad]||"").trim();
            const partido=cpAPartido(cp)||ciudadVal;
            const nroSeguimientoRaw=String(r[iSeg]||"").trim();
            const nroSeguimiento=/^\d{11}$/.test(nroSeguimientoRaw)?nroSeguimientoRaw:"";
            envios.push({id:orden,direccion:dir,ciudad:ciudadVal,localidad:ciudadVal,cp,fechaVenta,
              fecha:"",turno:"",trans:"",partido,tarifaLog:0,estado:"sin_asignar",
              nroSeguimiento,linkML:"https://www.mercadolibre.com.ar/ventas/"+orden+"/detalle",
              cobranza:null,cambio:null,retiro:null,observaciones:"",bultos:1,origen:"ML"});
          }
        }
        if(envios.length===0) throw new Error("No se encontraron envios validos.");
        // Marcar todos los envios del lote con el mismo timestamp de importacion
        const lote=new Date().toISOString();
        envios.forEach(e=>{e.loteImportacion=lote;});
        resolve(envios);
      } catch(err) { reject(err); }
    };
    reader.readAsArrayBuffer(file);
  });
}

const LOGISTICAS_INIT = {
  CARLOS:  {nombre:"CARLOS", color:"#f59e0b",bg:"#1c1400",activa:true,preciosBultos:[{b:1,p:0},{b:2,p:0},{b:3,p:0}]},
  GUS:     {nombre:"GUS",    color:"#3b82f6",bg:"#0c1a2e",activa:true,preciosBultos:[{b:1,p:0},{b:2,p:0},{b:3,p:0}]},
  SYM:     {nombre:"SYM",    color:"#ec4899",bg:"#1c0514",activa:true,preciosBultos:[{b:1,p:0},{b:2,p:0},{b:3,p:0}]},
  HNOS:    {nombre:"HNOS",   color:"#8b5cf6",bg:"#130d2a",activa:true,preciosBultos:[{b:1,p:0},{b:2,p:0},{b:3,p:0}]},
  UMPAPEL: {nombre:"UMPAPEL",color:"#14b8a6",bg:"#042f2e",activa:true,preciosBultos:[{b:1,p:0},{b:2,p:0},{b:3,p:0}]},
  LOG_1:   {nombre:"LOG 1",  color:"#f97316",bg:"rgba(249,115,22,0.15)",activa:true,preciosBultos:[{b:1,p:0},{b:2,p:0},{b:3,p:0}]},
};

const TURNOS=["AM","PM"];
const ARM_COLORS=["#60a5fa","#34d399","#f472b6","#fb923c","#a78bfa","#fbbf24","#38bdf8","#f87171"];
const TURNO_C={AM:{c:"#60a5fa",bg:"#0c1a2e"},MD:{c:"#a78bfa",bg:"#130d2a"},PM:{c:"#93c5fd",bg:"#0c1a2e"},Turbo:{c:"#f472b6",bg:"#1c0514"}};
const ESTADO_C={sin_asignar:{t:"#f59e0b",bg:"#1c1400",label:"Sin asignar"},asignado:{t:"#34d399",bg:"#041f14",label:"Asignado"},cancelado:{t:"#f87171",bg:"#1c0a0a",label:"Cancelado"},no_cancelado:{t:"#e5e7eb",bg:"#1a1f2e",label:"Activos (sin cancelados)"}};
const PAGO_C={pagado:{t:"#34d399",bg:"#041f14",label:"Pagado"},pendiente:{t:"#fb923c",bg:"#1c0a00",label:"Pago pendiente"},cuenta_corriente:{t:"#a78bfa",bg:"#130d2a",label:"Cta. Corriente"}};
function getPagoEstado(e){return e.pagoEstado||"pagado";}
function puedeAsignar(e){const p=getPagoEstado(e);return p==="pagado"||p==="cuenta_corriente";}

const ZONAS_INIT={
  HNOS:{zonas:[{id:"CABA",nombre:"CABA",color:"#84cc16",precio:5808,partidos:["CABA"]},{id:"ZONA1",nombre:"ZONA 1",color:"#f97316",precio:5808,partidos:["San Isidro","Vicente Lopez","San Martin","Tres de Febrero","Moron","Hurlingham","La Matanza Norte","Lanus","Avellaneda"]},{id:"ZONA2",nombre:"ZONA 2",color:"#3b82f6",precio:7986,partidos:["Tigre","Malvinas Argentinas","Jose C Paz","San Miguel","Ituzaingo","Merlo","Ezeiza","Esteban Echeverria","Almirante Brown","Lomas de Zamora","Quilmes","Florencio Varela","Berazategui","San Fernando","La Matanza Sur"]},{id:"ZONA3",nombre:"ZONA 3",color:"#6b7280",precio:10164,partidos:["La Plata","Zarate","Ensenada","Berisso","Escobar","Marcos Paz","Pilar","Presidente Peron","Canuelas","Lujan","Gral. Rodriguez","Ex.de la Cruz","San Vicente","Campana","Moreno"]}]},
  CARLOS:{zonas:[{id:"CABA",nombre:"CABA",color:"#6366f1",precio:7371,partidos:["CABA"]},{id:"PL",nombre:"PL",color:"#10b981",precio:4611,partidos:["Avellaneda","Lanus","Quilmes"]},{id:"LOMAS",nombre:"LOMAS",color:"#ec4899",precio:7371,partidos:["Lomas de Zamora"]},{id:"NOE",nombre:"NOE",color:"#f59e0b",precio:10246,partidos:["Hurlingham","Ituzaingo","Jose C Paz","La Matanza Norte","La Matanza Sur","Malvinas Argentinas","Merlo","Moreno","Moron","San Fernando","San Isidro","San Martin","San Miguel","Tigre","Tres de Febrero","Vicente Lopez"]},{id:"SUR",nombre:"SUR",color:"#ef4444",precio:10246,partidos:["Almirante Brown","Berazategui","Esteban Echeverria","Florencio Varela"]},{id:"GBA2",nombre:"GBA2",color:"#8b5cf6",precio:0,partidos:["La Plata","Zarate","Ensenada","Berisso","Escobar","Marcos Paz","Pilar","Presidente Peron","Canuelas","Lujan","Gral. Rodriguez","Ex.de la Cruz","San Vicente","Campana","Ezeiza"]}]},
  GUS:{zonas:[{id:"CABA",nombre:"CABA",color:"#6366f1",precio:7371,partidos:["CABA"]},{id:"PL",nombre:"PL",color:"#10b981",precio:4611,partidos:["Avellaneda","Lanus","Quilmes"]},{id:"LOMAS",nombre:"LOMAS",color:"#ec4899",precio:7371,partidos:["Lomas de Zamora"]},{id:"NOE",nombre:"NOE",color:"#f59e0b",precio:10246,partidos:["Hurlingham","Ituzaingo","Jose C Paz","La Matanza Norte","La Matanza Sur","Malvinas Argentinas","Merlo","Moreno","Moron","San Fernando","San Isidro","San Martin","San Miguel","Tigre","Tres de Febrero","Vicente Lopez"]},{id:"SUR",nombre:"SUR",color:"#ef4444",precio:10246,partidos:["Almirante Brown","Berazategui","Esteban Echeverria","Florencio Varela"]},{id:"GBA2",nombre:"GBA2",color:"#8b5cf6",precio:0,partidos:["La Plata","Zarate","Ensenada","Berisso","Escobar","Marcos Paz","Pilar","Presidente Peron","Canuelas","Lujan","Gral. Rodriguez","Ex.de la Cruz","San Vicente","Campana","Ezeiza"]}]},
  DELFRAN:{zonas:[{id:"CABA",nombre:"CABA",color:"#6366f1",precio:6792,partidos:["CABA"]},{id:"PL",nombre:"PL",color:"#10b981",precio:4249,partidos:["Avellaneda","Lanus","Quilmes"]},{id:"LOMAS",nombre:"LOMAS",color:"#ec4899",precio:6792,partidos:["Lomas de Zamora"]},{id:"NOE",nombre:"NOE",color:"#f59e0b",precio:9443,partidos:["Hurlingham","Ituzaingo","Jose C Paz","La Matanza Norte","La Matanza Sur","Malvinas Argentinas","Merlo","Moreno","Moron","San Fernando","San Isidro","San Martin","San Miguel","Tigre","Tres de Febrero","Vicente Lopez"]},{id:"SUR",nombre:"SUR",color:"#ef4444",precio:9443,partidos:["Almirante Brown","Berazategui","Esteban Echeverria","Florencio Varela"]},{id:"GBA2",nombre:"GBA2",color:"#8b5cf6",precio:10246,partidos:["La Plata","Zarate","Ensenada","Berisso","Escobar","Marcos Paz","Pilar","Presidente Peron","Canuelas","Lujan","Gral. Rodriguez","Ex.de la Cruz","San Vicente","Campana","Ezeiza"]}]},
  SYM:{zonas:[{id:"CABA",nombre:"CABA",color:"#6366f1",precio:3509,partidos:["CABA"]},{id:"PL",nombre:"PL",color:"#10b981",precio:3509,partidos:["Avellaneda","Lanus"]},{id:"LOMAS",nombre:"LOMAS",color:"#ec4899",precio:3509,partidos:["Lomas de Zamora"]},{id:"QUILMES",nombre:"QUILMES",color:"#14b8a6",precio:7865,partidos:["Quilmes"]},{id:"NOE",nombre:"NOE",color:"#f59e0b",precio:7865,partidos:["Hurlingham","Ituzaingo","Jose C Paz","La Matanza Norte","La Matanza Sur","Malvinas Argentinas","Merlo","Moreno","Moron","San Fernando","San Isidro","San Martin","San Miguel","Tigre","Tres de Febrero","Vicente Lopez"]},{id:"SUR",nombre:"SUR",color:"#ef4444",precio:7865,partidos:["Almirante Brown","Berazategui","Esteban Echeverria","Florencio Varela"]},{id:"GBA2",nombre:"GBA2",color:"#8b5cf6",precio:10527,partidos:["La Plata","Zarate","Ensenada","Berisso","Escobar","Marcos Paz","Pilar","Presidente Peron","Canuelas","Lujan","Gral. Rodriguez","Ex.de la Cruz","San Vicente","Campana","Ezeiza"]}]},
  LOG_1:{zonas:[
    {id:"LOG1_PL",  nombre:"PL ($4.490)", color:"#10b981",precio:4490,partidos:["Avellaneda","Lanus","Quilmes"]},
    {id:"LOG1_CABA",nombre:"CABA/LOMAS ($6.490)",color:"#84cc16",precio:6490,partidos:["CABA","Lomas de Zamora"]},
    {id:"LOG1_GBA", nombre:"GBA ($8.490)", color:"#f97316",precio:8490,partidos:["Almirante Brown","Berazategui","Berisso","Campana","Canuelas","Ensenada","Escobar","Esteban Echeverria","Ezeiza","Florencio Varela","Gral. Rodriguez","Hurlingham","Ituzaingo","Jose C Paz","La Matanza Norte","La Matanza Sur","La Plata","Lujan","Malvinas Argentinas","Marcos Paz","Merlo","Moreno","Moron","Pilar","Presidente Peron","San Fernando","San Isidro","San Martin","San Miguel","San Vicente","Tigre","Tres de Febrero","Vicente Lopez","Zarate"]}
  ]}
};

const ALL_PARTIDOS=["CABA","Avellaneda","Lanus","Quilmes","Lomas de Zamora","Almirante Brown","Berazategui","Esteban Echeverria","Florencio Varela","Hurlingham","Ituzaingo","Jose C Paz","La Matanza Norte","La Matanza Sur","Malvinas Argentinas","Merlo","Moreno","Moron","San Fernando","San Isidro","San Martin","San Miguel","Tigre","Tres de Febrero","Vicente Lopez","La Plata","Zarate","Ensenada","Berisso","Escobar","Marcos Paz","Pilar","Presidente Peron","Canuelas","Lujan","Gral. Rodriguez","Ex.de la Cruz","San Vicente","Campana","Ezeiza"];

function buildTarifaMap(zc){const m={};Object.entries(zc).forEach(([l,c])=>c.zonas.forEach(z=>z.partidos.forEach(p=>{if(!m[p])m[p]={};m[p][l]=z.precio;})));return m;}
function getZonaLogistica(zc,trans,partido){return zc[trans]?zc[trans].zonas.find(z=>z.partidos.includes(partido))||null:null;}
function getMatrizFlexVigente(cfg,fechaEnvio){
  if(!cfg)return null;
  const fecha=fechaEnvio||fechaHoy();
  const versiones=[
    {desde:cfg.tarifaMatrixFlexVigenciaDesde||"2000-01-01",matrix:cfg.tarifaMatrixFlex},
    ...(cfg.tarifaHistorialFlex||[]).map(h=>({desde:h.vigenciaDesde,matrix:h.tarifaMatrix}))
  ].filter(v=>v.matrix&&Object.keys(v.matrix).length>0).sort((a,b)=>b.desde.localeCompare(a.desde));
  const v=versiones.find(v=>v.desde<=fecha);
  return v?.matrix||cfg.tarifaMatrixFlex||null;
}
function getMatrizVigente(cfg,fechaEnvio){
  // Devuelve la tarifaMatrix vigente para una fecha dada
  if(!cfg)return null;
  const fecha=fechaEnvio||fechaHoy();
  // Construir lista de versiones: [{desde, matrix}]
  const versiones=[
    {desde:cfg.tarifaVigenciaDesde||"2000-01-01",matrix:cfg.tarifaMatrix},
    ...(cfg.tarifaHistorial||[]).map(h=>({desde:h.vigenciaDesde,matrix:h.tarifaMatrix}))
  ].filter(v =>v.matrix).sort((a,b)=>b.desde.localeCompare(a.desde));
  // La mas reciente que sea <= fechaEnvio
  const v=versiones.find(v=>v.desde<=fecha);
  return v?.matrix||cfg.tarifaMatrix||null;
}

// Compat: docs viejos tienen "importe", nuevos tienen "tarifaLog"
const getTarifaLog=e=>e.tarifaLog??e.importe??0;

function calcImp(e,tmap,lc,zc){
  if(!e.trans)return 0;
  const bultos=e.bultos||1;
  const cfg=lc[e.trans];
  const fechaEnvio=e.fecha||e.fechaVenta||fechaHoy();
  const esFlex=e.origen==="ML";
  // Helper: intentar calcular desde un partido dado
  const calcDesdePartido=(partido)=>{
    if(!partido)return 0;
    if(zc){
      const zona=getZonaLogistica(zc,e.trans,partido);
      if(zona){
        let bk=bultos;
        if(bultos>=4&&bultos<=10)bk=10;
        else if(bultos>=11)bk=11;
        if(esFlex&&cfg?.tarifaMatrixFlex){const mxF=(getMatrizFlexVigente(cfg,fechaEnvio)||{})[zona.id]||{};const pF=mxF[String(bk)];if(pF!==undefined&&pF>0)return pF;}
        const mx=getMatrizVigente(cfg,fechaEnvio);
        if(mx){const mxZ=mx[zona.id]||{};const p=mxZ[String(bk)];if(p!==undefined&&p>0)return p;}
      }
    }
    if(cfg&&bultos>1){const pb=cfg.preciosBultos?.find(x =>x.b===bultos);if(pb&&pb.p>0)return pb.p;}
    return tmap[partido]?.[e.trans]||0;
  };
  // 1. Intentar con el partido guardado
  const r1=calcDesdePartido(e.partido);
  if(r1>0)return r1;
  // 2. Fallback: derivar partido desde CP (cubre casos donde el partido guardado es una localidad)
  const partidoCP=e.cp?cpAPartido(String(e.cp)):"";
  if(partidoCP&&partidoCP!==e.partido){
    const r2=calcDesdePartido(partidoCP);
    if(r2>0)return r2;
  }
  return 0;
}

function getWeekNum(ds){const d=new Date(ds+"T00:00:00"),day=d.getDay()||7;d.setDate(d.getDate()+4-day);const y=new Date(d.getFullYear(),0,1);return{w:Math.ceil((((d-y)/86400000)+1)/7),y:d.getFullYear()};}
function weekLabel(ds){const d=new Date(ds+"T00:00:00"),day=d.getDay()||7;const mon=new Date(d);mon.setDate(d.getDate()-(day-1));const sun=new Date(mon);sun.setDate(mon.getDate()+6);const f=x=>String(x.getDate()).padStart(2,"0")+"/"+String(x.getMonth()+1).padStart(2,"0");return"Sem."+getWeekNum(ds).w+" ("+f(mon)+"-"+f(sun)+")";}

const fmt=n=>n?"$"+Number(n).toLocaleString("es-AR"):"-";
function beepOK(){try{const ctx=new(window.AudioContext||window.webkitAudioContext)();const o=ctx.createOscillator();const g=ctx.createGain();o.connect(g);g.connect(ctx.destination);o.frequency.setValueAtTime(880,ctx.currentTime);o.frequency.setValueAtTime(1100,ctx.currentTime+0.1);g.gain.setValueAtTime(0.3,ctx.currentTime);g.gain.exponentialRampToValueAtTime(0.001,ctx.currentTime+0.3);o.start(ctx.currentTime);o.stop(ctx.currentTime+0.3);}catch(e){}}
function beepError(){try{const ctx=new(window.AudioContext||window.webkitAudioContext)();const o=ctx.createOscillator();const g=ctx.createGain();o.connect(g);g.connect(ctx.destination);o.type="sawtooth";o.frequency.setValueAtTime(280,ctx.currentTime);o.frequency.setValueAtTime(180,ctx.currentTime+0.15);g.gain.setValueAtTime(0.35,ctx.currentTime);g.gain.exponentialRampToValueAtTime(0.001,ctx.currentTime+0.45);o.start(ctx.currentTime);o.stop(ctx.currentTime+0.45);}catch(e){}}
// Triple pulso (square) — sin preparar: requiere acción
function beepNoPrepared(){try{const ctx=new(window.AudioContext||window.webkitAudioContext)();const play=(t0)=>{const o=ctx.createOscillator();const g=ctx.createGain();o.connect(g);g.connect(ctx.destination);o.type="square";o.frequency.setValueAtTime(440,t0);g.gain.setValueAtTime(0.18,t0);g.gain.exponentialRampToValueAtTime(0.001,t0+0.1);o.start(t0);o.stop(t0+0.1);};const t=ctx.currentTime;play(t);play(t+0.15);play(t+0.30);}catch(e){}}
// Ding único agudo (sine) — ya despachado: informativo, no alarmante
function beepYaDespachado(){try{const ctx=new(window.AudioContext||window.webkitAudioContext)();const o=ctx.createOscillator();const g=ctx.createGain();o.connect(g);g.connect(ctx.destination);o.type="sine";o.frequency.setValueAtTime(960,ctx.currentTime);g.gain.setValueAtTime(0.22,ctx.currentTime);g.gain.exponentialRampToValueAtTime(0.001,ctx.currentTime+0.28);o.start(ctx.currentTime);o.stop(ctx.currentTime+0.28);}catch(e){}}

// Scoring de búsqueda — compartido entre VistaExpedicion y TabSalida
function scoreBusqueda(e,srch,nums){
  const sTN=String(e.nroOrdenTN||"");
  const sSeg=String(e.nroSeguimiento||"");
  if(sSeg===srch||sTN===srch||e.id===srch)return 3;
  if(nums&&(sSeg===nums||sTN===nums))return 3;
  // QR de etiquetas Flex: trae el nro de envío (10+ dígitos) seguido de otros datos. Se acepta solo si el código ESCANEADO empieza con el nro completo del envío.
  if(nums&&sSeg.length>=10&&nums.startsWith(sSeg))return 2;
  return 0;
}
const fmtN=n=>Number(n).toLocaleString("es-AR");
const fmtHora=ts=>{if(!ts)return"";const d=new Date(ts);return d.getHours().toString().padStart(2,"0")+":"+d.getMinutes().toString().padStart(2,"0");};
const UMBRAL_ACTIVO_MIN=15; // pausa ≥ 15 min = corte de sesión activa
const fmtMin=m=>{if(!m||m<=0)return"";const h=Math.floor(m/60),mm=m%60;return h>0?h+"h "+String(mm).padStart(2,"0")+"m":mm+"m";};
const calcTiempoActivo=(times,umbralMin=UMBRAL_ACTIVO_MIN)=>{if(!times||times.length===0)return 0;const umbralMs=umbralMin*60000;let total=0,inicio=times[0];for(let i=1;i<times.length;i++){if(times[i]-times[i-1]>umbralMs){total+=times[i-1]-inicio;inicio=times[i];}}total+=times[times.length-1]-inicio;return Math.round(total/60000);};

function exportarXLSX(filas,nombreArchivo){
  const ws=XLSXLib.utils.json_to_sheet(filas);
  const wb=XLSXLib.utils.book_new();
  XLSXLib.utils.book_append_sheet(wb,ws,"Datos");
  XLSXLib.writeFile(wb,nombreArchivo+".xlsx");
}

const S={
  card:{background:"#1a1f2e",border:"1px solid #252d40",borderRadius:"14px"},
  input:{background:"#0f1420",border:"1px solid #252d40",borderRadius:"8px",padding:"0.45rem 0.75rem",color:"#e5e7eb",fontFamily:"sans-serif",fontSize:"0.85rem",outline:"none",boxSizing:"border-box"},
  btn:(on,col)=>({padding:"0.4rem 0.85rem",borderRadius:"8px",fontWeight:700,fontSize:"0.78rem",cursor:"pointer",border:"none",background:on?(col||"#6366f1"):"#12172a",color:on?"#fff":"#6b7280"}),
  btnSm:(on,col)=>({padding:"0.2rem 0.6rem",borderRadius:"6px",fontWeight:700,fontSize:"0.72rem",cursor:"pointer",border:"none",background:on?(col||"#6366f1"):"#0f1420",color:on?"#fff":"#6b7280"}),
  chip:(on,col,bg)=>({padding:"3px 10px",borderRadius:"20px",fontWeight:700,fontSize:"0.72rem",cursor:"pointer",border:"1px solid "+(on?col:"#252d40"),background:on?bg:"transparent",color:on?col:"#6b7280"}),
};
const thSt={padding:"0.5rem 0.8rem",textAlign:"left",color:"#6b7280",fontWeight:700,fontSize:"0.62rem",textTransform:"uppercase",letterSpacing:"0.06em",whiteSpace:"nowrap"};
const tdSt={padding:"0.4rem 0.8rem",whiteSpace:"nowrap"};

function Bdg({label,bg,t,style}){return <span style={{padding:"2px 8px",background:bg||"#252d40",color:t||"#9ca3af",borderRadius:"6px",fontSize:"0.67rem",fontWeight:700,whiteSpace:"nowrap",...style}}>{label}</span>;}
function Chk({checked,onChange,size=16}){return(<div onClick={onChange} style={{width:size,height:size,borderRadius:"4px",border:"1.5px solid "+(checked?"#6366f1":"#374151"),background:checked?"#6366f1":"transparent",display:"flex",alignItems:"center",justifyContent:"center",cursor:"pointer",flexShrink:0}}>{checked&&<svg width="10" height="8" viewBox="0 0 10 8"><path d="M1 4L3.5 6.5L9 1" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" fill="none"/></svg>}</div>);}


// ════════════════════════════════════════════════════════════════════
// PANTALLA LOGIN
// ════════════════════════════════════════════════════════════════════
function PantallaLogin({onLogin}){
  const [usuario,setUsuario]=useState("");
  const [password,setPassword]=useState("");
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(false);

  const handleLogin=async()=>{
    if(!usuario||!password){setError("Completá usuario y contraseña");return;}
    setLoading(true);setError("");
    try{
      const resp=await fetch("/api/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({usuario,password})});
      const data=await resp.json().catch(()=>({}));
      if(!resp.ok||!data.token){setError(data.error||"Usuario o contraseña incorrectos");setLoading(false);return;}
      await signInWithCustomToken(auth,data.token);
      const sesion=data.sesion;
      setSession(sesion);
      onLogin(sesion);
    }catch(e){setError("Error de conexion. Intentá de nuevo.");}
    setLoading(false);
  };

  return(
    <div style={{minHeight:"100vh",background:"#0a0e1a",display:"flex",alignItems:"center",justifyContent:"center",fontFamily:"sans-serif"}}>
      <style>{`*{box-sizing:border-box;}`}</style>
      <div style={{width:"100%",maxWidth:"380px",padding:"0 24px"}}>
        <div style={{textAlign:"center",marginBottom:"32px"}}>
          <div style={{width:"56px",height:"56px",background:"linear-gradient(135deg,#6366f1,#8b5cf6)",borderRadius:"14px",display:"flex",alignItems:"center",justifyContent:"center",fontSize:"26px",margin:"0 auto 16px"}}>🛵</div>
          <div style={{fontWeight:800,fontSize:"1.5rem",color:"#fff"}}>EnviosHub</div>
          <div style={{color:"#6b7280",fontSize:"0.8rem",marginTop:"6px"}}><VersionChip/> · UMP Papel Distribuidora</div>
          <div style={{color:"#4b5563",fontSize:"0.68rem",marginTop:"3px"}}>{fmtBuildTime()?"Actualizado "+fmtBuildTime():""}</div>
        </div>
        <div style={{background:"#1a1f2e",border:"1px solid #252d40",borderRadius:"16px",padding:"28px"}}>
          <div style={{marginBottom:"16px"}}>
            <div style={{color:"#6b7280",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",marginBottom:"6px"}}>Usuario</div>
            <input value={usuario} onChange={e=>setUsuario(e.target.value)} onKeyDown={e=>e.key==="Enter"&&handleLogin()} placeholder="tu usuario" style={{width:"100%",background:"#0f1420",border:"1px solid #252d40",borderRadius:"8px",padding:"0.55rem 0.75rem",color:"#e5e7eb",fontSize:"0.9rem",outline:"none"}}/>
          </div>
          <div style={{marginBottom:"20px"}}>
            <div style={{color:"#6b7280",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",marginBottom:"6px"}}>Contraseña</div>
            <input type="password" value={password} onChange={e=>setPassword(e.target.value)} onKeyDown={e=>e.key==="Enter"&&handleLogin()} placeholder="••••••••" style={{width:"100%",background:"#0f1420",border:"1px solid #252d40",borderRadius:"8px",padding:"0.55rem 0.75rem",color:"#e5e7eb",fontSize:"0.9rem",outline:"none"}}/>
          </div>
          {error&&<div style={{background:"#1c0a0a",border:"1px solid #7f1d1d",borderRadius:"8px",padding:"0.5rem 0.75rem",color:"#fca5a5",fontSize:"0.78rem",marginBottom:"16px"}}>{error}</div>}
          <button onClick={handleLogin} disabled={loading} style={{width:"100%",padding:"0.65rem",borderRadius:"10px",background:"linear-gradient(135deg,#6366f1,#8b5cf6)",color:"#fff",fontWeight:700,fontSize:"0.9rem",cursor:"pointer",border:"none",opacity:loading?0.7:1}}>
            {loading?"Ingresando...":"Ingresar"}
          </button>
        </div>
      </div>
    </div>
  );
}

function PantallaAsignacion({borrador,fileName,onConfirmar,onCancelar,lc,envios=[],sesion=null}){
  const hoy=fechaHoy();
  // Pre-cargar trans/turno/fecha desde los envíos ya asignados (evita pisar al reasignar)
  const [asig,setAsig]=useState(()=>{const a={};borrador.forEach(e=>{if(e.trans||e.turno||e.fecha)a[e.id]={trans:e.trans||"",fecha:e.fecha||hoy,turno:e.turno||""};});return a;});
  const [modo,setModo]=useState("zona");
  const [flotanteOpen,setFlotanteOpen]=useState(true);
  const logActivas=Object.entries(lc).filter(([,v])=>v.activa).map(([k])=>k);
  const getA=id=>asig[id]||{trans:"",fecha:hoy,turno:""};
  const setA=(id,k,v)=>setAsig(p=>({...p,[id]:{...getA(id),[k]:v}}));
  const setGrupo=(ids,k,v)=>setAsig(p=>{const n={...p};ids.forEach(id=>{n[id]={...getA(id),[k]:v}});return n;});
  const getGrupo=(ids,k)=>{const vals=[...new Set(ids.map(id=>getA(id)[k]||""))];return vals.length===1?vals[0]:"";};
  const grupos={};
  borrador.forEach(e=>{const key=modo==="zona"?(getZonaMLExt(e.partido,e.cp)||"Otra"):(e.partido||"Sin partido");if(!grupos[key])grupos[key]=[];grupos[key].push(e);});
  const grupoKeys=modo==="zona"?[...ZONAS_ML_LIST,"Otra"].filter(k =>grupos[k]):Object.keys(grupos).sort();
  const totalAsig=borrador.filter(e=>getA(e.id).trans).length;
  // Envíos con solo uno de los dos campos — no se puede confirmar hasta resolverlos
  const incompletos=borrador.filter(e=>{const a=getA(e.id);return(a.trans&&!a.turno)||(!a.trans&&a.turno);});
  // Envíos sin partido — bloquean la confirmación porque el costo no se puede calcular
  const sinPartido=borrador.filter(e=>!e.partido);
  const puedeConfirmar=incompletos.length===0&&sinPartido.length===0;
  const [confirmando,setConfirmando]=useState(false);
  const audit=mkAudit(sesion);
  const confirmar=()=>{if(!puedeConfirmar||confirmando)return;const sinPagoAsig=borrador.filter(e=>(getA(e.id).trans||e.trans)&&!puedeAsignar(e));if(sinPagoAsig.length){alert("Hay pedidos con pago pendiente que no se pueden asignar: "+sinPagoAsig.map(e=>"#"+(e.nroOrdenTN||e.id)).join(", "));return;}setConfirmando(true);onConfirmar(borrador.map(e=>{const a=getA(e.id);const trans=a.trans||e.trans||"";return{...e,...a,trans,estado:trans?"asignado":"sin_asignar",...(trans&&audit?{asignadoPor:audit}:{})};}))};;

  // === Resumen flotante: FLEX hoy ya en sistema + borrador en curso ===
  const flexHoy=envios.filter(e=>e.origen==="ML"&&e.trans&&e.estado!=="cancelado"&&(e.fecha||e.fechaVenta||"")===hoy);
  const borradorHoy=borrador.filter(e=>{const a=getA(e.id);return a.trans&&(a.fecha||hoy)===hoy;});
  const resumen={};
  logActivas.forEach(l=>{resumen[l]={};[...TURNOS,"—"].forEach(t=>{resumen[l][t]={ex:0,nc:0};});});
  flexHoy.forEach(e=>{const t=e.turno||"—";if(resumen[e.trans]&&resumen[e.trans][t]!==undefined)resumen[e.trans][t].ex++;});
  borradorHoy.forEach(e=>{const a=getA(e.id);const t=a.turno||"—";if(resumen[a.trans]&&resumen[a.trans][t]!==undefined)resumen[a.trans][t].nc++;});
  const logsConDatos=logActivas.filter(l=>[...TURNOS,"—"].some(t=>resumen[l][t].ex+resumen[l][t].nc>0));

  const imprimirLote=()=>{
    const asignados=borrador.filter(e=>getA(e.id).trans).map(e=>({...e,...getA(e.id)}));
    if(!asignados.length){alert("No hay envios asignados para imprimir.");return;}
    const porLog={};
    asignados.forEach(e=>{if(!porLog[e.trans])porLog[e.trans]=[];porLog[e.trans].push(e);});
    const ts=new Date().toLocaleString("es-AR",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"});
    const thSt="background:#e8e8e8;padding:3px 5px;text-align:left;font-size:9px;font-weight:700;text-transform:uppercase;color:#555;border-bottom:1.5px solid #333;";
    let body="";
    Object.entries(porLog).forEach(([log,envs])=>{
      const color=lc[log]?.color||"#6366f1";
      const rows=envs.map((e,i)=>{
        const dir=e.direccion+(e.referencia&&!e.direccion.toLowerCase().includes(e.referencia.toLowerCase().slice(0,20))?" — "+e.referencia:"");
        const loc=(e.localidad&&!/referencia/i.test(e.localidad))?e.localidad:"";
        return`<tr style="background:${i%2===0?"#fff":"#f9f9f9"}"><td style="text-align:center;padding:3px 5px;color:#888;border-bottom:0.5px solid #ddd;">${i+1}</td><td style="padding:3px 5px;font-weight:500;border-bottom:0.5px solid #ddd;">${dir}</td><td style="padding:3px 5px;color:#555;border-bottom:0.5px solid #ddd;">${loc}</td><td style="padding:3px 5px;color:#555;border-bottom:0.5px solid #ddd;">${e.partido||""}</td><td style="padding:3px 5px;color:#555;border-bottom:0.5px solid #ddd;">${e.cp||""}</td><td style="padding:3px 5px;font-family:monospace;font-size:9px;color:#444;border-bottom:0.5px solid #ddd;">${e.nroSeguimiento||e.id}</td><td style="padding:3px 5px;text-align:center;border-bottom:0.5px solid #ddd;">${e.turno||"—"}</td><td style="padding:3px 5px;text-align:center;border-bottom:0.5px solid #ddd;">${e.fecha?fmtCorta(e.fecha):"—"}</td><td style="padding:3px 5px;text-align:center;border-bottom:0.5px solid #ddd;"><div style="width:11px;height:11px;border:1px solid #aaa;border-radius:1px;display:inline-block;"></div></td></tr>`;
      }).join("");
      body+=`<div style="margin-bottom:18px;"><div style="background:${color}22;border-left:4px solid ${color};padding:5px 10px;margin-bottom:4px;display:flex;justify-content:space-between;align-items:baseline;"><span style="font-weight:800;font-size:13px;color:${color};">${log}</span><span style="font-size:10px;color:#888;">${envs.length} envios</span></div><table style="width:100%;border-collapse:collapse;"><thead><tr><th style="${thSt}width:20px;">#</th><th style="${thSt}">Direccion</th><th style="${thSt}width:90px;">Localidad</th><th style="${thSt}width:90px;">Partido</th><th style="${thSt}width:45px;">CP</th><th style="${thSt}width:110px;">ID Envío</th><th style="${thSt}width:38px;">Turno</th><th style="${thSt}width:50px;">Fecha</th><th style="${thSt}width:18px;">Chk</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    });
    const html=`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Lote FLEX ${ts}</title><style>@page{size:A4 portrait;margin:8mm 10mm;}body{font-family:Arial,sans-serif;font-size:11px;margin:0;color:#111;}@media print{button{display:none!important;}}</style></head><body><div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px;border-bottom:2px solid #333;padding-bottom:4px;"><span style="font-weight:800;font-size:13px;">Lote FLEX — ${ts}</span><span style="font-size:10px;color:#888;">${asignados.length} envios · ${Object.keys(porLog).length} logisticas</span></div>${body}<script>window.onload=function(){window.print();}<\/script></body></html>`;
    const w=window.open("","_blank");w.document.write(html);w.document.close();
  };
  return(
    <div style={{minHeight:"100vh",background:"#0a0e1a",color:"#fff",fontFamily:"sans-serif"}}>
      <style>{`*{box-sizing:border-box;}select option{background:#1a1f2e;}@keyframes pulse{0%,100%{opacity:1;}50%{opacity:0.3;}}@keyframes spin{from{transform:rotate(0deg);}to{transform:rotate(360deg);}}`}</style>
      <div style={{position:"sticky",top:0,zIndex:100,background:"#0f1420",borderBottom:"1px solid #1a1f2e",padding:"0.75rem 1rem",display:"flex",alignItems:"center",gap:"0.75rem",flexWrap:"wrap"}}>
        <div style={{width:"28px",height:"28px",background:"linear-gradient(135deg,#6366f1,#8b5cf6)",borderRadius:"7px",display:"flex",alignItems:"center",justifyContent:"center"}}>🛵</div>
        <div><div style={{fontWeight:800,fontSize:"0.95rem"}}>Asignar envios</div><div style={{color:"#4b5563",fontSize:"0.62rem"}}>{fileName} · {borrador.length} envios</div></div>
        <div style={{display:"flex",gap:"4px"}}>
          <button onClick={()=>setModo("zona")} style={S.btn(modo==="zona","#6366f1")}>Por zona ML</button>
          <button onClick={()=>setModo("partido")} style={S.btn(modo==="partido","#6366f1")}>Por partido</button>
        </div>
        <div style={{marginLeft:"auto",display:"flex",gap:"0.5rem",alignItems:"center",flexWrap:"wrap"}}>
          <span style={{color:totalAsig===borrador.length?"#10b981":"#f59e0b",fontSize:"0.82rem",fontWeight:700}}>{totalAsig}/{borrador.length}</span>
          <button onClick={imprimirLote} disabled={totalAsig===0} style={{...S.btn(false),color:totalAsig>0?"#84cc16":"#4b5563",borderColor:totalAsig>0?"#84cc16":"#252d40",opacity:totalAsig>0?1:0.5}}>Imprimir lote</button>
          <button onClick={onCancelar} style={S.btn(false)}>Cancelar</button>
          <button onClick={confirmar} disabled={confirmando} style={{...S.btn(true),background:confirmando?"#1e2535":"linear-gradient(135deg,#6366f1,#8b5cf6)",display:"flex",alignItems:"center",gap:"6px"}}>
            {confirmando&&<span style={{width:"10px",height:"10px",border:"2px solid #a5b4fc",borderTopColor:"transparent",borderRadius:"50%",display:"inline-block",animation:"spin 0.7s linear infinite"}}/>}
            {confirmando?"Guardando...":"Confirmar"}
          </button>
        </div>
      </div>
      <div style={{padding:"1rem",maxWidth:"980px",margin:"0 auto"}}>
        {incompletos.length>0&&(
          <div style={{background:"#1c0a00",border:"1px solid #92400e",borderRadius:"8px",padding:"8px 14px",marginBottom:"0.75rem",display:"flex",alignItems:"center",gap:"8px",flexWrap:"wrap"}}>
            <span style={{color:"#fbbf24",fontSize:"0.78rem",fontWeight:700}}>⚠ {incompletos.length} envío{incompletos.length>1?"s":""} con logística o turno incompleto</span>
            <span style={{color:"#78350f",fontSize:"0.72rem"}}>Asigná los dos campos o dejá ambos vacíos para continuar</span>
          </div>
        )}
        {sinPartido.length>0&&(
          <div style={{background:"#1c0a00",border:"1px solid #b45309",borderRadius:"8px",padding:"8px 14px",marginBottom:"0.75rem",display:"flex",alignItems:"center",gap:"8px",flexWrap:"wrap"}}>
            <span style={{color:"#fb923c",fontSize:"0.78rem",fontWeight:700}}>⚠ {sinPartido.length} envío{sinPartido.length>1?"s":""} sin partido definido</span>
            <span style={{color:"#78350f",fontSize:"0.72rem"}}>El costo logístico se calcula por partido — completá el campo antes de confirmar</span>
          </div>
        )}
        {grupoKeys.map(key=>{
          const grupo=grupos[key];const ids=grupo.map(e=>e.id);
          const gT=getGrupo(ids,"trans"),gF=getGrupo(ids,"fecha"),gTu=getGrupo(ids,"turno");
          const zcolor=modo==="zona"?(ZONA_ML_COLOR[key]||"#6b7280"):"#6b7280";
          const asigCount=ids.filter(id=>getA(id).trans).length;
          return(
            <div key={key} style={{...S.card,marginBottom:"0.75rem",overflow:"hidden"}}>
              <div style={{padding:"0.6rem 1rem",background:"#12172a",borderBottom:"1px solid #1e2535"}}>
                <div style={{display:"flex",alignItems:"center",gap:"0.5rem",marginBottom:"0.5rem",flexWrap:"wrap"}}>
                  <span style={{display:"inline-block",padding:"2px 10px",borderRadius:"20px",background:modo==="zona"?(ZONA_ML_BG[key]||"#1a1f2e"):"#1a1f2e",color:zcolor,fontWeight:800,fontSize:"0.82rem",border:"1px solid "+zcolor}}>{key}</span>
                  <span style={{color:"#4b5563",fontSize:"0.72rem"}}>{grupo.length} envios</span>
                  <span style={{color:asigCount===grupo.length?"#10b981":"#4b5563",fontSize:"0.7rem",marginLeft:"auto"}}>{asigCount}/{grupo.length}</span>
                </div>
                <div style={{display:"grid",gridTemplateColumns:"70px 1fr",rowGap:"5px",columnGap:"0.75rem",alignItems:"center"}}>
                  <span style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase"}}>Logistica</span>
                  <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>
                    {logActivas.map(l =><button key={l} onClick={()=>setGrupo(ids,"trans",gT===l?"":l)} style={S.btnSm(gT===l,lc[l]?.color||"#6366f1")}>{l}</button>)}
                    {gT&&<button onClick={()=>setGrupo(ids,"trans","")} style={{...S.btnSm(false),color:"#6b7280",fontSize:"0.68rem"}}>x</button>}
                  </div>
                  <span style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase"}}>Fecha</span>
                  <div style={{display:"flex",gap:"3px",flexWrap:"wrap",alignItems:"center"}}>
                    <button onClick={()=>setGrupo(ids,"fecha",gF===fechaHoy()?"":fechaHoy())} style={S.btnSm(gF===fechaHoy(),"#6366f1")}>Hoy</button>
                    <button onClick={()=>{const d=fechaManana();setGrupo(ids,"fecha",gF===d?"":d);}} style={S.btnSm(gF===fechaManana(),"#6366f1")}>Manana</button>
                    <input type="date" value={gF||""} onChange={e=>setGrupo(ids,"fecha",e.target.value)} style={{...S.input,padding:"1px 6px",fontSize:"0.7rem",height:"22px",width:"112px"}}/>
                  </div>
                  <span style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase"}}>Turno</span>
                  <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>
                    {TURNOS.map(t =><button key={t} onClick={()=>setGrupo(ids,"turno",gTu===t?"":t)} style={S.btnSm(gTu===t,"#8b5cf6")}>{t}</button>)}
                  </div>
                </div>
              </div>
              {grupo.map((e,i)=>{
                const a=getA(e.id);
                const incompleto=(a.trans&&!a.turno)||(!a.trans&&a.turno);
                return(
                  <div key={e.id} style={{padding:"0.45rem 1rem",borderBottom:i<grupo.length-1?"1px solid #1a1f2e":"none",display:"flex",alignItems:"center",gap:"0.6rem",flexWrap:"wrap",background:incompleto?"#1c0a00":undefined,borderLeft:incompleto?"3px solid #f59e0b":"3px solid transparent"}}>
                    <div style={{flex:1,minWidth:"140px"}}>
                      <div style={{color:"#d1d5db",fontSize:"0.78rem"}}>{e.direccion.slice(0,68)}{e.direccion.length>68?"...":""}</div>
                      <div style={{color:"#4b5563",fontSize:"0.66rem",marginTop:"1px"}}>CP {e.cp} · {e.partido} · ...{e.id.slice(-8)}</div>
                    </div>
                    <div style={{display:"flex",gap:"3px",flexWrap:"wrap",alignItems:"center"}}>
                      {logActivas.map(l =><button key={l} onClick={()=>setA(e.id,"trans",a.trans===l?"":l)} style={S.btnSm(a.trans===l,lc[l]?.color||"#6366f1")}>{l}</button>)}
                      <span style={{color:"#252d40",padding:"0 2px"}}>|</span>
                      {TURNOS.map(t =><button key={t} onClick={()=>setA(e.id,"turno",a.turno===t?"":t)} style={S.btnSm(a.turno===t,"#8b5cf6")}>{t}</button>)}
                      {a.trans&&<Bdg label={a.fecha?fmtCorta(a.fecha):"sin fecha"} bg="#12172a" t="#6b7280"/>}
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}
        <div style={{display:"flex",justifyContent:"flex-end",gap:"0.75rem",marginTop:"1rem",paddingBottom:"5rem"}}>
          <button onClick={imprimirLote} disabled={totalAsig===0} style={{...S.btn(false),color:totalAsig>0?"#84cc16":"#4b5563",borderColor:totalAsig>0?"#84cc16":"#252d40",opacity:totalAsig>0?1:0.5}}>Imprimir lote</button>
          <button onClick={onCancelar} style={S.btn(false)}>Cancelar</button>
          <button onClick={confirmar} disabled={!puedeConfirmar||confirmando} title={!puedeConfirmar?[incompletos.length>0&&`${incompletos.length} incompletos`,sinPartido.length>0&&`${sinPartido.length} sin partido`].filter(Boolean).join(" · "):""} style={{...S.btn(true),background:puedeConfirmar&&!confirmando?"linear-gradient(135deg,#6366f1,#8b5cf6)":"#1e2535",color:puedeConfirmar&&!confirmando?"#fff":"#4b5563",border:puedeConfirmar&&!confirmando?"none":"1px solid #374151",padding:"0.55rem 1.4rem",cursor:puedeConfirmar&&!confirmando?"pointer":"not-allowed",opacity:1,display:"flex",alignItems:"center",gap:"6px"}}>
            {confirmando&&<span style={{width:"11px",height:"11px",border:"2px solid #a5b4fc",borderTopColor:"transparent",borderRadius:"50%",display:"inline-block",animation:"spin 0.7s linear infinite"}}/>}
            {confirmando?`Guardando ${borrador.length} envíos...`:`Confirmar (${totalAsig}/${borrador.length})`}
            {!puedeConfirmar&&!confirmando&&<span style={{fontSize:"0.68rem",marginLeft:"5px",color:"#f59e0b"}}>⚠ {incompletos.length+sinPartido.length}</span>}
          </button>
        </div>
      </div>

      {/* FLOTANTE — resumen FLEX hoy por logística y turno */}
      <div style={{position:"fixed",bottom:"16px",right:"16px",zIndex:200,width:flotanteOpen?"360px":"auto",background:"#0f1420",border:"1px solid #252d40",borderRadius:"12px",boxShadow:"0 4px 24px rgba(0,0,0,0.6)",overflow:"hidden"}}>
        {/* Header */}
        <div onClick={()=>setFlotanteOpen(p=>!p)} style={{padding:"8px 12px",display:"flex",alignItems:"center",justifyContent:"space-between",cursor:"pointer",background:"#12172a",borderBottom:flotanteOpen?"1px solid #252d40":"none"}}>
          <div style={{display:"flex",alignItems:"center",gap:"6px"}}>
            <span style={{fontSize:"0.72rem",fontWeight:700,color:"#e5e7eb"}}>FLEX hoy</span>
            <span style={{background:"#1a1f2e",border:"1px solid #252d40",borderRadius:"5px",padding:"1px 7px",fontSize:"0.68rem",color:"#9ca3af"}}>{flexHoy.length} exist · <span style={{color:"#818cf8"}}>{borradorHoy.length} asig</span></span>
          </div>
          <span style={{color:"#6b7280",fontSize:"0.75rem"}}>{flotanteOpen?"▼":"▲"}</span>
        </div>
        {/* Tabla */}
        {flotanteOpen&&(
          <div style={{padding:"8px 10px",overflowY:"auto",maxHeight:"340px"}}>
            {logsConDatos.length===0&&<div style={{color:"#4b5563",fontSize:"0.72rem",textAlign:"center",padding:"8px"}}>Sin envíos FLEX hoy aún</div>}
            {logsConDatos.length>0&&(
              <table style={{width:"100%",borderCollapse:"collapse",fontSize:"0.72rem"}}>
                <thead>
                  <tr style={{borderBottom:"1px solid #1a1f2e"}}>
                    <th style={{textAlign:"left",padding:"3px 6px",color:"#4b5563",fontWeight:600}}>Log.</th>
                    {TURNOS.map(t=><th key={t} style={{textAlign:"center",padding:"3px 5px",color:"#4b5563",fontWeight:600,width:"44px"}}>{t}</th>)}
                    <th style={{textAlign:"center",padding:"3px 5px",color:"#4b5563",fontWeight:600,width:"40px"}}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {logsConDatos.map(l=>{
                    const lcol=lc[l]?.color||"#6366f1";
                    const totalEx=[...TURNOS,"—"].reduce((s,t)=>s+resumen[l][t].ex,0);
                    const totalNc=[...TURNOS,"—"].reduce((s,t)=>s+resumen[l][t].nc,0);
                    return(
                      <tr key={l} style={{borderBottom:"1px solid #1a1f2e"}}>
                        <td style={{padding:"4px 6px",fontWeight:700,color:lcol}}>{l}</td>
                        {TURNOS.map(t=>{
                          const ex=resumen[l][t].ex;
                          const nc=resumen[l][t].nc;
                          return(
                            <td key={t} style={{textAlign:"center",padding:"4px 2px"}}>
                              {(ex+nc)===0?<span style={{color:"#1e2535"}}>—</span>:(
                                <span>
                                  {ex>0&&<span style={{color:"#6b7280"}}>{ex}</span>}
                                  {ex>0&&nc>0&&<span style={{color:"#374151"}}>+</span>}
                                  {nc>0&&<span style={{color:"#818cf8",fontWeight:700}}>{nc}</span>}
                                </span>
                              )}
                            </td>
                          );
                        })}
                        <td style={{textAlign:"center",padding:"4px 5px",fontWeight:700}}>
                          {totalEx>0&&<span style={{color:"#9ca3af"}}>{totalEx}</span>}
                          {totalEx>0&&totalNc>0&&<span style={{color:"#374151"}}>+</span>}
                          {totalNc>0&&<span style={{color:"#818cf8"}}>{totalNc}</span>}
                          {totalEx===0&&totalNc===0&&<span style={{color:"#1e2535"}}>—</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            <div style={{marginTop:"6px",fontSize:"0.62rem",color:"#374151",display:"flex",gap:"10px"}}>
              <span><span style={{color:"#6b7280"}}>■</span> ya en sistema</span>
              <span><span style={{color:"#818cf8"}}>■</span> asignando ahora</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}



// ════════════════════════════════════════════════════════════════════
// MODAL OPCIONES PDF FLEX
// ════════════════════════════════════════════════════════════════════
function ModalDuplicadosFlex({duplicados, onConfirm, onCancel}){
  const [seleccionados,setSeleccionados]=useState(new Set());
  const toggleTodos=(val)=>setSeleccionados(val?new Set(duplicados.map((_,i)=>i)):new Set());
  const toggle=(i)=>{
    const s=new Set(seleccionados);
    if(s.has(i))s.delete(i);else s.add(i);
    setSeleccionados(s);
  };
  const selArr=duplicados.filter((_,i)=>seleccionados.has(i));
  return(
    <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.75)",zIndex:2000,display:"flex",alignItems:"center",justifyContent:"center",padding:"16px"}}>
      <div style={{background:"#12172a",border:"1px solid #f59e0b",borderRadius:"16px",padding:"28px 28px 24px",width:"100%",maxWidth:"560px",maxHeight:"80vh",display:"flex",flexDirection:"column",boxShadow:"0 8px 40px #0009"}}>
        <div style={{color:"#fbbf24",fontWeight:800,fontSize:"1rem",marginBottom:"4px"}}>⚠️ Envíos ya existentes en EnviosHub</div>
        <div style={{color:"#9ca3af",fontSize:"0.75rem",marginBottom:"16px"}}>Los siguientes envíos ya fueron importados antes. Seleccioná los que querés volver a importar (se agregarán a la pantalla de asignación).</div>
        {/* Botones seleccionar todos / ninguno */}
        <div style={{display:"flex",gap:"8px",marginBottom:"10px"}}>
          <button onClick={()=>toggleTodos(true)} style={{background:"#1a2640",border:"1px solid #374151",color:"#d1d5db",padding:"4px 12px",borderRadius:"6px",cursor:"pointer",fontSize:"0.72rem"}}>Seleccionar todos</button>
          <button onClick={()=>toggleTodos(false)} style={{background:"#1a2640",border:"1px solid #374151",color:"#d1d5db",padding:"4px 12px",borderRadius:"6px",cursor:"pointer",fontSize:"0.72rem"}}>Ninguno</button>
        </div>
        {/* Lista de duplicados */}
        <div style={{overflowY:"auto",flex:1,marginBottom:"16px",display:"flex",flexDirection:"column",gap:"6px"}}>
          {duplicados.map(({et,existe},i)=>{
            const sel=seleccionados.has(i);
            return(
              <label key={i} style={{display:"flex",alignItems:"flex-start",gap:"10px",cursor:"pointer",padding:"10px 12px",background:sel?"#1c2540":"#0f1420",border:"1px solid "+(sel?"#f59e0b":"#252d40"),borderRadius:"8px",transition:"all 0.12s"}}>
                <input type="checkbox" checked={sel} onChange={()=>toggle(i)} style={{width:"15px",height:"15px",accentColor:"#f59e0b",marginTop:"2px",flexShrink:0}}/>
                <div style={{flex:1,minWidth:0}}>
                  <div style={{color:"#e5e7eb",fontWeight:700,fontSize:"0.8rem",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{et.destinatario||existe.destinatario||"—"}</div>
                  <div style={{color:"#6b7280",fontSize:"0.7rem",marginTop:"1px"}}>{et.nroSeguimiento}</div>
                  {et.ventaId&&<div style={{color:"#6b7280",fontSize:"0.7rem"}}>Venta: {et.ventaId}</div>}
                  <div style={{color:"#9ca3af",fontSize:"0.7rem",marginTop:"2px"}}>{et.direccion||existe.direccion||""}{et.localidad?" · "+et.localidad:""}</div>
                </div>
                <div style={{textAlign:"right",flexShrink:0}}>
                  {existe.trans&&<div style={{color:"#84cc16",fontSize:"0.7rem",fontWeight:700}}>{existe.trans}</div>}
                  <div style={{color:"#4b5563",fontSize:"0.65rem",marginTop:"2px"}}>ya existe</div>
                </div>
              </label>
            );
          })}
        </div>
        <div style={{display:"flex",gap:"10px",justifyContent:"flex-end"}}>
          <button onClick={onCancel} style={{background:"#1a1f2e",border:"1px solid #252d40",color:"#9ca3af",padding:"8px 20px",borderRadius:"8px",cursor:"pointer",fontSize:"0.82rem"}}>Cancelar</button>
          <button onClick={()=>onConfirm(selArr)} style={{background:"linear-gradient(135deg,#f59e0b,#d97706)",color:"#0f1420",border:"none",padding:"8px 24px",borderRadius:"8px",cursor:"pointer",fontWeight:800,fontSize:"0.82rem"}}>
            {selArr.length>0?`Importar ${selArr.length} seleccionado${selArr.length>1?"s":""}` : "Continuar sin importar"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ModalEtiqLogExt({envios,formato,onClose}){
  const fmt=FORMATOS_LOG_EXT[formato];
  const inicial=useMemo(()=>fmt.armar(envios),[]);
  const [filas,setFilas]=useState(inicial.filas);
  const excluidos=inicial.excluidos;
  const setCelda=(r,c,v)=>setFilas(p=>p.map((f,i)=>i===r?{...f,fila:f.fila.map((x,j)=>j===c?v:x)}:f));
  const quitar=r=>setFilas(p=>p.filter((_,i)=>i!==r));
  const descargar=()=>{
    const aoa=matrizParaExcel(formato,filas.map(f=>f.fila));
    const ws=XLSXLib.utils.aoa_to_sheet(aoa);
    ws["!cols"]=fmt.cols.map((_,i)=>({wch:[16,12,14,12,26,16,34,22,12,48,16,14,16][i]||14}));
    const wb=XLSXLib.utils.book_new();
    XLSXLib.utils.book_append_sheet(wb,ws,fmt.hoja);
    XLSXLib.writeFile(wb,fmt.prefijo+"_"+fechaHoy()+".xls",{bookType:"biff8"});
  };
  const anchos=[90,86,96,70,170,100,210,150,64,330,70,90,70];
  const inp={background:"transparent",border:"none",color:"#e5e7eb",fontSize:"0.72rem",padding:"4px 5px",width:"100%",boxSizing:"border-box",outline:"none",fontFamily:"inherit"};
  const dudosas=filas.filter(f=>f.dudosa.length).length;
  return(
    <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.75)",zIndex:2000,display:"flex",alignItems:"center",justifyContent:"center",padding:"16px"}}>
      <div style={{background:"#12172a",border:"1px solid #38bdf8",borderRadius:"16px",padding:"20px 22px",width:"100%",maxWidth:"1400px",maxHeight:"90vh",display:"flex",flexDirection:"column",boxShadow:"0 8px 40px #0009"}}>
        <div style={{display:"flex",alignItems:"baseline",gap:"10px",marginBottom:"4px"}}>
          <div style={{color:"#38bdf8",fontWeight:800,fontSize:"1rem"}}>Etiquetas logística externa: {formato}</div>
          <div style={{color:"#9ca3af",fontSize:"0.75rem"}}>{filas.length} pedido{filas.length===1?"":"s"} · así sale el Excel; podés corregir cualquier celda antes de descargar</div>
        </div>
        {excluidos.length>0&&<div style={{background:"#2d1a00",border:"1px solid #7c3400",color:"#fbbf24",borderRadius:"8px",padding:"6px 10px",fontSize:"0.72rem",margin:"6px 0"}}>Quedaron afuera {excluidos.length} pedido{excluidos.length===1?"":"s"} que no {excluidos.length===1?"es":"son"} de {formato}: {excluidos.map(e=>"#"+(e.nroOrdenTN||e.id)+" ("+(e.trans||"sin asignar")+")").join(", ")}</div>}
        {dudosas>0&&<div style={{color:"#fbbf24",fontSize:"0.7rem",margin:"2px 0 6px"}}>Las filas en amarillo conviene revisarlas (pasá el mouse por el número para ver el motivo).</div>}
        <div style={{overflow:"auto",flex:1,border:"1px solid #252d40",borderRadius:"8px",marginBottom:"12px"}}>
          <table style={{borderCollapse:"collapse",tableLayout:"fixed",width:anchos.reduce((a,b)=>a+b,0)+30}}>
            <thead><tr style={{background:"#0f1420",position:"sticky",top:0,zIndex:1}}>
              {fmt.cols.map((c,i)=><th key={i} style={{width:anchos[i],textAlign:"left",color:"#9ca3af",fontSize:"0.66rem",fontWeight:700,padding:"6px 5px",borderBottom:"1px solid #252d40",borderRight:"1px solid #1a2236"}}>{c}</th>)}
              <th style={{width:30,borderBottom:"1px solid #252d40"}}></th>
            </tr></thead>
            <tbody>
              {filas.map((f,r)=>(
                <tr key={f.id} style={{background:f.dudosa.length?"#2a2208":"transparent",borderBottom:"1px solid #1a2236"}}>
                  {f.fila.map((v,c)=><td key={c} title={c===0&&f.dudosa.length?f.dudosa.join(" · "):""} style={{borderRight:"1px solid #1a2236",padding:0}}><input value={v} onChange={ev=>setCelda(r,c,ev.target.value)} style={{...inp,textAlign:[2,11].includes(c)?"right":"left"}}/></td>)}
                  <td style={{textAlign:"center"}}><button onClick={()=>quitar(r)} title="Quitar de la planilla" style={{background:"none",border:"none",color:"#f87171",cursor:"pointer",fontSize:"0.8rem"}}>✕</button></td>
                </tr>
              ))}
              {filas.length===0&&<tr><td colSpan={14} style={{padding:"16px",color:"#6b7280",fontSize:"0.78rem",textAlign:"center"}}>No hay pedidos de {formato} entre los seleccionados.</td></tr>}
            </tbody>
          </table>
        </div>
        <div style={{display:"flex",gap:"8px",justifyContent:"flex-end"}}>
          <button onClick={onClose} style={{background:"#1a2640",border:"1px solid #374151",color:"#d1d5db",padding:"6px 16px",borderRadius:"6px",cursor:"pointer",fontSize:"0.78rem"}}>Cancelar</button>
          <button onClick={descargar} disabled={filas.length===0} style={{background:"#0c2a3a",border:"1px solid #38bdf8",color:"#38bdf8",padding:"6px 16px",borderRadius:"6px",cursor:filas.length?"pointer":"default",fontSize:"0.78rem",fontWeight:700}}>Descargar Excel (.xls)</button>
        </div>
      </div>
    </div>
  );
}

function ModalEtiquetasSinMatch({sinMatch, onConfirm, onCancel}){
  const [seleccionados,setSeleccionados]=useState(new Set());
  const toggleTodos=(val)=>setSeleccionados(val?new Set(sinMatch.map((_,i)=>i)):new Set());
  const toggle=(i)=>{const s=new Set(seleccionados);s.has(i)?s.delete(i):s.add(i);setSeleccionados(s);};
  const selArr=sinMatch.filter((_,i)=>seleccionados.has(i));
  return(
    <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.75)",zIndex:2000,display:"flex",alignItems:"center",justifyContent:"center",padding:"16px"}}>
      <div style={{background:"#12172a",border:"1px solid #f97316",borderRadius:"16px",padding:"28px 28px 24px",width:"100%",maxWidth:"560px",maxHeight:"80vh",display:"flex",flexDirection:"column",boxShadow:"0 8px 40px #0009"}}>
        <div style={{color:"#f97316",fontWeight:800,fontSize:"1rem",marginBottom:"4px"}}>⚠️ Etiquetas sin pedido en EnviosHub</div>
        <div style={{color:"#9ca3af",fontSize:"0.75rem",marginBottom:"16px"}}>Estas etiquetas no coinciden con ningún envío existente. Verificá que el Excel ya fue cargado. Si son pedidos nuevos, seleccioná los que querés agregar.</div>
        <div style={{display:"flex",gap:"8px",marginBottom:"10px"}}>
          <button onClick={()=>toggleTodos(true)} style={{background:"#1a2640",border:"1px solid #374151",color:"#d1d5db",padding:"4px 12px",borderRadius:"6px",cursor:"pointer",fontSize:"0.72rem"}}>Seleccionar todos</button>
          <button onClick={()=>toggleTodos(false)} style={{background:"#1a2640",border:"1px solid #374151",color:"#d1d5db",padding:"4px 12px",borderRadius:"6px",cursor:"pointer",fontSize:"0.72rem"}}>Ninguno</button>
        </div>
        <div style={{overflowY:"auto",flex:1,marginBottom:"16px",display:"flex",flexDirection:"column",gap:"6px"}}>
          {sinMatch.map((et,i)=>{
            const sel=seleccionados.has(i);
            return(
              <label key={i} style={{display:"flex",alignItems:"flex-start",gap:"10px",cursor:"pointer",padding:"10px 12px",background:sel?"#1c1a10":"#0f1420",border:"1px solid "+(sel?"#f97316":"#252d40"),borderRadius:"8px",transition:"all 0.12s"}}>
                <input type="checkbox" checked={sel} onChange={()=>toggle(i)} style={{width:"15px",height:"15px",accentColor:"#f97316",marginTop:"2px",flexShrink:0}}/>
                <div style={{flex:1,minWidth:0}}>
                  <div style={{color:"#e5e7eb",fontWeight:700,fontSize:"0.8rem",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{et.destinatario||"Sin destinatario"}</div>
                  <div style={{color:"#fbbf24",fontSize:"0.7rem",marginTop:"1px"}}>🏷️ {et.nroSeguimiento}</div>
                  {et.ventaId&&<div style={{color:"#6b7280",fontSize:"0.7rem"}}>Venta: {et.ventaId}</div>}
                  <div style={{color:"#9ca3af",fontSize:"0.7rem",marginTop:"2px"}}>{et.direccion||""}{et.localidad?" · "+et.localidad:""}</div>
                </div>
                <div style={{textAlign:"right",flexShrink:0}}>
                  {et.tipoEntrega&&<div style={{color:"#38bdf8",fontSize:"0.68rem",fontWeight:700}}>{et.tipoEntrega}</div>}
                  <div style={{color:"#dc2626",fontSize:"0.65rem",marginTop:"2px"}}>sin match</div>
                </div>
              </label>
            );
          })}
        </div>
        <div style={{display:"flex",gap:"10px",justifyContent:"flex-end"}}>
          <button onClick={onCancel} style={{background:"#1a1f2e",border:"1px solid #252d40",color:"#9ca3af",padding:"8px 20px",borderRadius:"8px",cursor:"pointer",fontSize:"0.82rem"}}>Cancelar todo</button>
          <button onClick={()=>onConfirm(selArr)} style={{background:selArr.length>0?"linear-gradient(135deg,#f97316,#dc2626)":"#1a2640",color:selArr.length>0?"#fff":"#9ca3af",border:"1px solid "+(selArr.length>0?"transparent":"#374151"),padding:"8px 24px",borderRadius:"8px",cursor:"pointer",fontWeight:800,fontSize:"0.82rem"}}>
            {selArr.length>0?`Agregar ${selArr.length} como nuevo${selArr.length>1?"s":""}` : "Continuar sin agregar"}
          </button>
        </div>
      </div>
    </div>
  );
}

function ModalOpcionesPDF({onConfirm, onCancel}){
  const [cargarEnvios, setCargarEnvios] = useState(true);
  const [procesarArmado, setProcesarArmado] = useState(true);
  return(
    <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.7)",zIndex:2000,display:"flex",alignItems:"center",justifyContent:"center"}}>
      <div style={{background:"#12172a",border:"1px solid #6366f1",borderRadius:"16px",padding:"28px 32px",minWidth:"320px",boxShadow:"0 8px 40px #0008"}}>
        <div style={{color:"#e5e7eb",fontWeight:800,fontSize:"1rem",marginBottom:"6px"}}>¿Qué querés hacer con este PDF?</div>
        <div style={{color:"#6b7280",fontSize:"0.75rem",marginBottom:"20px"}}>Podés elegir una o ambas opciones</div>
        <div style={{display:"flex",flexDirection:"column",gap:"12px",marginBottom:"24px"}}>
          <label style={{display:"flex",alignItems:"center",gap:"12px",cursor:"pointer",padding:"12px 16px",background:cargarEnvios?"#1a2640":"#0f1420",border:"1px solid "+(cargarEnvios?"#6366f1":"#252d40"),borderRadius:"10px",transition:"all 0.15s"}}>
            <input type="checkbox" checked={cargarEnvios} onChange={e=>setCargarEnvios(e.target.checked)} style={{width:"16px",height:"16px",accentColor:"#6366f1"}}/>
            <div>
              <div style={{color:"#e5e7eb",fontWeight:700,fontSize:"0.85rem"}}>Cargar / actualizar envíos</div>
              <div style={{color:"#6b7280",fontSize:"0.72rem",marginTop:"2px"}}>Crea o actualiza los envíos en EnviosHub</div>
            </div>
          </label>
          <label style={{display:"flex",alignItems:"center",gap:"12px",cursor:"pointer",padding:"12px 16px",background:procesarArmado?"#0d1c04":"#0f1420",border:"1px solid "+(procesarArmado?"#84cc16":"#252d40"),borderRadius:"10px",transition:"all 0.15s"}}>
            <input type="checkbox" checked={procesarArmado} onChange={e=>setProcesarArmado(e.target.checked)} style={{width:"16px",height:"16px",accentColor:"#84cc16"}}/>
            <div>
              <div style={{color:"#e5e7eb",fontWeight:700,fontSize:"0.85rem"}}>Procesar armado</div>
              <div style={{color:"#6b7280",fontSize:"0.72rem",marginTop:"2px"}}>Anota el PDF con numeración y resaltado (ML Armado)</div>
            </div>
          </label>
        </div>
        <div style={{display:"flex",gap:"10px",justifyContent:"flex-end"}}>
          <button onClick={onCancel} style={{background:"#1a1f2e",border:"1px solid #252d40",color:"#9ca3af",padding:"8px 20px",borderRadius:"8px",cursor:"pointer",fontSize:"0.82rem"}}>Cancelar</button>
          <button onClick={()=>onConfirm({cargarEnvios,procesarArmado})} disabled={!cargarEnvios&&!procesarArmado} style={{background:(!cargarEnvios&&!procesarArmado)?"#252d40":"linear-gradient(135deg,#6366f1,#8b5cf6)",color:"#fff",border:"none",padding:"8px 24px",borderRadius:"8px",cursor:(!cargarEnvios&&!procesarArmado)?"not-allowed":"pointer",fontWeight:700,fontSize:"0.82rem"}}>Continuar</button>
        </div>
      </div>
    </div>
  );
}

function ModalOpcionesColecta({onConfirm, onCancel}){
  const [cargarColectas, setCargarColectas] = useState(true);
  const [procesarArmado, setProcesarArmado] = useState(true);
  return(
    <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.7)",zIndex:2000,display:"flex",alignItems:"center",justifyContent:"center"}}>
      <div style={{background:"#12172a",border:"1px solid #a78bfa",borderRadius:"16px",padding:"28px 32px",minWidth:"320px",boxShadow:"0 8px 40px #0008"}}>
        <div style={{color:"#e5e7eb",fontWeight:800,fontSize:"1rem",marginBottom:"6px"}}>¿Qué querés hacer con este PDF de Colecta?</div>
        <div style={{color:"#6b7280",fontSize:"0.75rem",marginBottom:"20px"}}>Podés elegir una o ambas opciones</div>
        <div style={{display:"flex",flexDirection:"column",gap:"12px",marginBottom:"24px"}}>
          <label style={{display:"flex",alignItems:"center",gap:"12px",cursor:"pointer",padding:"12px 16px",background:cargarColectas?"#1a0d2e":"#0f1420",border:"1px solid "+(cargarColectas?"#a78bfa":"#252d40"),borderRadius:"10px",transition:"all 0.15s"}}>
            <input type="checkbox" checked={cargarColectas} onChange={e=>setCargarColectas(e.target.checked)} style={{width:"16px",height:"16px",accentColor:"#a78bfa"}}/>
            <div>
              <div style={{color:"#e5e7eb",fontWeight:700,fontSize:"0.85rem"}}>Cargar colectas pendientes</div>
              <div style={{color:"#6b7280",fontSize:"0.72rem",marginTop:"2px"}}>Registra cada colecta en EnviosHub para poder trazar quién la armó</div>
            </div>
          </label>
          <label style={{display:"flex",alignItems:"center",gap:"12px",cursor:"pointer",padding:"12px 16px",background:procesarArmado?"#0d1c04":"#0f1420",border:"1px solid "+(procesarArmado?"#84cc16":"#252d40"),borderRadius:"10px",transition:"all 0.15s"}}>
            <input type="checkbox" checked={procesarArmado} onChange={e=>setProcesarArmado(e.target.checked)} style={{width:"16px",height:"16px",accentColor:"#84cc16"}}/>
            <div>
              <div style={{color:"#e5e7eb",fontWeight:700,fontSize:"0.85rem"}}>Procesar armado</div>
              <div style={{color:"#6b7280",fontSize:"0.72rem",marginTop:"2px"}}>Anota el PDF con numeración y resaltado (ML Armado)</div>
            </div>
          </label>
        </div>
        <div style={{display:"flex",gap:"10px",justifyContent:"flex-end"}}>
          <button onClick={onCancel} style={{background:"#1a1f2e",border:"1px solid #252d40",color:"#9ca3af",padding:"8px 20px",borderRadius:"8px",cursor:"pointer",fontSize:"0.82rem"}}>Cancelar</button>
          <button onClick={()=>onConfirm({cargarColectas,procesarArmado})} disabled={!cargarColectas&&!procesarArmado} style={{background:(!cargarColectas&&!procesarArmado)?"#252d40":"linear-gradient(135deg,#a78bfa,#8b5cf6)",color:"#fff",border:"none",padding:"8px 24px",borderRadius:"8px",cursor:(!cargarColectas&&!procesarArmado)?"not-allowed":"pointer",fontWeight:700,fontSize:"0.82rem"}}>Continuar</button>
        </div>
      </div>
    </div>
  );
}

function PanelEdit({envio,onSave,onClose,lc,envios=[],onSaveMultiple,getImp,esAdmin=false,sesion=null}){
  const [e,setE]=useState({...envio});
  const baseRef=useRef({...envio}); // foto del envío al abrir el panel: sirve para saber qué tocó el usuario
  const set=(k,v)=>setE(p=>({...p,[k]:v}));
  const [bultoReimp,setBultoReimp]=useState("todos");
  const [costoOverride,setCostoOverride]=useState(envio.importeOverride>0?envio.importeOverride:null);
  const [editandoCosto,setEditandoCosto]=useState(false);
  const [dividido,setDividido]=useState(false);
  const costoBase=getImp?getImp(envio):0;
  const costoMostrar=costoOverride!==null?costoOverride:costoBase;
  const normDir=d=>(d||"").toLowerCase().trim().replace(/\s+/g," ");
  const duplicados=envios.filter(o=>o.id!==envio.id&&o.fecha===envio.fecha&&normDir(o.direccion)===normDir(envio.direccion)&&getEstado(o)!=="cancelado");
  const handleDividir=()=>{
    const total=costoMostrar||costoBase;
    const n=duplicados.length+1;
    const porPedido=Math.round(total/n);
    setCostoOverride(porPedido);
    if(onSaveMultiple)onSaveMultiple(duplicados.map(d=>({...d,importeOverride:porPedido})));
    setDividido(true);
  };
  const [guardando,setGuardando]=useState(false);
  const audit=mkAudit(sesion);
  const transAsignado=e.trans&&e.trans!==envio.trans;
  // Si el envío ya fue despachado y se cambia fecha/turno/logística → marcar reprogramado
  const esReprogramado=envio.despachado&&(e.fecha!==envio.fecha||e.turno!==envio.turno||e.trans!==envio.trans);
  const nroSegCambiado=e.nroSeguimiento&&e.nroSeguimiento!==(envio.nroSeguimiento||"");
  const nroSegDuplicado=nroSegCambiado&&envios.some(o=>o.id!==envio.id&&o.nroSeguimiento===e.nroSeguimiento);
  const handleSave=()=>{
    // Qué cambió el usuario en este panel (contra la foto de apertura). Todo lo demás se toma del dato vivo (envio),
    // así un panel abierto hace rato no pisa bultos/armado/fecha que cambiaron mientras tanto desde otra pantalla.
    const base=baseRef.current;
    const cambios={};
    Object.keys(e).forEach(k=>{if(JSON.stringify(e[k])!==JSON.stringify(base[k]))cambios[k]=e[k];});
    const cambiaTrans=cambios.trans!==undefined&&cambios.trans!==envio.trans;
    const asignaTrans=cambiaTrans&&!!cambios.trans;
    const reprog=!!envio.despachado&&((cambios.fecha!==undefined&&cambios.fecha!==envio.fecha)||(cambios.turno!==undefined&&cambios.turno!==envio.turno)||cambiaTrans);
    if(envio.despachado&&envio.trans&&cambiaTrans&&!esAdmin&&!puedeReasignarDespachado(sesion)){alert(MSG_DESPACHADO_BLOQ);return;}
    if(nroSegDuplicado){alert("⚠️ Ese nro. de seguimiento ya está asignado a otro envío. Cada nro. es único.");return;}
    if(e.envioTransporte){const tt=e.envioTransporte,dd=tt.destino||{};aprenderCp(dd.cp,dd.partido,dd.provincia);aprenderCp(tt.cp,tt.partido,"");}
    else aprenderCp(e.cp,e.partido,e.provincia);
    setGuardando(true);onSave({...envio,...cambios,
    ...(costoOverride!==(envio.importeOverride||null)?{importeOverride:costoOverride||null}:{}),
    ...(reprog?{reprogramado:true}:{}),
    ...(audit?{ultimaEdicionPor:audit}:{}),
    ...(asignaTrans&&audit?{asignadoPor:audit}:{}),
    ...(asignaTrans&&!envio.loteImportacion?{loteImportacion:new Date().toISOString()}:{}),
    ...(costoOverride!==null&&costoOverride!==(envio.importeOverride||null)&&audit?{importeEditadoPor:audit}:{})});}
  const logActivas=Object.entries(lc).filter(([,v])=>v.activa).map(([k])=>k);
  const bloqueaReasignar=!!(envio.despachado&&envio.trans&&!esAdmin&&!puedeReasignarDespachado(sesion));
  const handleTrans=l=>{
    if(bloqueaReasignar){alert(MSG_DESPACHADO_BLOQ);return;}
    const t=e.trans===l?"":l;setE(p=>({...p,trans:t,estado:t?"asignado":(p.estado==="cancelado"?"cancelado":"sin_asignar")}));};
  // Cuando un envío ya despachado pasa a Cancelado, se marca devolucionPendiente + Sin cargo en liq.
  const handleEstado=v=>{
    if(v==="cancelado"&&envio.despachado){
      setE(p=>({...p,estado:v,devolucionPendiente:true,estadoLiq:"cancelado_liq"}));
    } else {
      set("estado",v);
    }
  };
  const esTN = e.origen === "Tienda Nube";
  const confirmado=envio.estadoPago==="confirmado"||envio.estadoPago==="abonado";
  const bloqueado=confirmado&&!esAdmin;
  const handleConfirmar=()=>onSave({...e,importeOverride:costoOverride||null,estadoPago:"confirmado",estadoPagoFecha:fechaHoy()});
  const handleDesconfirmar=()=>onSave({...e,importeOverride:costoOverride||null,estadoPago:envio.estadoPago==="abonado"?"confirmado":null,estadoPagoFecha:null});
  const pagoOk = puedeAsignar(e);
  const autorizarCC=()=>setE(p=>({...p,pagoEstado:"cuenta_corriente"}));
  // Solo admin: saca el pedido de Cuenta Corriente. Si el pago era en efectivo vuelve a cobro en efectivo; si no, a "pago pendiente".
  const desactivarCC=()=>{
    const efectivo=String(e.formaPago||"").toUpperCase().includes("EFECTIVO");
    if(!window.confirm(efectivo?"¿Sacar este pedido de Cuenta Corriente? Vuelve a cobro en efectivo. Después tocá Guardar.":"¿Sacar este pedido de Cuenta Corriente? Queda con pago pendiente. Después tocá Guardar."))return;
    setE(p=>({...p,pagoEstado:efectivo?"pagado":"pendiente",esCC:false,importeCC:0,...(efectivo?{cobranza:p.importeOrden||p.cobranza||null}:{})}));
  };
  const cambiarEfectivoACC=()=>setE(p=>({...p,pagoEstado:"cuenta_corriente",cobranza:null,importeCC:p.importeCC||p.importeOrden||0}));
  return(
    <div style={{background:"#12172a",border:"1px solid #6366f1",borderRadius:"12px",padding:"0.9rem 1rem",marginTop:"2px"}}>

      {/* Datos de origen — solo lectura para TN, editable para Manual/ML */}
      {esTN ? (
        <div style={{...S.card,padding:"0.65rem 1rem",marginBottom:"0.75rem",background:"#0d1119",border:"1px solid #1e2535"}}>
          <div style={{color:"#6366f1",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"6px"}}>Datos de Tienda Nube</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"0.35rem 1rem",fontSize:"0.78rem"}}>
            {e.clienteNombre&&<div><span style={{color:"#6b7280"}}>Cliente: </span><span style={{color:"#e5e7eb"}}>{e.clienteNombre}</span></div>}
            {e.telefono&&<div><span style={{color:"#6b7280"}}>Tel: </span><span style={{color:"#e5e7eb"}}>{e.telefono}</span></div>}
            {e.formaPago&&<div><span style={{color:"#6b7280"}}>Pago: </span><span style={{color:"#e5e7eb"}}>{e.formaPago}</span></div>}
            {e.importeOrden>0&&<div><span style={{color:"#6b7280"}}>Total orden: </span><span style={{color:"#10b981",fontWeight:700}}>${Number(e.importeOrden).toLocaleString("es-AR")}</span></div>}
          </div>
          {e.notasCliente&&<div style={{marginTop:"6px",padding:"5px 8px",background:"#12172a",borderRadius:"6px",fontSize:"0.75rem",color:"#9ca3af",fontStyle:"italic"}}>
            <span style={{color:"#6b7280",fontStyle:"normal",fontWeight:700,fontSize:"0.62rem",textTransform:"uppercase"}}>Notas del cliente: </span>{e.notasCliente}
          </div>}
          {e.linkTN&&<a href={e.linkTN} target="_blank" rel="noreferrer" style={{display:"inline-block",marginTop:"6px",fontSize:"0.7rem",color:"#6366f1",textDecoration:"none"}}>Ver orden en Tienda Nube →</a>}
        </div>
      ) : (
        <div style={{...S.card,padding:"0.65rem 1rem",marginBottom:"0.75rem",background:"#0d1119",border:"1px solid #1e2535"}}>
          <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"8px"}}>Cliente</div>
          <div style={{marginBottom:"0.5rem"}}>
            <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Nombre</div>
            <input value={e.clienteNombre||e.destinatario||""} onChange={ev=>set("clienteNombre",ev.target.value)} style={{...S.input,width:"100%",fontSize:"0.8rem"}} placeholder="Nombre del destinatario"/>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"0.5rem",marginTop:"0.5rem"}}>
            <div>
              <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Venta ML</div>
              <input value={e.nroVentaML||""} onChange={ev=>set("nroVentaML",ev.target.value)} style={{...S.input,width:"100%",fontSize:"0.8rem",color:"#f59e0b",fontWeight:600}} placeholder={envio.id||"Nro venta ML"}/>
            </div>
            <div>
              <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Nro. seguimiento</div>
              <input value={e.nroSeguimiento||""} onChange={ev=>set("nroSeguimiento",ev.target.value)} style={{...S.input,width:"100%",fontSize:"0.8rem",borderColor:nroSegDuplicado?"#f97316":undefined}} placeholder="Nro de tracking"/>
              {nroSegDuplicado&&<div style={{color:"#f97316",fontSize:"0.65rem",marginTop:"2px"}}>⚠ Ya asignado a otro envío</div>}
            </div>
          </div>
          <div style={{marginTop:"0.5rem"}}>
            <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Teléfono</div>
            <input value={e.telefono||""} onChange={ev=>set("telefono",ev.target.value)} style={{...S.input,width:"100%",fontSize:"0.8rem"}} placeholder="Nro de teléfono"/>
          </div>
        </div>
      )}

      {/* Bloque pago pendiente — solo TN */}
      {esTN && e.pagoEstado === "pendiente" && (
        <div style={{background:"#1c0a00",border:"1px solid #fb923c",borderRadius:"10px",padding:"0.65rem 1rem",marginBottom:"0.75rem",display:"flex",alignItems:"center",gap:"0.75rem",flexWrap:"wrap"}}>
          <span style={{fontSize:"1.1rem"}}>⚠️</span>
          <div style={{flex:1}}>
            <div style={{color:"#fb923c",fontWeight:700,fontSize:"0.85rem"}}>Pago pendiente de acreditacion</div>
            <div style={{color:"#9ca3af",fontSize:"0.72rem",marginTop:"2px"}}>El pago no fue confirmado. Podés esperar o autorizar la entrega igualmente.</div>
          </div>
          {puedeVer(sesion,"accion_autorizarcc")
            ?<button onClick={autorizarCC} style={{...S.btn(true,"#7c3aed"),padding:"0.35rem 0.9rem",fontSize:"0.72rem",whiteSpace:"nowrap"}}>Autorizar — Cta. Corriente</button>
            :<span style={{fontSize:"0.68rem",color:"#6b7280",fontStyle:"italic",whiteSpace:"nowrap"}}>No tenés permiso para autorizar</span>}
        </div>
      )}
      {esTN && e.pagoEstado === "cuenta_corriente" && (
        <div style={{background:"#130d2a",border:"1px solid #a78bfa",borderRadius:"10px",padding:"0.5rem 1rem",marginBottom:"0.75rem",display:"flex",alignItems:"center",gap:"0.5rem"}}>
          <span style={{color:"#a78bfa",fontWeight:700,fontSize:"0.82rem"}}>✓ Autorizado como Cuenta Corriente</span>
          {esAdmin&&<button onClick={desactivarCC} style={{...S.btn(false),marginLeft:"auto",padding:"0.3rem 0.8rem",fontSize:"0.72rem",color:"#f87171",border:"1px solid #7f1d1d",whiteSpace:"nowrap"}}>Desactivar Cta. Corriente</button>}
        </div>
      )}
      {esTN && e.pagoEstado === "pagado" && e.cobranza > 0 && (
        <div style={{background:"#111a10",border:"1px solid #4d7c0f",borderRadius:"10px",padding:"0.65rem 1rem",marginBottom:"0.75rem",display:"flex",alignItems:"center",gap:"0.75rem",flexWrap:"wrap"}}>
          <span style={{fontSize:"1.1rem"}}>💵</span>
          <div style={{flex:1}}>
            <div style={{color:"#a3e635",fontWeight:700,fontSize:"0.85rem"}}>Cobro en efectivo — ${Number(e.cobranza).toLocaleString("es-AR")}</div>
            <div style={{color:"#9ca3af",fontSize:"0.72rem",marginTop:"2px"}}>¿El cliente tiene cuenta corriente? Podés reclasificar este pedido.</div>
          </div>
          {puedeVer(sesion,"accion_autorizarcc")
            ?<button onClick={cambiarEfectivoACC} style={{...S.btn(true,"#7c3aed"),padding:"0.35rem 0.9rem",fontSize:"0.72rem",whiteSpace:"nowrap"}}>Cambiar a Cta. Corriente</button>
            :<span style={{fontSize:"0.68rem",color:"#6b7280",fontStyle:"italic",whiteSpace:"nowrap"}}>No tenés permiso para cambiar</span>}
        </div>
      )}

      {/* Banner reprogramado */}
      {envio.reprogramado&&(
        <div style={{background:"#1c1500",border:"1px solid #78350f",borderRadius:"10px",padding:"0.5rem 1rem",marginBottom:"0.75rem",display:"flex",alignItems:"center",gap:"0.6rem"}}>
          <span style={{fontSize:"1.1rem"}}>⟳</span>
          <div style={{flex:1}}>
            <div style={{color:"#fbbf24",fontWeight:700,fontSize:"0.85rem"}}>Envío reprogramado</div>
            <div style={{color:"#9ca3af",fontSize:"0.72rem",marginTop:"2px"}}>Este envío fue despachado y luego se modificó su fecha, turno o logística.</div>
          </div>
          {esAdmin&&<button onClick={()=>{if(window.confirm("¿Quitar la marca de reprogramado de este envío?"))onSave({...envio,reprogramado:false});}} style={{...S.btnSm(false,"#f59e0b"),fontSize:"0.72rem",whiteSpace:"nowrap"}}>Quitar marca</button>}
        </div>
      )}

      {/* Banner confirmado/abonado */}
      {confirmado&&(
        <div style={{background:envio.estadoPago==="abonado"?"#041f14":"#0f0b2a",border:"1px solid "+(envio.estadoPago==="abonado"?"#065f46":"#4c1d95"),borderRadius:"8px",padding:"0.5rem 1rem",marginBottom:"0.65rem",display:"flex",alignItems:"center",justifyContent:"space-between",gap:"0.5rem"}}>
          <div>
            <div style={{color:envio.estadoPago==="abonado"?"#34d399":"#a78bfa",fontWeight:700,fontSize:"0.82rem"}}>{envio.estadoPago==="abonado"?"✓ Abonado a la logística":"🔒 Confirmado — envío anclado"}</div>
            {!esAdmin&&<div style={{color:"#4b5563",fontSize:"0.68rem",marginTop:"2px"}}>Solo administradores pueden modificar este envío</div>}
          </div>
          {esAdmin&&<button onClick={handleDesconfirmar} style={{...S.btnSm(false),color:"#f59e0b",borderColor:"#78350f",fontSize:"0.7rem",flexShrink:0}}>↩ Desconfirmar</button>}
        </div>
      )}
      {/* Wrapper de bloqueo */}
      <div style={{opacity:bloqueado?0.45:1,pointerEvents:bloqueado?"none":"auto"}}>
      {/* Costo logística editable */}
      <div style={{display:"flex",alignItems:"center",gap:"0.6rem",marginBottom:"0.65rem",flexWrap:"wrap"}}>
        <span style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase"}}>Costo logística:</span>
        {editandoCosto?(
          <div style={{display:"flex",alignItems:"center",gap:"4px"}}>
            <span style={{fontSize:"0.8rem",color:"#6b7280"}}>$</span>
            <input autoFocus type="number" value={costoOverride!==null?costoOverride:costoBase} onChange={ev=>setCostoOverride(parseFloat(ev.target.value)||0)}
              onBlur={()=>setEditandoCosto(false)} onKeyDown={ev=>{if(ev.key==="Enter")setEditandoCosto(false);if(ev.key==="Escape"){setCostoOverride(null);setEditandoCosto(false);}}}
              style={{...S.input,width:"90px",padding:"2px 8px",fontSize:"0.82rem",fontWeight:700}}/>
            {costoOverride!==null&&<button onClick={()=>{setCostoOverride(null);setEditandoCosto(false);}} style={{fontSize:"0.68rem",color:"#6b7280",background:"none",border:"none",cursor:"pointer",padding:"0 4px"}}>↩ base</button>}
          </div>
        ):(
          <button onClick={()=>setEditandoCosto(true)} style={{display:"flex",alignItems:"center",gap:"4px",background:"none",border:"0.5px solid #252d40",borderRadius:"6px",padding:"2px 8px",cursor:"pointer"}}>
            <span style={{fontSize:"0.82rem",fontWeight:700,color:costoOverride!==null?"#fbbf24":"#10b981"}}>{costoMostrar>0?"$"+Math.round(costoMostrar).toLocaleString("es-AR"):"—"}</span>
            {costoOverride!==null&&<span style={{fontSize:"0.62rem",color:"#fbbf24",opacity:.7}}>*</span>}
            <span style={{fontSize:"0.65rem",color:"#374151",marginLeft:"2px"}}>✏</span>
          </button>
        )}
        {costoBase>0&&costoOverride!==null&&<span style={{fontSize:"0.68rem",color:"#4b5563"}}>base: ${Math.round(costoBase).toLocaleString("es-AR")}</span>}
      </div>
      {/* ===== SECCIÓN ENTREGA ===== */}
      <div style={{marginBottom:"0.75rem"}}>
        <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"8px",borderBottom:"1px solid #1e2535",paddingBottom:"4px"}}>Entrega</div>

        {/* Logística + Turno */}
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"0.6rem 1rem",marginBottom:"0.6rem",opacity:(esTN&&e.pagoEstado==="pendiente")?0.35:1,pointerEvents:(esTN&&e.pagoEstado==="pendiente")?"none":"auto"}}>
          <div>
            <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>Logistica</div>
            <div style={{display:"flex",gap:"3px",flexWrap:"wrap",opacity:bloqueaReasignar?0.5:1}}>{logActivas.map(l=><button key={l} onClick={()=>handleTrans(l)} style={S.chip(e.trans===l,lc[l].color,lc[l].bg)}>{l}</button>)}</div>
            {bloqueaReasignar&&<div style={{color:"#f59e0b",fontSize:"0.68rem",marginTop:"4px"}}>🔒 Envío despachado: la logística solo la puede cambiar el administrador o un usuario habilitado.</div>}
          </div>
          <div>
            <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>Turno</div>
            <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>{TURNOS.map(t=>{const tc=TURNO_C[t]||{c:"#a78bfa",bg:"#130d2a"};return <button key={t} onClick={()=>set("turno",e.turno===t?"":t)} style={S.chip(e.turno===t,tc.c,tc.bg)}>{t}</button>;})}</div>
          </div>
        </div>

        {/* Fecha + Estado */}
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"0.6rem 1rem",marginBottom:"0.6rem"}}>
          <div>
            <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>Fecha entrega</div>
            <div style={{display:"flex",gap:"3px",flexWrap:"wrap",alignItems:"center"}}>
              <button onClick={()=>set("fecha",fechaHoy())} style={S.btnSm(e.fecha===fechaHoy(),"#6366f1")}>Hoy</button>
              <button onClick={()=>set("fecha",fechaManana())} style={S.btnSm(e.fecha===fechaManana(),"#6366f1")}>Manana</button>
              <input type="date" value={e.fecha||""} onChange={ev=>set("fecha",ev.target.value)} style={{...S.input,padding:"2px 6px",fontSize:"0.72rem",height:"24px",width:"120px"}}/>
            </div>
          </div>
          <div>
            <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>Estado</div>
            <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>{Object.entries(ESTADO_C).map(([k,v])=><button key={k} onClick={()=>handleEstado(k)} style={S.chip(e.estado===k,v.t,v.bg)}>{v.label}</button>)}</div>
          </div>
        </div>

        {/* Bultos */}
        <div style={{marginBottom:"0.6rem"}}>
          <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>Bultos</div>
          <div style={{display:"flex",gap:"8px",alignItems:"center"}}>
            <input type="number" min="1" value={e.bultos||""} onChange={ev=>{
              const v=parseInt(ev.target.value);
              set("bultos",v>0?v:0);
              if(v>0&&e.origen!=="ML"&&!e.preparado) set("preparado",true);
            }} placeholder="Ingresá cantidad..." style={{...S.input,width:"140px",padding:"4px 10px"}}/>
            {e.origen!=="ML"&&e.preparado&&<span style={{color:"#10b981",fontSize:"0.72rem",fontWeight:700}}>✓ Preparado</span>}
          </div>
        </div>

        {e.envioTransporte?(()=>{
          // Envío por transporte: datos del transporte (dónde deja el pedido la logística) y dirección del cliente (destinatario del rótulo)
          const t=e.envioTransporte,d=t.destino||{};
          const upd=(pt,pd)=>setE(p=>{
            const nt={...p.envioTransporte,...pt,destino:{...(p.envioTransporte.destino||{}),...(pd||{})}};
            return{...p,envioTransporte:nt,direccion:String(nt.nombre||"").toUpperCase()+" - "+(nt.dirDespacho||""),localidad:nt.partido||"",partido:nt.partido||"",cp:nt.cp||""};
          });
          const lbl={color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"};
          const inp={...S.input,padding:"3px 8px",fontSize:"0.78rem",width:"100%"};
          return(
            <div style={{display:"flex",flexDirection:"column",gap:"10px"}}>
              <div style={{background:"#0a1a2a",border:"1px solid #0c4a6e",borderRadius:"8px",padding:"8px 10px"}}>
                <div style={{...lbl,color:"#38bdf8",marginBottom:"6px"}}>Transporte</div>
                <div style={{display:"flex",gap:"6px",alignItems:"center",flexWrap:"wrap",marginBottom:"6px"}}>
                  <input value={t.nombre||""} onChange={ev=>upd({nombre:ev.target.value.toUpperCase()})} placeholder="Transporte" style={{...inp,flex:1,minWidth:"140px",width:"auto"}}/>
                  <button onClick={()=>upd({entrega:"sucursal"})} style={S.btnSm(t.entrega!=="domicilio","#38bdf8")}>A sucursal</button>
                  <button onClick={()=>upd({entrega:"domicilio"})} style={S.btnSm(t.entrega==="domicilio","#38bdf8")}>A domicilio</button>
                </div>
                <div style={lbl}>Dirección de despacho</div>
                <input value={t.dirDespacho||""} onChange={ev=>upd({dirDespacho:ev.target.value})} placeholder="Donde la logística deja el pedido" style={{...inp,marginBottom:"6px"}}/>
                <div style={{display:"flex",gap:"6px"}}>
                  <div style={{flex:1}}><div style={lbl}>Partido</div><input value={t.partido||""} onChange={ev=>upd({partido:ev.target.value})} style={inp}/></div>
                  <div style={{width:"90px"}}><div style={lbl}>CP</div><input value={t.cp||""} onChange={ev=>{const v=ev.target.value;const p=cpAPartido(v);upd({cp:v,...(p?{partido:p}:{})});}} style={inp}/></div>
                </div>
              </div>
              <div>
                <div style={lbl}>Dirección del cliente (destinatario)</div>
                <textarea value={d.direccion||""} onChange={ev=>upd({},{direccion:ev.target.value})} placeholder="Calle, número, piso/dpto" style={{...S.input,display:"block",width:"100%",height:"46px",resize:"vertical",fontSize:"0.8rem",marginBottom:"6px"}}/>
                <div style={{display:"flex",gap:"6px",flexWrap:"wrap"}}>
                  <div style={{flex:1,minWidth:"110px"}}><div style={lbl}>Localidad</div><input value={d.localidad||""} onChange={ev=>upd({},{localidad:ev.target.value})} style={inp}/></div>
                  <div style={{flex:1,minWidth:"110px"}}><div style={lbl}>Ciudad</div><input value={d.ciudad||""} onChange={ev=>upd({},{ciudad:ev.target.value})} style={inp}/></div>
                  <div style={{flex:1,minWidth:"110px"}}><div style={lbl}>Partido</div><input value={d.partido||""} onChange={ev=>upd({},{partido:ev.target.value})} style={inp}/></div>
                  <div style={{width:"84px"}}><div style={lbl}>CP</div><input value={d.cp||""} onChange={ev=>{const v=ev.target.value;const p=cpAPartido(v),pv=provinciaDeCp(v);upd({},{cp:v,...(p?{partido:p}:{}),...(pv?{provincia:pv}:{})});}} style={inp}/></div>
                  <div style={{flex:1,minWidth:"130px"}}><div style={lbl}>Provincia</div><input list="lista-provincias-ed" value={d.provincia||""} onChange={ev=>upd({},{provincia:ev.target.value})} style={inp}/></div>
                </div>
              </div>
            </div>
          );
        })():(
        <div style={{marginBottom:"0"}}>
          <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>Dirección</div>
          <textarea value={e.direccion||""} onChange={ev=>set("direccion",ev.target.value)} placeholder="Calle, número..." style={{...S.input,display:"block",width:"100%",height:"48px",resize:"vertical",fontSize:"0.8rem"}}/>
          <div style={{display:"flex",gap:"6px",marginTop:"4px"}}>
            <input value={e.localidad||""} onChange={ev=>set("localidad",ev.target.value)} placeholder="Barrio/Localidad" style={{...S.input,flex:1,padding:"3px 8px",fontSize:"0.75rem"}}/>
            <input value={e.partido||""} onChange={ev=>set("partido",ev.target.value)} placeholder="Partido" style={{...S.input,flex:1,padding:"3px 8px",fontSize:"0.75rem"}}/>
            <input value={e.cp||""} onChange={ev=>{const v=ev.target.value;const pa=cpAPartido(v),pv=provinciaDeCp(v);setE(p=>({...p,cp:v,...(pa?{partido:pa}:{}),...(pv?{provincia:pv}:{})}));}} placeholder="CP" style={{...S.input,width:"70px",padding:"3px 8px",fontSize:"0.75rem"}}/>
            <input list="lista-provincias-ed" value={e.provincia||""} onChange={ev=>set("provincia",ev.target.value)} placeholder="Provincia" style={{...S.input,flex:1,padding:"3px 8px",fontSize:"0.75rem"}}/>
          </div>
        </div>

        )}
        <datalist id="lista-provincias-ed">{PROVINCIAS_AR.map(p=><option key={p} value={p}/>)}</datalist>
      </div>

      {/* Datos FLEX — solo ML */}
      {e.origen==="ML"&&(
        <div style={{marginBottom:"0.65rem",background:"#0d1119",border:"1px solid #1a3008",borderRadius:"10px",padding:"0.65rem 1rem"}}>
          <div style={{color:"#84cc16",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"8px"}}>Datos de la etiqueta FLEX</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"0.35rem 1rem",marginBottom:"8px",fontSize:"0.78rem"}}>
            {e.destinatario&&<div style={{gridColumn:"1/-1"}}><span style={{color:"#6b7280"}}>Destinatario: </span><span style={{color:"#e5e7eb",fontWeight:600}}>{e.destinatario}</span></div>}
            {e.tipoEntrega&&<div><span style={{background:e.tipoEntrega==="COMERCIAL"?"#0c1a40":"#0a1a0a",color:e.tipoEntrega==="COMERCIAL"?"#38bdf8":"#86efac",border:"1px solid "+(e.tipoEntrega==="COMERCIAL"?"#38bdf8":"#86efac"),borderRadius:"4px",padding:"1px 8px",fontSize:"0.7rem",fontWeight:700}}>{e.tipoEntrega}</span></div>}
          </div>
          <div>
            <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>Referencia / instrucciones</div>
            <textarea value={e.referencia||""} onChange={ev=>set("referencia",ev.target.value)} placeholder="Indicaciones de entrega..." style={{...S.input,display:"block",width:"100%",height:"52px",resize:"vertical",fontSize:"0.78rem"}}/>
          </div>
        </div>
      )}

      {/* ===== SECCIÓN COBRANZA ===== */}
      <div style={{marginBottom:"0.75rem"}}>
        <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"8px",borderBottom:"1px solid #1e2535",paddingBottom:"4px"}}>Cobranza</div>

        {/* Toggle Cobranza + CC */}
        <div style={{marginBottom:"0.5rem"}}>
          <div style={{display:"flex",gap:"3px",alignItems:"center",flexWrap:"wrap"}}>
            {!e.esCC&&<>
              <button onClick={()=>set("cobranza",e.cobranza!==null?null:0)} style={S.btnSm(e.cobranza!==null,"#f59e0b")}>{e.cobranza!==null?"Activa":"Agregar"}</button>
              {e.cobranza!==null&&<input type="number" placeholder="Monto" value={e.cobranza||""} onChange={ev=>set("cobranza",parseFloat(ev.target.value)||0)} style={{...S.input,width:"120px",padding:"3px 8px",fontSize:"0.8rem"}}/>}
            </>}
            <button onClick={()=>{if(e.esCC){setE(p=>({...p,esCC:false,importeCC:0}));}else{setE(p=>({...p,esCC:true,importeCC:0,cobranza:null}));}}} style={S.btnSm(e.esCC,"#a78bfa")}>CC</button>
            {e.esCC&&<input type="number" placeholder="Importe CC" value={e.importeCC||""} onChange={ev=>setE(p=>({...p,importeCC:parseFloat(ev.target.value)||0}))} style={{...S.input,width:"120px",padding:"3px 8px",fontSize:"0.8rem"}}/>}
          </div>
        </div>

        {/* Nro Factura */}
        <div style={{marginBottom:"0.5rem"}}>
          <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>Nro. Factura</div>
          <input value={e.nroFactura||""} onChange={ev=>set("nroFactura",ev.target.value)} placeholder="ej. FA-00001" style={{...S.input,width:"100%",fontSize:"0.8rem"}}/>
        </div>

        {/* Retiro */}
        <div style={{marginBottom:"0.5rem"}}>
          <button onClick={()=>set("retiro",e.retiro!==null?null:"")} style={S.btnSm(e.retiro!==null,"#f97316")}>Retiro</button>
          {e.retiro!==null&&<textarea value={e.retiro||""} onChange={ev=>set("retiro",ev.target.value)} placeholder="Que tiene que retirar..." style={{...S.input,display:"block",width:"100%",marginTop:"4px",height:"42px",resize:"vertical",fontSize:"0.8rem"}}/>}
        </div>

        {/* Observaciones */}
        <div style={{marginBottom:"0"}}>
          <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>Observaciones</div>
          <textarea value={esTN?(e.notasOrden||""):(e.observaciones||"")} onChange={ev=>set(esTN?"notasOrden":"observaciones",ev.target.value)} placeholder="Notas adicionales..." style={{...S.input,display:"block",width:"100%",height:"52px",resize:"vertical",fontSize:"0.8rem"}}/>
        </div>
      </div>

      {/* Estado de liquidación */}
      {e.trans&&<div style={{marginBottom:"0.65rem"}}>
        <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"6px"}}>Estado de liquidacion</div>
        <div style={{display:"flex",gap:"4px",flexWrap:"wrap"}}>
          {[{k:"normal",l:"Normal",c:"#10b981"},{k:"cancelado_liq",l:"Sin cargo",c:"#f87171"},{k:"no_abonado",l:"No abonado por demora",c:"#f59e0b"}].map(x=>(
            <button key={x.k} onClick={()=>set("estadoLiq",x.k)} style={{...S.btnSm((e.estadoLiq||"normal")===x.k,x.c),padding:"3px 10px",fontSize:"0.72rem"}}>{x.l}</button>
          ))}
        </div>
        {(e.estadoLiq==="cancelado_liq"||e.estadoLiq==="no_abonado")&&(
          <textarea value={e.notaLiq||""} onChange={ev=>set("notaLiq",ev.target.value)} placeholder="Motivo..." style={{...S.input,display:"block",width:"100%",marginTop:"6px",height:"38px",resize:"vertical",fontSize:"0.78rem"}}/>
        )}
      </div>}

      {/* Etiquetas por bulto */}
      {(e.bultos>0||e.origen==="Manual")&&<div style={{marginBottom:"0.65rem",display:"flex",alignItems:"center",justifyContent:"space-between"}}>
        <div style={{color:"#6b7280",fontSize:"0.72rem"}}>{e.bultos||1} bulto{(e.bultos||1)>1?"s":""}{e.trans?" — "+e.trans:""}</div>
        {puedeVer(sesion,"accion_imprimir")&&<button onClick={()=>imprimirEtiquetas(e,lc)} style={{...S.btnSm(false),color:"#6366f1",border:"1px solid #6366f1",padding:"3px 12px",fontSize:"0.72rem"}}>🖨 Imprimir etiquetas</button>}
        {(sesion?.rol==="admin"||sesion?.rol==="colaborador")&&e.preparado&&(e.origen!=="ML"||(e.bultos||1)>1)&&<span style={{display:"inline-flex",alignItems:"center",gap:"4px"}}>
          <select value={bultoReimp} onChange={ev=>setBultoReimp(ev.target.value)} style={{...S.input,width:"auto",padding:"2px 6px",fontSize:"0.72rem"}}>
            <option value="todos">Todos los bultos</option>
            {Array.from({length:Math.max(1,e.bultos||1)},(_,i)=><option key={i+1} value={String(i+1)}>Bulto {i+1}</option>)}
          </select>
          <button onClick={()=>{
            const n=Math.max(1,envio.bultos||1);
            const lista=bultoReimp==="todos"?undefined:[Number(bultoReimp)];
            if(!window.confirm("¿Reimprimir "+(lista?"el bulto "+lista[0]+" de "+n:"las "+n+" etiqueta"+(n>1?"s":""))+"? Se registra la reimpresión."))return;
            imprimirEtiquetaUmpapel(envio,null,lista);
            setDoc(doc(db,"envios",envio.id),{etiqImpresa:mkEtiqImpresa(envio,n,sesion,true)},{merge:true}).catch(err=>{console.error("etiqImpresa",err);alert("La etiqueta se imprimió pero no se pudo registrar la reimpresión.");});
          }} style={{...S.btnSm(false),color:"#34d399",border:"1px solid #065f46",padding:"3px 12px",fontSize:"0.72rem"}}>🖨 Reimprimir etiquetas Umpapel</button>
        </span>}
        {e.envioTransporte&&puedeVer(sesion,"accion_imprimir")&&<button onClick={()=>imprimirRotulosTransporte(e)} style={{...S.btnSm(false),color:"#38bdf8",border:"1px solid #38bdf8",padding:"3px 12px",fontSize:"0.72rem"}}>🏷 Rótulos transporte</button>}
      </div>}

      {/* Nota interna */}
      <div style={{marginBottom:"0.65rem"}}>
        <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>Nota interna</div>
        <textarea value={e.nota||""} onChange={ev=>set("nota",ev.target.value)} placeholder="Nota interna sobre este envio..." style={{...S.input,display:"block",width:"100%",height:"44px",resize:"vertical",fontSize:"0.8rem"}}/>
      </div>
      </div>{/* fin wrapper bloqueo */}
      {/* Auditoría */}
      {(envio.creadoPor||envio.asignadoPor||envio.ultimaEdicionPor||envio.canceladoPor||envio.importeEditadoPor||envio.armadorNombre||envio.despachoPor)&&(
        <div style={{borderTop:"1px solid #1e2535",marginTop:"0.65rem",paddingTop:"0.6rem",display:"flex",flexWrap:"wrap",gap:"6px 20px"}}>
          {[
            {label:"Creado por",data:envio.creadoPor},
            {label:"Asignado por",data:envio.asignadoPor},
            {label:"Editado por",data:envio.ultimaEdicionPor},
            {label:"Importe editado por",data:envio.importeEditadoPor},
            {label:"Cancelado por",data:envio.canceladoPor},
            {label:"Armado por",data:envio.armadorNombre?{nombre:envio.armadorNombre,fecha:envio.armadoTs}:null},
            {label:"Despachado por",data:envio.despachoPor?{nombre:envio.despachoPor,fecha:envio.despachoTs}:null},
          ].filter(x=>x.data).map(x=>(
            <div key={x.label} style={{display:"flex",alignItems:"center",gap:"5px"}}>
              <span style={{color:"#6b7280",fontSize:"0.68rem",fontWeight:700,textTransform:"uppercase",letterSpacing:"0.04em"}}>{x.label}:</span>
              <span style={{color:"#e2e8f0",fontSize:"0.75rem",fontWeight:700}}>{x.data.nombre}</span>
              <span style={{color:"#4b5563",fontSize:"0.68rem"}}>{x.data.fecha?new Date(x.data.fecha).toLocaleString("es-AR",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"}):""}</span>
            </div>
          ))}
        </div>
      )}
      <div style={{display:"flex",gap:"0.5rem",justifyContent:"flex-end",flexWrap:"wrap",marginTop:"0.5rem"}}>
        <button onClick={onClose} style={S.btn(false)}>Cancelar</button>
        {!bloqueado&&<button onClick={handleSave} disabled={guardando} style={{...S.btn(true),background:"linear-gradient(135deg,#6366f1,#8b5cf6)",opacity:guardando?0.7:1,display:"flex",alignItems:"center",gap:"6px"}}>{guardando&&<span style={{width:"10px",height:"10px",border:"2px solid #a5b4fc",borderTopColor:"transparent",borderRadius:"50%",display:"inline-block",animation:"spin 0.7s linear infinite"}}/>}{guardando?"Guardando...":"Guardar"}</button>}
      </div>
    </div>
  );
}

function TabEnvios({envios,setEnvios,zc,lc,onReasignar,esAdmin=false,sesion=null,mostrarResumenFlex=false,facturaClientes={},mlTarifas={}}){
  const [copiadoIds,setCopiadoIds]=useState(0);
  const hoy=fechaHoy();
  const [modFecha,setModFecha]=useState("hoy");
  const [rangoD,setRangoD]=useState(hoy);
  const [rangoH,setRangoH]=useState(hoy);
  const [filTrans,setFilTrans]=useState("TODOS");
  const [filEstado,setFilEstado]=useState("no_cancelado");
  const [filZona,setFilZona]=useState("TODAS");
  const [filTurno,setFilTurno]=useState("TODOS");
  const [filOrigen,setFilOrigen]=useState("TODOS");
  const [filTipoEntrega,setFilTipoEntrega]=useState("TODOS");
  const [soloReprog,setSoloReprog]=useState(false);
  const [soloSinEtiqueta,setSoloSinEtiqueta]=useState(false);
  const [soloSinPreparar,setSoloSinPreparar]=useState(false);
  const [soloSinDespachar,setSoloSinDespachar]=useState(false);
  const [soloSinProcesar,setSoloSinProcesar]=useState(false);
  const [sincTN,setSincTN]=useState(null); // null | "cargando" | texto de resultado
  const sincronizarTN=async()=>{
    setSincTN("cargando");
    try{
      const r=await apiFetch("/api/sync");
      const d=await r.json().catch(()=>({}));
      setSincTN(r.ok?`✓ Actualizado desde TN (${d.actualizados??0} pedidos revisados)`:"⚠ "+(d.error||"No se pudo actualizar"));
    }catch(err){setSincTN("⚠ Error de conexión");}
    setTimeout(()=>setSincTN(null),6000);
  };
  const [busqueda,setBusqueda]=useState("");
  const [editId,setEditId]=useState(null);
  const [seleccionados,setSeleccionados]=useState(new Set());
  const [modoSel,setModoSel]=useState(false);
  const [etiqLogExt,setEtiqLogExt]=useState(false);
  // Histórico: para buscar envíos anteriores a 60 días
  const [enviosHistTab,setEnviosHistTab]=useState(null);
  const [loadingHistTab,setLoadingHistTab]=useState(false);
  const enviosTodos=enviosHistTab!==null?enviosHistTab:envios;
  const cargarHistoricoTab=async()=>{
    setLoadingHistTab(true);
    try{
      const snap=await getDocs(collection(db,"envios"));
      const todos=snap.docs.map(d=>({...d.data(),id:d.id}));
      setEnviosHistTab(todos.filter(e=>mostrarResumenFlex?e.origen==="ML":e.origen!=="ML"));
    }catch(e){console.error(e);}
    setLoadingHistTab(false);
  };
  const tmap=buildTarifaMap(zc);
  const getImp=e=>calcImp(e,tmap,lc,zc);
  const logActivas=Object.entries(lc).filter(([,v])=>v.activa).map(([k])=>k);
  const getRango=()=>{
    if(modFecha==="todos") return{d:"",h:""};
    if(modFecha==="hoy")    return{d:hoy,h:hoy};
    if(modFecha==="ayer")   return{d:fechaAyer(),h:fechaAyer()};
    if(modFecha==="manana") return{d:fechaManana(),h:fechaManana()};
    if(modFecha==="semana") return{d:fechaInicioSemana(),h:fechaFinSemana()};
    return{d:rangoD,h:rangoH};
  };
  const{d:desde,h:hasta}=getRango();
  const filtrados=enviosTodos.filter(e=>{
    const f=e.fecha||e.fechaVenta||"";
    if(desde&&f<desde)return false;
    if(hasta&&f>hasta)return false;
    if(filTrans==="SIN ASIGNAR"&&e.trans)return false;
    if(filTrans!=="TODOS"&&filTrans!=="SIN ASIGNAR"&&e.trans!==filTrans)return false;
    const est=getEstado(e);
    if(filEstado==="no_cancelado"&&est==="cancelado")return false;
    else if(filEstado!=="TODOS"&&filEstado!=="no_cancelado"&&est!==filEstado)return false;
    if(filZona!=="TODAS"&&getZonaMLExt(e.partido,e.cp)!==filZona)return false;
    if(filTurno==="SIN_TURNO"){if(e.turno)return false;}else if(filTurno!=="TODOS"&&e.turno!==filTurno)return false;
    if(filOrigen!=="TODOS"){
      const origenVal=e.origen==="Tienda Nube"?"TN":e.origen==="ML"?"FLEX":e.pvCasoId?"PV":"Manual";
      if(origenVal!==filOrigen)return false;
    }
    if(mostrarResumenFlex&&filTipoEntrega!=="TODOS"){
      if(filTipoEntrega==="SIN_TIPO"){if(e.tipoEntrega)return false;}
      else if(e.tipoEntrega!==filTipoEntrega)return false;
    }
    if(soloReprog&&!e.reprogramado)return false;
    if(soloSinEtiqueta&&(e.origen!=="ML"||/^4\d{10}$/.test(e.nroSeguimiento||"")))return false;
    if(soloSinPreparar&&(e.preparado||e.despachado||!e.trans||e.estado==="cancelado"))return false;
    if(soloSinDespachar&&(e.despachado||e.estado==="cancelado"))return false;
    if(soloSinProcesar&&!(e.origen==="Tienda Nube"&&e.tnEmpaquetado===false&&e.estado!=="cancelado"))return false;
    if(busqueda){const haystack=norm([e.direccion,e.localidad,e.partido,e.cp,e.id,e.clienteNombre,e.nroSeguimiento,e.nroOrdenTN].filter(Boolean).join(" "));const palabras=norm(busqueda).split(/\s+/).filter(Boolean);return palabras.every(p=>haystack.includes(p));}
    return true;
  });
  const activos=filtrados.filter(e=>getEstado(e)!=="cancelado");
  const totalImp=activos.reduce((s,e)=>s+getImp(e),0);
  const sinAsig=filtrados.filter(e=>getEstado(e)==="sin_asignar").length;
  const porTrans=logActivas.map(l =>({l,n:activos.filter(e=>e.trans===l).length,v:activos.filter(e=>e.trans===l).reduce((s,e)=>s+getImp(e),0)})).filter(x =>x.n>0);
  const filtrarPorLogistica=(l)=>setFilTrans(filTrans===l?"TODOS":l);
  const toggleSel=id=>setSeleccionados(p=>{const n=new Set(p);n.has(id)?n.delete(id):n.add(id);return n;});
  const saveEnvio=updated=>{
    const est=getEstado(updated);
    // Guardia defensiva: si sale despachado+cancelado sin devolucionPendiente, marcarlo.
    // Cubre el caso en que handleEstado no fue llamado (bundle viejo, envío ya cancelado antes, etc.)
    const devPend=(updated.despachado&&est==="cancelado"&&!updated.devolucionPendiente)
      ?{devolucionPendiente:true,estadoLiq:updated.estadoLiq||"cancelado_liq"}:{};
    setEnvios(p=>p.map(e=>e.id===updated.id?{...updated,...devPend,estado:est}:e));
    setEditId(null);
  };
  const saveMultipleEnvios=updates=>{setEnvios(p=>p.map(e=>{const u=updates.find(x=>x.id===e.id);return u?{...u,estado:getEstado(u)}:e;}));};

  const [accionMasiva,setAccionMasiva]=useState(null); // {tipo:"fecha"|"turno", valor:""}
  const aplicarAccionMasiva=()=>{
    if(!accionMasiva?.valor)return;
    const campo=accionMasiva.tipo;
    setEnvios(p=>p.map(e=>seleccionados.has(e.id)?{...e,[campo]:accionMasiva.valor}:e));
    setSeleccionados(new Set());setModoSel(false);setAccionMasiva(null);
  };
  const eliminar=async id=>{if(window.confirm("Eliminar este envio?")){await deleteDoc(doc(db,"envios",id));setEnvios(p=>p.filter(e=>e.id!==id));}};
  const eliminarSel=async()=>{if(!window.confirm(`Eliminar ${seleccionados.size} envio(s)?`))return;await Promise.all([...seleccionados].map(id=>deleteDoc(doc(db,"envios",id))));setEnvios(p=>p.filter(e=>!seleccionados.has(e.id)));setSeleccionados(new Set());setModoSel(false);};
  const reasignarSel=()=>{
    let items=envios.filter(e=>seleccionados.has(e.id));
    if(!esAdmin&&!puedeReasignarDespachado(sesion)){
      const bloq=items.filter(e=>e.despachado&&e.trans);
      if(bloq.length){
        alert(`${bloq.length} envío${bloq.length>1?"s":""} ya despachado${bloq.length>1?"s":""} no se pueden reasignar (solo admin o usuario habilitado). Se excluyen de la selección.`);
        items=items.filter(e=>!(e.despachado&&e.trans));
      }
    }
    const sinPagoSel=items.filter(e=>!puedeAsignar(e));
    if(sinPagoSel.length){
      alert(`${sinPagoSel.length} pedido${sinPagoSel.length>1?"s":""} con pago pendiente no se pueden asignar (${sinPagoSel.map(e=>"#"+(e.nroOrdenTN||e.id)).join(", ")}). Se excluyen de la selección.`);
      items=items.filter(e=>puedeAsignar(e));
    }
    if(!items.length)return;
    onReasignar(items);setSeleccionados(new Set());setModoSel(false);};
  const [cancelando,setCancelando]=useState(false);
  const cancelarSel=async()=>{if(!window.confirm(`Cancelar ${seleccionados.size} envio(s)?`))return;setCancelando(true);const auditC=mkAudit(sesion);await Promise.all([...seleccionados].map(id=>setDoc(doc(db,"envios",id),{estado:"cancelado",...(auditC?{canceladoPor:auditC}:{})},{merge:true})));setEnvios(p=>p.map(e=>seleccionados.has(e.id)?{...e,estado:"cancelado"}:e));setSeleccionados(new Set());setModoSel(false);setCancelando(false);};
  // Resumen FLEX hoy (solo cuando mostrarResumenFlex=true)
  const [resumenOpen,setResumenOpen]=useState(true);
  const flexHoy=mostrarResumenFlex?envios.filter(e=>e.trans&&e.estado!=="cancelado"&&(e.fecha||e.fechaVenta||"")===hoy):[];
  const resumenFlex=(()=>{
    if(!mostrarResumenFlex)return{};
    const r={};
    logActivas.forEach(l=>{r[l]={};[...TURNOS,"—"].forEach(t=>{r[l][t]=0;});});
    flexHoy.forEach(e=>{const t=e.turno||"—";if(r[e.trans]&&r[e.trans][t]!==undefined)r[e.trans][t]++;});
    return r;
  })();
  const logsConFlex=mostrarResumenFlex?logActivas.filter(l=>[...TURNOS,"—"].some(t=>resumenFlex[l]?.[t]>0)):[];
  // Resumen NO FLEX hoy (solo cuando !mostrarResumenFlex)
  const noFlexHoy=!mostrarResumenFlex?envios.filter(e=>e.origen!=="ML"&&e.estado!=="cancelado"&&(e.fecha||e.fechaVenta||"")===hoy):[];
  const resumenNoFlex=(()=>{
    if(mostrarResumenFlex)return{};
    const r={sinAsignar:0};
    logActivas.forEach(l=>{r[l]={};[...TURNOS,"—"].forEach(t=>{r[l][t]=0;});});
    noFlexHoy.forEach(e=>{
      const t=e.turno||"—";
      if(e.trans&&r[e.trans]!==undefined)r[e.trans][t]=(r[e.trans][t]||0)+1;
      else if(!e.trans)r.sinAsignar++;
    });
    return r;
  })();
  const logsConNoFlex=!mostrarResumenFlex?logActivas.filter(l=>[...TURNOS,"—"].some(t=>(resumenNoFlex[l]?.[t]||0)>0)):[];
  // Ordenar por nroOrdenTN descendente (mas nuevo arriba)
  const filtradosOrdenados=[...filtrados].sort((a,b)=>{
    const nA=parseInt(a.nroOrdenTN||a.id)||0;
    const nB=parseInt(b.nroOrdenTN||b.id)||0;
    return nB-nA;
  });

  // Badge de origen
  const ORIGEN_C={
    "Tienda Nube":{label:"TN",bg:"#0d1c2e",t:"#38bdf8",border:"#38bdf8"},
    "ML":{label:"FLEX",bg:"#0d1c04",t:"#84cc16",border:"#84cc16"},
    "Manual":{label:"Manual",bg:"#1c1400",t:"#f59e0b",border:"#f59e0b"},
    "2da_visita":{label:"2da visita",bg:"#1c0f00",t:"#fb923c",border:"#fb923c"},
  };
  function origenBadge(e){
    const o=e.origen==="Tienda Nube"?"Tienda Nube":e.origen==="ML"?"ML":e.origen==="2da_visita"?"2da_visita":"Manual";
    const c=ORIGEN_C[o]||{label:o,bg:"#1a1f2e",t:"#6b7280",border:"#252d40"};
    return <span style={{padding:"1px 7px",background:c.bg,color:c.t,borderRadius:"5px",fontSize:"0.65rem",fontWeight:700,border:"1px solid "+c.border,flexShrink:0}}>{c.label}</span>;
  }

  return(
    <div style={{width:"100%",overflow:"hidden",boxSizing:"border-box"}}>
      {etiqLogExt&&<ModalEtiqLogExt envios={enviosTodos.filter(e=>seleccionados.has(e.id))} formato="Express" onClose={()=>setEtiqLogExt(false)}/>}

      {/* ── Filtros + Panel FLEX hoy lado a lado ── */}
      <div style={{display:"flex",gap:"0.7rem",marginBottom:"0.7rem",alignItems:"flex-start"}}>

      <div style={{...S.card,padding:"0.6rem 1rem",flex:1,display:"flex",flexDirection:"column",gap:"6px"}}>
        {/* Fila 1: Fecha + Estado + Origen */}
        <div style={{display:"flex",gap:"6px",alignItems:"center",flexWrap:"wrap"}}>
          <span style={{color:"#4b5563",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",minWidth:"38px"}}>Fecha</span>
          <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>
            {[{k:"todos",l:"Todos"},{k:"hoy",l:"Hoy"},{k:"manana",l:"Manana"},{k:"ayer",l:"Ayer"},{k:"semana",l:"Semana"},{k:"rango",l:"Rango"}].map(x =><button key={x.k} onClick={()=>setModFecha(x.k)} style={S.btnSm(modFecha===x.k)}>{x.l}</button>)}
            {modFecha==="rango"&&<><input type="date" value={rangoD} onChange={e=>setRangoD(e.target.value)} style={{...S.input,padding:"3px 7px",width:"128px",fontSize:"0.75rem"}}/><input type="date" value={rangoH} onChange={e=>setRangoH(e.target.value)} style={{...S.input,padding:"3px 7px",width:"128px",fontSize:"0.75rem"}}/></>}
          </div>
          <span style={{color:"#252d40",fontSize:"0.6rem"}}>|</span>
          <span style={{color:"#4b5563",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",minWidth:"38px"}}>Estado</span>
          <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>
            {[{k:"no_cancelado",l:"Activos"},{k:"TODOS",l:"Todos"},{k:"sin_asignar",l:"Sin asignar"},{k:"asignado",l:"Asignado"},{k:"cancelado",l:"Cancelado"}].map(x =><button key={x.k} onClick={()=>setFilEstado(x.k)} style={S.btnSm(filEstado===x.k,ESTADO_C[x.k]?.t||"#6366f1")}>{x.l}</button>)}
          </div>
          <span style={{color:"#252d40",fontSize:"0.6rem"}}>|</span>
          <span style={{color:"#4b5563",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",minWidth:"38px"}}>Origen</span>
          <div style={{display:"flex",gap:"3px"}}>
            {[{k:"TODOS",l:"Todos",c:"#6366f1"},{k:"TN",l:"TN",c:"#38bdf8"},{k:"Manual",l:"Manual",c:"#f59e0b"},{k:"PV",l:"Post Venta",c:"#10b981"}].map(x=><button key={x.k} onClick={()=>setFilOrigen(x.k)} style={S.btnSm(filOrigen===x.k,x.c)}>{x.l}</button>)}
          </div>
        </div>
        {/* Fila 2: Logistica */}
        <div style={{display:"flex",gap:"6px",alignItems:"center",flexWrap:"wrap",borderTop:"1px solid #252d40",paddingTop:"5px"}}>
          <span style={{color:"#4b5563",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",minWidth:"38px"}}>Logist.</span>
          <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>
            {["TODOS",...logActivas,"SIN ASIGNAR"].map(t =><button key={t} onClick={()=>setFilTrans(t)} style={S.btnSm(filTrans===t,t==="SIN ASIGNAR"?"#f59e0b":lc[t]?.color||"#6366f1")}>{t}</button>)}
          </div>
        </div>
        {/* Fila 3: Zona + Turno + Buscar */}
        <div style={{display:"flex",gap:"6px",alignItems:"center",flexWrap:"wrap",borderTop:"1px solid #252d40",paddingTop:"5px"}}>
          <span style={{color:"#4b5563",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",minWidth:"38px"}}>Zona</span>
          <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>
            {["TODAS",...ZONAS_ML_LIST].map(z=><button key={z} onClick={()=>setFilZona(z)} style={S.btnSm(filZona===z,ZONA_ML_COLOR[z]||"#6366f1")}>{z}</button>)}
          </div>
          <span style={{color:"#252d40",fontSize:"0.6rem"}}>|</span>
          <span style={{color:"#4b5563",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",minWidth:"38px"}}>Turno</span>
          <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>
            {["TODOS",...TURNOS].map(t =><button key={t} onClick={()=>setFilTurno(t)} style={S.btnSm(filTurno===t,"#8b5cf6")}>{t}</button>)}<button onClick={()=>setFilTurno("SIN_TURNO")} style={S.btnSm(filTurno==="SIN_TURNO","#6b7280")}>Sin turno</button>
          </div>
          {mostrarResumenFlex&&<>
            <span style={{color:"#252d40",fontSize:"0.6rem"}}>|</span>
            <span style={{color:"#4b5563",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",minWidth:"38px"}}>Tipo</span>
            <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>
              {[{k:"TODOS",l:"Todos",c:"#6366f1"},{k:"COMERCIAL",l:"COM",c:"#38bdf8"},{k:"RESIDENCIAL",l:"RES",c:"#86efac"},{k:"SIN_TIPO",l:"Sin tipo",c:"#6b7280"}].map(x =><button key={x.k} onClick={()=>setFilTipoEntrega(x.k)} style={S.btnSm(filTipoEntrega===x.k,x.c)}>{x.l}</button>)}
            </div>
          </>}
          <button onClick={()=>setSoloReprog(!soloReprog)} style={{...S.btnSm(soloReprog,"#fbbf24"),marginLeft:mostrarResumenFlex?"0":"auto"}}>⟳ Reprog.</button>
          {mostrarResumenFlex&&<button onClick={()=>setSoloSinEtiqueta(!soloSinEtiqueta)} style={S.btnSm(soloSinEtiqueta,"#f97316")}>⚠ Sin etiqueta</button>}
          <div style={{display:"flex",alignItems:"center",gap:"3px",flexWrap:"wrap",padding:"2px 6px",borderRadius:"8px",background:"#131a2e",border:"1px solid #1e2a4a"}}>
            <span style={{color:"#a5b4fc",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",marginRight:"3px"}}>Estado</span>
            <button onClick={()=>setSoloSinProcesar(v=>!v)} style={S.btnSm(soloSinProcesar,"#9ca3af")} title="Pedidos de Tienda Nube que todavía no se empaquetaron en TN">⏸ Sin procesar</button>
            <button onClick={()=>setSoloSinPreparar(v=>!v)} style={S.btnSm(soloSinPreparar,"#fbbf24")}>📦 Sin preparar</button>
            <button onClick={()=>setSoloSinDespachar(v=>!v)} style={S.btnSm(soloSinDespachar,"#60a5fa")}>🚚 Sin despachar</button>
            {esAdmin&&<button onClick={sincronizarTN} disabled={sincTN==="cargando"} title="Vuelve a leer desde Tienda Nube el estado de empaquetado de los pedidos abiertos" style={{...S.btnSm(false,"#38bdf8"),fontSize:"0.68rem"}}>{sincTN==="cargando"?"⏳ Actualizando…":"🔄 Actualizar desde TN"}</button>}
            {sincTN&&sincTN!=="cargando"&&<span style={{fontSize:"0.68rem",color:sincTN.startsWith("✓")?"#10b981":"#f59e0b"}}>{sincTN}</span>}
            {(soloSinProcesar||soloSinPreparar||soloSinDespachar)&&<button onClick={()=>{setSoloSinProcesar(false);setSoloSinPreparar(false);setSoloSinDespachar(false);}} style={{...S.btnSm(false),color:"#6b7280"}}>Limpiar ✕</button>}
          </div>
          <input value={busqueda} onChange={e=>setBusqueda(e.target.value)} placeholder="🔍 Buscar..." style={{...S.input,width:"190px",marginLeft:mostrarResumenFlex?"auto":"0"}}/>
          {enviosHistTab===null
            ?<button onClick={cargarHistoricoTab} disabled={loadingHistTab} title="Carga toda la historia (antes de 60 días)" style={{...S.btnSm(false),background:"#1e1b4b",borderColor:"#4338ca",color:"#a5b4fc",fontSize:"0.65rem",whiteSpace:"nowrap"}}>{loadingHistTab?"⏳":"🔍 +Histórico"}</button>
            :<span title="Historial completo cargado" style={{fontSize:"0.62rem",color:"#6b7280",whiteSpace:"nowrap"}}>✓ Hist.</span>
          }
          <button onClick={()=>{
            const tmap2=buildTarifaMap(zc);
            const filas=filtradosOrdenados.map((e,i)=>({
              "#":i+1,Origen:e.origen,Estado:getEstado(e),
              NroOrdenTN:e.nroOrdenTN||"",Cliente:e.clienteNombre||"",
              Direccion:e.direccion,Localidad:e.localidad||"",Partido:e.partido,CP:e.cp||"",
              Logistica:lc[e.trans]?.nombreFormal||e.trans||"",Zona:getZonaMLExt(e.partido,e.cp)||"",Turno:e.turno||"",
              Fecha:e.fecha||"",FechaVenta:e.fechaVenta||"",Bultos:e.bultos||1,
              Importe:calcImp(e,tmap2,lc,zc),Cobranza:e.cobranza||"",
              Cambio:e.cambio||"",Retiro:e.retiro||"",Nota:e.nota||"",
              EstadoLiq:e.estadoLiq||"normal",NotaLiq:e.notaLiq||"",
            }));
            exportarXLSX(filas,"envios_"+fechaHoy());
          }} style={{...S.btnSm(false),color:"#10b981",border:"1px solid #10b981",padding:"4px 10px",fontSize:"0.72rem",display:puedeVer(sesion,"accion_exportar")?"":"none"}}>⬇ Excel</button>
          {!mostrarResumenFlex&&<button onClick={async()=>{
            const ids=filtradosOrdenados.map(e=>e.id).join("\n");
            try{await navigator.clipboard.writeText(ids);}
            catch{const ta=document.createElement("textarea");ta.value=ids;document.body.appendChild(ta);ta.select();document.execCommand("copy");document.body.removeChild(ta);}
            setCopiadoIds(filtradosOrdenados.length);setTimeout(()=>setCopiadoIds(0),2500);
          }} style={{...S.btnSm(false),color:"#38bdf8",border:"1px solid #38bdf8",padding:"4px 10px",fontSize:"0.72rem"}}>{copiadoIds?"✓ Copiados "+copiadoIds+" IDs":"📋 Copiar IDs ("+filtradosOrdenados.length+")"}</button>}
        </div>
        {/* Fila 4: Acciones */}
        <div style={{display:"flex",gap:"6px",alignItems:"center",flexWrap:"wrap",borderTop:"1px solid #252d40",paddingTop:"5px"}}>
          <span style={{color:"#4b5563",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",minWidth:"38px"}}>Accion</span>
          <button onClick={()=>{setModoSel(!modoSel);if(modoSel)setSeleccionados(new Set());}} style={S.btnSm(modoSel,"#6366f1")}>{modoSel?"Cancelar seleccion":"Seleccionar"}</button>
          {modoSel&&<button onClick={()=>setSeleccionados(new Set(filtradosOrdenados.map(e=>e.id)))} style={S.btnSm(false)}>Todos ({filtrados.length})</button>}
          {modoSel&&seleccionados.size>0&&<button onClick={()=>setSeleccionados(new Set())} style={S.btnSm(false)}>Ninguno</button>}
          {modoSel&&seleccionados.size>0&&puedeVer(sesion,"accion_exportar")&&<button onClick={()=>setEtiqLogExt(true)} style={{...S.btnSm(false),color:"#38bdf8",border:"1px solid #38bdf8"}}>Etiq. Log. Ext ({seleccionados.size})</button>}
        </div>
      </div>

      {/* ── Panel FLEX hoy (derecha, mismo nivel que filtros) ── */}
      {mostrarResumenFlex&&(
        <div style={{...S.card,padding:0,overflow:"hidden",border:"1px solid #1a3008",width:"260px",flexShrink:0}}>
          <div onClick={()=>setResumenOpen(p=>!p)} style={{padding:"0.4rem 0.75rem",background:"#0a1a04",borderBottom:resumenOpen?"1px solid #1a3008":"none",display:"flex",alignItems:"center",gap:"0.5rem",cursor:"pointer",userSelect:"none"}}>
            <span style={{color:"#84cc16",fontWeight:700,fontSize:"0.75rem"}}>FLEX hoy</span>
            <span style={{background:"#0d1c04",border:"1px solid #1a3008",borderRadius:"4px",padding:"1px 6px",fontSize:"0.62rem",color:"#9ca3af"}}>{flexHoy.length} env</span>
            <span style={{color:"#4b7a10",fontSize:"0.6rem",fontWeight:600}}>{flexHoy.filter(e=>e.turno).length}✓ · {flexHoy.filter(e=>!e.turno).length}✗</span>
            <span style={{marginLeft:"auto",color:"#4b7a10",fontSize:"0.65rem"}}>{resumenOpen?"▲":"▼"}</span>
          </div>
          {resumenOpen&&(
            <div style={{overflowX:"auto"}}>
              {logsConFlex.length===0
                ?<div style={{color:"#374151",fontSize:"0.68rem",padding:"6px 10px"}}>Sin envíos FLEX asignados hoy</div>
                :<table style={{width:"100%",borderCollapse:"collapse",fontSize:"0.68rem"}}>
                  <thead>
                    <tr style={{borderBottom:"1px solid #1a3008"}}>
                      <th style={{textAlign:"left",padding:"3px 8px",color:"#4b7a10",fontWeight:700,fontSize:"0.6rem",textTransform:"uppercase"}}>Log.</th>
                      {TURNOS.map(t=><th key={t} style={{textAlign:"center",padding:"3px 4px",color:"#4b7a10",fontWeight:700,fontSize:"0.6rem",width:"32px"}}>{t}</th>)}
                      <th style={{textAlign:"center",padding:"3px 4px",color:"#4b7a10",fontWeight:700,fontSize:"0.6rem",width:"32px"}}>Sin</th>
                      <th style={{textAlign:"center",padding:"3px 5px",color:"#84cc16",fontWeight:700,fontSize:"0.6rem",width:"32px"}}>Tot</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logsConFlex.map(l=>{
                      const col=lc[l]?.color||"#6366f1";
                      const total=[...TURNOS,"—"].reduce((s,t)=>s+(resumenFlex[l]?.[t]||0),0);
                      return(
                        <tr key={l} style={{borderBottom:"1px solid #0d1c04"}}>
                          <td style={{padding:"3px 8px",fontWeight:700,color:col,fontSize:"0.65rem",maxWidth:"80px",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{l}</td>
                          {TURNOS.map(t=>{
                            const n=resumenFlex[l]?.[t]||0;
                            return<td key={t} style={{textAlign:"center",padding:"3px 4px",color:n>0?"#e5e7eb":"#1e2535",fontWeight:n>0?600:400}}>{n>0?n:"—"}</td>;
                          })}
                          <td style={{textAlign:"center",padding:"3px 4px",color:(resumenFlex[l]?.["—"]||0)>0?"#f59e0b":"#1e2535",fontWeight:600}}>{(resumenFlex[l]?.["—"]||0)>0?resumenFlex[l]["—"]:"—"}</td>
                          <td style={{textAlign:"center",padding:"3px 5px",color:"#84cc16",fontWeight:700}}>{total}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr style={{borderTop:"1px solid #1a3008"}}>
                      <td style={{padding:"3px 8px",color:"#4b5563",fontSize:"0.62rem",fontWeight:600}}>Total</td>
                      {TURNOS.map(t=>{
                        const s=logsConFlex.reduce((acc,l)=>acc+(resumenFlex[l]?.[t]||0),0);
                        return<td key={t} style={{textAlign:"center",padding:"3px 4px",color:s>0?"#9ca3af":"#1e2535",fontWeight:s>0?700:400,fontSize:"0.65rem"}}>{s>0?s:"—"}</td>;
                      })}
                      <td style={{textAlign:"center",padding:"3px 4px",color:logsConFlex.reduce((s,l)=>s+(resumenFlex[l]?.["—"]||0),0)>0?"#f59e0b":"#1e2535",fontWeight:700,fontSize:"0.65rem"}}>{(()=>{const s=logsConFlex.reduce((acc,l)=>acc+(resumenFlex[l]?.["—"]||0),0);return s>0?s:"—";})()}</td>
                      <td style={{textAlign:"center",padding:"3px 5px",color:"#84cc16",fontWeight:800,fontSize:"0.72rem"}}>{flexHoy.length}</td>
                    </tr>
                  </tfoot>
                </table>
              }
            </div>
          )}
        </div>
      )}

      {/* ── Panel NO FLEX hoy (derecha, cuando NO es tab FLEX) ── */}
      {!mostrarResumenFlex&&noFlexHoy.length>0&&(
        <div style={{...S.card,padding:0,overflow:"hidden",border:"1px solid #252d40",width:"260px",flexShrink:0}}>
          <div onClick={()=>setResumenOpen(p=>!p)} style={{padding:"0.4rem 0.75rem",background:"#111827",borderBottom:resumenOpen?"1px solid #252d40":"none",display:"flex",alignItems:"center",gap:"0.5rem",cursor:"pointer",userSelect:"none"}}>
            <span style={{color:"#6366f1",fontWeight:700,fontSize:"0.75rem"}}>Hoy</span>
            <span style={{background:"#1a1f2e",border:"1px solid #252d40",borderRadius:"4px",padding:"1px 6px",fontSize:"0.62rem",color:"#9ca3af"}}>{noFlexHoy.length} env</span>
            {resumenNoFlex.sinAsignar>0&&<span style={{color:"#f59e0b",fontSize:"0.6rem",fontWeight:600}}>{resumenNoFlex.sinAsignar} sin asig.</span>}
            <span style={{marginLeft:"auto",color:"#4b5563",fontSize:"0.65rem"}}>{resumenOpen?"▲":"▼"}</span>
          </div>
          {resumenOpen&&(
            <div>
              {logsConNoFlex.length===0&&resumenNoFlex.sinAsignar===0
                ?<div style={{color:"#374151",fontSize:"0.68rem",padding:"6px 10px"}}>Sin envíos hoy</div>
                :<table style={{width:"100%",borderCollapse:"collapse",fontSize:"0.68rem"}}>
                  <thead>
                    <tr style={{borderBottom:"1px solid #252d40"}}>
                      <th style={{textAlign:"left",padding:"3px 8px",color:"#4b5563",fontWeight:700,fontSize:"0.6rem",textTransform:"uppercase"}}>Log.</th>
                      {TURNOS.map(t=><th key={t} style={{textAlign:"center",padding:"3px 4px",color:"#4b5563",fontWeight:700,fontSize:"0.6rem",width:"32px"}}>{t}</th>)}
                      <th style={{textAlign:"center",padding:"3px 4px",color:"#4b5563",fontWeight:700,fontSize:"0.6rem",width:"32px"}}>Sin</th>
                      <th style={{textAlign:"center",padding:"3px 5px",color:"#6366f1",fontWeight:700,fontSize:"0.6rem",width:"32px"}}>Tot</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logsConNoFlex.map(l=>{
                      const col=lc[l]?.color||"#6366f1";
                      const total=[...TURNOS,"—"].reduce((s,t)=>s+(resumenNoFlex[l]?.[t]||0),0);
                      return(
                        <tr key={l} style={{borderBottom:"1px solid #0d1117"}}>
                          <td style={{padding:"3px 8px",fontWeight:700,color:col,fontSize:"0.65rem",maxWidth:"70px",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{l}</td>
                          {TURNOS.map(t=>{
                            const n=resumenNoFlex[l]?.[t]||0;
                            return<td key={t} style={{textAlign:"center",padding:"3px 4px",color:n>0?"#e5e7eb":"#1e2535",fontWeight:n>0?600:400}}>{n>0?n:"—"}</td>;
                          })}
                          <td style={{textAlign:"center",padding:"3px 4px",color:(resumenNoFlex[l]?.["—"]||0)>0?"#f59e0b":"#1e2535",fontWeight:600}}>{(resumenNoFlex[l]?.["—"]||0)>0?resumenNoFlex[l]["—"]:"—"}</td>
                          <td style={{textAlign:"center",padding:"3px 5px",color:"#6366f1",fontWeight:700}}>{total}</td>
                        </tr>
                      );
                    })}
                    {resumenNoFlex.sinAsignar>0&&(
                      <tr style={{borderBottom:"1px solid #0d1117"}}>
                        <td style={{padding:"3px 8px",color:"#f59e0b",fontWeight:700,fontSize:"0.65rem"}}>Sin asignar</td>
                        {TURNOS.map(t=><td key={t} style={{textAlign:"center",padding:"3px 4px",color:"#1e2535"}}>—</td>)}
                        <td style={{textAlign:"center",padding:"3px 4px",color:"#1e2535"}}>—</td>
                        <td style={{textAlign:"center",padding:"3px 5px",color:"#f59e0b",fontWeight:700}}>{resumenNoFlex.sinAsignar}</td>
                      </tr>
                    )}
                  </tbody>
                  <tfoot>
                    <tr style={{borderTop:"1px solid #252d40"}}>
                      <td style={{padding:"3px 8px",color:"#4b5563",fontSize:"0.62rem",fontWeight:600}}>Total</td>
                      {TURNOS.map(t=>{
                        const s=logsConNoFlex.reduce((acc,l)=>acc+(resumenNoFlex[l]?.[t]||0),0);
                        return<td key={t} style={{textAlign:"center",padding:"3px 4px",color:s>0?"#9ca3af":"#1e2535",fontWeight:s>0?700:400,fontSize:"0.65rem"}}>{s>0?s:"—"}</td>;
                      })}
                      <td style={{textAlign:"center",padding:"3px 4px",color:logsConNoFlex.reduce((s,l)=>s+(resumenNoFlex[l]?.["—"]||0),0)>0?"#f59e0b":"#1e2535",fontWeight:700,fontSize:"0.65rem"}}>{(()=>{const s=logsConNoFlex.reduce((acc,l)=>acc+(resumenNoFlex[l]?.["—"]||0),0);return s>0?s:"—";})()}</td>
                      <td style={{textAlign:"center",padding:"3px 5px",color:"#6366f1",fontWeight:800,fontSize:"0.72rem"}}>{noFlexHoy.length}</td>
                    </tr>
                  </tfoot>
                </table>
              }
            </div>
          )}
        </div>
      )}

      </div>{/* fin wrapper filtros+panel */}

      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(110px,1fr))",gap:"0.55rem",marginBottom:"0.7rem"}}>
        <div onClick={()=>{setFilTrans("TODOS");setFilEstado("no_cancelado");}} style={{...S.card,padding:"0.75rem 1rem",cursor:"pointer",borderLeft:(filTrans==="TODOS"&&filEstado==="no_cancelado")?"3px solid #6366f1":"3px solid transparent"}}><div style={{color:"#6366f1",fontWeight:800,fontSize:"1.8rem",lineHeight:1}}>{filtrados.length}</div><div style={{color:"#6b7280",fontSize:"0.62rem",marginTop:"2px"}}>{filEstado==="no_cancelado"?"Activos":filEstado==="TODOS"?"Todos":"Envíos"}</div></div>
        <div style={{...S.card,padding:"0.75rem 1rem"}}><div style={{color:"#10b981",fontWeight:800,fontSize:"1.05rem"}}>{fmt(totalImp)}</div><div style={{color:"#6b7280",fontSize:"0.62rem",marginTop:"2px"}}>Total</div></div>
        {sinAsig>0&&<div onClick={()=>setFilEstado(filEstado==="sin_asignar"?"no_cancelado":"sin_asignar")} style={{...S.card,padding:"0.75rem 1rem",borderLeft:"3px solid #f59e0b",cursor:"pointer",opacity:filEstado==="sin_asignar"?1:0.75}}><div style={{color:"#f59e0b",fontWeight:800,fontSize:"1.8rem",lineHeight:1}}>{sinAsig}</div><div style={{color:"#6b7280",fontSize:"0.62rem",marginTop:"2px"}}>Sin asignar</div></div>}
        {porTrans.map(({l,n,v})=><div key={l} onClick={()=>filtrarPorLogistica(l)} style={{...S.card,padding:"0.75rem 1rem",borderLeft:"3px solid "+lc[l].color,cursor:"pointer",opacity:filTrans===l?1:0.75,outline:filTrans===l?"2px solid "+lc[l].color:"none"}}><div style={{color:lc[l].color,fontWeight:800,fontSize:"1.8rem",lineHeight:1}}>{n}</div><div style={{color:"#6b7280",fontSize:"0.62rem",marginTop:"2px"}}>{l}</div><div style={{color:"#10b981",fontSize:"0.72rem",fontWeight:600,marginTop:"2px"}}>{fmt(v)}</div></div>)}
      </div>

      <div style={{display:"grid",gap:"4px",paddingBottom:"80px",width:"100%",overflow:"hidden",boxSizing:"border-box"}}>
        {filtradosOrdenados.length===0&&<div style={{textAlign:"center",padding:"3rem",color:"#4b5563"}}><div style={{fontSize:"2rem"}}>📭</div><p>Sin envios</p></div>}
        {filtradosOrdenados.map((e,i)=>{
          const zml=getZonaMLExt(e.partido,e.cp);
          const isEdit=editId===e.id;
          const isSel=seleccionados.has(e.id);
          const imp=e.importeOverride>0?e.importeOverride:getImp(e);
          const estKey=getEstado(e);
          const estC=ESTADO_C[estKey]||ESTADO_C.sin_asignar;
          const esTN=e.origen==="Tienda Nube";
          return(
            <div key={e.id} style={{width:"100%",minWidth:0,overflow:"hidden"}}>
              <div style={{...S.card,padding:"0.55rem 0.75rem",display:"flex",alignItems:"flex-start",gap:"0.5rem",opacity:getEstado(e)==="cancelado"?0.45:1,borderColor:isEdit||isSel?"#6366f1":e.alertaDireccion||!e.partido?"#f59e0b":"#252d40",background:isSel?"#12172a":"#1a1f2e",minWidth:0,overflow:"hidden"}}>
                {modoSel
                  ?<div style={{paddingTop:"2px"}}><Chk checked={isSel} onChange={()=>toggleSel(e.id)}/></div>
                  :<div style={{display:"flex",flexDirection:"column",alignItems:"center",gap:"4px",flexShrink:0}}>
                    {puedeVer(sesion,"accion_editarenvio")
                      ?<button onClick={ev=>{ev.stopPropagation();setEditId(isEdit?null:e.id);}} style={{width:"36px",height:"36px",borderRadius:"7px",border:"1px solid "+(isEdit?"#6366f1":"#252d40"),background:isEdit?"#13102a":"#0f1420",color:isEdit?"#a78bfa":"#6b7280",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",fontSize:"0.85rem"}}>✏️</button>
                      :<span style={{color:"#374151",fontSize:"0.65rem",minWidth:"20px",textAlign:"right",paddingTop:"3px"}}>{i+1}</span>
                    }
                  </div>
                }
                <div style={{flex:1,minWidth:0}} onClick={()=>{if(modoSel)toggleSel(e.id);}}>
                  <div style={{display:"flex",gap:"3px",flexWrap:"wrap",alignItems:"center",marginBottom:"3px"}}>
                    {origenBadge(e)}
                    <Bdg label={estC.label} bg={estC.bg} t={estC.t}/>
                    {e.trans&&<Bdg label={e.trans} bg={lc[e.trans]?.bg||"#1a1f2e"} t={lc[e.trans]?.color||"#6b7280"}/>}
                    {zml&&<Bdg label={zml} bg={ZONA_ML_BG[zml]||"#1a1f2e"} t={ZONA_ML_COLOR[zml]||"#6b7280"}/>}
                    {e.turno&&<Bdg label={e.turno} bg={TURNO_C[e.turno]?.bg||"#130d2a"} t={TURNO_C[e.turno]?.c||"#a78bfa"}/>}
                    {e.fecha&&<Bdg label={fmtCorta(e.fecha)} bg="#12172a" t="#6b7280"/>}
                    {e.cobranza!==null&&<Bdg label={"$"+Number(e.cobranza).toLocaleString("es-AR")} bg="#1c1500" t="#fbbf24"/>}
                    {(!!e.cambio||e.pvSubtipo==="cambio")&&<Bdg label="Cambio" bg="#1c0514" t="#ec4899"/>}
                    {e.retiro!==null&&<Bdg label="Retiro" bg="#1c1000" t="#f97316"/>}
                    {e.alertaDireccion&&<Bdg label="Sin CP/Dir" bg="#1c0a00" t="#fb923c"/>}
                    {!e.partido&&getEstado(e)!=="cancelado"&&<Bdg label="Sin partido" bg="#1c0a00" t="#fb923c"/>}
                    {e.estadoLiq==="cancelado_liq"&&<Bdg label="Sin cargo" bg="#1c0a0a" t="#f87171" style={{border:"1px solid #f87171"}}/>}
                    {e.estadoLiq==="no_abonado"&&<Bdg label="No abonado" bg="#1c1400" t="#f59e0b" style={{border:"1px solid #f59e0b"}}/>}
                    {e.dirCambiadaTN&&e.dirCambiadaTNTs&&(Date.now()-new Date(e.dirCambiadaTNTs).getTime())<48*3600*1000&&<Bdg label={e.dirCambiadaTNAviso?"📍 TN tiene otra dirección: "+e.dirCambiadaTNAviso:"📍 Dirección cambiada en TN"} bg="#1c1200" t="#fbbf24" style={{border:"1px solid #78350f"}}/>}
                    {getPagoEstado(e)==="pendiente"&&<Bdg label="Pago pendiente" bg="#1c0a00" t="#fb923c" style={{border:"1px solid #fb923c"}}/>}
                    {getPagoEstado(e)==="cuenta_corriente"&&<Bdg label="Cta. Corriente" bg="#130d2a" t="#a78bfa"/>}
                    {facturaClientes[mkClienteKey(e.clienteNombre)]&&e.trans&&!e.nroFactura&&<Bdg label="FC ⚠" bg="#1c0d00" t="#fb923c" style={{border:"1px solid #c2410c",fontWeight:800}}/>}
                    {e.reprogramado&&<Bdg label="⟳ Reprog." bg="#1c1500" t="#fbbf24" style={{border:"1px solid #78350f",fontWeight:700}}/>}
                  </div>
                  {/* Nro orden + Nombre en la misma linea, luego direccion */}
                  {(()=>{
                    const esPV=e.pvCasoId||e.id?.startsWith("PV");
                    const esFlex=e.origen==="ML";
                    const nombre=e.clienteNombre||e.destinatario||"";
                    // TN: muestra #nroOrdenTN
                    if(esTN)return(
                      <div style={{display:"flex",gap:"8px",alignItems:"baseline",marginBottom:"1px",overflow:"hidden"}}>
                        <span style={{color:"#7dd3fc",fontWeight:700,fontSize:"0.82rem",flexShrink:0}}>#{e.nroOrdenTN}</span>
                        {nombre&&<span style={{color:"#e5e7eb",fontWeight:600,fontSize:"0.82rem",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{nombre}</span>}
                      </div>);
                    // FLEX: línea 1 → 🛒 id (amarillo) + nombre; línea 2 → 🏷️ nroSeguimiento
                    if(esFlex){
                      const nroOk=/^4\d{10}$/.test(e.nroSeguimiento||"");
                      const nroColor=nroOk?"#4ade80":"#f97316";
                      const nroLabel=e.nroSeguimiento||(e.id?"Sin etiqueta":"—");
                      return(
                        <div style={{marginBottom:"1px",overflow:"hidden"}}>
                          <div style={{display:"flex",gap:"6px",alignItems:"baseline",overflow:"hidden"}}>
                            <span style={{color:"#fbbf24",fontWeight:700,fontSize:"0.82rem",flexShrink:0}}>🛒 {e.nroVentaML||e.id}</span>
                            {nombre&&<span style={{color:"#e5e7eb",fontWeight:600,fontSize:"0.82rem",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{nombre}</span>}
                          </div>
                          <div style={{display:"flex",gap:"6px",alignItems:"center",marginTop:"2px",overflow:"hidden"}}>
                            <span style={{color:nroColor,fontWeight:600,fontSize:"0.78rem",flexShrink:0}}>🏷️ {nroLabel}</span>
                            {(e.direccion||e.localidad)&&<span style={{color:"#6b7280",fontSize:"0.74rem",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>📍 {e.direccion?e.direccion.split("/")[0].split(",")[0].trim()+(e.localidad?" · "+e.localidad:""):e.localidad}</span>}
                          </div>
                        </div>);
                    }
                    // PostVenta: muestra ID en violeta
                    if(esPV)return(
                      <div style={{display:"flex",gap:"8px",alignItems:"baseline",marginBottom:"1px",overflow:"hidden"}}>
                        <span style={{color:"#c084fc",fontWeight:700,fontSize:"0.82rem",flexShrink:0}}>{e.id}</span>
                        {nombre&&<span style={{color:"#e5e7eb",fontWeight:600,fontSize:"0.82rem",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{nombre}</span>}
                      </div>);
                    // Manual: muestra #nroPedido si tiene, sino e.id — en naranja igual que badge Manual
                    const nroManual=e.nroVentaML||(e.nroOrdenTN?`#${e.nroOrdenTN}`:e.id);
                    return(
                      <div style={{display:"flex",gap:"8px",alignItems:"baseline",marginBottom:"1px",overflow:"hidden"}}>
                        <span style={{color:"#f59e0b",fontWeight:700,fontSize:"0.82rem",flexShrink:0}}>{nroManual}</span>
                        {nombre&&<span style={{color:"#e5e7eb",fontWeight:600,fontSize:"0.82rem",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{nombre}</span>}
                      </div>);
                  })()}
                  <div style={{color:e.clienteNombre?"#9ca3af":"#e5e7eb",fontSize:"0.8rem",lineHeight:1.35,textDecoration:getEstado(e)==="cancelado"?"line-through":"none",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",width:"100%",display:"block"}}>{e.direccion}{e.referencia&&!e.direccion.toLowerCase().includes(e.referencia.toLowerCase().slice(0,20))?" — "+e.referencia:""}</div>
                  <div style={{color:"#9ca3af",fontSize:"0.74rem",marginTop:"2px",display:"flex",gap:"6px",flexWrap:"wrap",alignItems:"center"}}>
                    {/* nroSeguimiento: solo para no-FLEX (FLEX ya lo muestra arriba en verde) */}
                    {e.nroSeguimiento&&e.origen!=="ML"&&<span style={{background:"#0f1420",padding:"0 5px",borderRadius:"4px",border:"1px solid #252d40",color:"#94a3b8"}}>📦 {e.nroSeguimiento}</span>}
                    {/* Alerta FLEX sin etiqueta PDF: nroSeguimiento ausente o no tiene formato 11 dígitos empezando en 4 */}
                    {e.origen==="ML"&&!/^4\d{10}$/.test(e.nroSeguimiento||"")&&<span title="Falta procesar las etiquetas PDF para este envío" style={{background:"#2d1a00",color:"#f97316",border:"1px solid #7c3400",borderRadius:"4px",padding:"0 5px",fontSize:"0.68rem",fontWeight:700}}>⚠ Sin etiqueta</span>}
                    {e.tipoEntrega&&<span style={{background:e.tipoEntrega==="COMERCIAL"?"#0c1a40":"#0a1a0a",color:e.tipoEntrega==="COMERCIAL"?"#38bdf8":"#86efac",border:"1px solid "+(e.tipoEntrega==="COMERCIAL"?"#1e4060":"#1a3a1a"),borderRadius:"4px",padding:"0 5px",fontSize:"0.68rem",fontWeight:700}}>{e.tipoEntrega}</span>}
                    {e.destinatario&&e.origen!=="ML"&&<span style={{color:"#cbd5e1",fontWeight:500,fontSize:"0.74rem"}}>· {e.destinatario}</span>}
                    <span style={{color:"#cbd5e1",fontWeight:500,fontSize:"14px"}}>· {e.localidad?e.localidad+" · ":""}{e.partido}{e.cp?" · "+e.cp:""}</span>
                    {e.fechaVenta&&<span style={{color:"#6b7280"}}>· venta {fmtCorta(e.fechaVenta)}</span>}
                    {e.formaPago&&esTN&&<span style={{color:e.formaPago==="Efectivo"?"#fbbf24":"#9ca3af",fontWeight:e.formaPago==="Efectivo"?700:400}}>· {e.formaPago}</span>}
                    {e.observaciones&&<span style={{color:"#6b7280",fontStyle:"italic"}}>· "{e.observaciones.slice(0,30)}{e.observaciones.length>30?"...":""}"</span>}
                  </div>
                </div>
                <div style={{display:"flex",flexDirection:"column",alignItems:"flex-end",gap:"3px",flexShrink:0}}>
                  <div style={{display:"flex",gap:"3px",alignItems:"center"}}>
                    {esTN&&e.linkTN&&<a href={e.linkTN} target="_blank" rel="noreferrer" onClick={ev=>ev.stopPropagation()} title="Ver en Tienda Nube" style={{display:"inline-flex",alignItems:"center",justifyContent:"center",width:"26px",height:"26px",borderRadius:"6px",background:"#0d1c2e",border:"1px solid #38bdf8",textDecoration:"none",flexShrink:0,fontSize:"0.7rem"}}>TN</a>}
                    {e.linkML&&<a href={e.linkML} target="_blank" rel="noreferrer" onClick={ev=>ev.stopPropagation()} title="Ver en ML" style={{display:"inline-flex",alignItems:"center",justifyContent:"center",width:"26px",height:"26px",borderRadius:"6px",background:"#0f1420",border:"1px solid #252d40",textDecoration:"none",flexShrink:0}}><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#6366f1" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg></a>}
                    {!modoSel&&esAdmin&&<button onClick={ev=>{ev.stopPropagation();eliminar(e.id);}} style={{...S.btnSm(false),padding:"1px 6px",fontSize:"0.68rem",color:"#f87171"}}>x</button>}
                  </div>
                  {esTN&&typeof e.tnEmpaquetado==="boolean"&&e.estado!=="cancelado"&&!e.despachado&&!e.preparado&&(e.tnEmpaquetado
                    ?<span title="Empaquetado en Tienda Nube: ya aparece en Expedición" style={{background:"#0c1a2e",color:"#38bdf8",border:"1px solid #0c4a6e",borderRadius:"4px",padding:"0 5px",fontSize:"0.68rem",fontWeight:700}}>📨 Enviado a preparar</span>
                    :<span title="Todavía no está empaquetado en Tienda Nube: no aparece en Expedición" style={{background:"#1a1f2e",color:"#9ca3af",border:"1px solid #374151",borderRadius:"4px",padding:"0 5px",fontSize:"0.68rem",fontWeight:700}}>⏸ Sin procesar</span>)}
                  {e.preparado
                    ?<span style={{color:"#60a5fa",fontSize:"0.68rem",fontWeight:700}}>{e.bultos||1} bulto{(e.bultos||1)===1?"":"s"}</span>
                    :<span style={{background:"#1c1200",color:"#fbbf24",border:"1px solid #78350f",borderRadius:"4px",padding:"0 5px",fontSize:"0.68rem",fontWeight:700}}>📦 Sin preparar</span>
                  }
                  {e.preparado&&e.armadorNombre&&<span style={{color:"#10b981",fontSize:"0.68rem",fontWeight:700}}>📦 {e.armadorNombre}</span>}
                  {!e.despachado&&e.estado!=="cancelado"&&<span style={{background:"#0c1e36",color:"#60a5fa",border:"1px solid #1e40af",borderRadius:"4px",padding:"0 5px",fontSize:"0.68rem",fontWeight:700}}>🚚 Sin despachar</span>}
                  {e.despachado&&e.despachoTs&&<span style={{color:"#10b981",fontSize:"0.68rem",fontWeight:700}}>🚚 {fmtHora(e.despachoTs)}{e.despachoPor?" · "+e.despachoPor:""}</span>}
                  {imp>0&&puedeVer(sesion,"accion_verimportes")&&<span style={{color:e.importeOverride>0?"#fbbf24":"#10b981",fontWeight:700,fontSize:"0.82rem"}}>{fmt(imp)}{e.importeOverride>0&&<span style={{fontSize:"0.62rem",opacity:.65,marginLeft:"2px"}}>*</span>}</span>}
                  {esTN&&e.importeOrden>0&&puedeVer(sesion,"accion_verimportes")&&<span style={{color:"#6b7280",fontSize:"0.7rem"}}>{fmt(e.importeOrden)}</span>}
                  {e.origen==="ML"&&getMLRate(e.partido,mlTarifas)>0&&<span style={{color:"#64748b",fontSize:"0.68rem",marginTop:"1px"}}>ML {fmt(getMLRate(e.partido,mlTarifas))}</span>}
                </div>
              </div>
              {isEdit&&!modoSel&&puedeVer(sesion,"accion_editarenvio")&&<PanelEdit envio={e} onSave={saveEnvio} onSaveMultiple={saveMultipleEnvios} onClose={()=>setEditId(null)} lc={lc} envios={envios} getImp={getImp} esAdmin={esAdmin} sesion={sesion}/>}
            </div>
          );
        })}
      </div>

      {modoSel&&seleccionados.size>0&&(
        <div style={{position:"fixed",bottom:"20px",left:"50%",transform:"translateX(-50%)",background:"#1a1f2e",border:"1px solid #6366f1",borderRadius:"12px",padding:"0.7rem 1.25rem",display:"flex",gap:"0.6rem",alignItems:"center",zIndex:50,boxShadow:"0 4px 20px rgba(0,0,0,0.5)",flexWrap:"wrap",maxWidth:"95vw"}}>
          <span style={{color:"#e5e7eb",fontWeight:700,fontSize:"0.9rem"}}>{seleccionados.size} selec.</span>
          <button onClick={reasignarSel} style={{...S.btn(true),background:"linear-gradient(135deg,#6366f1,#8b5cf6)",padding:"0.4rem 0.9rem",fontSize:"0.75rem"}}>Reasignar</button>
          {accionMasiva?.tipo==="fecha"
            ?<><input autoFocus type="date" value={accionMasiva.valor} onChange={ev=>setAccionMasiva(p=>({...p,valor:ev.target.value}))} onKeyDown={ev=>{if(ev.key==="Enter")aplicarAccionMasiva();if(ev.key==="Escape")setAccionMasiva(null);}} style={{...S.input,padding:"3px 7px",fontSize:"0.75rem",height:"32px"}}/><button onClick={aplicarAccionMasiva} style={{...S.btn(true),padding:"0.3rem 0.7rem",fontSize:"0.75rem"}}>OK</button><button onClick={()=>setAccionMasiva(null)} style={{...S.btn(false),padding:"0.3rem 0.7rem",fontSize:"0.75rem"}}>✕</button></>
            :<button onClick={()=>setAccionMasiva({tipo:"fecha",valor:fechaHoy()})} style={{...S.btn(false),padding:"0.4rem 0.9rem",fontSize:"0.75rem"}}>Cambiar fecha</button>}
          {accionMasiva?.tipo==="turno"
            ?<><div style={{display:"flex",gap:"3px"}}>{TURNOS.map(t=><button key={t} onClick={()=>setAccionMasiva(p=>({...p,valor:t}))} style={{...S.btnSm(accionMasiva.valor===t,"#a78bfa"),fontSize:"0.72rem"}}>{t}</button>)}</div><button onClick={aplicarAccionMasiva} disabled={!accionMasiva.valor} style={{...S.btn(true),padding:"0.3rem 0.7rem",fontSize:"0.75rem",opacity:accionMasiva.valor?1:0.5}}>OK</button><button onClick={()=>setAccionMasiva(null)} style={{...S.btn(false),padding:"0.3rem 0.7rem",fontSize:"0.75rem"}}>✕</button></>
            :<button onClick={()=>setAccionMasiva({tipo:"turno",valor:""})} style={{...S.btn(false),padding:"0.4rem 0.9rem",fontSize:"0.75rem"}}>Cambiar turno</button>}
          {puedeVer(sesion,"accion_cancelarenvio")&&<button onClick={cancelarSel} disabled={cancelando} style={{...S.btn(true),background:"#7f1d1d",padding:"0.4rem 0.9rem",fontSize:"0.75rem",display:"flex",alignItems:"center",gap:"5px",opacity:cancelando?0.7:1}}>{cancelando&&<span style={{width:"9px",height:"9px",border:"2px solid #fca5a5",borderTopColor:"transparent",borderRadius:"50%",display:"inline-block",animation:"spin 0.7s linear infinite"}}/>}{cancelando?"Cancelando...":"Cancelar"}</button>}
          {esAdmin&&<button onClick={eliminarSel} style={{...S.btn(true),background:"#450a0a",padding:"0.4rem 0.9rem",fontSize:"0.75rem",color:"#fca5a5"}}>Eliminar</button>}
          <button onClick={()=>{setModoSel(false);setSeleccionados(new Set());}} style={{...S.btn(false),padding:"0.4rem 0.9rem",fontSize:"0.75rem"}}>Salir</button>
        </div>
      )}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
// ACUSE DE LOTE — la logística acepta lo asignado por (logística + fecha).
// El estado se DERIVA comparando los envíos actuales contra el snapshot aceptado,
// así detecta altas, reasignaciones, cambios de fecha/turno/dirección y cancelaciones
// sin tocar los lugares donde se asigna o edita.
// ════════════════════════════════════════════════════════════════════
const acuseId=(log,fecha)=>String(log||"").replace(/[^A-Za-z0-9]/g,"_")+"__"+fecha;
const snapEnvioAcuse=e=>({turno:e.turno||"",dir:[e.direccion,e.localidad].filter(Boolean).join(", ").slice(0,90),nro:e.nroSeguimiento||(e.nroOrdenTN?"#"+e.nroOrdenTN:"")||e.id});
function calcAcuse(actuales,acuse){
  const prev=acuse?.envios||{};
  const cur=new Map(actuales.map(e=>[e.id,e]));
  if(!acuse)return{estado:actuales.length?"sin_aceptar":"vacio",nuevos:actuales,quitados:[],cambiados:[]};
  const nuevos=actuales.filter(e=>!prev[e.id]);
  const quitados=Object.entries(prev).filter(([id])=>!cur.has(id)).map(([id,s])=>({id,...s}));
  const cambiados=actuales.filter(e=>{const p=prev[e.id];return p&&((p.turno||"")!==(e.turno||"")||(p.dir||"")!==snapEnvioAcuse(e).dir);}).map(e=>({e,antes:prev[e.id]}));
  if(!actuales.length&&!Object.keys(prev).length)return{estado:"vacio",nuevos,quitados,cambiados};
  const hay=nuevos.length||quitados.length||cambiados.length;
  return{estado:hay?"con_cambios":"aceptado",nuevos,quitados,cambiados};
}
const ACUSE_UI={
  sin_aceptar:{l:"Sin aceptar",c:"#f59e0b",bg:"#1c1200"},
  con_cambios:{l:"Con cambios",c:"#f87171",bg:"#1c0a0a"},
  aceptado:{l:"Aceptado",c:"#34d399",bg:"#041f14"},
  vacio:{l:"Sin envíos",c:"#6b7280",bg:"#12172a"},
};
const fmtHoraAcuse=iso=>iso?new Date(iso).toLocaleString("es-AR",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false}):"";

// ════════════════════════════════════════════════════════════════════
// VISTA LOGÍSTICA (lote) — única pantalla para usuarios rol "logistica"
// Consulta SOLO sus envíos (trans == su logística) para los próximos 8 días.
// ════════════════════════════════════════════════════════════════════
function VistaLogisticaLote({sesion}){
  const hoy=fechaHoy();
  const logNombre=sesion.logistica;
  const alias=sesion.alias||"Logística";
  const [abiertos,setAbiertos]=useState({}); // todo contraído al entrar
  const alternar=k=>setAbiertos(c=>({...c,[k]:!c[k]}));
  const fechas=useMemo(()=>Array.from({length:8},(_,i)=>{const d=new Date(hoy+"T12:00:00");d.setDate(d.getDate()+i);return d.toISOString().split("T")[0];}),[hoy]);
  const [acuses,setAcuses]=useState({});
  const [fechaSel,setFechaSel]=useState(hoy);
  const [cargando,setCargando]=useState(true);
  const [err,setErr]=useState("");
  const [guardando,setGuardando]=useState(false);

  const [enviosProx,setEnviosProx]=useState([]);
  const [enviosReprog,setEnviosReprog]=useState([]);
  // Los reprogramados con fecha ya vencida y aún pendientes se muestran en el día de hoy de la logística asignada
  useEffect(()=>{
    const u1=onSnapshot(query(collection(db,"envios"),where("trans","==",logNombre),where("fecha","in",fechas)),
      snap=>{setEnviosProx(snap.docs.map(d=>({...d.data(),id:d.id})).filter(e=>getEstado(e)!=="cancelado"));setCargando(false);setErr("");},
      e=>{console.error("logistica envios:",e);setErr("No se pudieron cargar los envíos: "+e.message);setCargando(false);});
    const u3=onSnapshot(query(collection(db,"envios"),where("trans","==",logNombre),where("reprogramado","==",true)),
      snap=>{setEnviosReprog(snap.docs.map(d=>({...d.data(),id:d.id})).filter(e=>getEstado(e)!=="cancelado"&&e.fecha&&e.fecha<hoy&&!despVigente(e)).map(e=>({...e,fechaOrig:e.fecha,fecha:hoy})));},
      e=>console.error("logistica reprogramados:",e));
    const u2=onSnapshot(query(collection(db,"acuses"),where("logistica","==",logNombre)),
      snap=>{const m={};snap.docs.forEach(d=>{const x=d.data();m[x.fecha]=x;});setAcuses(m);},
      e=>console.error("acuses:",e));
    return()=>{u1();u2();u3();};
  },[logNombre,fechas,hoy]);
  const envios=useMemo(()=>{const ids=new Set(enviosProx.map(e=>e.id));return[...enviosProx,...enviosReprog.filter(e=>!ids.has(e.id))];},[enviosProx,enviosReprog]);

  const enviosDe=f=>envios.filter(e=>e.fecha===f);
  const estadoDe=f=>calcAcuse(enviosDe(f),acuses[f]);
  // Días a mostrar: próximos 8 + días futuros con acuse (por si quedaron envíos quitados)
  const dias=[...new Set([...fechas,...Object.keys(acuses).filter(f=>f>=hoy)])].sort();
  const lista=enviosDe(fechaSel);
  const ac=estadoDe(fechaSel);
  const ui=ACUSE_UI[ac.estado];
  const acuse=acuses[fechaSel];
  const nuevosIds=new Set(ac.nuevos.map(e=>e.id));
  // Tag NUEVO: los pendientes de aceptar + los que entraron en la última aceptación
  const idsNuevosDia=(f,a,st)=>new Set([...(st.estado==="con_cambios"?st.nuevos.map(e=>e.id):[]),...(st.estado!=="sin_aceptar"?(a?.nuevos||[]):[])]);
  const nuevosVis=idsNuevosDia(fechaSel,acuse,ac);
  const cantNuevosDia=f=>{const a=acuses[f];const st=calcAcuse(enviosDe(f),a);if(st.estado==="con_cambios")return st.nuevos.length;const ids=idsNuevosDia(f,a,st);return enviosDe(f).filter(e=>ids.has(e.id)).length;};
  const cambIds=new Map(ac.cambiados.map(x=>[x.e.id,x.antes]));
  const pendientesTotal=dias.filter(f=>{const s=estadoDe(f).estado;return s==="sin_aceptar"||s==="con_cambios";}).length;

  const aceptar=async()=>{
    if(guardando||!lista.length&&!ac.quitados.length)return;
    setGuardando(true);
    try{
      const ts=new Date().toISOString();
      const snapEnvios={};
      lista.forEach(e=>{snapEnvios[e.id]=snapEnvioAcuse(e);});
      await setDoc(doc(db,"acuses",acuseId(logNombre,fechaSel)),{
        logistica:logNombre,alias,fecha:fechaSel,
        aceptadoTs:ts,aceptadoPor:sesion.usuario||"",
        primeraAceptacionTs:acuse?.primeraAceptacionTs||ts,
        cantidad:lista.length,envios:snapEnvios,
        // Primera aceptación: todo el lote es nuevo. Después: solo lo agregado desde la aceptación anterior
        // (si en esta aceptación no se agregó nada, se conservan las marcas anteriores).
        nuevos:!acuse?lista.map(e=>e.id):(ac.nuevos.length?ac.nuevos.map(e=>e.id):(acuse.nuevos||[]).filter(id=>lista.some(e=>e.id===id))),
        nuevosTs:(!acuse||ac.nuevos.length)?ts:(acuse.nuevosTs||ts),
      });
    }catch(e){setErr("No se pudo guardar la aceptación: "+e.message);}
    setGuardando(false);
  };

  const fechaLarga=f=>new Date(f+"T12:00:00").toLocaleDateString("es-AR",{weekday:"long",day:"numeric",month:"long"});
  const TURNO_VIS={AM:{c:"#fbbf24",bg:"#1f1a05",l:"☀️ TURNO AM"},PM:{c:"#818cf8",bg:"#14143a",l:"🌙 TURNO PM"}};
  const visT=t=>TURNO_VIS[t]||{c:"#9ca3af",bg:"#1a1f2e",l:t?("TURNO "+t):"SIN TURNO"};
  // Mismo orden que el tab Despacho: no-Flex primero, después Flex; por lote y por número
  const ordDespacho=(x,y)=>{
    const ox=x.origen==="ML"?1:0,oy=y.origen==="ML"?1:0;
    if(ox!==oy)return ox-oy;
    const lx=loteTs(x)||"9",ly=loteTs(y)||"9";
    if(lx!==ly)return lx.localeCompare(ly);
    return(parseInt(x.nroOrdenTN||x.nroSeguimiento||x.id)||0)-(parseInt(y.nroOrdenTN||y.nroSeguimiento||y.id)||0);
  };
  const agrupar=items=>{
    const otros=[...new Set(items.map(e=>e.turno||""))].filter(t=>t&&!TURNOS.includes(t));
    return[...TURNOS,...otros,""].map(t=>({t,items:items.filter(e=>(e.turno||"")===t).sort((x,y)=>{
      const nx=nuevosVis.has(x.id)?0:1,ny=nuevosVis.has(y.id)?0:1;
      return nx-ny||ordDespacho(x,y);
    })})).filter(g=>g.items.length);
  };
  // Pendientes de aceptar (arriba de todo). Los ya aceptados pasan a su turno, con tag NUEVO y primeros.
  const pendIds=new Set(ac.estado==="con_cambios"?ac.nuevos.map(e=>e.id):[]);
  const lNuevos=lista.filter(e=>pendIds.has(e.id));
  const lResto=lista.filter(e=>!pendIds.has(e.id)); // los nuevos pendientes no se listan hasta que se aceptan
  const resumenTurnos=agrupar(lista).map(g=>(g.t||"Sin turno")+" "+g.items.length).join("  ·  ");
  const cobTot=lista.reduce((t,e)=>t+(e.cobranza>0?e.cobranza:0),0);
  const ORIG_TAG=e=>e.pvCasoId?{l:"POSTVENTA",bg:"#2a0a2e",c:"#e879f9"}:e.origen==="ML"?{l:"FLEX",bg:"#1a3008",c:"#84cc16"}:e.origen==="Tienda Nube"?{l:"TIENDA",bg:"#0c1a40",c:"#38bdf8"}:{l:"MANUAL",bg:"#2a1c00",c:"#f59e0b"};

  const renderCard=(e,i)=>{
    const esNuevo=nuevosVis.has(e.id);
    const antes=cambIds.get(e.id);
    const esFlex=e.origen==="ML";
    const nro=esFlex?(e.nroSeguimiento||e.id.slice(-10)):("#"+(e.nroOrdenTN||e.id.slice(-8)));
    const og=ORIG_TAG(e);
    const zona=getZonaMLExt(e.partido,e.cp)||"";
    const lote=horaLote(e);
    const refExtra=(e.referencia&&!(e.direccion||"").toLowerCase().includes(e.referencia.toLowerCase().slice(0,20)))?e.referencia:"";
    const B=(l,bg,c,x)=><span style={{background:bg,color:c,borderRadius:"5px",padding:"2px 8px",fontSize:"0.78rem",fontWeight:800,whiteSpace:"nowrap",...x}}>{l}</span>;
    return(
      <div key={e.id} style={{...S.card,padding:"0.75rem 0.9rem",borderLeft:esNuevo?"5px solid #22c55e":antes?"5px solid #f59e0b":"5px solid transparent"}}>
        <div style={{display:"flex",gap:"6px",alignItems:"center",flexWrap:"wrap",marginBottom:"4px"}}>
          <span style={{color:"#6b7280",fontWeight:700,fontSize:"0.85rem"}}>{i+1}.</span>
          <span style={{color:"#f3f4f6",fontWeight:800,fontSize:"1rem",fontFamily:"monospace"}}>{nro}</span>
          {B(og.l,og.bg,og.c)}
          {esNuevo&&B("🆕 NUEVO","#052e16","#4ade80",{border:"1px solid #166534"})}
          {e.reprogramado&&B("↻ REPROG.","#1c1500","#fbbf24",{border:"1px solid #78350f"})}
          {antes&&B("CAMBIÓ","#1c1200","#fbbf24")}
          {e.tipoEntrega&&B(e.tipoEntrega==="COMERCIAL"?"COMERCIAL":"RESIDENCIAL",e.tipoEntrega==="COMERCIAL"?"#0c1a40":"#0a1a0a",e.tipoEntrega==="COMERCIAL"?"#38bdf8":"#86efac")}
          {(!!e.cambio||e.pvSubtipo==="cambio")&&B("CAMBIO","#1c0514","#ec4899")}
          {e.retiro&&B("RETIRO","#1c1000","#f97316")}
          {e.cobranza>0&&<span style={{marginLeft:"auto",background:"#1c1500",color:"#fbbf24",border:"1px solid #78350f",borderRadius:"6px",padding:"2px 10px",fontWeight:900,fontSize:"0.95rem"}}>COBRAR ${Number(e.cobranza).toLocaleString("es-AR")}</span>}
        </div>
        {e.reprogramado&&e.despachado&&!despVigente(e)&&<div style={{background:"#1c1500",border:"1px solid #78350f",color:"#fbbf24",borderRadius:"6px",padding:"3px 8px",fontSize:"0.85rem",fontWeight:700,marginBottom:"4px"}}>↻ Reprogramado: ya se había despachado el {fmtDespAnterior(e)}. Hay que volver a entregarlo.</div>}
        <div style={{color:"#f9fafb",fontSize:"1rem",fontWeight:700,lineHeight:1.3}}>{e.direccion}{refExtra?<span style={{color:"#9ca3af",fontWeight:400}}> — {refExtra}</span>:null}</div>
        <div style={{color:"#9ca3af",fontSize:"0.85rem"}}>{[e.localidad&&!/referencia/i.test(e.localidad)?e.localidad:"",e.partido,e.cp?"CP "+e.cp:""].filter(Boolean).join(" · ")}{zona&&zona!==e.partido?" · Zona "+zona:""}</div>
        {(e.clienteNombre||e.telefono)&&<div style={{color:"#d1d5db",fontSize:"0.88rem",marginTop:"2px"}}>{e.clienteNombre}{e.telefono?<span> 📞 {e.telefono}</span>:null}</div>}
        {e.retiro&&<div style={{background:"#2a1400",border:"1px solid #f97316",color:"#fdba74",borderRadius:"6px",padding:"4px 8px",fontSize:"0.95rem",fontWeight:800,marginTop:"4px"}}>🔄 HAY QUE RETIRAR{typeof e.retiro==="string"&&e.retiro!=="true"?": "+e.retiro:""}</div>}
        {e.horarioEntrega&&<div style={{color:"#93c5fd",fontSize:"0.9rem",fontWeight:700,marginTop:"2px"}}>🕐 Horario: {e.horarioEntrega}</div>}
        {e.notasCliente&&<div style={{color:"#d1d5db",fontSize:"0.9rem",fontStyle:"italic",marginTop:"2px"}}>📋 {e.notasCliente}</div>}
        {(og.l==="MANUAL"||og.l==="POSTVENTA")&&e.observaciones&&e.observaciones!==e.notasCliente&&<div style={{color:"#fde68a",fontSize:"0.9rem",fontWeight:600,marginTop:"2px"}}>📝 Obs: {e.observaciones}</div>}
        <div style={{display:"flex",gap:"12px",flexWrap:"wrap",color:"#9ca3af",fontSize:"0.8rem",marginTop:"4px"}}>
          <span>Turno <b style={{color:visT(e.turno||"").c}}>{e.turno||"—"}</b></span>
          <span>Fecha <b style={{color:"#d1d5db"}}>{e.fecha?fmtCorta(e.fecha):"—"}</b></span>
          {lote&&<span>Lote <b style={{color:"#4ade80"}}>{lote}</b></span>}
          <span>Bultos <b style={{color:e.preparado?"#60a5fa":"#f59e0b"}}>{e.preparado?(e.bultos||1):"No preparado"}</b></span>
        </div>
      </div>
    );
  };
  // Envío ya despachado: tarjeta compacta, apariencia apagada (amarillo)
  const renderDesp=e=>{
    const esFlex=e.origen==="ML";
    const nro=esFlex?(e.nroSeguimiento||e.id.slice(-10)):("#"+(e.nroOrdenTN||e.id.slice(-8)));
    const og=ORIG_TAG(e);
    const hs=e.despachoTs?new Date(e.despachoTs).toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit",hour12:false}):"";
    return(
      <div key={e.id} style={{background:"#1c1400",border:"1px solid #78350f",borderRadius:"10px",padding:"8px 12px",opacity:0.85}}>
        <div style={{display:"flex",gap:"6px",alignItems:"center",flexWrap:"wrap"}}>
          <span style={{background:"#3a2a00",color:"#fbbf24",borderRadius:"5px",padding:"2px 8px",fontSize:"0.8rem",fontWeight:900}}>🚚 DESPACHADO{hs?" "+hs:""}</span>
          <span style={{color:"#d6b370",fontWeight:700,fontFamily:"monospace",fontSize:"0.9rem"}}>{nro}</span>
          <span style={{color:og.c,fontSize:"0.75rem",fontWeight:800}}>{og.l}</span>
        </div>
        <div style={{color:"#b8a06a",fontSize:"0.88rem",marginTop:"2px"}}>{(e.direccion||"").split(" / ")[0]}{e.localidad&&!/referencia/i.test(e.localidad)?" · "+e.localidad:""}</div>
      </div>
    );
  };
  // Grupo por turno: contraído por defecto, encabezado grande
  const renderGrupos=(items,pref)=>agrupar(items).map(g=>{
    const v=visT(g.t);
    const k=pref+"-"+(g.t||"sin");
    const abierto=!!abiertos[k];
    const pend=g.items.filter(e=>!despVigente(e));
    const desp=g.items.filter(e=>despVigente(e));
    // Armado = ya tiene bultos cargados (preparado) o ya salió
    const nArm=g.items.filter(e=>e.preparado||despVigente(e)).length;
    const pctArm=g.items.length>0?Math.round(nArm/g.items.length*100):0;
    const kd=k+"-D";const verDesp=!!abiertos[kd];
    return(
      <div key={k} style={{marginBottom:"0.9rem"}}>
        <div onClick={()=>alternar(k)} style={{cursor:"pointer",position:"sticky",top:"54px",zIndex:40,background:`linear-gradient(90deg,${v.c}66 ${pctArm}%,${v.bg} ${pctArm}%)`,border:"2px solid "+v.c,borderRadius:"10px",padding:"12px 14px",marginBottom:"6px",display:"flex",justifyContent:"space-between",alignItems:"center",gap:"8px"}}>
          <span style={{color:v.c,fontWeight:900,fontSize:"1.15rem",letterSpacing:"0.03em"}}>{abierto?"▼":"▶"} {v.l}</span>
          <span style={{color:"#fff",fontWeight:800,fontSize:"0.95rem",whiteSpace:"nowrap"}}>{nArm}/{g.items.length} armados</span>
        </div>
        {abierto&&<div style={{display:"grid",gap:"6px"}}>
          {pend.map((e,i)=>renderCard(e,i))}
          {desp.length>0&&<div onClick={()=>alternar(kd)} style={{cursor:"pointer",background:"#1c1400",border:"1px dashed #78350f",color:"#fbbf24",borderRadius:"10px",padding:"10px 14px",fontWeight:800,fontSize:"0.95rem",textAlign:"center"}}>{verDesp?"▼ Ocultar":"▶ Ver"} despachados ({desp.length})</div>}
          {verDesp&&desp.map(renderDesp)}
        </div>}
      </div>
    );
  });

  return(
    <div style={{minHeight:"100vh",background:"#0a0e1a",color:"#fff",fontFamily:"sans-serif"}}>
      <style>{`*{box-sizing:border-box;}`}</style>
      <div style={{position:"sticky",top:0,zIndex:100,background:"#0f1420",borderBottom:"1px solid #1a1f2e",padding:"0.7rem 1rem",display:"flex",alignItems:"center",gap:"0.75rem"}}>
        <div style={{width:"26px",height:"26px",background:"linear-gradient(135deg,#6366f1,#8b5cf6)",borderRadius:"7px",display:"flex",alignItems:"center",justifyContent:"center"}}>🛵</div>
        <div>
          <div style={{fontWeight:800,fontSize:"0.92rem"}}>EnviosHub</div>
          <div style={{color:"#a5b4fc",fontSize:"0.68rem",fontWeight:700}}>{alias}</div>
        </div>
        {pendientesTotal>0&&<span style={{padding:"2px 10px",background:"#1c1200",border:"1px solid #f59e0b",color:"#f59e0b",borderRadius:"10px",fontSize:"0.7rem",fontWeight:700}}>{pendientesTotal} día{pendientesTotal>1?"s":""} por aceptar</span>}
        <div style={{marginLeft:"auto",display:"flex",alignItems:"center",gap:"0.6rem"}}>
          <span style={{color:"#4b5563",fontSize:"0.72rem"}}>{sesion.usuario}</span>
          <button onClick={()=>{clearSession();window.location.reload();}} style={{...S.btnSm(false),color:"#f87171"}}>Salir</button>
        </div>
      </div>

      <div style={{padding:"0.85rem 1rem",maxWidth:"760px",margin:"0 auto"}}>
        {err&&<div style={{background:"#1c0a0a",border:"1px solid #f87171",color:"#fca5a5",borderRadius:"8px",padding:"8px 12px",fontSize:"0.78rem",marginBottom:"10px"}}>{err}</div>}

        <div style={{display:"flex",gap:"6px",overflowX:"auto",paddingBottom:"8px",marginBottom:"8px"}}>
          {dias.map(f=>{
            const s=estadoDe(f);const u=ACUSE_UI[s.estado];const sel=f===fechaSel;
            const lf=enviosDe(f);const pctD=lf.length>0?Math.round(lf.filter(e=>e.preparado||despVigente(e)).length/lf.length*100):0;
            return(
              <button key={f} onClick={()=>setFechaSel(f)} style={{flexShrink:0,padding:"6px 12px",borderRadius:"10px",cursor:"pointer",textAlign:"center",background:progBg(pctD,"#34d399",sel?"#1e2440":"#0f1420"),border:"1px solid "+(sel?"#6366f1":s.estado==="aceptado"?"#065f46":s.estado==="vacio"?"#1a1f2e":u.c),color:s.estado==="vacio"?"#4b5563":"#e5e7eb"}}>
                <div style={{fontSize:"0.68rem",fontWeight:700,textTransform:"capitalize"}}>{f===hoy?"Hoy":new Date(f+"T12:00:00").toLocaleDateString("es-AR",{weekday:"short"})} {fmtCorta(f)}</div>
                <div style={{fontSize:"0.95rem",fontWeight:800,color:s.estado==="vacio"?"#4b5563":u.c}}>{enviosDe(f).length}</div>
                <div style={{fontSize:"0.62rem",color:pctD>0?"#f3f4f6":u.c,fontWeight:600,textShadow:pctD>0?"0 1px 2px rgba(0,0,0,.7)":"none"}}>{u.l}</div>
                {cantNuevosDia(f)>0&&<div style={{fontSize:"0.6rem",color:"#4ade80",fontWeight:800}}>🆕 {cantNuevosDia(f)}</div>}
              </button>
            );
          })}
        </div>

        {cargando&&<div style={{textAlign:"center",color:"#6b7280",padding:"2rem"}}>Cargando…</div>}

        {!cargando&&<>
          {/* Recuadro único: estado del lote + resumen + detalle de cambios + botón */}
          {(()=>{
            const nro=e=>e.nroSeguimiento||(e.nroOrdenTN?"#"+e.nroOrdenTN:e.id);
            const cc=ac.estado==="con_cambios";
            const titulo=ac.estado==="vacio"?"No tenés envíos asignados para este día"
              :ac.estado==="sin_aceptar"?"Lote nuevo: falta que lo aceptes"
              :cc?"Hay cambios: "+[ac.nuevos.length?ac.nuevos.length+" envío"+(ac.nuevos.length>1?"s":"")+" nuevo"+(ac.nuevos.length>1?"s":""):"",ac.cambiados.length?ac.cambiados.length+" modificado"+(ac.cambiados.length>1?"s":""):"",ac.quitados.length?ac.quitados.length+" quitado"+(ac.quitados.length>1?"s":""):""].filter(Boolean).join(", ")
              :"✓ Lote aceptado "+fmtHoraAcuse(acuse?.aceptadoTs)+(acuse?.aceptadoPor?" por "+acuse.aceptadoPor:"");
            const chip=(t,c,bg)=><span style={{background:bg,color:c,border:"1px solid "+c,borderRadius:"8px",padding:"4px 10px",fontWeight:800,fontSize:"0.9rem"}}>{t}</span>;
            const fila={fontSize:"0.9rem",padding:"3px 0",lineHeight:1.35};
            return(
          <div style={{background:ui.bg,border:"2px solid "+ui.c,borderRadius:"12px",padding:"0.9rem 1rem",marginBottom:"1rem"}}>
            <div style={{color:"#9ca3af",fontSize:"0.8rem",textTransform:"capitalize"}}>{fechaLarga(fechaSel)}</div>
            <div style={{color:ui.c,fontWeight:900,fontSize:"1.2rem",marginBottom:"6px"}}>{titulo}</div>
            {lista.length>0&&!cc&&<div style={{color:"#e5e7eb",fontSize:"0.95rem",fontWeight:700,marginBottom:"8px"}}>{lista.length} envío{lista.length!==1?"s":""} en total · {resumenTurnos}{cobTot>0?<span style={{color:"#fbbf24"}}> · A cobrar: ${cobTot.toLocaleString("es-AR")}</span>:null}</div>}
            {cc&&<div style={{maxHeight:"260px",overflowY:"auto",background:"#0a0e1a",borderRadius:"8px",padding:"6px 10px",marginBottom:"10px"}}>
              {ac.nuevos.map(e=><div key={"n"+e.id} style={{...fila,color:"#bbf7d0",fontSize:"0.85rem"}}>• <b>{nro(e)}</b> — {(e.direccion||"").split(" / ")[0].split(", Piso")[0]}{e.localidad&&!/referencia/i.test(e.localidad)?", "+e.localidad:""} <b style={{color:visT(e.turno||"").c}}>[{e.turno||"Sin turno"}]</b></div>)}
              {ac.cambiados.map(({e,antes})=><div key={"c"+e.id} style={{...fila,color:"#fcd34d"}}>✏ <b>{antes.nro}</b> — {(antes.turno||"")!==(e.turno||"")?`cambió de turno: ${antes.turno||"—"} → ${e.turno||"—"}`:"cambió la dirección"}: {e.direccion}</div>)}
              {ac.quitados.map(q=>{const otroDia=envios.find(e=>e.id===q.id);return<div key={"q"+q.id} style={{...fila,color:"#fca5a5"}}>➖ <b>{q.nro}</b> — {q.dir}: {otroDia?`pasó al ${fmtCorta(otroDia.fecha)}`:"ya no es tuyo para este día (reasignado, reprogramado o cancelado)"}</div>;})}
            </div>}
            {(ac.estado==="sin_aceptar"||cc)&&
              <button onClick={aceptar} disabled={guardando} style={{width:"100%",padding:"14px 18px",background:"linear-gradient(135deg,#10b981,#059669)",border:"none",borderRadius:"10px",color:"#fff",fontWeight:900,fontSize:"1.1rem",cursor:guardando?"wait":"pointer"}}>
                {guardando?"Guardando…":ac.estado==="sin_aceptar"?`✓ Aceptar lote (${lista.length})`:"✓ Aceptar cambios"}
              </button>}
          </div>);})()}

          {/* Listado: NUEVOS pendientes arriba de todo; después AM / PM. Todo contraído al entrar */}
          {renderGrupos(lResto,"R")}
        </>}
      </div>
    </div>
  );
}

function TabImprimir({envios,setEnvios,zc,lc}){
  const hoy=fechaHoy();
  const [fecha,setFecha]=useState(hoy);
  const [trans,setTrans]=useState("TODOS");
  const [turno,setTurno]=useState("TODOS");
  const [filZona,setFilZona]=useState("TODAS");
  const [filOrigen,setFilOrigen]=useState("TODOS"); // TODOS | FLEX | NO_FLEX
  const [busqueda,setBusqueda]=useState("");
  const logActivas=Object.entries(lc).filter(([,v])=>v.activa).map(([k])=>k);
  const tmap=buildTarifaMap(zc);
  const getImp=e=>calcImp(e,tmap,lc,zc);
  const lista=[...envios].filter(e=>{
    const f=e.fecha||e.fechaVenta||"";
    if(fecha&&f!==fecha)return false;
    if(trans!=="TODOS"&&e.trans!==trans)return false;
    if(turno!=="TODOS"&&e.turno!==turno)return false;
    if(filZona!=="TODAS"&&getZonaMLExt(e.partido,e.cp)!==filZona)return false;
    if(filOrigen==="FLEX"&&e.origen!=="ML")return false;
    if(filOrigen==="NO_FLEX"&&e.origen==="ML")return false;
    if(busqueda){const s=norm(busqueda);if(!(norm(e.direccion).includes(s)||norm(e.partido).includes(s)||norm(e.clienteNombre).includes(s)||(e.nroOrdenTN||"").includes(s)||(e.nroSeguimiento||"").includes(s)))return false;}
    return e.estado!=="cancelado";
  }).sort((a,b)=>{
    // NO FLEX primero, FLEX después
    const orA=a.origen==="ML"?1:0;
    const orB=b.origen==="ML"?1:0;
    if(orA!==orB)return orA-orB;
    // Dentro de cada grupo: por lote ASC, sin lote al final
    const la=loteTs(a)||"9";
    const lb=loteTs(b)||"9";
    if(la!==lb)return la.localeCompare(lb);
    const na=parseInt(a.nroOrdenTN||a.nroSeguimiento||a.id)||0;
    const nb=parseInt(b.nroOrdenTN||b.nroSeguimiento||b.id)||0;
    return na-nb;
  });
  const totalImp=lista.reduce((s,e)=>s+getImp(e),0);
  const cobTotal=lista.filter(e=>e.cobranza).reduce((s,e)=>s+(e.cobranza||0),0);
  const hayCobro=lista.some(e=>e.cobranza!==null&&e.cobranza>0);

  // Acuses de las logísticas para la fecha elegida (aceptación de lote)
  const [acusesDia,setAcusesDia]=useState({});
  useEffect(()=>{
    if(!fecha){setAcusesDia({});return;}
    const unsub=onSnapshot(query(collection(db,"acuses"),where("fecha","==",fecha)),
      snap=>{const m={};snap.docs.forEach(d=>{m[d.id]=d.data();});setAcusesDia(m);},
      err=>console.error("acuses:",err));
    return()=>unsub();
  },[fecha]);
  // Solo las logísticas que tienen un usuario de logística activo entran al circuito de aceptación
  const [logsConApp,setLogsConApp]=useState(()=>new Set());
  useEffect(()=>{
    const unsub=onSnapshot(query(collection(db,"usuarios"),where("rol","==","logistica")),
      snap=>setLogsConApp(new Set(snap.docs.map(d=>d.data()).filter(u=>u.activo!==false&&u.logistica).map(u=>u.logistica))),
      err=>console.error("usuarios logistica:",err));
    return()=>unsub();
  },[]);
  const estadoAcuseLog=l=>{
    const act=envios.filter(e=>(e.fecha||e.fechaVenta||"")===fecha&&e.trans===l&&e.estado!=="cancelado");
    return{act,...calcAcuse(act,acusesDia[acuseId(l,fecha)]),acuse:acusesDia[acuseId(l,fecha)]};
  };
  const chipsAcuse=logActivas.filter(l=>logsConApp.has(l)).map(l=>({l,...estadoAcuseLog(l)})).filter(x=>x.estado!=="vacio");

  const [pdfOrient,setPdfOrient]=useState("landscape");
  const [pdfFontSize,setPdfFontSize]=useState(14);
  const [pdfVersion,setPdfVersion]=useState("completa"); // "completa" | "simple"
  const generarPDF=()=>{
    const ahora=new Date();
    const ts=ahora.toLocaleDateString("es-AR",{weekday:"long",day:"numeric",month:"long",year:"numeric"})+" "+ahora.toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit",hour12:false});
    const origenLabel=filOrigen==="FLEX"?"Solo FLEX":filOrigen==="NO_FLEX"?"NO FLEX":"Todos";
    const fs=pdfFontSize;
    const esSimple=pdfVersion==="simple";

    const rows=lista.map((e,i)=>{
      const esFlex=e.origen==="ML";
      const dir=[e.direccion,e.localidad,e.partido,e.cp].filter(Boolean).join(" · ");
      const dirCorta=(e.direccion||"").split("/")[0].split("-")[0].split(",")[0].trim();
      const nroRef=esFlex?(e.nroSeguimiento||e.id.slice(-10)):("#"+(e.nroOrdenTN||e.id.slice(-8)));
      const zml=getZonaMLExt(e.partido,e.cp)||"";
      const refExtra=(e.referencia&&!e.direccion.toLowerCase().includes(e.referencia.toLowerCase().slice(0,20)))?" — "+e.referencia:"";
      const cobrar=e.cobranza?"$"+Number(e.cobranza).toLocaleString("es-AR"):"—";
      const loteCell=horaLote(e)||"—";
      const tI=tipoInfo(e);const tipoCell=`<span style="background:${tI.bgL};color:${tI.fgL};border-radius:3px;padding:0 4px;font-size:${fs-2}px;font-weight:700;">${tI.l}</span>`;
      const origenBadge=esFlex?`<span style="background:#1a3008;color:#84cc16;border-radius:3px;padding:0 4px;font-size:${fs-3}px;font-weight:700;">FLEX</span>`:`<span style="background:#0c1a40;color:#38bdf8;border-radius:3px;padding:0 4px;font-size:${fs-3}px;font-weight:700;">TN</span>`;
      const reprogBadge=e.reprogramado?`<span style="background:#1c1500;color:#d97706;border:1px solid #78350f;border-radius:3px;padding:0 4px;font-size:${fs-3}px;font-weight:700;margin-right:4px;white-space:nowrap;">&#x21BB; Reprog.</span>`:"";

      if(esSimple){
        return`<tr style="background:${i%2===0?"#fff":"#f9f9f9"};border-bottom:0.5px solid #e5e7eb;">
          <td style="padding:3px 4px;text-align:center;color:#888;width:20px;">${i+1}</td>
          <td style="padding:3px 4px;width:50px;color:#16a34a;font-weight:700;font-size:${fs-1}px;">${loteCell}</td>
          <td style="padding:3px 4px;font-family:monospace;font-size:${fs-1}px;color:#444;width:100px;">${nroRef}</td>
          <td style="padding:3px 4px;text-align:center;width:35px;">${tipoCell}</td>
          <td style="padding:3px 4px;text-align:center;width:25px;font-weight:${e.preparado&&(e.bultos||1)>1?700:400};color:${!e.preparado?"#d97706":"inherit"};">${e.preparado?(e.bultos||1):"N/P"}</td>
          <td style="padding:3px 4px;text-align:center;width:18px;"><div style="width:11px;height:11px;border:1px solid #aaa;border-radius:1px;display:inline-block;"></div></td>
          <td style="padding:3px 4px;font-weight:600;">${reprogBadge}${dirCorta}${!esFlex&&e.telefono?`<span style="display:block;font-weight:400;color:#555;font-size:${fs-2}px;">📞 ${e.telefono}</span>`:""}${!esFlex&&e.notasCliente?`<span style="display:block;font-weight:400;color:#6b7280;font-size:${fs-2}px;font-style:italic;">📋 ${e.notasCliente}</span>`:""}</td>
          <td style="padding:3px 4px;color:#555;">${(e.localidad&&!/referencia/i.test(e.localidad))?e.localidad:""}</td>
          <td style="padding:3px 4px;color:#555;">${e.partido||""}</td>
          <td style="padding:3px 4px;white-space:nowrap;font-size:${fs-1}px;">${zml}</td>
          <td style="padding:3px 4px;width:30px;text-align:center;">${e.turno||"—"}</td>
          <td style="padding:3px 4px;width:40px;text-align:center;">${e.fecha?fmtCorta(e.fecha):"—"}</td>
          ${hayCobro?`<td style="padding:3px 4px;width:70px;text-align:right;font-weight:${e.cobranza?"600":"400"};color:${e.cobranza?"#b45309":"#aaa"};">${cobrar}</td>`:""}
        </tr>`;
      } else {
        const td=(w,extra,val)=>`<td style="border-bottom:0.5px solid #ddd;padding:3px 4px;${w?"width:"+w+"px;":""}${extra||""}">${val}</td>`;
        return`<tr style="background:${i%2===0?"#fff":"#f9f9f9"}">
          ${td(20,"text-align:center;color:#888;",i+1)}
          ${td(55,"text-align:center;font-size:"+(fs-2)+"px;font-weight:700;color:#16a34a;",loteCell)}
          ${td(110,"font-family:monospace;font-size:"+(fs-1)+"px;color:#444;",nroRef)}
          <td style="border-bottom:0.5px solid #ddd;padding:3px 4px;text-align:center;font-size:${fs-2}px;font-weight:700;color:${tI.fgL};background:${tI.bgL};">${tI.l}</td>
          ${td(28,"text-align:center;font-weight:"+(e.preparado&&(e.bultos||1)>1?700:400)+";color:"+(e.preparado?"inherit":"#d97706")+";",e.preparado?(e.bultos||1):"N/P")}
          <td style="border-bottom:0.5px solid #ddd;padding:3px 4px;width:18px;text-align:center;"><div style="width:11px;height:11px;border:1px solid #aaa;border-radius:1px;display:inline-block;"></div></td>
          ${td("","font-weight:500;",reprogBadge+dir+refExtra+(!esFlex&&e.telefono?`<span style="display:block;font-weight:400;color:#555;font-size:${fs-2}px;">📞 ${e.telefono}</span>`:"")+(!esFlex&&e.notasCliente?`<span style="display:block;font-weight:400;color:#6b7280;font-size:${fs-2}px;font-style:italic;">📋 ${e.notasCliente}</span>`:""))}
          ${td("","white-space:nowrap;font-size:"+(fs-1)+"px;",zml)}
          ${td(32,"text-align:center;",e.turno||"—")}
          ${td(42,"text-align:center;",e.fecha?fmtCorta(e.fecha):"—")}
          ${hayCobro?td(72,"text-align:right;font-weight:"+(e.cobranza?600:400)+";color:"+(e.cobranza?"#b45309":"#aaa")+";",cobrar):""}
        </tr>`;
      }
    }).join("");

    const thPDF="background:#e8e8e8;padding:3px 4px;text-align:left;font-size:"+(fs-2)+"px;font-weight:700;text-transform:uppercase;color:#555;border-bottom:1.5px solid #333;";
    const headerRow=esSimple
      ?`<tr><th style="${thPDF}width:20px;">#</th><th style="${thPDF}width:50px;">Lote</th><th style="${thPDF}width:100px;">Nro envio</th><th style="${thPDF}width:35px;text-align:center;">Tipo</th><th style="${thPDF}width:25px;text-align:center;">Blts</th><th style="${thPDF}width:18px;text-align:center;">Chk</th><th style="${thPDF}">Direccion</th><th style="${thPDF}">Ciudad</th><th style="${thPDF}">Partido</th><th style="${thPDF}white-space:nowrap;">Zona</th><th style="${thPDF}width:30px;text-align:center;">Turno</th><th style="${thPDF}width:40px;text-align:center;">Fecha</th>${hayCobro?`<th style="${thPDF}width:70px;text-align:right;">Cobrar</th>`:""}</tr>`
      :`<tr><th style="${thPDF}width:20px;">#</th><th style="${thPDF}width:55px;text-align:center;">Lote</th><th style="${thPDF}width:100px;">Nro envio / orden</th><th style="${thPDF}width:38px;text-align:center;">Tipo</th><th style="${thPDF}width:28px;text-align:center;">Blts</th><th style="${thPDF}width:18px;text-align:center;">Chk</th><th style="${thPDF}">Direccion · Localidad · Partido · CP · Referencia</th><th style="${thPDF}white-space:nowrap;">Zona</th><th style="${thPDF}width:32px;text-align:center;">Turno</th><th style="${thPDF}width:42px;text-align:center;">Fecha</th>${hayCobro?`<th style="${thPDF}width:72px;text-align:right;">Cobrar</th>`:""}</tr>`;

    const html=`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Envios ${fecha||"hoy"}</title><style>
      @page{size:A4 ${pdfOrient};margin:8mm 10mm;}
      body{font-family:Arial,sans-serif;font-size:${fs}px;margin:0;color:#111;}
      table{width:100%;border-collapse:collapse;}
      th{${thPDF}}
      td{font-size:${fs}px;}
      thead{display:table-header-group;}
      .page-header{margin-bottom:4px;}
      @media print{button{display:none!important;}.page-header{page-break-inside:avoid;}}
    </style></head><body>
    <div class="page-header" style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:4px;">
      <span style="font-weight:700;font-size:${fs+2}px;">${trans!=="TODOS"?(lc[trans]?.nombreFormal||trans):origenLabel} · ${ts}</span>
      <span style="font-size:${fs-1}px;color:#888;">${lista.length} envios · Total: $${totalImp.toLocaleString("es-AR")}${cobTotal?" · A cobrar: $"+cobTotal.toLocaleString("es-AR"):""}</span>
    </div>
    <table>
      <thead>${headerRow}</thead>
      <tbody>${rows}</tbody>
    </table>
    <div style="border-top:1.5px solid #333;margin-top:4px;padding-top:3px;font-size:${fs-2}px;color:#555;">${lista.length} envios</div>
    <script>
      window.onload=function(){
        // Numerar páginas
        window.print();
      };
    <\/script>
    </body></html>`;
    const w=window.open("","_blank");if(!w){alert("Permite ventanas emergentes.");return;}w.document.write(html);w.document.close();
  };
  return(
    <div>
      {chipsAcuse.length>0&&<div style={{display:"flex",gap:"6px",flexWrap:"wrap",alignItems:"center",marginBottom:"0.6rem"}}>
        <span style={{color:"#6b7280",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase"}}>Aceptación de lote</span>
        {chipsAcuse.map(x=>{
          const u=ACUSE_UI[x.estado];
          const detalle=[x.nuevos.length&&`${x.nuevos.length} nuevo${x.nuevos.length>1?"s":""}`,x.cambiados.length&&`${x.cambiados.length} modificado${x.cambiados.length>1?"s":""}`,x.quitados.length&&`${x.quitados.length} quitado${x.quitados.length>1?"s":""}`].filter(Boolean).join(", ");
          const armX=x.act.filter(e=>e.preparado||despVigente(e)).length;
          const pctX=x.act.length>0?Math.round(armX/x.act.length*100):0;
          return<button key={x.l} onClick={()=>setTrans(x.l)} title={x.estado==="con_cambios"?detalle:""} style={{padding:"4px 10px",background:progBg(pctX,u.c,u.bg),border:"1px solid "+u.c,color:"#f3f4f6",textShadow:"0 1px 2px rgba(0,0,0,.7)",borderRadius:"8px",fontSize:"0.72rem",fontWeight:700,cursor:"pointer"}}>
            {x.l} · {armX}/{x.act.length} arm. · {u.l}{x.estado==="aceptado"&&x.acuse?` ${fmtHoraAcuse(x.acuse.aceptadoTs)}`:""}{x.estado==="con_cambios"&&detalle?` (${detalle})`:""}
          </button>;
        })}
      </div>}
      <div style={{...S.card,padding:"0.75rem 1rem",marginBottom:"0.9rem",display:"flex",gap:"0.5rem",flexWrap:"wrap",alignItems:"center"}}>
        <div style={{display:"flex",alignItems:"center",gap:"0.5rem"}}>
          <span style={{color:"#6b7280",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase"}}>Fecha</span>
          <input type="date" value={fecha} onChange={e=>setFecha(e.target.value)} style={{...S.input,padding:"5px 10px",width:"140px"}}/>
        </div>
        <span style={{color:"#252d40",fontSize:"0.6rem"}}>|</span>
        <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>
          {["TODOS","FLEX","NO_FLEX"].map(o =><button key={o} onClick={()=>setFilOrigen(o)} style={o==="FLEX"?{...S.btnSm(filOrigen===o,"#84cc16"),border:filOrigen===o?"1px solid #84cc16":"1px solid #1a3008",color:filOrigen===o?"#84cc16":"#4b7a10"}:S.btnSm(filOrigen===o,"#6366f1")}>{o==="TODOS"?"Todos":o==="FLEX"?"Solo FLEX":"NO FLEX"}</button>)}
        </div>
        <span style={{color:"#252d40",fontSize:"0.6rem"}}>|</span>
        <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>{["TODOS",...logActivas].map(t =><button key={t} onClick={()=>setTrans(t)} style={S.btnSm(trans===t,lc[t]?.color||"#6366f1")}>{t}</button>)}</div>
        <span style={{color:"#252d40",fontSize:"0.6rem"}}>|</span>
        <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>{["TODAS",...ZONAS_ML_LIST].map(z=><button key={z} onClick={()=>setFilZona(z)} style={S.btnSm(filZona===z,ZONA_ML_COLOR[z]||"#6366f1")}>{z}</button>)}</div>
        <span style={{color:"#252d40",fontSize:"0.6rem"}}>|</span>
        <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>{["TODOS",...TURNOS].map(t =><button key={t} onClick={()=>setTurno(t)} style={S.btnSm(turno===t,"#8b5cf6")}>{t}</button>)}</div>
        <input value={busqueda} onChange={e=>setBusqueda(e.target.value)} placeholder="Buscar..." style={{...S.input,width:"160px",padding:"0.3rem 0.65rem",fontSize:"0.78rem"}}/>
        <div style={{marginLeft:"auto",display:"flex",gap:"6px",alignItems:"center"}}>
          <button onClick={()=>{
            const filas=lista.map((e,i)=>{
              const esFlex=e.origen==="ML";
              const lote=horaLote(e);
              return{"#":i+1,
                Lote:lote,
                Tipo:tipoInfo(e).l,
                Reprogramado:e.reprogramado?"SI":"",
                Direccion:[e.direccion,e.localidad,e.partido,e.cp].filter(Boolean).join(" · "),
                Referencia:e.referencia||"",
                NroEnvio:esFlex?(e.nroSeguimiento||""):"",
                NroOrden:esFlex?"":"#"+(e.nroOrdenTN||""),
                Zona:getZonaMLExt(e.partido,e.cp)||"",
                Turno:e.turno||"",
                Fecha:e.fecha||"",
                Bultos:e.bultos||1,
                Cobrar:e.cobranza||""};
            });
            exportarXLSX(filas,"imprimir_"+fechaHoy());
          }} style={{...S.btn(false),border:"1px solid #10b981",color:"#10b981",padding:"0.4rem 0.9rem",fontSize:"0.78rem"}}>⬇ Excel</button>
          <div style={{display:"flex",gap:"4px",alignItems:"center"}}>
            <button onClick={()=>setPdfVersion(pdfVersion==="completa"?"simple":"completa")} style={{...S.btnSm(pdfVersion==="simple","#f59e0b"),padding:"4px 10px",fontSize:"0.72rem"}} title="Cambiar versión">{pdfVersion==="simple"?"📋 Simple":"📄 Completa"}</button>
          <button onClick={()=>setPdfOrient(pdfOrient==="landscape"?"portrait":"landscape")} style={{...S.btnSm(false),padding:"4px 10px",fontSize:"0.72rem",color:"#9ca3af"}} title="Cambiar orientación">{pdfOrient==="landscape"?"↔ Horizontal":"↕ Vertical"}</button>
            <select value={pdfFontSize} onChange={e=>setPdfFontSize(Number(e.target.value))} style={{...S.input,padding:"3px 6px",fontSize:"0.72rem",width:"70px"}} title="Tamaño de letra">
              {[9,10,11,12,13,14].map(n=><option key={n} value={n}>{n}px</option>)}
            </select>
          </div>
          <button onClick={generarPDF} style={{...S.btn(true),background:"linear-gradient(135deg,#6366f1,#8b5cf6)",padding:"0.5rem 1.1rem"}}>Generar PDF</button>
        </div>
      </div>
      <div style={{...S.card,padding:"0.65rem 1rem",marginBottom:"0.9rem",display:"flex",gap:"1.5rem",flexWrap:"wrap"}}>
        <div><span style={{color:"#6b7280",fontSize:"0.72rem"}}>Envios: </span><span style={{color:"#e5e7eb",fontWeight:700}}>{lista.length}</span></div>
        <div><span style={{color:"#6b7280",fontSize:"0.72rem"}}>Total: </span><span style={{color:"#10b981",fontWeight:700}}>{fmt(totalImp)}</span></div>
        {cobTotal>0&&<div><span style={{color:"#6b7280",fontSize:"0.72rem"}}>A cobrar: </span><span style={{color:"#fbbf24",fontWeight:700}}>{fmt(cobTotal)}</span></div>}
      </div>
      {lista.length===0?<div style={{textAlign:"center",padding:"3rem",color:"#4b5563"}}><div style={{fontSize:"2rem"}}>📋</div><p>Sin envios para los filtros seleccionados</p></div>:(
        <div style={{...S.card,overflow:"auto"}}>
          <table style={{width:"100%",borderCollapse:"collapse",fontSize:"0.78rem"}}>
            <thead><tr style={{background:"#12172a",borderBottom:"1px solid #252d40"}}>
              <th style={{...thSt,width:"28px",textAlign:"center"}}>#</th>
              <th style={{...thSt,width:"60px",textAlign:"center"}}>Lote</th>
              <th style={{...thSt,width:"42px",textAlign:"center"}}>Tipo</th>
              <th style={thSt}>Direccion · Localidad · Partido · CP · Referencia</th>
              <th style={{...thSt,width:"110px"}}>Nro envio / orden</th>
              <th style={{...thSt,width:"50px"}}>Zona</th>
              <th style={{...thSt,width:"45px"}}>Turno</th>
              <th style={{...thSt,width:"55px"}}>Fecha</th>
              {hayCobro&&<th style={{...thSt,width:"80px",textAlign:"right"}}>Cobrar</th>}
              <th style={{...thSt,textAlign:"center",width:"35px"}}>Blts</th>
              <th style={{...thSt,textAlign:"center",width:"28px"}}>Chk</th>
            </tr></thead>
            <tbody>{lista.map((e,i)=>{
              const zml=getZonaMLExt(e.partido,e.cp)||"-";
              const esFlex=e.origen==="ML";
              const nroRef=esFlex?(e.nroSeguimiento||"..."+e.id.slice(-8)):"#"+(e.nroOrdenTN||e.id.slice(-8));
              const dir=[e.direccion,e.localidad,e.partido,e.cp].filter(Boolean).join(" · ");
      const tipoBadge=e.tipoEntrega?`<span style="background:${e.tipoEntrega==="COMERCIAL"?"#dbeafe":"#dcfce7"};color:${e.tipoEntrega==="COMERCIAL"?"#1d4ed8":"#15803d"};border-radius:3px;padding:0 4px;font-size:8px;font-weight:700;margin-right:4px;">${e.tipoEntrega==="COMERCIAL"?"COM":"RES"}</span>`:"";
              return(
              <tr key={e.id} style={{borderBottom:"1px solid #1a1f2e",background:i%2===0?"transparent":"#0d1119"}}>
                <td style={{...tdSt,textAlign:"center",color:"#4b5563"}}>{i+1}</td>
                <td style={{...tdSt,textAlign:"center",width:"52px"}}>
                  {loteTs(e)
                    ?<span style={{background:esFlex?"#0d1c04":"#0c1a40",color:esFlex?"#84cc16":"#38bdf8",padding:"1px 5px",borderRadius:"4px",fontSize:"0.68rem",fontWeight:700,whiteSpace:"nowrap"}}>{horaLote(e)}</span>
                    :<span style={{color:"#374151"}}>—</span>}
                </td>
                <td style={{...tdSt,textAlign:"center"}}>
                  {(()=>{const t=tipoInfo(e);return<span style={{padding:"1px 6px",borderRadius:"3px",fontSize:"0.65rem",fontWeight:700,background:t.bg,color:t.fg}}>{t.l}</span>;})()}
                </td>
                <td style={{...tdSt,whiteSpace:"normal",lineHeight:1.3}}>
                  {e.reprogramado&&<span style={{background:"#1c1500",color:"#fbbf24",border:"1px solid #78350f",padding:"1px 5px",borderRadius:"4px",fontSize:"0.65rem",fontWeight:700,marginRight:"5px",whiteSpace:"nowrap"}}>⟳ Reprog.</span>}
                  {dir}{e.referencia&&!e.direccion.toLowerCase().includes(e.referencia.toLowerCase().slice(0,20))?<span style={{color:"#6b7280",fontSize:"0.72rem"}}> — {e.referencia}</span>:null}
                </td>
                <td style={{...tdSt,fontFamily:"monospace",fontSize:"0.72rem",color:esFlex?"#9ca3af":"#7dd3fc"}}>{nroRef}</td>
                <td style={tdSt}>{zml}</td>
                <td style={{...tdSt,textAlign:"center"}}>{e.turno||"—"}</td>
                <td style={{...tdSt,color:"#9ca3af"}}>{e.fecha?fmtCorta(e.fecha):"—"}</td>
                {hayCobro&&<td style={{...tdSt,textAlign:"right"}}>{e.cobranza?<span style={{color:"#fbbf24",fontWeight:700}}>{fmt(e.cobranza)}</span>:<span style={{color:"#374151"}}>—</span>}</td>}
                <td style={{...tdSt,textAlign:"center",fontWeight:e.preparado&&(e.bultos||1)>1?700:400,color:!e.preparado?"#f59e0b":"inherit"}}>
                  {e.preparado?(e.bultos||1):"N/P"}
                </td>
                <td style={{...tdSt,textAlign:"center"}}><div style={{width:"13px",height:"13px",border:"1px solid #374151",borderRadius:"2px",margin:"auto"}}/></td>
              </tr>);})}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
// TAB POST VENTA
// ════════════════════════════════════════════════════════════════════
// Paleta de colores para tipos de incidente Post Venta (se ciclan al crear tipos nuevos)
const TIPO_PV_COLORS=[
  {bg:"#1c1500",border:"#78350f",t:"#fbbf24"},
  {bg:"#0c1a40",border:"#1e3a8a",t:"#93c5fd"},
  {bg:"#150d25",border:"#7e22ce",t:"#c4b5fd"},
  {bg:"#1c0a0a",border:"#7f1d1d",t:"#fca5a5"},
  {bg:"#04231f",border:"#065f46",t:"#6ee7b7"},
  {bg:"#1a1033",border:"#4c1d95",t:"#c4b5fd"},
  {bg:"#0b2436",border:"#075985",t:"#7dd3fc"},
  {bg:"#241505",border:"#7c2d12",t:"#fdba74"},
];
// Tipos de incidente por defecto — se usan hasta que un admin los gestione desde el tab Post Venta
// (se guardan entonces en config/expedicion.tiposPV)
const TIPOS_PV_DEFAULT=[
  {k:"faltante",          l:"Faltante",           ...TIPO_PV_COLORS[0]},
  {k:"cruce_etiqueta",    l:"Cruce de etiqueta",  ...TIPO_PV_COLORS[1]},
  {k:"embalaje",          l:"Embalaje deficiente",...TIPO_PV_COLORS[2]},
  {k:"producto_incorrecto",l:"Producto incorrecto",...TIPO_PV_COLORS[3]},
];

function imprimirNotaPV(caso,envioDoc,tipoLabelOverride){
  const pvId=caso.nroCaso||("PV-"+caso.id.slice(-6).toUpperCase());
  const fecha=caso.fechaCreacion?new Date(caso.fechaCreacion).toLocaleDateString("es-AR"):"";
  const tipoLabel=tipoLabelOverride||caso.tipoIncidente||"";
  const direccionFull=[caso.direccion,caso.localidad,caso.partido,caso.cp].filter(Boolean).join(", ");
  const fechaEntrega=(envioDoc?.fecha)?new Date(envioDoc.fecha+"T12:00:00").toLocaleDateString("es-AR"):"—";
  const esCambio=caso.subtipoEnvio==="cambio";
  const tipoEnvioLabel=esCambio?"CAMBIO":"ENVÍO";

  const bloqueQueEnvia=caso.queEnvia?`
    <div class="bloque">
      <div class="bloque-label">QUÉ SE ENVÍA</div>
      <div class="bloque-val">${caso.queEnvia}</div>
    </div>`:"";

  const bloqueQueRetira=(esCambio&&caso.queRetira)?`
    <div class="bloque retiro">
      <div class="bloque-label">⬅ QUÉ SE RETIRA</div>
      <div class="bloque-val">${caso.queRetira}</div>
    </div>`:"";

  const bloqueNotas=caso.notasResolucion?`
    <div class="bloque">
      <div class="bloque-label">NOTAS</div>
      <div class="bloque-val notas">${caso.notasResolucion}</div>
    </div>`:"";

  const copia=`
    <div class="copia">
      <div class="header">
        <div class="header-left">
          <div class="empresa">Umpapel Distribuidora</div>
          <div class="doc-title">Nota Post Venta ${esCambio?'— <span class="cambio-badge">CAMBIO</span>':''}</div>
        </div>
        <div class="header-right">
          <div class="pvid">${pvId}</div>
          <div class="fecha-hdr">${fecha}</div>
          ${caso.envioId?`<div class="envio-id">Envío: <strong>${caso.envioId}</strong></div>`:""}
        </div>
      </div>

      <div class="row3" style="margin-bottom:3mm">
        <div class="mini-field"><div class="mlabel">Orden original</div><div class="mval">#${caso.ordenOriginal||"—"}</div></div>
        <div class="mini-field"><div class="mlabel">Incidente</div><div class="mval">${tipoLabel||"—"}</div></div>
        <div class="mini-field"><div class="mlabel">Logística / Turno</div><div class="mval">${envioDoc?.trans||"—"} ${envioDoc?.turno||""} · ${fechaEntrega}</div></div>
      </div>

      <div class="dest-card">
        <div class="dest-nombre">${caso.clienteNombre||"—"}</div>
        <div class="dest-linea">${direccionFull||"—"}</div>
        ${caso.telefono?`<div class="dest-tel">Tel: ${caso.telefono}</div>`:""}
      </div>

      <div class="bloques">
        ${bloqueQueEnvia}
        ${bloqueQueRetira}
        ${bloqueNotas}
      </div>

      ${(caso.armador||caso.controlador)?`
      <div class="armadores">
        ${caso.armador?`<span>Armado: <strong>${caso.armador}</strong></span>`:""}
        ${caso.controlador?`<span>Control: <strong>${caso.controlador}</strong></span>`:""}
      </div>`:""}
    </div>`;

  const html=`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Nota ${pvId}</title>
  <style>
    @page{size:A4;margin:14mm 16mm}
    *{box-sizing:border-box}
    body{font-family:Arial,sans-serif;color:#111;margin:0;padding:0;font-size:11pt}
    .copia{min-height:120mm;display:flex;flex-direction:column;gap:3mm;page-break-inside:avoid}
    .copia+.copia{border-top:2px dashed #bbb;margin-top:8mm;padding-top:8mm}

    .header{display:flex;justify-content:space-between;align-items:flex-start;padding-bottom:3mm;border-bottom:1.5px solid #222;margin-bottom:3mm}
    .empresa{font-size:8pt;color:#666;text-transform:uppercase;letter-spacing:.5px}
    .doc-title{font-size:15pt;font-weight:700;color:#111;line-height:1.1}
    .cambio-badge{font-size:11pt;font-weight:700;color:#92400E;background:#FEF3C7;padding:0 5px;border-radius:3px}
    .header-right{text-align:right}
    .pvid{font-size:16pt;font-weight:800;color:#111;letter-spacing:.5px}
    .fecha-hdr{font-size:9pt;color:#666}
    .envio-id{font-size:9pt;color:#555;margin-top:1mm}

    .row3{display:grid;grid-template-columns:1fr 1fr 1.4fr;gap:3mm}
    .mini-field{}
    .mlabel{font-size:7pt;color:#888;text-transform:uppercase;font-weight:600}
    .mval{font-size:10pt;font-weight:700;color:#111}

    .dest-card{border:1.5px solid #222;border-radius:5px;padding:3mm 4mm}
    .dest-nombre{font-size:13pt;font-weight:700}
    .dest-linea{font-size:10pt;color:#333;margin-top:1mm}
    .dest-tel{font-size:9pt;color:#555;margin-top:1mm}

    .bloques{display:flex;flex-direction:column;gap:2mm;flex:1}
    .bloque{border:1px solid #ddd;border-radius:4px;overflow:hidden}
    .bloque.retiro{border-color:#b45309}
    .bloque-label{background:#f0f0ee;padding:1.5mm 3mm;font-size:7.5pt;font-weight:700;color:#555;text-transform:uppercase;letter-spacing:.5px}
    .bloque.retiro .bloque-label{background:#FEF3C7;color:#92400E}
    .bloque-val{padding:2.5mm 3mm;font-size:11pt;line-height:1.5;min-height:9mm}
    .bloque-val.notas{font-size:10pt;color:#444;font-style:italic}

    .armadores{font-size:8.5pt;color:#666;display:flex;gap:8mm;margin-top:auto;padding-top:2mm;border-top:.5px solid #eee}
  </style></head><body>${copia}${copia}</body></html>`;

  const win=window.open("","_blank","width=820,height=1000");
  win.document.write(html);
  win.document.close();
  win.onload=()=>win.print();
}

// ── QR SVG generator (simple version usando qrcode URL) ──
// Dirección para imprimir: la dirección de ML ya suele traer CP/localidad/partido; solo se agrega lo que falte.
function direccionPV(caso){
  const base=String(caso.direccion||"").trim();
  const low=base.toLowerCase();
  const extra=[caso.localidad,caso.partido,caso.cp].map(x=>String(x||"").trim()).filter(x=>x&&!low.includes(x.toLowerCase()));
  const uniq=extra.filter((x,i)=>extra.findIndex(y=>y.toLowerCase()===x.toLowerCase())===i);
  return [base,...uniq].filter(Boolean).join(", ");
}
// Tamaño de letra de la dirección según largo, para que entre en la etiqueta
function ptDireccion(txt,max=16){
  const n=(txt||"").length;
  return n>150?11.5:n>115?12.5:n>85?14:max;
}

function qrDataURL(text,cell=5){
  // QR generado localmente (data URL): no depende de servicios externos ni de internet al imprimir.
  const q=qrcode(0,"M");
  q.addData(String(text));
  q.make();
  return q.createDataURL(cell,4);
}

// QR de bulto: "41514-B2-3" = orden 41514, bulto 2 de 3. Sin sufijo (1 bulto, etiquetas viejas, ML) devuelve bulto 0.
function parseQrBulto(txt){const t=String(txt||"").trim();const m=t.match(/^(.+?)-B(\d+)-(\d+)$/i);return m?{base:m[1],bulto:+m[2],total:+m[3]}:{base:t,bulto:0,total:0};}

// Etiqueta de bulto Umpapel (vertical 102x152). bultos: cantidad a imprimir (por defecto, la del envío)
// lista: bultos puntuales a imprimir (ej. [2]); si no se indica, imprime todos
function imprimirEtiquetaUmpapel(envio,bultos,lista){
  const e=bultos?{...envio,bultos}:envio;
  // Envío por transporte: sale el rótulo de transporte (destinatario, tipo de entrega y transporte), no la etiqueta estándar
  if(e.envioTransporte){imprimirRotulosTransporte(e,{bultos:e.bultos,lista});return;}
  imprimirEtiquetasUmpapel(e,{qrUrl:t=>qrDataURL(t,4),zona:getZonaMLExt(e.partido,e.cp),bultos:lista});
}
// Registro de la impresión (cuándo, quién, cuántas y qué datos tenía la etiqueta). Si después cambia algo, Salida frena el pedido.
function mkEtiqImpresa(envio,bultos,sesion,reimpresion=false){
  return{ts:new Date().toISOString(),bultos,por:sesion?(sesion.nombre||sesion.usuario||sesion.id||""):"",
    reimpresiones:(envio.etiqImpresa?.reimpresiones||0)+(reimpresion?1:0),snap:snapEtiqueta(envio,bultos)};
}
// Etiqueta impresa y luego modificada: devuelve los campos que cambiaron (vacío = todo OK)
const etiqCambios=e=>e&&e.etiqImpresa&&e.etiqImpresa.snap?cambiosEtiqueta(e.etiqImpresa.snap,e):[];

function imprimirFormularioArmadoPV(caso, envioDoc, tipoLabelOverride){
  const pvId=caso.nroCaso||("PV-"+caso.id.slice(-6).toUpperCase());
  const envioId=caso.envioId||pvId+"E";
  const fechaDespacho=envioDoc?.fecha?new Date(envioDoc.fecha+"T12:00:00").toLocaleDateString("es-AR"):"—";
  const trans=envioDoc?.trans||caso.envioTrans||"—";
  const direccionFull=direccionPV(caso);
  // Nombre legible del tipo: el que viene de la config; si no, se arma desde la clave (producto_incorrecto -> Producto incorrecto)
  const tipoLabel=tipoLabelOverride||(caso.tipoIncidente?(caso.tipoIncidente.replace(/_/g," ").replace(/^./,c=>c.toUpperCase())):"");
  const qrSrc=qrDataURL(envioId);

  const copia=`
    <div class="copia">
      <div class="header">
        <div>
          <div class="empresa">Umpapel Distribuidora</div>
          <div class="doc-title">Formulario de Armado — <span style="color:#6366f1">POST VENTA</span></div>
        </div>
        <div style="display:flex;align-items:flex-start;gap:3mm">
          <div style="text-align:right">
            <div class="pvid">${pvId}</div>
            <div class="sub">Envío: <strong>${envioId}</strong></div>
          </div>
          <img src="${qrSrc}" width="64" height="64"/>
        </div>
      </div>
      <div class="row3">
        <div class="field"><div class="flabel">Cliente</div><div class="fval">${caso.clienteNombre||"—"}</div></div>
        <div class="field"><div class="flabel">Logística</div><div class="fval">${trans}</div></div>
        <div class="field"><div class="flabel">Fecha despacho</div><div class="fval">${fechaDespacho}</div></div>
      </div>
      <div class="field full"><div class="flabel">Dirección</div><div class="fval">${direccionFull||"—"}</div></div>
      <div class="row2">
        <div class="field"><div class="flabel">Teléfono</div><div class="fval">${caso.telefono||"—"}</div></div>
        <div class="field"><div class="flabel">Motivo / Tipo</div><div class="fval tipo">${tipoLabel||"—"}</div></div>
      </div>
      <div class="field full envia"><div class="flabel">📦 QUÉ SE ENVÍA</div><div class="fval big">${caso.queEnvia||"—"}</div></div>
      ${caso.notasResolucion?`<div class="field full"><div class="flabel">Notas para el armador</div><div class="fval notas">${caso.notasResolucion}</div></div>`:""}
    </div>`;

  const css=`
    @page{size:A4 landscape;margin:8mm 12mm}
    *{box-sizing:border-box}
    html,body{margin:0;padding:0}
    body{font-family:Arial,sans-serif;color:#111;font-size:12pt;height:194mm;display:flex}
    .copia{width:50%;height:194mm;overflow:hidden;display:flex;flex-direction:column;gap:3mm;padding:0 5mm 0 0;border-right:2px dashed #999}
    .copia+.copia{border-right:none;padding:0 0 0 5mm}
    .header{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #111;padding-bottom:2mm}
    .empresa{font-size:9pt;color:#666;text-transform:uppercase;letter-spacing:.5px}
    .doc-title{font-size:15pt;font-weight:800;color:#111}
    .pvid{font-size:18pt;font-weight:900;color:#6366f1}
    .sub{font-size:11pt;color:#555}
    .row3{display:grid;grid-template-columns:1fr 1fr;gap:3mm 4mm}.row3 .field:first-child{grid-column:1/-1}
    .row2{display:grid;grid-template-columns:1fr 1fr;gap:4mm}
    .flabel{font-size:9pt;color:#888;text-transform:uppercase;font-weight:700;margin-bottom:.8mm}
    .fval{font-size:12.5pt;font-weight:600;color:#111;border-bottom:1px solid #ddd;padding-bottom:1mm;min-height:6mm}
    .fval.big{font-size:14pt;font-weight:700;min-height:9mm;padding:1.5mm 0}
    .fval.notas{font-size:11pt;color:#444;font-style:italic;min-height:7mm}
    .fval.tipo{color:#92400E;font-weight:700}
    .field.envia .flabel{color:#065f46;background:#ecfdf5;padding:1mm 2mm;border-radius:2px}
    .field.envia .fval{border:1.5px solid #065f46;border-radius:3px;padding:2mm;min-height:14mm}
  `;

  const html=`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Armado ${pvId}</title><style>${css}</style></head><body>${copia}${copia}</body></html>`;
  const win=window.open("","_blank","width=1050,height=750");
  win.document.write(html);win.document.close();win.onload=()=>win.print();
}

function imprimirFormularioLogisticaPV(caso, envioDoc){
  const pvId=caso.nroCaso||("PV-"+caso.id.slice(-6).toUpperCase());
  const envioId=caso.envioId||pvId+"E";
  const fechaVisita=envioDoc?.fecha?new Date(envioDoc.fecha+"T12:00:00").toLocaleDateString("es-AR"):"—";
  const trans=envioDoc?.trans||caso.envioTrans||"—";
  const direccionFull=direccionPV(caso);
  const qrSrc=qrDataURL(envioId);

  const copia=`
    <div class="copia">
      <div class="header">
        <div>
          <div class="empresa">Umpapel Distribuidora</div>
          <div class="doc-title">Formulario para Logística — <span style="color:#10b981">POST VENTA</span></div>
        </div>
        <div style="display:flex;align-items:flex-start;gap:3mm">
          <div style="text-align:right">
            <div class="pvid">${pvId}</div>
            <div class="sub">Envío: <strong>${envioId}</strong></div>
          </div>
          <img src="${qrSrc}" width="64" height="64"/>
        </div>
      </div>
      <div class="row3">
        <div class="field"><div class="flabel">Cliente</div><div class="fval">${caso.clienteNombre||"—"}</div></div>
        <div class="field"><div class="flabel">Logística</div><div class="fval log">${trans}</div></div>
        <div class="field"><div class="flabel">Fecha de visita</div><div class="fval">${fechaVisita}</div></div>
      </div>
      <div class="field full"><div class="flabel">Dirección completa</div><div class="fval">${direccionFull||"—"}</div></div>
      <div class="row2">
        <div class="field"><div class="flabel">Teléfono</div><div class="fval">${caso.telefono||"—"}</div></div>
        <div class="field"><div class="flabel">Horario de entrega</div><div class="fval">${caso.horarioEntrega||"Sin restricción"}</div></div>
      </div>
      <div class="pair"><div class="field envia"><div class="flabel">📦 QUÉ SE ENTREGA</div><div class="fval big">${caso.queEnvia||"—"}</div></div>
      ${caso.queRetira?`<div class="field retira"><div class="flabel">↩ QUÉ SE RETIRA DEL CLIENTE</div><div class="fval big">${caso.queRetira}</div></div>`:""}</div>
      ${caso.instruccionesEspeciales?`<div class="field full"><div class="flabel">⚠ Instrucciones especiales</div><div class="fval notas">${caso.instruccionesEspeciales}</div></div>`:""}
    </div>`;

  const css=`
    @page{size:A4 landscape;margin:8mm 12mm}
    *{box-sizing:border-box}
    html,body{margin:0;padding:0}
    body{font-family:Arial,sans-serif;color:#111;font-size:12pt;height:194mm;display:flex}
    .copia{width:50%;height:194mm;overflow:hidden;display:flex;flex-direction:column;gap:3mm;padding:0 5mm 0 0;border-right:2px dashed #999}
    .copia+.copia{border-right:none;padding:0 0 0 5mm}
    .header{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #111;padding-bottom:2mm}
    .empresa{font-size:9pt;color:#666;text-transform:uppercase;letter-spacing:.5px}
    .doc-title{font-size:15pt;font-weight:800;color:#111}
    .pvid{font-size:18pt;font-weight:900;color:#10b981}
    .sub{font-size:11pt;color:#555}
    .row3{display:grid;grid-template-columns:1fr 1fr;gap:3mm 4mm}.row3 .field:first-child{grid-column:1/-1}
    .row2{display:grid;grid-template-columns:1fr 1fr;gap:4mm}
    .pair{display:grid;grid-template-columns:1fr;gap:3mm}
    .flabel{font-size:9pt;color:#888;text-transform:uppercase;font-weight:700;margin-bottom:.8mm}
    .fval{font-size:12.5pt;font-weight:600;color:#111;border-bottom:1px solid #ddd;padding-bottom:1mm;min-height:6mm}
    .fval.big{font-size:14pt;font-weight:700;min-height:9mm;padding:1.5mm 0}
    .fval.log{color:#065f46;font-weight:800;font-size:14pt}
    .fval.notas{font-size:11.5pt;color:#333;min-height:7mm;border:1.5px solid #f59e0b;border-radius:3px;padding:1.5mm;background:#fffbeb}
    .field.envia .flabel{color:#065f46;background:#ecfdf5;padding:1mm 2mm;border-radius:2px}
    .field.envia .fval{border:1.5px solid #065f46;border-radius:3px;padding:2mm;min-height:12mm}
    .field.retira .flabel{color:#92400E;background:#fef3c7;padding:1mm 2mm;border-radius:2px}
    .field.retira .fval{border:1.5px solid #b45309;border-radius:3px;padding:2mm;min-height:12mm}
  `;

  const html=`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Logística ${pvId}</title><style>${css}</style></head><body>${copia}${copia}</body></html>`;
  const win=window.open("","_blank","width=1050,height=750");
  win.document.write(html);win.document.close();win.onload=()=>win.print();
}

// Marcas que debe llevar la etiqueta según el caso (cambio / faltante)
function tagsPV(caso){
  const k=String(caso.tipoIncidente||"").toLowerCase();
  const t=[];
  if(caso.subtipoEnvio==="cambio"||k.includes("cambio"))t.push("CAMBIO");
  if(k.includes("faltante"))t.push("FALTANTE");
  return t;
}
function tagsHtml(caso){
  const t=tagsPV(caso);
  return t.length?`<div class="tags">${t.map(x=>`<span class="tag">${x}</span>`).join("")}</div>`:"";
}
// Tamaño de letra del detalle de producto según largo
function ptProducto(txt){
  const n=(txt||"").length;
  return n>260?9:n>180?10:n>120?11:n>70?12.5:15;
}

function imprimirEtiquetaEnvioPV(caso, envioDoc){
  const pvId=caso.nroCaso||("PV-"+caso.id.slice(-6).toUpperCase());
  const envioId=caso.envioId||pvId+"E";
  const fechaEntrega=envioDoc?.fecha?new Date(envioDoc.fecha+"T12:00:00").toLocaleDateString("es-AR"):"—";
  const trans=envioDoc?.trans||caso.envioTrans||"—";
  const direccionFull=direccionPV(caso);
  const qrSrc=qrDataURL(envioId,10);

  const etiqueta=`
    <div class="etiqueta">
      <div class="top">
        <div class="pv-badge">POST VENTA</div>
        ${tagsHtml(caso)}
      </div>
      <div class="pvid">${envioId}</div>
      <div class="sep"></div>
      <div class="dest-nombre">${caso.clienteNombre||"—"}</div>
      <div class="dest-dir" style="font-size:${ptDireccion(direccionFull,16)}pt">${direccionFull||"—"}</div>
      ${caso.telefono?`<div class="dest-tel">📞 ${caso.telefono}</div>`:""}
      <div class="sep"></div>
      <div class="row-info">
        <div><div class="lbl">Logística</div><div class="val">${trans}</div></div>
        <div><div class="lbl">Fecha</div><div class="val">${fechaEntrega}</div></div>
      </div>
      <div class="qr-row">
        <img class="qr" src="${qrSrc}"/>
      </div>
    </div>`;

  const css=`
    @page{size:102mm 152mm;margin:4mm}
    *{box-sizing:border-box}
    html,body{margin:0;padding:0}
    body{font-family:Arial,sans-serif;color:#111;font-size:12pt}
    .etiqueta{border:2.5px solid #111;border-radius:5px;padding:3.5mm;display:flex;flex-direction:column;gap:2mm;height:144mm;overflow:hidden}
    .top{display:flex;justify-content:space-between;align-items:flex-start;gap:2mm}
    .pv-badge{background:#111;color:#fff;font-size:10pt;font-weight:900;padding:1.2mm 3mm;border-radius:3px;letter-spacing:1px;text-transform:uppercase;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    .pvid{font-size:24pt;font-weight:900;color:#111;letter-spacing:1px;line-height:1.1}
    .sep{border-top:1px solid #bbb}
    .tags{display:flex;flex-direction:column;align-items:flex-end;gap:1.5mm}
    .tag{border:2.5px solid #111;border-radius:3px;padding:.8mm 3mm;font-size:15pt;font-weight:900;letter-spacing:1px}
    .dest-nombre{font-size:15pt;font-weight:800;color:#111;line-height:1.15}
    .dest-dir{font-size:16pt;color:#000;font-weight:400;line-height:1.2}
    .dest-tel{font-size:12pt;color:#333;font-weight:600}
    .row-info{display:grid;grid-template-columns:1fr 1fr;gap:3mm}
    .lbl{font-size:8pt;color:#777;text-transform:uppercase;font-weight:700}
    .val{font-size:13pt;font-weight:800;color:#111}
    .qr-row{display:flex;justify-content:center;align-items:center;margin-top:auto;flex-shrink:0}
    .qr{width:40mm;height:40mm;image-rendering:pixelated;flex-shrink:0}
  `;

  const html=`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Etiqueta ${envioId}</title><style>${css}</style></head><body>${etiqueta}</body></html>`;
  const win=window.open("","_blank","width=500,height=800");
  win.document.write(html);win.document.close();win.onload=()=>win.print();
}

function imprimirEtiquetaDevolucionPV(caso){
  const pvId=caso.nroCaso||("PV-"+caso.id.slice(-6).toUpperCase());
  const direccionCliente=direccionPV(caso);
  const qrSrc=qrDataURL(caso.envioId||pvId+"E",10); // el QR siempre lleva el nro de envío

  const etiqueta=`
    <div class="etiqueta">
      <div class="top">
        <div class="dev-badge">DEVOLUCIÓN</div>
        ${tagsHtml(caso)}
      </div>
      <div class="pvid">${pvId}</div>
      <div class="sep"></div>
      <div class="lbl">Cliente / Origen</div>
      <div class="dest-nombre">${caso.clienteNombre||"—"}</div>
      <div class="dest-dir" style="font-size:${ptDireccion(direccionCliente,14)}pt">${direccionCliente||"—"}</div>
      <div class="sep"></div>
      <div class="lbl">Producto a devolver</div>
      <div class="producto" style="font-size:${ptProducto(caso.queRetira||caso.queEnvia||"")}pt">${caso.queRetira||caso.queEnvia||"—"}</div>
      <div class="qr-row">
        <img class="qr" src="${qrSrc}"/>
      </div>
    </div>`;

  const css=`
    @page{size:102mm 152mm;margin:4mm}
    *{box-sizing:border-box}
    html,body{margin:0;padding:0}
    body{font-family:Arial,sans-serif;color:#111;font-size:12pt}
    .etiqueta{border:2.5px solid #111;border-radius:5px;padding:3.5mm;display:flex;flex-direction:column;gap:2mm;height:144mm;overflow:hidden}
    .top{display:flex;justify-content:space-between;align-items:flex-start;gap:2mm}
    .dev-badge{background:#111;color:#fff;font-size:10pt;font-weight:900;padding:1.2mm 3mm;border-radius:3px;letter-spacing:1px;text-transform:uppercase;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    .pvid{font-size:24pt;font-weight:900;color:#111;letter-spacing:1px;line-height:1.1}
    .sep{border-top:1px solid #bbb}
    .tags{display:flex;flex-direction:column;align-items:flex-end;gap:1.5mm}
    .tag{border:2.5px solid #111;border-radius:3px;padding:.8mm 3mm;font-size:15pt;font-weight:900;letter-spacing:1px}
    .lbl{font-size:8pt;color:#777;text-transform:uppercase;font-weight:700}
    .dest-nombre{font-size:14pt;font-weight:800;color:#111;line-height:1.15}
    .dest-dir{font-size:14pt;color:#000;font-weight:400;line-height:1.2}
    .producto{font-size:12pt;font-weight:700;color:#111;border:1.5px solid #111;border-radius:3px;padding:1.5mm;line-height:1.2;flex:1 1 0;min-height:12mm;overflow:hidden}
    .qr-row{display:flex;justify-content:center;align-items:center;margin-top:auto;flex-shrink:0}
    .qr{width:34mm;height:34mm;image-rendering:pixelated;flex-shrink:0}
  `;

  const html=`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Dev. ${pvId}</title><style>${css}</style></head><body>${etiqueta}</body></html>`;
  const win=window.open("","_blank","width=500,height=800");
  win.document.write(html);win.document.close();win.onload=()=>win.print();
}

function semanaActual(){
  const d=new Date();const day=d.getDay()||7;
  const lun=new Date(d);lun.setDate(d.getDate()-day+1);
  const dom=new Date(lun);dom.setDate(lun.getDate()+6);
  const fmt=x=>x.toISOString().split("T")[0];
  return{desde:fmt(lun),hasta:fmt(dom)};
}
function TabPostVenta({envios=[],setEnvios,sesion=null,lc={},zc={},configExpedicion={},setConfigExpedicion=()=>{},esAdmin=false}){
  const [casos,setCasos]=useState([]);
  const [loading,setLoading]=useState(true);
  const [modo,setModo]=useState("lista"); // "lista" | "nuevo" | "editar" | "stats"
  const [editId,setEditId]=useState(null);
  const [filtroEstado,setFiltroEstado]=useState("pendiente");
  const [filtroTipo,setFiltroTipo]=useState("todos");
  const [busqPV,setBusqPV]=useState("");
  const [saving,setSaving]=useState(false);
  const [err,setErr]=useState("");
  const [ordenEncontrada,setOrdenEncontrada]=useState(null);
  const [sugsCol,setSugsCol]=useState([]); // colectas que coinciden con lo que se va escribiendo
  const [busqOrden,setBusqOrden]=useState("");
  const [mostrarSugsOrden,setMostrarSugsOrden]=useState(false);
  const [printMenuId,setPrintMenuId]=useState(null);
  const sw=semanaActual();
  const [statsDesde,setStatsDesde]=useState(sw.desde);
  const [statsHasta,setStatsHasta]=useState(sw.hasta);

  const hoy=fechaHoy();
  const logisticas=Object.entries(lc).filter(([,v])=>v.activa).map(([k])=>k).sort();

  // Tipos de incidente: dinámicos vía config/expedicion.tiposPV, con fallback a los 4 por defecto
  const tiposPV=(configExpedicion.tiposPV&&configExpedicion.tiposPV.length)?configExpedicion.tiposPV:TIPOS_PV_DEFAULT;
  const tiposPVActivos=tiposPV.filter(t=>t.activo!==false);
  const tipoPVMap=useMemo(()=>Object.fromEntries(tiposPV.map(t=>[t.k,t])),[tiposPV]);
  const tmapPV=useMemo(()=>buildTarifaMap(zc||{}),[zc]);
  // Costo de logística del caso: lo cargado a mano manda; si no, se toma el costo del envío PV vinculado
  // (importe manual del envío > tarifa guardada > tarifa calculada por zona). Envío cancelado o "sin costo" = 0.
  const costoLogPV=(c)=>{
    if(c.sinCostoLogistico)return 0;
    if((c.costoLogisticoPV||0)>0)return c.costoLogisticoPV;
    if(c.resolucion!=="envio"||!c.envioId)return 0;
    const e=envios.find(x=>x.id===c.envioId);
    if(!e||getEstado(e)==="cancelado")return 0;
    if(e.importeOverride>0)return e.importeOverride;
    const t=getTarifaLog(e);
    return t>0?t:calcImp(e,tmapPV,lc,zc);
  };
  const costoCasoPV=(c)=>(c.costoResolucion||0)+(c.costoReposicion||0)+costoLogPV(c);

  // ── Gestión de tipos (solo admin) ──
  const [nuevoTipoNombre,setNuevoTipoNombre]=useState("");
  const [editingTipoK,setEditingTipoK]=useState(null);
  const [editingTipoNombre,setEditingTipoNombre]=useState("");
  const slugifyTipo=(s)=>{
    const combining=new RegExp("["+String.fromCharCode(768)+"-"+String.fromCharCode(879)+"]","g");
    const base=s.trim().toLowerCase().normalize("NFD").replace(combining,"").replace(/[^a-z0-9]+/g,"_").replace(/^_+|_+$/g,"")||"tipo";
    let k=base,i=2;
    while(tiposPV.some(t=>t.k===k)){k=base+"_"+i;i++;}
    return k;
  };
  const agregarTipo=()=>{
    const nombre=nuevoTipoNombre.trim();
    if(!nombre)return;
    const k=slugifyTipo(nombre);
    const color=TIPO_PV_COLORS[tiposPV.length%TIPO_PV_COLORS.length];
    setConfigExpedicion(p=>{
      const base=(p.tiposPV&&p.tiposPV.length)?p.tiposPV:TIPOS_PV_DEFAULT;
      return {...p,tiposPV:[...base,{k,l:nombre,...color,activo:true}]};
    });
    setNuevoTipoNombre("");
  };
  const confirmarRenombreTipo=(k)=>{
    const nombre=editingTipoNombre.trim();
    if(!nombre){setEditingTipoK(null);return;}
    setConfigExpedicion(p=>{
      const base=(p.tiposPV&&p.tiposPV.length)?p.tiposPV:TIPOS_PV_DEFAULT;
      return {...p,tiposPV:base.map(t=>t.k===k?{...t,l:nombre}:t)};
    });
    setEditingTipoK(null);setEditingTipoNombre("");
  };
  const toggleActivoTipo=(k,actual)=>{
    setConfigExpedicion(p=>{
      const base=(p.tiposPV&&p.tiposPV.length)?p.tiposPV:TIPOS_PV_DEFAULT;
      return {...p,tiposPV:base.map(t=>t.k===k?{...t,activo:!actual}:t)};
    });
  };
  const cambiarColorTipo=(k,color)=>{
    setConfigExpedicion(p=>{
      const base=(p.tiposPV&&p.tiposPV.length)?p.tiposPV:TIPOS_PV_DEFAULT;
      return {...p,tiposPV:base.map(t=>t.k===k?{...t,...color}:t)};
    });
  };
  const eliminarTipo=(t)=>{
    if(casos.some(c=>c.tipoIncidente===t.k)){alert("No se puede eliminar: hay casos que usan este tipo. Podés desactivarlo.");return;}
    if(!window.confirm(`¿Eliminar el tipo "${t.l}"?`))return;
    setConfigExpedicion(p=>{
      const base=(p.tiposPV&&p.tiposPV.length)?p.tiposPV:TIPOS_PV_DEFAULT;
      return {...p,tiposPV:base.filter(x=>x.k!==t.k)};
    });
  };

  // Listas para elegir armador / controlador cuando el envío no tiene el dato
  const armadoresPV=(configExpedicion.armadores||[]).filter(a=>a.activo!==false);
  const listaArmadoresPV=armadoresPV.map(a=>a.nombre).filter(Boolean).sort();
  const listaControladoresPV=(armadoresPV.some(a=>a.puedeControlar)?armadoresPV.filter(a=>a.puedeControlar):armadoresPV).map(a=>a.nombre).filter(Boolean).sort();

  // Mientras se escribe un número, buscar también en colectas (por prefijo del nro. de seguimiento o de venta)
  useEffect(()=>{
    const q=busqOrden.trim();
    if(modo==="lista"||!/^\d{4,}$/.test(q)){setSugsCol([]);return;}
    let cancel=false;
    const t=setTimeout(async()=>{
      try{
        const res=new Map();
        for(const campo of ["nroSeguimiento","nroVenta"]){
          const sn=await getDocs(query(collection(db,"colectas"),where(campo,">=",q),where(campo,"<=",q+"\uf8ff"),limit(8)));
          sn.docs.forEach(d=>res.set(d.id,{id:d.id,...d.data()}));
        }
        if(!cancel)setSugsCol([...res.values()].slice(0,8));
      }catch(err){console.error("PV sugerencias colectas",err);}
    },300);
    return()=>{cancel=true;clearTimeout(t);};
  },[busqOrden,modo]);

  const seleccionarColecta=async(col)=>{
    const nro=col.nroSeguimiento||col.id;
    setBusqOrden(col.destinatario?`${nro} — ${col.destinatario}`:nro);
    setOrdenEncontrada({clienteNombre:col.destinatario||"",direccion:col.direccion||"",localidad:col.localidad||"",cp:col.cp||"",trans:"Colecta"});
    setF(p=>({...p,
      ordenOriginal:nro,
      clienteNombre:col.destinatario||p.clienteNombre,
      direccion:col.direccion||p.direccion,
      localidad:col.localidad||p.localidad,
      partido:col.partido||p.partido,
      cp:col.cp||p.cp,
      armador:col.armadorNombre||"",controlador:col.controladorNombre||"",armadoTs:col.horaArmado||"",
      armadorManual:false,controladorManual:false,
    }));
    setMostrarSugsOrden(false);
    const d=await datosArmado({armadorNombre:col.armadorNombre,controladorNombre:col.controladorNombre,armadoTs:col.horaArmado},col.id);
    setF(p=>p.ordenOriginal===nro?{...p,armador:d.armador,controlador:d.controlador,armadoTs:d.ts}:p);
  };

  const sugsOrden=useMemo(()=>{
    const q=norm(busqOrden.trim());
    const base=[...envios]
      .filter(e=>e.estado!=="cancelado")
      .sort((a,b)=>(b.fecha||b.fechaVenta||"").localeCompare(a.fecha||a.fechaVenta||""));
    if(!q)return base.slice(0,8);
    return base.filter(e=>
      norm(e.clienteNombre||"").includes(q)||
      (e.id||"").toLowerCase().includes(q)||
      String(e.nroOrdenTN||"").includes(q)||
      norm(e.direccion||"").includes(q)
    ).slice(0,12);
  },[busqOrden,envios]);
  const VACIO={ordenOriginal:"",clienteNombre:"",telefono:"",direccion:"",localidad:"",partido:"",cp:"",
    tipoIncidente:"",descripcion:"",resolucion:"",subtipoEnvio:"envio",queEnvia:"",queRetira:"",notasResolucion:"",costoResolucion:0,costoReposicion:0,
    armador:"",controlador:"",armadoTs:"",
    horarioEntrega:"",instruccionesEspeciales:"",costoLogisticoPV:0,sinCostoLogistico:false,
    envioTrans:"",envioFecha:hoy,envioTurno:"",envioId:"",nroCaso:"",estado:"pendiente"};
  const [f,setF]=useState(VACIO);
  const set=(k,v)=>setF(p=>({...p,[k]:v}));
  // Si el caso en edición tiene un tipo desactivado, lo mostramos igual para no perder la selección
  const tiposParaElegir=(f.tipoIncidente&&!tiposPVActivos.some(t=>t.k===f.tipoIncidente)&&tipoPVMap[f.tipoIncidente])
    ?[...tiposPVActivos,tipoPVMap[f.tipoIncidente]]
    :tiposPVActivos;

  // Cargar desde Firestore — onSnapshot es la única fuente de verdad
  useEffect(()=>{
    const unsub=onSnapshot(
      query(collection(db,"postventa"),orderBy("fechaCreacion","desc")),
      snap=>{setCasos(snap.docs.map(d=>({id:d.id,...d.data()})));setLoading(false);},
      e=>{console.error("TabPostVenta",e);setLoading(false);}
    );
    return()=>unsub();
  },[]);

  // Auto-fill cliente desde orden original (solo en modo nuevo/editar)
  useEffect(()=>{
    if(modo==="lista")return;
    const id=f.ordenOriginal.trim();
    if(!id){setOrdenEncontrada(null);return;}
    const found=envios.find(e=>e.id===id||(e.nroOrdenTN&&String(e.nroOrdenTN)===id));
    if(found){
      setOrdenEncontrada(found);
      setF(p=>({...p,
        clienteNombre:found.clienteNombre||found.destinatario||p.clienteNombre,
        telefono:found.telefono||p.telefono,
        direccion:found.direccion||p.direccion,
        localidad:found.localidad||p.localidad,
        partido:found.partido||p.partido,
        cp:found.cp||p.cp,
      }));
    }else{
      setOrdenEncontrada(null);
      // No es un envío: puede ser una colecta (nro. de seguimiento, de venta o de pack)
      if(/^\d{8,}$/.test(id)){
        (async()=>{
          try{
            let col=null;
            for(const campo of ["nroSeguimiento","nroVenta","nroPackId"]){
              const sn=await getDocs(query(collection(db,"colectas"),where(campo,"==",id),limit(1)));
              if(!sn.empty){col={id:sn.docs[0].id,...sn.docs[0].data()};break;}
            }
            if(!col)return;
            const d=await datosArmado({armadorNombre:col.armadorNombre,controladorNombre:col.controladorNombre,armadoTs:col.horaArmado},col.id);
            setOrdenEncontrada({clienteNombre:col.destinatario||"",direccion:col.direccion||"",localidad:col.localidad||"",cp:col.cp||"",trans:"Colecta"});
            setF(p=>p.ordenOriginal.trim()!==id?p:({...p,
              clienteNombre:p.clienteNombre||col.destinatario||"",
              direccion:p.direccion||col.direccion||"",
              localidad:p.localidad||col.localidad||"",
              partido:p.partido||col.partido||"",
              cp:p.cp||col.cp||"",
              armador:p.armador||d.armador,
              controlador:p.controlador||d.controlador,
              armadoTs:p.armadoTs||d.ts,
            }));
          }catch(err){console.error("PV buscar colecta",err);}
        })();
      }
    }
  },[f.ordenOriginal,envios,modo]);

  // Datos de armado/control de un envío: primero el doc de envios, si falta, la colección armados.
  // Sin orderBy (requeriría índice compuesto y fallaba en silencio): se ordena en el cliente.
  const datosArmado=async(envio,id)=>{
    let armador=envio?.armadorNombre||"",controlador=envio?.controladorNombre||"",ts=envio?.armadoTs||"";
    if(!armador||!controlador||!ts){
      try{
        const snap=await getDocs(query(collection(db,"armados"),where("envioId","==",id)));
        const docs=snap.docs.map(d=>d.data()).sort((x,y)=>(y.ts||"").localeCompare(x.ts||""));
        for(const a of docs){
          armador=armador||a.armadorNombre||"";
          controlador=controlador||a.controladorNombre||"";
          ts=ts||a.ts||"";
        }
      }catch(err){console.error("datosArmado armados lookup",err);}
    }
    return{armador,controlador,ts};
  };

  const seleccionarEnvioOrigen=async(e)=>{
    const nombre=e.clienteNombre||e.destinatario||"";
    setBusqOrden(nombre?`${e.id} — ${nombre}`:e.id);
    setF(p=>({...p,
      ordenOriginal:e.id,
      armador:e.armadorNombre||"",
      controlador:e.controladorNombre||"",
      armadoTs:e.armadoTs||"",
      clienteNombre:nombre||p.clienteNombre,
      telefono:e.telefono||p.telefono,
      direccion:e.direccion||p.direccion,
      localidad:e.localidad||p.localidad,
      partido:e.partido||p.partido,
      cp:e.cp||p.cp,
    }));
    setMostrarSugsOrden(false);
    const d=await datosArmado(e,e.id);
    setF(p=>p.ordenOriginal===e.id?{...p,armador:d.armador,controlador:d.controlador,armadoTs:d.ts}:p);
  };
  const abrirNuevo=()=>{setEditId(null);setF(VACIO);setOrdenEncontrada(null);setBusqOrden("");setErr("");setModo("nuevo");};
  const abrirEditar=async(caso)=>{
    setEditId(caso.id);setF({...VACIO,...caso});setOrdenEncontrada(null);setBusqOrden(caso.ordenOriginal||"");setErr("");setModo("editar");
    if(caso.ordenOriginal&&(!caso.controlador||!caso.armador||!caso.armadoTs)){
      const env=envios.find(x=>x.id===caso.ordenOriginal);
      const d=await datosArmado(env,caso.ordenOriginal);
      setF(p=>({...p,armador:p.armador||d.armador,controlador:p.controlador||d.controlador,armadoTs:p.armadoTs||d.ts}));
    }
  };
  const cancelar=()=>{setModo("lista");setEditId(null);setF(VACIO);setOrdenEncontrada(null);setBusqOrden("");setErr("");};

  const guardar=async()=>{
    if(!f.ordenOriginal.trim()){setErr("La orden original es obligatoria.");return;}
    if(!f.tipoIncidente){setErr("Seleccioná el tipo de incidente.");return;}
    if(!f.descripcion.trim()){setErr("La descripción es obligatoria.");return;}
    const audit=mkAudit(sesion);
    try{
      setSaving(true);
      // ── EDITAR ──
      if(editId){
        const casoOriginal=casos.find(c=>c.id===editId);
        const envioVinculado=casoOriginal?.envioId?envios.find(e=>e.id===casoOriginal.envioId):null;
        // Si la resolución cambió de "envio" a otra cosa
        if(casoOriginal?.resolucion==="envio"&&f.resolucion!=="envio"&&casoOriginal.envioId){
          if(envioVinculado?.despachado){
            setErr("El envío "+casoOriginal.envioId+" ya fue despachado. No podés cambiar la resolución.");
            setSaving(false);return;
          }
          if(!window.confirm(`¿Eliminar el envío vinculado ${casoOriginal.envioId}? Ya no corresponde a la resolución.`)){setSaving(false);return;}
          await deleteDoc(doc(db,"envios",casoOriginal.envioId));
          const upd={...f,envioId:"",modificadoTs:new Date().toISOString(),...(audit?{modificadoPor:audit}:{})};
          await setDoc(doc(db,"postventa",editId),upd,{merge:true});
          cancelar();return;
        }
        const upd={...f,modificadoTs:new Date().toISOString(),...(audit?{modificadoPor:audit}:{})};
        await setDoc(doc(db,"postventa",editId),upd,{merge:true});
        // Si hay envío vinculado → sync campo `cambio` y `horarioEntrega` en el envío
        if(casoOriginal?.envioId&&f.resolucion==="envio"){
          const envRef=doc(db,"envios",casoOriginal.envioId);
          const envUpd={horarioEntrega:f.horarioEntrega||"",pvSubtipo:f.subtipoEnvio||"envio"};
          // Lo que se retira va en `retiro` (una sola fuente; antes iba a `cambio` y se duplicaba con el retiro manual)
          if(f.queRetira){envUpd.retiro=f.queRetira;envUpd.cambio=null;}
          await updateDoc(envRef,envUpd);
        }
        cancelar();return;
      }
      // ── NUEVO ──
      // Número correlativo con transacción atómica
      const cRef=doc(db,"config","pvCounter");
      const pvNum=await runTransaction(db,async(tx)=>{
        const snap=await tx.get(cRef);
        const n=snap.exists()?snap.data().next:1;
        tx.set(cRef,{next:n+1},{merge:true});
        return n;
      });
      const nroCaso="PV"+String(pvNum).padStart(4,"0");
      const pvData={...f,nroCaso,fechaCreacion:new Date().toISOString(),...(audit?{creadoPor:audit}:{})};
      // No guardamos envioTrans/envioFecha/envioTurno en el doc PV — son sólo para el envío generado
      const pvRef=await addDoc(collection(db,"postventa"),pvData);
      // Si resolución es Envío → crear envío automáticamente
      if(f.resolucion==="envio"){
        const tipoLabel=tipoPVMap[f.tipoIncidente]?.l||f.tipoIncidente;
        const envioId=nroCaso+"E";
        const obsPartes=[`Post Venta ${nroCaso} — ${tipoLabel} — Ref. #${f.ordenOriginal}`];
        if(f.queEnvia)obsPartes.push(`Envía: ${f.queEnvia}`);
        if(f.queRetira)obsPartes.push(`Retira: ${f.queRetira}`);
        if(f.horarioEntrega)obsPartes.push(`Horario: ${f.horarioEntrega}`);
        if(f.instruccionesEspeciales)obsPartes.push(`Instrucciones: ${f.instruccionesEspeciales}`);
        const envioData={
          id:envioId,tipo:"Manual",origen:"Manual",
          clienteNombre:f.clienteNombre,telefono:f.telefono,
          direccion:f.direccion,localidad:f.localidad,partido:f.partido,cp:f.cp,
          fecha:f.envioFecha||hoy,fechaVenta:f.envioFecha||hoy,
          turno:f.envioTurno||"",trans:f.envioTrans||"",
          estado:f.envioTrans?"asignado":"sin_asignar",bultos:1,
          cobranza:null,esCC:false,importeCC:0,nroFactura:"",
          observaciones:obsPartes.join(" | "),
          tarifaLog:0,pvCasoId:pvRef.id,
          horarioEntrega:f.horarioEntrega||"",
          retiro:f.queRetira||null,cambio:null,pvSubtipo:f.subtipoEnvio||"envio",
          ...(f.envioTrans?{loteImportacion:new Date().toISOString()}:{}),
          creadoTs:new Date().toISOString(),
          ...(audit?{creadoPor:audit}:{}),
        };
        await setDoc(doc(db,"envios",envioId),envioData);
        await setDoc(doc(db,"postventa",pvRef.id),{envioId},{merge:true});
      }
      // No llamamos setCasos aquí — onSnapshot lo maneja solo
      cancelar();
    }catch(e){console.error("guardar PV",e);setErr("Error: "+e.message);}
    finally{setSaving(false);}
  };

  const toggleEstado=async(caso)=>{
    const next=caso.estado==="resuelto"?"pendiente":"resuelto";
    // Solo escritura en Firestore — onSnapshot actualiza el estado local
    await setDoc(doc(db,"postventa",caso.id),{estado:next},{merge:true});
  };

  const eliminar=async(caso)=>{
    if(!window.confirm(`¿Eliminar ${caso.nroCaso||caso.id}? Esta acción es irreversible.`))return;
    if(caso.envioId){
      const envioVinc=envios.find(e=>e.id===caso.envioId);
      if(envioVinc?.despachado){
        alert(`El envío ${caso.envioId} ya fue despachado y no puede eliminarse. Primero cancelalo manualmente.`);
        return;
      }
      await deleteDoc(doc(db,"envios",caso.envioId));
    }
    await deleteDoc(doc(db,"postventa",caso.id));
  };

  // Con texto en el buscador se busca en TODOS los casos (sin importar estado ni tipo)
  const qPV=norm(busqPV.trim());
  const casosFiltrados=casos.filter(c=>{
    if(qPV){
      const texto=norm(Object.values(c).filter(v=>typeof v==="string"||typeof v==="number").join(" "));
      return qPV.split(/\s+/).every(w=>texto.includes(w));
    }
    if(filtroEstado!=="todos"&&c.estado!==filtroEstado)return false;
    if(filtroTipo!=="todos"&&c.tipoIncidente!==filtroTipo)return false;
    return true;
  });

  const esFormulario=modo==="nuevo"||modo==="editar";

  return(
    <div style={{maxWidth:"860px",margin:"0 auto",padding:"1rem"}}>
      {/* Header */}
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:"1rem"}}>
        <div>
          <div style={{fontSize:"1.1rem",fontWeight:700,color:"#e5e7eb"}}>Post Venta</div>
          <div style={{fontSize:"0.72rem",color:"#6b7280",marginTop:"2px"}}>{casosFiltrados.length} caso{casosFiltrados.length!==1?"s":""}</div>
        </div>
        <div style={{display:"flex",gap:"6px"}}>
          {esFormulario
            ?<button onClick={cancelar} style={{...S.btn(false),padding:"0.4rem 1rem",fontSize:"0.78rem"}}>← Cancelar</button>
            :modo==="tipos"
              ?<button onClick={()=>setModo("lista")} style={{...S.btn(false),padding:"0.4rem 1rem",fontSize:"0.78rem"}}>← Volver</button>
              :<>
                {esAdmin&&<button onClick={()=>setModo("tipos")} style={{...S.btn(false),padding:"0.4rem 0.9rem",fontSize:"0.78rem"}}>⚙ Tipos</button>}
                <button onClick={()=>setModo(modo==="stats"?"lista":"stats")} style={{...S.btn(modo==="stats","#6366f1"),padding:"0.4rem 0.9rem",fontSize:"0.78rem"}}>📊 Stats</button>
                <button onClick={abrirNuevo} style={{...S.btn(false,"#6366f1"),padding:"0.4rem 1rem",fontSize:"0.78rem"}}>+ Nuevo caso</button>
              </>
          }
        </div>
      </div>

      {/* Formulario nuevo/editar */}
      {esFormulario&&(
        <div style={{...S.card,padding:"1rem",marginBottom:"1rem",border:`1px solid ${modo==="editar"?"#f59e0b":"#6366f1"}`}}>
          {modo==="editar"&&<div style={{color:"#f59e0b",fontSize:"0.7rem",fontWeight:700,marginBottom:"0.6rem",textTransform:"uppercase"}}>✏ Editando caso {f.nroCaso||""}</div>}

          {/* A: Origen e incidente */}
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"0.6rem",marginBottom:"0.75rem"}}>
            <div style={{position:"relative"}}>
              <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Orden original</div>
              <input value={busqOrden}
                onChange={ev=>{setBusqOrden(ev.target.value);set("ordenOriginal",ev.target.value);setMostrarSugsOrden(true);}}
                onFocus={()=>setMostrarSugsOrden(true)}
                placeholder="Buscá por nombre, ID o nro. TN..."
                style={{...S.input,width:"100%",fontSize:"0.8rem"}}
                autoComplete="off"/>
              {/* Overlay para cerrar al hacer click afuera */}
              {mostrarSugsOrden&&<div style={{position:"fixed",inset:0,zIndex:48}} onClick={()=>setMostrarSugsOrden(false)}/>}
              {/* Dropdown de sugerencias */}
              {mostrarSugsOrden&&(sugsOrden.length>0||sugsCol.length>0)&&(
                <div style={{position:"absolute",top:"calc(100% + 2px)",left:0,right:0,zIndex:50,background:"#1a1f2e",border:"1px solid #374151",borderRadius:"6px",maxHeight:"220px",overflowY:"auto",boxShadow:"0 4px 20px rgba(0,0,0,0.6)"}}>
                  {!busqOrden.trim()&&<div style={{padding:"4px 10px",fontSize:"0.6rem",color:"#4b5563",fontWeight:700,textTransform:"uppercase",borderBottom:"1px solid #252d40"}}>Últimos envíos</div>}
                  {sugsOrden.map(e=>(
                    <div key={e.id} onClick={()=>seleccionarEnvioOrigen(e)}
                      style={{padding:"6px 10px",cursor:"pointer",borderBottom:"1px solid #1e2535",fontSize:"0.75rem",transition:"background 0.1s"}}
                      onMouseEnter={ev=>ev.currentTarget.style.background="#252d40"}
                      onMouseLeave={ev=>ev.currentTarget.style.background="transparent"}>
                      <div style={{display:"flex",gap:"8px",alignItems:"center",flexWrap:"wrap"}}>
                        <span style={{fontWeight:700,color:"#e5e7eb",fontSize:"0.7rem"}}>{e.id}</span>
                        {e.nroOrdenTN&&<span style={{color:"#38bdf8",fontSize:"0.65rem"}}>TN#{e.nroOrdenTN}</span>}
                        <span style={{color:"#9ca3af"}}>{e.clienteNombre}</span>
                        <span style={{marginLeft:"auto",color:"#6b7280",fontSize:"0.65rem"}}>{e.fecha||e.fechaVenta||""}</span>
                        {e.trans&&<span style={{color:"#6b7280",fontSize:"0.65rem"}}>🚚 {e.trans}</span>}
                      </div>
                      {e.direccion&&<div style={{color:"#6b7280",fontSize:"0.68rem",marginTop:"1px"}}>{e.direccion}{e.localidad?", "+e.localidad:""}</div>}
                    </div>
                  ))}
                  {sugsCol.length>0&&<div style={{padding:"4px 10px",fontSize:"0.6rem",color:"#a78bfa",fontWeight:700,textTransform:"uppercase",borderTop:"1px solid #252d40",borderBottom:"1px solid #252d40"}}>Colectas</div>}
                  {sugsCol.map(c=>(
                    <div key={c.id} onClick={()=>seleccionarColecta(c)}
                      style={{padding:"6px 10px",cursor:"pointer",borderBottom:"1px solid #1e2535",fontSize:"0.75rem"}}
                      onMouseEnter={ev=>ev.currentTarget.style.background="#252d40"}
                      onMouseLeave={ev=>ev.currentTarget.style.background="transparent"}>
                      <div style={{display:"flex",gap:"8px",alignItems:"center",flexWrap:"wrap"}}>
                        <span style={{background:"#1e1b4b",color:"#a78bfa",borderRadius:"4px",padding:"0 6px",fontSize:"0.62rem",fontWeight:700}}>Colecta</span>
                        <span style={{fontWeight:700,color:"#e5e7eb",fontSize:"0.7rem"}}>{c.nroSeguimiento}</span>
                        <span style={{color:"#9ca3af"}}>{c.destinatario}</span>
                        <span style={{marginLeft:"auto",color:"#6b7280",fontSize:"0.65rem"}}>{c.fecha||""}</span>
                        {c.armadorNombre&&<span style={{color:"#6b7280",fontSize:"0.65rem"}}>Armó {c.armadorNombre}</span>}
                      </div>
                      {c.direccion&&<div style={{color:"#6b7280",fontSize:"0.68rem",marginTop:"1px"}}>{c.direccion}{c.localidad?", "+c.localidad:""}</div>}
                    </div>
                  ))}
                </div>
              )}
              {/* Preview del envío seleccionado */}
              {ordenEncontrada&&!mostrarSugsOrden&&(
                <div style={{background:"#041f14",border:"1px solid #065f46",borderRadius:"6px",padding:"6px 10px",marginTop:"5px",fontSize:"0.72rem",color:"#d1fae5",display:"grid",gap:"2px"}}>
                  <div style={{fontWeight:700,color:"#10b981"}}>{ordenEncontrada.clienteNombre}</div>
                  {ordenEncontrada.telefono&&<div style={{color:"#6b7280"}}>📞 {ordenEncontrada.telefono}</div>}
                  {ordenEncontrada.direccion&&<div style={{color:"#9ca3af"}}>{ordenEncontrada.direccion}{ordenEncontrada.localidad?", "+ordenEncontrada.localidad:""}{ordenEncontrada.cp?" ("+ordenEncontrada.cp+")":""}</div>}
                  {ordenEncontrada.trans&&<div style={{color:"#6b7280"}}>🚚 {ordenEncontrada.trans}</div>}
                </div>
              )}
            </div>
            <div>
              <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Tipo de incidente</div>
              <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>
                {tiposParaElegir.map(t=>(
                  <button key={t.k} onClick={()=>set("tipoIncidente",t.k)}
                    style={{...S.chip(f.tipoIncidente===t.k,t.t,t.bg),border:`1px solid ${f.tipoIncidente===t.k?t.t:t.border}`,fontSize:"0.68rem",padding:"2px 8px"}}>{t.l}</button>
                ))}
                {tiposParaElegir.length===0&&<span style={{color:"#4b5563",fontSize:"0.72rem"}}>Sin tipos configurados{esAdmin?" — agregá uno en ⚙ Tipos":""}</span>}
              </div>
            </div>
          </div>

          {/* B: Descripción */}
          <div style={{marginBottom:"0.75rem",background:"#0d1119",border:"1px solid #1e2535",borderRadius:"8px",padding:"0.75rem 0.9rem"}}>
            <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"6px",borderBottom:"1px solid #1e2535",paddingBottom:"4px"}}>Incidente</div>
            <textarea value={f.descripcion} onChange={ev=>set("descripcion",ev.target.value)}
              placeholder="Describí qué faltó, qué salió mal y qué hay que enviar..." rows={3}
              style={{...S.input,display:"block",width:"100%",resize:"vertical",fontSize:"0.8rem"}}/>
          </div>

          {/* B2: Armador / Controlador / ArmadoTs */}
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"0.6rem",marginBottom:f.armadoTs?"0.4rem":"0.75rem"}}>
            {[{k:"armador",l:"Armó",man:"armadorManual",lista:listaArmadoresPV,vacio:"Sin dato de armado"},{k:"controlador",l:"Controló",man:"controladorManual",lista:listaControladoresPV,vacio:"Sin dato de control"}].map(cf=>{
              const val=f[cf.k]||"";
              const editable=!val||f[cf.man];
              const opciones=val&&!cf.lista.includes(val)?[val,...cf.lista]:cf.lista;
              return(
                <div key={cf.k}>
                  <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>{cf.l}{editable&&<span style={{color:"#f59e0b",marginLeft:"6px",textTransform:"none",fontWeight:600}}>elegir</span>}</div>
                  {editable
                    ?<select value={val} onChange={ev=>setF(p=>({...p,[cf.k]:ev.target.value,[cf.man]:!!ev.target.value}))} style={{...S.input,width:"100%",fontSize:"0.8rem"}}>
                      <option value="">— {cf.vacio} —</option>
                      {opciones.map(n=><option key={n} value={n}>{n}</option>)}
                    </select>
                    :<input value={val} readOnly style={{...S.input,width:"100%",fontSize:"0.8rem",opacity:0.85,cursor:"default"}}/>}
                </div>
              );
            })}
          </div>
          {/* Toggles: el error no es del armador / del controlador (ej. producto defectuoso de fábrica) */}
          {(f.armador||f.controlador)&&<div style={{display:"flex",gap:"18px",flexWrap:"wrap",marginBottom:"0.75rem"}}>
            {f.armador&&<label style={{display:"flex",alignItems:"center",gap:"8px",cursor:"pointer",fontSize:"0.78rem",color:f.sinCulpaArmador?"#fbbf24":"#9ca3af"}}>
              <input type="checkbox" checked={!!f.sinCulpaArmador} onChange={ev=>set("sinCulpaArmador",ev.target.checked)} style={{width:"16px",height:"16px",cursor:"pointer"}}/>
              No contar este error al armador
            </label>}
            {f.controlador&&<label style={{display:"flex",alignItems:"center",gap:"8px",cursor:"pointer",fontSize:"0.78rem",color:f.sinCulpaControlador?"#fbbf24":"#9ca3af"}}>
              <input type="checkbox" checked={!!f.sinCulpaControlador} onChange={ev=>set("sinCulpaControlador",ev.target.checked)} style={{width:"16px",height:"16px",cursor:"pointer"}}/>
              No contar este error al controlador
            </label>}
          </div>}
          {f.armadoTs&&(
            <div style={{marginBottom:"0.75rem",fontSize:"0.68rem",color:"#6b7280",display:"flex",alignItems:"center",gap:"6px"}}>
              <span style={{color:"#4b5563",fontWeight:700,textTransform:"uppercase",fontSize:"0.6rem"}}>Armado:</span>
              <span style={{color:"#9ca3af"}}>{(()=>{const d=new Date(f.armadoTs);return d.toLocaleDateString("es-AR")+" "+d.toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit"});})()}</span>
              <span style={{color:"#374151",fontSize:"0.6rem"}}>(para verificar grabación)</span>
            </div>
          )}

          {/* C: Resolución */}
          {(()=>{
            const envioVinc=f.envioId?envios.find(e=>e.id===f.envioId):null;
            const locked=!!envioVinc?.despachado;
            return(
            <div style={{background:"#0d1119",border:`1px solid ${locked?"#7f1d1d":"#1e2535"}`,borderRadius:"8px",padding:"0.75rem 0.9rem",marginBottom:"0.75rem"}}>
              <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"6px",borderBottom:"1px solid #1e2535",paddingBottom:"4px"}}>Resolución</div>
              {locked&&(
                <div style={{background:"#1c0a0a",border:"1px solid #7f1d1d",borderRadius:"6px",padding:"6px 10px",marginBottom:"8px",fontSize:"0.72rem",color:"#fca5a5"}}>
                  🔒 El envío {f.envioId} ya fue despachado. No se puede cambiar la resolución.
                </div>
              )}
              <div style={{display:"flex",gap:"6px",marginBottom:"0.5rem",opacity:locked?0.4:1,pointerEvents:locked?"none":"auto"}}>
                {[{k:"envio",l:"Envío",c:"#10b981"},{k:"reintegro",l:"Reintegro",c:"#f59e0b"},{k:"sin_costo",l:"Sin costo",c:"#6b7280"}].map(r=>(
                  <button key={r.k} onClick={()=>set("resolucion",f.resolucion===r.k?"":r.k)} style={{...S.btnSm(f.resolucion===r.k,r.c),fontSize:"0.75rem"}}>{r.l}</button>
                ))}
              </div>
              {f.resolucion==="envio"&&!locked&&(
                <div style={{marginTop:"0.5rem",background:"#041f14",border:"1px solid #065f46",borderRadius:"6px",padding:"10px 12px",fontSize:"0.75rem"}}>
                  {/* Subtipo */}
                  <div style={{display:"flex",gap:"4px",marginBottom:"8px"}}>
                    {[{k:"envio",l:"Envío"},{k:"cambio",l:"Cambio"}].map(st=>(
                      <button key={st.k} onClick={()=>set("subtipoEnvio",st.k)}
                        style={{...S.btnSm(f.subtipoEnvio===st.k,"#10b981"),fontSize:"0.72rem",padding:"2px 10px"}}>{st.l}</button>
                    ))}
                  </div>
                  {/* Qué se envía */}
                  <div style={{marginBottom:"6px"}}>
                    <div style={{color:"#6ee7b7",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Qué se envía <span style={{color:"#4b5563"}}>(se imprime)</span></div>
                    <textarea value={f.queEnvia||""} onChange={ev=>set("queEnvia",ev.target.value)}
                      placeholder="Ej: 1× Resma A4 Navigator 500hj" rows={2}
                      style={{...S.input,display:"block",width:"100%",resize:"vertical",fontSize:"0.78rem"}}/>
                  </div>
                  {/* Qué se retira — solo para Cambio */}
                  {f.subtipoEnvio==="cambio"&&(
                    <div style={{marginBottom:"6px"}}>
                      <div style={{color:"#fbbf24",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Qué se retira <span style={{color:"#4b5563"}}>(se imprime · va a Retiros)</span></div>
                      <textarea value={f.queRetira||""} onChange={ev=>set("queRetira",ev.target.value)}
                        placeholder="Ej: 1× Resma incorrecta (etiqueta cruzada)"
                        rows={2}
                        style={{...S.input,display:"block",width:"100%",resize:"vertical",fontSize:"0.78rem",borderColor:"#78350f"}}/>
                    </div>
                  )}
                  {!f.envioId&&<div style={{color:"#6ee7b7",marginBottom:"8px",fontWeight:700,fontSize:"0.7rem"}}>Se creará envío {f.queRetira?"con retiro pendiente ":""}al guardar</div>}
                  {f.envioId&&<div style={{color:"#6ee7b7",marginBottom:"8px"}}>Envío vinculado: <strong>{f.envioId}</strong></div>}
                  {/* Dirección y teléfono del nuevo envío — editables */}
                  <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"6px",marginBottom:"6px"}}>
                    <div>
                      <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"2px"}}>Dirección</div>
                      <input value={f.direccion||""} onChange={ev=>set("direccion",ev.target.value)}
                        placeholder="Dirección completa con piso/dpto"
                        style={{...S.input,width:"100%",fontSize:"0.78rem"}}/>
                    </div>
                    <div>
                      <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"2px"}}>Teléfono</div>
                      <input value={f.telefono||""} onChange={ev=>set("telefono",ev.target.value)}
                        placeholder="Tel. de contacto"
                        style={{...S.input,width:"100%",fontSize:"0.78rem"}}/>
                    </div>
                  </div>
                  {/* Horario de entrega e instrucciones */}
                  <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"6px",marginBottom:"6px"}}>
                    <div>
                      <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"2px"}}>Horario de entrega</div>
                      <input value={f.horarioEntrega||""} onChange={ev=>set("horarioEntrega",ev.target.value)}
                        placeholder="Ej: 9–13 hs, solo mañanas"
                        style={{...S.input,width:"100%",fontSize:"0.78rem"}}/>
                    </div>
                    <div>
                      <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"2px"}}>Instrucciones especiales</div>
                      <input value={f.instruccionesEspeciales||""} onChange={ev=>set("instruccionesEspeciales",ev.target.value)}
                        placeholder="Ej: Llamar antes de ir"
                        style={{...S.input,width:"100%",fontSize:"0.78rem"}}/>
                    </div>
                  </div>
                  {!f.envioId&&<div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:"6px",marginBottom:"6px"}}>
                    <div>
                      <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"2px"}}>Fecha</div>
                      <input type="date" value={f.envioFecha} onChange={ev=>set("envioFecha",ev.target.value)}
                        style={{...S.input,width:"100%",fontSize:"0.78rem"}}/>
                    </div>
                    <div>
                      <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"2px"}}>Turno</div>
                      <select value={f.envioTurno} onChange={ev=>set("envioTurno",ev.target.value)}
                        style={{...S.input,width:"100%",fontSize:"0.78rem"}}>
                        <option value="">— Sin turno —</option>
                        <option value="AM">AM</option>
                        <option value="PM">PM</option>
                      </select>
                    </div>
                    <div>
                      <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"2px"}}>Logística</div>
                      <select value={f.envioTrans} onChange={ev=>set("envioTrans",ev.target.value)}
                        style={{...S.input,width:"100%",fontSize:"0.78rem"}}>
                        <option value="">— Sin asignar —</option>
                        {logisticas.map(l=><option key={l} value={l}>{l}</option>)}
                      </select>
                    </div>
                  </div>}
                  {/* Costo logístico PV */}
                  <div style={{display:"flex",alignItems:"center",gap:"10px",marginTop:"4px"}}>
                    <div style={{flex:1}}>
                      <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"2px"}}>Costo logístico ($)</div>
                      <input type="number" value={f.sinCostoLogistico?"":(f.costoLogisticoPV||"")}
                        onChange={ev=>set("costoLogisticoPV",parseFloat(ev.target.value)||0)}
                        disabled={f.sinCostoLogistico}
                        placeholder="0"
                        style={{...S.input,width:"120px",fontSize:"0.78rem",opacity:f.sinCostoLogistico?0.4:1}}/>
                    </div>
                    <div style={{display:"flex",alignItems:"center",gap:"6px",marginTop:"16px",cursor:"pointer"}} onClick={()=>set("sinCostoLogistico",!f.sinCostoLogistico)}>
                      <div style={{width:14,height:14,borderRadius:"3px",border:"1.5px solid "+(f.sinCostoLogistico?"#6366f1":"#374151"),background:f.sinCostoLogistico?"#6366f1":"transparent",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>
                        {f.sinCostoLogistico&&<svg width="9" height="7" viewBox="0 0 10 8"><path d="M1 4L3.5 6.5L9 1" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" fill="none"/></svg>}
                      </div>
                      <span style={{fontSize:"0.72rem",color:f.sinCostoLogistico?"#c4b5fd":"#6b7280"}}>Sin costo logístico</span>
                    </div>
                  </div>
                </div>
              )}
              {f.resolucion==="reintegro"&&(
                <div style={{marginTop:"0.5rem"}}>
                  <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Monto reintegrado ($)</div>
                  <input type="number" value={f.costoResolucion||""} onChange={ev=>set("costoResolucion",parseFloat(ev.target.value)||0)}
                    placeholder="0" style={{...S.input,width:"140px",fontSize:"0.8rem"}}/>
                </div>
              )}
              {f.resolucion&&(
                <div style={{marginTop:"0.65rem"}}>
                  <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Costo de reposición ($)</div>
                  <input type="number" value={f.costoReposicion||""} onChange={ev=>set("costoReposicion",parseFloat(ev.target.value)||0)}
                    placeholder="0" style={{...S.input,width:"140px",fontSize:"0.8rem"}}/>
                  <span style={{marginLeft:"8px",fontSize:"0.68rem",color:"#6b7280"}}>costo de la mercadería que se repone; suma al costo del caso</span>
                </div>
              )}
              {f.resolucion&&(
                <div style={{marginTop:"0.65rem"}}>
                  <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Notas de resolución</div>
                  <textarea value={f.notasResolucion||""} onChange={ev=>set("notasResolucion",ev.target.value)}
                    placeholder="Detallá cómo se resolvió, qué se acordó, quién autorizó..." rows={2}
                    style={{...S.input,display:"block",width:"100%",resize:"vertical",fontSize:"0.78rem"}}/>
                </div>
              )}
              <div style={{marginTop:"0.65rem"}}>
                <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Estado</div>
                <div style={{display:"flex",gap:"4px"}}>
                  {[{k:"pendiente",l:"Pendiente",c:"#f59e0b"},{k:"resuelto",l:"Resuelto",c:"#10b981"}].map(s=>(
                    <button key={s.k} onClick={()=>set("estado",s.k)} style={{...S.btnSm(f.estado===s.k,s.c),fontSize:"0.72rem"}}>{s.l}</button>
                  ))}
                </div>
              </div>
            </div>
            );
          })()}

          {err&&<div style={{color:"#fca5a5",fontSize:"0.78rem",marginBottom:"0.5rem"}}>{err}</div>}
          <button onClick={guardar} disabled={saving} style={{...S.btn(true,modo==="editar"?"#f59e0b":"#6366f1"),padding:"0.4rem 1.2rem",fontSize:"0.8rem",opacity:saving?0.6:1}}>
            {saving?"Guardando...":(modo==="editar"?"Guardar cambios":"Guardar caso")}
          </button>
        </div>
      )}

      {/* Gestión de tipos de incidente (solo admin) */}
      {modo==="tipos"&&esAdmin&&(
        <div style={{...S.card,padding:"1rem",marginBottom:"1rem"}}>
          <div style={{fontSize:"0.65rem",color:"#6b7280",fontWeight:700,textTransform:"uppercase",marginBottom:"8px"}}>Tipos de incidente ({tiposPVActivos.length} activos)</div>
          {tiposPV.length===0&&<div style={{padding:"0.75rem",background:"#12172a",borderRadius:"8px",color:"#4b5563",fontSize:"0.8rem",marginBottom:"8px"}}>Sin tipos configurados. Agregá el primero abajo.</div>}
          <div style={{display:"grid",gap:"6px",marginBottom:"0.75rem"}}>
            {tiposPV.map((t,i)=>{
              const inactivo=t.activo===false;
              const editando=editingTipoK===t.k;
              const enUso=casos.some(c=>c.tipoIncidente===t.k);
              return(
              <div key={t.k} style={{display:"flex",alignItems:"center",gap:"8px",padding:"8px 12px",background:inactivo?"#0c0e14":"#12172a",borderRadius:"8px",border:"1px solid "+(inactivo?"#1e2535":"#252d40"),opacity:inactivo?0.6:1,flexWrap:"wrap"}}>
                <span style={{fontSize:"0.8rem",fontWeight:800,color:"#374151",minWidth:"18px"}}>{i+1}</span>
                {editando
                  ?<input autoFocus value={editingTipoNombre} onChange={e=>setEditingTipoNombre(e.target.value)}
                      onKeyDown={e=>{if(e.key==="Enter")confirmarRenombreTipo(t.k);if(e.key==="Escape")setEditingTipoK(null);}}
                      style={{...S.input,flex:1,padding:"3px 8px",fontSize:"0.85rem",minWidth:"120px"}}/>
                  :<span style={{flex:1,fontSize:"0.9rem",fontWeight:600,color:inactivo?"#6b7280":t.t||"#e5e7eb",minWidth:"120px"}}>
                    {t.l}{inactivo&&<span style={{marginLeft:"6px",fontSize:"0.62rem",background:"#374151",color:"#9ca3af",padding:"1px 5px",borderRadius:"4px",fontWeight:700}}>INACTIVO</span>}
                  </span>
                }
                {editando
                  ?<button onClick={()=>confirmarRenombreTipo(t.k)} style={{padding:"3px 8px",borderRadius:"5px",fontSize:"0.65rem",fontWeight:700,cursor:"pointer",background:"#0a2a1c",border:"1px solid #10b981",color:"#34d399"}}>✓</button>
                  :<button onClick={()=>{setEditingTipoK(t.k);setEditingTipoNombre(t.l);}} title="Renombrar"
                      style={{background:"none",border:"1px solid #374151",borderRadius:"5px",color:"#9ca3af",cursor:"pointer",fontSize:"0.7rem",padding:"2px 6px",flexShrink:0}}>✏️</button>
                }
                <button onClick={()=>toggleActivoTipo(t.k,t.activo!==false)} title={inactivo?"Reactivar":"Desactivar"}
                  style={{padding:"3px 8px",borderRadius:"5px",fontSize:"0.65rem",fontWeight:700,cursor:"pointer",flexShrink:0,
                    background:inactivo?"#12172a":"#1c0a0a",border:"1px solid "+(inactivo?"#374151":"#b91c1c"),color:inactivo?"#6b7280":"#f87171"}}>
                  {inactivo?"Reactivar":"Desactivar"}
                </button>
                {!inactivo&&<div style={{display:"flex",gap:"4px",flexWrap:"wrap"}}>
                  {TIPO_PV_COLORS.map((c,ci)=>(
                    <button key={ci} onClick={()=>cambiarColorTipo(t.k,c)}
                      style={{width:"16px",height:"16px",borderRadius:"50%",background:c.t,border:t.t===c.t?"2px solid #fff":"2px solid transparent",cursor:"pointer",padding:0,flexShrink:0}}/>
                  ))}
                </div>}
                <button onClick={()=>eliminarTipo(t)} title={enUso?"En uso — no se puede eliminar, desactivalo":"Eliminar"} disabled={enUso}
                  style={{background:"none",border:"1px solid "+(enUso?"#1e2535":"#7f1d1d"),borderRadius:"5px",color:enUso?"#374151":"#f87171",cursor:enUso?"not-allowed":"pointer",fontSize:"0.7rem",padding:"2px 6px",flexShrink:0}}>🗑</button>
              </div>
              );})}
          </div>
          <div style={{display:"flex",gap:"8px"}}>
            <input value={nuevoTipoNombre} onChange={e=>setNuevoTipoNombre(e.target.value)}
              onKeyDown={e=>{if(e.key==="Enter")agregarTipo();}}
              placeholder="Nombre del nuevo tipo..." style={{...S.input,flex:1}}/>
            <button onClick={agregarTipo} style={{...S.btn(true),background:"linear-gradient(135deg,#6366f1,#8b5cf6)",whiteSpace:"nowrap"}}>+ Agregar</button>
          </div>
        </div>
      )}

      {/* Filtros */}
      {modo==="lista"&&(
        <div style={{display:"flex",gap:"6px",marginBottom:"0.6rem",alignItems:"center"}}>
          <input value={busqPV} onChange={ev=>setBusqPV(ev.target.value)} placeholder="🔍 Buscar por caso, orden, cliente, descripción, armador…" style={{...S.input,flex:1,padding:"0.5rem 0.8rem",fontSize:"0.85rem"}}/>
          {busqPV&&<button onClick={()=>setBusqPV("")} style={{...S.btnSm(false,"#6b7280"),fontSize:"0.8rem"}}>✕ Limpiar</button>}
        </div>
      )}
      {modo==="lista"&&!busqPV&&(
        <div style={{display:"flex",gap:"6px",flexWrap:"wrap",marginBottom:"0.75rem"}}>
          {[{k:"todos",l:"Todos"},{k:"pendiente",l:"Pendientes"},{k:"resuelto",l:"Resueltos"}].map(o=>(
            <button key={o.k} onClick={()=>setFiltroEstado(o.k)} style={{...S.btnSm(filtroEstado===o.k,"#6366f1"),fontSize:"0.72rem"}}>{o.l}</button>
          ))}
          <span style={{margin:"0 4px",color:"#374151",alignSelf:"center"}}>|</span>
          {[{k:"todos",l:"Todos"},...tiposPV].map(t=>(
            <button key={t.k} onClick={()=>setFiltroTipo(t.k)} style={{...S.btnSm(filtroTipo===t.k,"#6b7280"),fontSize:"0.68rem"}}>{t.l}</button>
          ))}
        </div>
      )}

      {/* ── STATS ── */}
      {modo==="stats"&&(()=>{
        const casosS=casos.filter(c=>{const f=(c.fechaCreacion||"").slice(0,10);return f>=statsDesde&&f<=statsHasta;});
        const totalCostoReintegro=casosS.reduce((s,c)=>s+(c.costoResolucion||0),0);
        const totalCostoLog=casosS.reduce((s,c)=>s+costoLogPV(c),0);
        const totalCostoRepo=casosS.reduce((s,c)=>s+(c.costoReposicion||0),0);
        const totalCosto=totalCostoReintegro+totalCostoLog+totalCostoRepo;
        const porTipo=tiposPV.map(t=>({...t,n:casosS.filter(c=>c.tipoIncidente===t.k).length})).filter(x=>x.n>0);
        // Agrupación por armador
        const armadores=[...new Set(casosS.filter(c=>c.armador&&!c.sinCulpaArmador).map(c=>c.armador))].sort();
        const armExcl=casosS.filter(c=>c.armador&&c.sinCulpaArmador).length;
        const armSt=armadores.map(a=>({
          nombre:a,
          total:casosS.filter(c=>c.armador===a&&!c.sinCulpaArmador).length,
          porTipo:tiposPV.map(t=>({...t,n:casosS.filter(c=>c.armador===a&&c.tipoIncidente===t.k).length})).filter(x=>x.n>0),
          costo:casosS.filter(c=>c.armador===a).reduce((s,c)=>s+costoCasoPV(c),0),
        }));
        const sinArmador=casosS.filter(c=>!c.armador).length;
        // Por controlador: no cuentan los casos marcados "no contar al controlador"
        const ctrlNombres=[...new Set(casosS.filter(c=>c.controlador&&!c.sinCulpaControlador).map(c=>c.controlador))].sort();
        const ctrlSt=ctrlNombres.map(n=>({nombre:n,total:casosS.filter(c=>c.controlador===n&&!c.sinCulpaControlador).length}));
        const ctrlExcl=casosS.filter(c=>c.controlador&&c.sinCulpaControlador).length;
        const thS={padding:"5px 8px",textAlign:"left",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",color:"#6b7280",borderBottom:"1px solid #252d40",background:"#12172a",whiteSpace:"nowrap"};
        const tdS={padding:"5px 8px",fontSize:"0.75rem",borderBottom:"1px solid #1a1f2e",color:"#e5e7eb"};
        return(
          <div>
            {/* Selector de período */}
            <div style={{display:"flex",gap:"8px",alignItems:"center",flexWrap:"wrap",marginBottom:"1rem",background:"#0d1119",border:"1px solid #1e2535",borderRadius:"10px",padding:"0.75rem 1rem"}}>
              <span style={{color:"#6b7280",fontSize:"0.72rem",fontWeight:700,textTransform:"uppercase"}}>Período</span>
              <input type="date" value={statsDesde} onChange={ev=>setStatsDesde(ev.target.value)} style={{...S.input,fontSize:"0.78rem",padding:"3px 8px"}}/>
              <span style={{color:"#6b7280",fontSize:"0.75rem"}}>→</span>
              <input type="date" value={statsHasta} onChange={ev=>setStatsHasta(ev.target.value)} style={{...S.input,fontSize:"0.78rem",padding:"3px 8px"}}/>
              <button onClick={()=>{const w=semanaActual();setStatsDesde(w.desde);setStatsHasta(w.hasta);}} style={{...S.btnSm(false,"#6366f1"),fontSize:"0.68rem"}}>Esta semana</button>
              <button onClick={()=>{
                const d=new Date(statsDesde);d.setDate(d.getDate()-7);
                const h=new Date(d);h.setDate(d.getDate()+6);
                setStatsDesde(d.toISOString().split("T")[0]);setStatsHasta(h.toISOString().split("T")[0]);
              }} style={{...S.btnSm(false,"#6b7280"),fontSize:"0.68rem"}}>← Semana ant.</button>
              <button onClick={()=>{
                const d=new Date(statsDesde);d.setDate(d.getDate()+7);
                const h=new Date(d);h.setDate(d.getDate()+6);
                setStatsDesde(d.toISOString().split("T")[0]);setStatsHasta(h.toISOString().split("T")[0]);
              }} style={{...S.btnSm(false,"#6b7280"),fontSize:"0.68rem"}}>Semana sig. →</button>
            </div>

            {/* Widgets resumen */}
            <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(200px,1fr))",gap:"8px",marginBottom:"1rem"}}>
              <div style={{background:"#0d1119",border:"1px solid #252d40",borderRadius:"10px",padding:"0.85rem 1rem"}}>
                <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"6px"}}>Errores en el período</div>
                <div style={{fontSize:"2rem",fontWeight:800,color:"#f87171",lineHeight:1}}>{casosS.length}</div>
                <div style={{marginTop:"6px",display:"flex",gap:"6px",flexWrap:"wrap"}}>
                  {porTipo.map(t=><span key={t.k} style={{fontSize:"0.65rem",background:"#1a1f2e",border:"1px solid #252d40",borderRadius:"4px",padding:"1px 6px",color:"#9ca3af"}}>{t.l} ×{t.n}</span>)}
                </div>
              </div>
              {totalCosto>0&&<div style={{background:"#0d1119",border:"1px solid #252d40",borderRadius:"10px",padding:"0.85rem 1rem"}}>
                <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"6px"}}>Costo total PV</div>
                <div style={{fontSize:"1.5rem",fontWeight:800,color:"#fbbf24",lineHeight:1}}>${totalCosto.toLocaleString("es-AR")}</div>
                <div style={{marginTop:"5px",display:"flex",flexDirection:"column",gap:"2px"}}>
                  {totalCostoReintegro>0&&<div style={{fontSize:"0.65rem",color:"#9ca3af"}}>Reintegros: ${totalCostoReintegro.toLocaleString("es-AR")}</div>}
                  {totalCostoRepo>0&&<div style={{fontSize:"0.65rem",color:"#9ca3af"}}>Reposición: ${totalCostoRepo.toLocaleString("es-AR")}</div>}
                  {totalCostoLog>0&&<div style={{fontSize:"0.65rem",color:"#9ca3af"}}>Logística PV: ${totalCostoLog.toLocaleString("es-AR")}</div>}
                </div>
              </div>}
              {(armadores.length>0||armExcl>0)&&<div style={{background:"#0d1119",border:"1px solid #252d40",borderRadius:"10px",padding:"0.85rem 1rem"}}>
                <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"6px"}}>Por armador</div>
                {armSt.map(a=><div key={a.nombre} style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:"3px"}}>
                  <span style={{fontSize:"0.75rem",color:"#e5e7eb",fontWeight:600}}>{a.nombre}</span>
                  <span style={{fontSize:"0.78rem",fontWeight:800,color:"#f87171"}}>{a.total}</span>
                </div>)}
                {armExcl>0&&<div style={{marginBottom:"3px",fontSize:"0.65rem",color:"#fbbf24"}}>{armExcl} caso{armExcl!==1?"s":""} no imputado{armExcl!==1?"s":""} al armador</div>}
                {sinArmador>0&&<div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:"3px"}}>
                  <span style={{fontSize:"0.75rem",color:"#6b7280",fontStyle:"italic"}}>Sin asignar</span>
                  <span style={{fontSize:"0.78rem",fontWeight:800,color:"#6b7280"}}>{sinArmador}</span>
                </div>}
              </div>}
              {(ctrlSt.length>0||ctrlExcl>0)&&<div style={{background:"#0d1119",border:"1px solid #252d40",borderRadius:"10px",padding:"0.85rem 1rem"}}>
                <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"6px"}}>Por controlador</div>
                {ctrlSt.map(c=><div key={c.nombre} style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:"3px"}}>
                  <span style={{fontSize:"0.75rem",color:"#e5e7eb",fontWeight:600}}>{c.nombre}</span>
                  <span style={{fontSize:"0.78rem",fontWeight:800,color:"#f87171"}}>{c.total}</span>
                </div>)}
                {ctrlExcl>0&&<div style={{marginTop:"4px",fontSize:"0.65rem",color:"#fbbf24"}}>{ctrlExcl} caso{ctrlExcl!==1?"s":""} no imputado{ctrlExcl!==1?"s":""} al controlador</div>}
              </div>}
            </div>

            {/* Tabla detalle */}
            {casosS.length===0
              ?<div style={{textAlign:"center",padding:"2rem",color:"#4b5563"}}>Sin casos en este período.</div>
              :<div style={{...S.card,overflow:"auto"}}>
                <table style={{width:"100%",borderCollapse:"collapse",fontSize:"0.75rem"}}>
                  <thead><tr>
                    <th style={thS}>Nro</th>
                    <th style={thS}>Fecha</th>
                    <th style={thS}>Tipo</th>
                    <th style={thS}>Descripción</th>
                    <th style={thS}>Armó</th>
                    <th style={thS}>Controló</th>
                    <th style={thS}>Resolución</th>
                    <th style={{...thS,textAlign:"right"}}>Costo</th>
                    <th style={thS}>Estado</th>
                  </tr></thead>
                  <tbody>{casosS.map((c,i)=>{
                    const tc=tipoPVMap[c.tipoIncidente]||{bg:"#1a1f2e",t:"#9ca3af"};
                    const tipoL=tipoPVMap[c.tipoIncidente]?.l||c.tipoIncidente||"—";
                    const costoNum=costoCasoPV(c);
                    const costo=costoNum>0?"$"+costoNum.toLocaleString("es-AR"):"—";
                    const res=c.resolucion==="envio"?("Envío"+(c.envioId?" "+c.envioId:""))
                      :c.resolucion==="reintegro"?"Reintegro"
                      :c.resolucion==="sin_costo"?"Sin costo":"—";
                    return<tr key={c.id} style={{background:i%2===0?"transparent":"#0d1119"}}>
                      <td style={{...tdS,color:"#6366f1",fontWeight:700}}>{c.nroCaso||c.id.slice(-6)}</td>
                      <td style={{...tdS,color:"#9ca3af",whiteSpace:"nowrap"}}>{c.fechaCreacion?new Date(c.fechaCreacion).toLocaleDateString("es-AR"):"—"}</td>
                      <td style={{...tdS,whiteSpace:"nowrap"}}><span style={{background:tc.bg,color:tc.t,padding:"1px 6px",borderRadius:"4px",fontSize:"0.65rem",fontWeight:700}}>{tipoL}</span></td>
                      <td style={{...tdS,maxWidth:"200px",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",color:"#9ca3af"}} title={c.descripcion}>{c.descripcion||"—"}</td>
                      <td style={{...tdS,fontWeight:600}}>{c.armador||<span style={{color:"#374151"}}>—</span>}{c.armador&&c.sinCulpaArmador&&<span style={{marginLeft:"6px",fontSize:"0.6rem",color:"#fbbf24",fontWeight:700}}>(no imputado)</span>}</td>
                      <td style={{...tdS,fontWeight:600}}>{c.controlador||<span style={{color:"#374151"}}>—</span>}{c.controlador&&c.sinCulpaControlador&&<span style={{marginLeft:"6px",fontSize:"0.6rem",color:"#fbbf24",fontWeight:700}}>(no imputado)</span>}</td>
                      <td style={{...tdS,color:"#9ca3af"}}>{res}</td>
                      <td title={costoNum>0?"Reintegro: $"+(c.costoResolucion||0).toLocaleString("es-AR")+" · Reposición: $"+(c.costoReposicion||0).toLocaleString("es-AR")+" · Logística: $"+costoLogPV(c).toLocaleString("es-AR"):""} style={{...tdS,textAlign:"right",color:costo!=="—"?"#fbbf24":"#374151",fontWeight:costo!=="—"?700:400}}>{costo}</td>
                      <td style={{...tdS,color:c.estado==="resuelto"?"#10b981":"#f59e0b",fontWeight:700}}>{c.estado==="resuelto"?"✓ Resuelto":"⏳ Pendiente"}</td>
                    </tr>;
                  })}</tbody>
                </table>
              </div>
            }
          </div>
        );
      })()}

      {/* Lista */}
      {modo==="lista"&&(
        <div style={{display:"flex",flexDirection:"column",gap:"6px"}}>
          {loading&&<div style={{color:"#6b7280",fontSize:"0.8rem",padding:"2rem",textAlign:"center"}}>Cargando...</div>}
          {!loading&&casosFiltrados.length===0&&(
            <div style={{textAlign:"center",padding:"3rem",color:"#4b5563"}}>
              <div style={{fontSize:"2rem"}}>📋</div>
              <p style={{marginTop:"8px"}}>Sin casos de post venta</p>
            </div>
          )}
          {casosFiltrados.map(caso=>{
            const tc=tipoPVMap[caso.tipoIncidente]||{bg:"#1a1f2e",border:"#374151",t:"#9ca3af"};
            const tipoLabel=tipoPVMap[caso.tipoIncidente]?.l||caso.tipoIncidente||"";
            const numDisplay=caso.nroCaso||"#"+caso.id.slice(-6).toUpperCase();
            return(
              <div key={caso.id} style={{...S.card,padding:"0.75rem 1rem",borderLeft:`3px solid ${tc.t}`}}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:"0.5rem"}}>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{display:"flex",gap:"6px",alignItems:"center",marginBottom:"4px",flexWrap:"wrap"}}>
                      <span style={{fontSize:"0.8rem",fontWeight:700,color:"#6366f1",letterSpacing:"0.5px"}}>{numDisplay}</span>
                      <span style={{fontSize:"0.68rem",color:"#6b7280"}}>→ Ref. {caso.ordenOriginal}</span>
                      {caso.clienteNombre&&<span style={{fontSize:"0.72rem",color:"#9ca3af"}}>{caso.clienteNombre}</span>}
                      {tipoLabel&&<span style={{fontSize:"0.65rem",fontWeight:700,color:tc.t,background:tc.bg,border:`1px solid ${tc.border}`,borderRadius:"4px",padding:"1px 6px"}}>{tipoLabel}</span>}
                      <span style={{fontSize:"0.65rem",color:caso.estado==="resuelto"?"#10b981":"#f59e0b",fontWeight:700}}>
                        {caso.estado==="resuelto"?"✓ Resuelto":"⏳ Pendiente"}
                      </span>
                    </div>
                    {caso.descripcion&&<div style={{fontSize:"0.75rem",color:"#9ca3af",marginBottom:"4px",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{caso.descripcion}</div>}
                    <div style={{display:"flex",gap:"12px",fontSize:"0.68rem",color:"#6b7280",flexWrap:"wrap"}}>
                      {caso.fechaCreacion&&<span>{new Date(caso.fechaCreacion).toLocaleDateString("es-AR")}</span>}
                      {caso.armador&&<span>📦 Armó: <strong style={{color:"#e5e7eb"}}>{caso.armador}</strong>{caso.sinCulpaArmador&&<span style={{color:"#fbbf24",fontSize:"0.65rem"}}> (no imputado)</span>}</span>}
                      {caso.controlador&&<span>🔍 Controló: <strong style={{color:"#e5e7eb"}}>{caso.controlador}</strong>{caso.sinCulpaControlador&&<span style={{color:"#fbbf24",fontSize:"0.65rem"}}> (no imputado)</span>}</span>}
                      {caso.resolucion&&<span>{
                        caso.resolucion==="envio"?("Envío"+(caso.envioId?" "+caso.envioId:""))
                        :caso.resolucion==="reintegro"?("Reintegro $"+Number(caso.costoResolucion||0).toLocaleString("es-AR"))
                        :"Sin costo"
                      }</span>}
                      {caso.costoReposicion>0&&<span>🔁 Reposición $<strong style={{color:"#e5e7eb"}}>{Number(caso.costoReposicion).toLocaleString("es-AR")}</strong></span>}
                      {caso.resolucion==="envio"&&caso.envioId&&(()=>{
                        const ev=envios.find(x=>x.id===caso.envioId);
                        if(!ev)return null;
                        return<span style={{color:"#d1d5db",fontWeight:700}}>
                          {ev.trans?<span style={{color:lc[ev.trans]?.color||"#9ca3af"}}>🚚 {ev.trans}</span>:<span style={{color:"#f59e0b"}}>🚚 Sin asignar</span>}
                          {ev.fecha?<span> · {fmtCorta(ev.fecha)}</span>:null}
                          {ev.turno?<span> · {ev.turno}</span>:null}
                          {ev.despachado?<span style={{color:"#fbbf24"}}> · despachado</span>:null}
                        </span>;
                      })()}
                    </div>
                    {caso.notasResolucion&&<div style={{fontSize:"0.72rem",color:"#6b7280",marginTop:"2px",fontStyle:"italic"}}>💬 {caso.notasResolucion}</div>}
                  </div>
                  <div style={{display:"flex",gap:"4px",flexShrink:0,flexWrap:"wrap",justifyContent:"flex-end",position:"relative"}}>
                    {caso.resolucion==="envio"&&caso.envioId&&(
                      <div style={{position:"relative"}}>
                        <button onClick={()=>setPrintMenuId(printMenuId===caso.id?null:caso.id)}
                          style={{...S.btnSm(false),color:"#6366f1",border:"1px solid #6366f1",fontSize:"0.68rem",padding:"3px 8px"}}>🖨 Imprimir ▾</button>
                        {printMenuId===caso.id&&(
                          <>
                            <div style={{position:"fixed",inset:0,zIndex:49}} onClick={()=>setPrintMenuId(null)}/>
                            <div style={{position:"absolute",right:0,top:"calc(100% + 2px)",zIndex:50,background:"#1a1f2e",border:"1px solid #374151",borderRadius:"6px",minWidth:"180px",overflow:"hidden",boxShadow:"0 4px 20px rgba(0,0,0,0.6)"}}>
                              {[
                                {label:"📋 Formulario Armado",fn:()=>{imprimirFormularioArmadoPV(caso,envios.find(e=>e.id===caso.envioId),tipoLabel);setPrintMenuId(null);}},
                                {label:"🚚 Formulario Logística",fn:()=>{imprimirFormularioLogisticaPV(caso,envios.find(e=>e.id===caso.envioId));setPrintMenuId(null);}},
                                {label:"🏷 Etiqueta Envío PV",fn:()=>{imprimirEtiquetaEnvioPV(caso,envios.find(e=>e.id===caso.envioId));setPrintMenuId(null);}},
                                {label:"↩ Etiqueta Devolución",fn:()=>{imprimirEtiquetaDevolucionPV(caso);setPrintMenuId(null);}},
                                {label:"📄 Nota PV (anterior)",fn:()=>{imprimirNotaPV(caso,envios.find(e=>e.id===caso.envioId),tipoLabel);setPrintMenuId(null);}},
                              ].map((item,i)=>(
                                <div key={i} onClick={item.fn}
                                  style={{padding:"7px 12px",cursor:"pointer",fontSize:"0.72rem",color:"#e5e7eb",borderBottom:"1px solid #252d40",transition:"background 0.1s"}}
                                  onMouseEnter={ev=>ev.currentTarget.style.background="#252d40"}
                                  onMouseLeave={ev=>ev.currentTarget.style.background="transparent"}>
                                  {item.label}
                                </div>
                              ))}
                            </div>
                          </>
                        )}
                      </div>
                    )}
                    <button onClick={()=>abrirEditar(caso)} style={{...S.btnSm(false),color:"#f59e0b",border:"1px solid #78350f",fontSize:"0.68rem",padding:"3px 8px"}}>✏ Editar</button>
                    <button onClick={()=>toggleEstado(caso)} style={{...S.btnSm(caso.estado==="resuelto","#10b981"),fontSize:"0.68rem",padding:"3px 8px"}}>
                      {caso.estado==="resuelto"?"↩ Reabrir":"✓ Resolver"}
                    </button>
                    <button onClick={()=>eliminar(caso)} style={{...S.btnSm(false),color:"#ef4444",border:"1px solid #7f1d1d",fontSize:"0.68rem",padding:"3px 8px"}}>🗑</button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function TabManual({setEnvios,onSuccess,lc,enviosExistentes,sesion=null}){
  const hoy=fechaHoy();
  const vacio={
    id:"",tipo:"Manual",origen:"Manual",
    nroSeguimiento:"",linkML:"",
    clienteNombre:"",telefono:"",
    direccion:"",ciudad:"",cp:"",partido:"",provincia:"",
    fecha:hoy,fechaVenta:hoy,turno:"",
    trans:"",estado:"sin_asignar",tarifaLog:0,
    bultos:0,
    cobranza:null,retiro:null,
    esCC:false,importeCC:0,nroFactura:"",
    observaciones:"",
  };
  const [f,setF]=useState(vacio);
  const [err,setErr]=useState("");
  const [saving,setSaving]=useState(false);
  const [sugsVisible,setSugsVisible]=useState(false);
  const [dirsCliente,setDirsCliente]=useState([]);
  const set=(k,v)=>setF(p=>({...p,[k]:v}));
  const esML=f.origen==="ML";
  // Envío por transporte (solo origen Manual): la logística deja el pedido en el transporte; el rótulo lleva la dirección del cliente
  const [tipoEnvio,setTipoEnvio]=useState("estandar"); // "estandar" | "transporte"
  const [trNombre,setTrNombre]=useState("");
  const [trEntrega,setTrEntrega]=useState("sucursal");
  const [trDir,setTrDir]=useState("");
  const [trPartido,setTrPartido]=useState("");
  const [trCp,setTrCp]=useState("");
  const [baseTransportes,setBaseTransportes]=useState({lista:{},clientes:{}});
  useEffect(()=>onSnapshot(doc(db,"config","transportes"),snap=>{if(snap.exists())setBaseTransportes({lista:snap.data().lista||{},clientes:snap.data().clientes||{}});},()=>{}),[]);
  const trKey=n=>String(n||"").trim().toUpperCase().replace(/[^A-Z0-9ÑÁÉÍÓÚ]+/g,"_");
  const elegirTransporte=(nombre)=>{
    setTrNombre(nombre);
    const t=baseTransportes.lista[trKey(nombre)];
    if(t){setTrDir(t.dirDespacho||"");setTrPartido(t.partido||"");setTrCp(t.cp||"");}
  };
  const esTransporte=!esML&&tipoEnvio==="transporte";
  const resetTransporte=()=>{setTipoEnvio("estandar");setTrNombre("");setTrEntrega("sucursal");setTrDir("");setTrPartido("");setTrCp("");};

  // Mapa de clientes con teléfono y direcciones únicas
  const clientesData=useMemo(()=>{
    const map={};
    (enviosExistentes||[]).sort((a,b)=>(b.fecha||"").localeCompare(a.fecha||"")).forEach(e=>{
      const nombre=e.clienteNombre?.trim();
      if(!nombre)return;
      if(!map[nombre])map[nombre]={telefono:"",direcciones:[]};
      if(e.telefono&&!map[nombre].telefono)map[nombre].telefono=e.telefono;
      if(e.direccion){
        const normD=e.direccion.toLowerCase().trim();
        if(!map[nombre].direcciones.find(d=>d.norm===normD))
          map[nombre].direcciones.push({direccion:e.direccion,cp:e.cp||"",ciudad:e.ciudad||"",partido:e.partido||"",norm:normD});
      }
    });
    return map;
  },[enviosExistentes]);

  const seleccionarCliente=(nombre)=>{
    setSugsVisible(false);
    const data=clientesData[nombre];
    if(!data){set("clienteNombre",nombre);return;}
    if(data.direcciones.length===1){
      const d=data.direcciones[0];
      setF(p=>({...p,clienteNombre:nombre,telefono:data.telefono||p.telefono,
        direccion:d.direccion,cp:d.cp,ciudad:d.ciudad,partido:d.partido||cpAPartido(d.cp)||""}));
      setDirsCliente([]);
    } else {
      setF(p=>({...p,clienteNombre:nombre,telefono:data.telefono||p.telefono}));
      setDirsCliente(data.direcciones.length>1?data.direcciones:[]);
    }
  };

  const clientesExistentes=useMemo(()=>Object.keys(clientesData).sort((a,b)=>a.localeCompare(b)),[clientesData]);
  const sugerencias=sugsVisible&&f.clienteNombre.length>=2
    ?clientesExistentes.filter(n=>norm(n).includes(norm(f.clienteNombre))&&norm(n)!==norm(f.clienteNombre)).slice(0,8)
    :[];
  const logActivas=Object.entries(lc).filter(([,v])=>v.activa).map(([k])=>k);

  // Partido automático al cargar el CP: primero la tabla de CPs (GBA/CABA) y, si no está, el último partido usado con ese CP en otros envíos.
  // Si el CP no se reconoce, se borra el partido que había puesto el propio autocompletado (no queda un partido viejo de otro CP).
  const cpHist=useMemo(()=>{
    const m={},mp={};
    (enviosExistentes||[]).forEach(e=>{const c=String(e.cp||"").replace(/\D/g,"");if(c.length<4)return;if(e.partido&&!m[c])m[c]=e.partido;const pv=e.provincia||e.envioTransporte?.destino?.provincia;if(pv&&!mp[c])mp[c]=pv;});
    return {partido:m,provincia:mp};
  },[enviosExistentes]);
  const partidoDeCp=cp=>{const c=String(cp||"").replace(/\D/g,"");return cpAPartido(c)||cpHist.partido[c]||"";};
  const provinciaDeCpHist=cp=>{const c=String(cp||"").replace(/\D/g,"");return provinciaDeCp(c)||cpHist.provincia[c]||"";};
  const autoProvRef=useRef("");
  useEffect(()=>{
    const p=provinciaDeCpHist(f.cp);
    if(p){autoProvRef.current=p;setF(x=>({...x,provincia:p}));}
    else if(autoProvRef.current){const a=autoProvRef.current;autoProvRef.current="";setF(x=>x.provincia===a?{...x,provincia:""}:x);}
  },[f.cp]);
  const autoPartidoRef=useRef("");
  const autoTrPartidoRef=useRef("");
  useEffect(()=>{
    const p=partidoDeCp(f.cp);
    if(p){autoPartidoRef.current=p;setF(x=>({...x,partido:p}));}
    else if(autoPartidoRef.current){const a=autoPartidoRef.current;autoPartidoRef.current="";setF(x=>x.partido===a?{...x,partido:""}:x);}
  },[f.cp]);
  // Lo mismo para el CP del transporte
  useEffect(()=>{
    const p=partidoDeCp(trCp);
    if(p){autoTrPartidoRef.current=p;setTrPartido(p);}
    else if(autoTrPartidoRef.current){const a=autoTrPartidoRef.current;autoTrPartidoRef.current="";setTrPartido(x=>x===a?"":x);}
  },[trCp]);

  // Validación de ID único — compara contra id de Firestore Y nroOrdenTN
  // (los pedidos TN tienen ID auto-generado, pero nroOrdenTN = nro de orden visible)
  const idDuplicado=useMemo(()=>{
    const id=f.id.trim();
    if(!id)return false;
    return (enviosExistentes||[]).some(e=>e.id===id||String(e.nroOrdenTN||"")===id);
  },[f.id,enviosExistentes]);

  // Validación de nroSeguimiento único — no puede existir el mismo tracking en otro envío
  const nroSeguimientoDuplicado=useMemo(()=>{
    const nro=f.nroSeguimiento.trim();
    if(!nro)return false;
    return (enviosExistentes||[]).some(e=>e.nroSeguimiento===nro&&e.id!==f.id.trim());
  },[f.nroSeguimiento,f.id,enviosExistentes]);

  const handleTrans=l=>{const t=f.trans===l?"":l;setF(p=>({...p,trans:t,estado:t?"asignado":"sin_asignar"}));};

  const guardar=async()=>{
    const id=f.id.trim();
    if(!id){setErr(esML?"El nro de venta es obligatorio.":"El nro de pedido es obligatorio.");return;}
    if(idDuplicado){setErr(esML?"Ya existe un envio con ese nro de venta.":"Ya existe un envio con ese nro de pedido ("+id+").");return;}
    if(esML&&!f.nroSeguimiento.trim()){setErr("El nro de seguimiento es obligatorio para pedidos ML.");return;}
    if(nroSeguimientoDuplicado){setErr("Ya existe un envio con ese nro de seguimiento ("+f.nroSeguimiento.trim()+"). Cada envío debe tener un tracking único.");return;}
    if(!f.clienteNombre.trim()){setErr("El nombre del cliente es obligatorio.");return;}
    if(!f.direccion.trim()){setErr("La dirección es obligatoria.");return;}
    if(!f.fecha){setErr("La fecha es obligatoria.");return;}
    if(esTransporte&&(!trNombre.trim()||!trDir.trim()||!trCp.trim())){setErr("Completá transporte, dirección de despacho y CP del transporte.");return;}
    const partido=f.partido||(cpAPartido(f.cp)||f.ciudad)||"";
    const audit=mkAudit(sesion);
    const trN=trNombre.trim().toUpperCase();
    const envioTransporte=esTransporte?{
      nombre:trN,entrega:trEntrega,dirDespacho:trDir.trim(),partido:trPartido.trim(),cp:trCp.trim(),
      destino:{direccion:f.direccion.trim(),localidad:"",ciudad:f.ciudad||"",partido,cp:f.cp||"",provincia:f.provincia||""},
    }:null;
    const data={
      ...f,id,
      ...(esTransporte?{
        direccion:trN+" - "+trDir.trim(),ciudad:"",localidad:trPartido.trim(),cp:trCp.trim(),provincia:"",
        envioTransporte,
        observaciones:[(f.observaciones||"").trim(),`Transporte ${trN} (${trEntrega==="domicilio"?"a domicilio":"a sucursal"})`].filter(Boolean).join(" · "),
      }:{}),
      tipo:esML?"ML":"Manual",
      origen:esML?"ML":"Manual",
      linkML:esML?`https://www.mercadolibre.com.ar/ventas/${id}/detalle`:"",
      partido:esTransporte?trPartido.trim():partido,
      creadoTs:new Date().toISOString(),
      ...(audit?{creadoPor:audit}:{}),
    };
    try{
      setSaving(true);
      await setDoc(doc(db,"envios",id),data);
      // La base de transportes se alimenta sola: transporte (con su última dirección de despacho) y último transporte usado por cliente
      if(esTransporte){
        try{
          const k=trKey(trNombre),ck=mkClienteKey(f.clienteNombre);
          await setDoc(doc(db,"config","transportes"),{
            lista:{[k]:{nombre:trN,dirDespacho:trDir.trim(),partido:trPartido.trim(),cp:trCp.trim(),ultimoUso:new Date().toISOString()}},
            ...(ck?{clientes:{[ck]:{transporte:k,entrega:trEntrega,ts:new Date().toISOString()}}}:{})
          },{merge:true});
        }catch(err){console.error("No se pudo guardar la base de transportes",err);}
      }
      // NO llamar setEnvios aquí — onSnapshot ya actualiza el estado global
      // Nutre la base de CPs con lo cargado (partido y provincia del CP del cliente; partido del CP del transporte)
      aprenderCp(f.cp,partido,f.provincia);
      if(esTransporte)aprenderCp(trCp,trPartido,"");
      setF(vacio);setErr("");setDirsCliente([]);resetTransporte();
      onSuccess();
    }catch(e){
      console.error("TabManual guardar",e);
      setErr("Error al guardar: "+e.message);
    }finally{setSaving(false);}
  };

  const Lbl=({children})=><label style={{display:"block",color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>{children}</label>;
  const SecH=({children})=><div style={{fontSize:"0.6rem",color:"#4b5563",fontWeight:700,textTransform:"uppercase",letterSpacing:"0.08em",padding:"0.55rem 0 0.4rem",borderBottom:"1px solid #1e2535",marginBottom:"0.7rem"}}>{children}</div>;

  return(
    <div style={{maxWidth:"620px"}}>
      {err&&<div style={{...S.card,padding:"0.6rem 1rem",marginBottom:"0.75rem",background:"#1c0a0a",border:"1px solid #7f1d1d",color:"#fca5a5",fontSize:"0.82rem"}}>{err}</div>}
      <div style={{...S.card,padding:"1rem 1.1rem"}}>
        <h3 style={{margin:"0 0 0.9rem",fontWeight:800,fontSize:"0.95rem",color:"#e5e7eb"}}>Nuevo envio</h3>

        {/* ── A: Identificación + Cliente ── */}
        <div style={{marginBottom:"0.7rem"}}>
          <Lbl>Origen</Lbl>
          <div style={{display:"flex",gap:"4px"}}>
            {["Manual","ML"].map(o=><button key={o} onClick={()=>{if(o==="ML")resetTransporte();setF(p=>({...p,origen:o,tipo:o,id:"",nroSeguimiento:""}));}} style={S.btnSm(f.origen===o,"#6366f1")}>{o}</button>)}
          </div>
        </div>
        {!esML&&(
          <div style={{marginBottom:"0.7rem"}}>
            <Lbl>Tipo de envío</Lbl>
            <div style={{display:"flex",gap:"4px"}}>
              <button onClick={()=>setTipoEnvio("estandar")} style={S.btnSm(tipoEnvio==="estandar","#7c3aed")}>Envío estándar</button>
              <button onClick={()=>setTipoEnvio("transporte")} style={S.btnSm(tipoEnvio==="transporte","#38bdf8")}>Por transporte</button>
            </div>
          </div>
        )}
        {esTransporte&&(()=>{
          const ck=mkClienteKey(f.clienteNombre);
          const ult=ck?baseTransportes.clientes[ck]:null;
          const tUlt=ult?baseTransportes.lista[ult.transporte]:null;
          const inpS={...S.input,padding:"4px 8px",fontSize:"0.78rem",borderColor:"#0c4a6e"};
          return(
            <div style={{display:"flex",flexDirection:"column",gap:"8px",background:"#0a1a2a",border:"1px solid #0c4a6e",borderRadius:"8px",padding:"8px 10px",marginBottom:"0.9rem"}}>
              {tUlt&&trNombre!==tUlt.nombre&&(
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:"8px",background:"#0c1a40",color:"#93c5fd",borderRadius:"6px",padding:"5px 10px",fontSize:"0.74rem"}}>
                  <span>La última vez a {f.clienteNombre} se le envió por {tUlt.nombre}, {ult.entrega==="domicilio"?"a domicilio":"a sucursal"}</span>
                  <button onClick={()=>{elegirTransporte(tUlt.nombre);setTrEntrega(ult.entrega||"sucursal");}} style={{...S.btnSm(false,"#38bdf8"),padding:"2px 10px"}}>Usar</button>
                </div>
              )}
              <div style={{display:"flex",gap:"8px",flexWrap:"wrap",alignItems:"center"}}>
                <label style={{fontSize:"0.72rem",color:"#9ca3af"}}>Transporte *</label>
                <input list="lista-transportes-manual" value={trNombre} onChange={e=>elegirTransporte(e.target.value)} placeholder="Ej: VIA CARGO" style={{...inpS,minWidth:"150px"}}/>
                <datalist id="lista-transportes-manual">{Object.values(baseTransportes.lista).map(t=><option key={t.nombre} value={t.nombre}/>)}</datalist>
                <button onClick={()=>setTrEntrega("sucursal")} style={S.btnSm(trEntrega==="sucursal","#38bdf8")}>A sucursal</button>
                <button onClick={()=>setTrEntrega("domicilio")} style={S.btnSm(trEntrega==="domicilio","#38bdf8")}>A domicilio</button>
              </div>
              <div style={{display:"flex",gap:"8px",flexWrap:"wrap",alignItems:"center"}}>
                <label style={{fontSize:"0.72rem",color:"#9ca3af",whiteSpace:"nowrap"}}>Dirección de despacho *</label>
                <input value={trDir} onChange={e=>setTrDir(e.target.value)} placeholder="Donde la logística deja el pedido" style={{...inpS,flex:2,minWidth:"180px"}}/>
                <label style={{fontSize:"0.72rem",color:"#9ca3af"}}>Partido</label>
                <input value={trPartido} onChange={e=>setTrPartido(e.target.value)} placeholder="Partido/Zona" style={{...inpS,flex:1,minWidth:"100px"}}/>
                <label style={{fontSize:"0.72rem",color:"#9ca3af"}}>CP *</label>
                <input value={trCp} onChange={e=>setTrCp(e.target.value)} placeholder="CP" style={{...inpS,width:"64px"}}/>
              </div>
              <div style={{fontSize:"0.68rem",color:"#6b7280"}}>Se completa con la última dirección usada para este transporte; si la cambiás, queda guardada. La dirección de la sección "Entrega" es la del cliente (va al rótulo).</div>
            </div>
          );
        })()}
        {!esML?(
          <div style={{marginBottom:"0.7rem"}}>
            <Lbl>Nro de pedido * <span style={{color:idDuplicado?"#f87171":"#374151",fontSize:"0.6rem",fontWeight:400,textTransform:"none"}}>{idDuplicado?"— ya existe":""}</span></Lbl>
            <input value={f.id} onChange={e=>set("id",e.target.value)} style={{...S.input,width:"100%",borderColor:idDuplicado?"#7f1d1d":"#252d40"}} placeholder="ej. PED-001"/>
          </div>
        ):(
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"0.7rem",marginBottom:"0.7rem"}}>
            <div>
              <Lbl>Nro de venta * <span style={{color:idDuplicado?"#f87171":"#374151",fontSize:"0.6rem",fontWeight:400,textTransform:"none"}}>{idDuplicado?"— ya existe":""}</span></Lbl>
              <input value={f.id} onChange={e=>set("id",e.target.value)} style={{...S.input,width:"100%",borderColor:idDuplicado?"#7f1d1d":"#252d40"}} placeholder="ej. 2000012345"/>
            </div>
            <div>
              <Lbl>Nro de seguimiento * <span style={{color:nroSeguimientoDuplicado?"#f87171":"#374151",fontSize:"0.6rem",fontWeight:400,textTransform:"none"}}>{nroSeguimientoDuplicado?"— ya existe en otro envío":""}</span></Lbl>
              <input value={f.nroSeguimiento} onChange={e=>set("nroSeguimiento",e.target.value)} style={{...S.input,width:"100%",borderColor:nroSeguimientoDuplicado?"#7f1d1d":"#252d40"}} placeholder="ej. 46669555629"/>
            </div>
          </div>
        )}
        <div style={{display:"grid",gridTemplateColumns:"2fr 1fr",gap:"0.7rem",marginBottom:"0.9rem"}}>
          <div style={{position:"relative"}}>
            <Lbl>Nombre *</Lbl>
            <input value={f.clienteNombre}
              onChange={e=>{set("clienteNombre",e.target.value);setSugsVisible(true);setDirsCliente([]);}}
              onFocus={()=>setSugsVisible(true)} onBlur={()=>setTimeout(()=>setSugsVisible(false),150)}
              style={{...S.input,width:"100%"}} placeholder="Nombre completo"/>
            {sugerencias.length>0&&(
              <div style={{position:"absolute",top:"100%",left:0,right:0,zIndex:200,background:"#1a1f2e",border:"1px solid #6366f1",borderRadius:"6px",marginTop:"2px",boxShadow:"0 6px 16px rgba(0,0,0,0.5)",overflow:"hidden"}}>
                {sugerencias.map(n=>{
                  const d=clientesData[n];
                  return(
                    <div key={n} onMouseDown={()=>seleccionarCliente(n)} style={{padding:"0.45rem 0.75rem",cursor:"pointer",borderBottom:"1px solid #252d40"}} onMouseEnter={e=>e.currentTarget.style.background="#252d40"} onMouseLeave={e=>e.currentTarget.style.background="transparent"}>
                      <div style={{color:"#e5e7eb",fontSize:"0.82rem",fontWeight:600}}>{n}</div>
                      <div style={{fontSize:"0.68rem",color:"#4b5563",marginTop:"1px",display:"flex",gap:"8px"}}>
                        {d?.telefono&&<span>📞 {d.telefono}</span>}
                        {d?.direcciones?.length===1&&<span>📍 {d.direcciones[0].direccion}</span>}
                        {d?.direcciones?.length>1&&<span>📍 {d.direcciones.length} direcciones</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          <div>
            <Lbl>Teléfono</Lbl>
            <input value={f.telefono} onChange={e=>set("telefono",e.target.value)} style={{...S.input,width:"100%"}} placeholder="11 xxxx-xxxx"/>
          </div>
        </div>
        {dirsCliente.length>1&&(
          <div style={{marginBottom:"0.9rem",background:"#0f1420",border:"1px solid #6366f1",borderRadius:"6px",overflow:"hidden"}}>
            <div style={{padding:"5px 10px",fontSize:"0.62rem",color:"#6366f1",fontWeight:700,textTransform:"uppercase",borderBottom:"1px solid #252d40"}}>Elegí una dirección</div>
            {dirsCliente.map((d,i)=>(
              <div key={i} onMouseDown={()=>{setF(p=>({...p,direccion:d.direccion,cp:d.cp,ciudad:d.ciudad,partido:d.partido||cpAPartido(d.cp)||""}));setDirsCliente([]);}}
                style={{padding:"7px 10px",cursor:"pointer",borderBottom:i<dirsCliente.length-1?"1px solid #1a1f2e":"none"}}
                onMouseEnter={e=>e.currentTarget.style.background="#1a1f2e"} onMouseLeave={e=>e.currentTarget.style.background="transparent"}>
                <div style={{fontSize:"0.78rem",color:"#e2e8f0",fontWeight:600}}>{d.direccion}</div>
                <div style={{fontSize:"0.65rem",color:"#4b5563",marginTop:"1px",display:"flex",gap:"8px"}}>
                  {d.ciudad&&<span>{d.ciudad}</span>}{d.partido&&<span>· {d.partido}</span>}{d.cp&&<span>· CP {d.cp}</span>}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ── B: Cobranza / Extras ── */}
        <SecH>Cobranza</SecH>
        <div style={{marginBottom:"0.7rem"}}>
          <Lbl>Cobranza ($)</Lbl>
          <input type="number" min="0" value={f.cobranza===null?"":f.cobranza}
            onChange={e=>{const v=e.target.value;set("cobranza",v===""?null:parseFloat(v)||0);}}
            placeholder="— dejar vacío si no cobra en entrega" style={{...S.input,width:"100%"}}/>
        </div>
        <div style={{...S.card,padding:"0.65rem 1rem",marginBottom:"0.7rem",background:f.esCC?"#130d2a":"#0f1420",border:f.esCC?"1px solid #a78bfa":"1px solid #1e2535"}}>
          <div style={{display:"flex",alignItems:"center",gap:"0.75rem",flexWrap:"wrap"}}>
            <button onClick={()=>set("esCC",!f.esCC)} style={S.btnSm(f.esCC,"#a78bfa")}>Cta. Corriente</button>
            {f.esCC&&<><input type="number" placeholder="Importe CC" value={f.importeCC||""} onChange={e=>set("importeCC",parseFloat(e.target.value)||0)} style={{...S.input,width:"130px",padding:"4px 10px"}}/><input value={f.nroFactura||""} onChange={e=>set("nroFactura",e.target.value)} placeholder="Nro. factura" style={{...S.input,width:"130px",padding:"4px 10px"}}/></>}
            {!f.esCC&&<span style={{color:"#374151",fontSize:"0.78rem"}}>Marcar como Cuenta Corriente</span>}
          </div>
        </div>
        <div style={{...S.card,padding:"0.65rem 1rem",marginBottom:"0.7rem",background:f.retiro!==null?"#1c1000":"#0f1420",border:f.retiro!==null?"1px solid #f97316":"1px solid #1e2535"}}>
          <div style={{display:"flex",alignItems:"center",gap:"0.75rem",flexWrap:"wrap"}}>
            <button onClick={()=>set("retiro",f.retiro!==null?null:"")} style={S.btnSm(f.retiro!==null,"#f97316")}>Retiro</button>
            {f.retiro!==null&&<input value={f.retiro||""} onChange={e=>set("retiro",e.target.value||null)} placeholder="Qué se retira del cliente..." style={{...S.input,flex:1,padding:"4px 10px"}}/>}
            {f.retiro===null&&<span style={{color:"#374151",fontSize:"0.78rem"}}>Marca si la logística retira algo en la entrega</span>}
          </div>
        </div>
        <div style={{marginBottom:"0.9rem"}}>
          <Lbl>Observaciones</Lbl>
          <textarea value={f.observaciones} onChange={e=>set("observaciones",e.target.value)} style={{...S.input,display:"block",width:"100%",height:"44px",resize:"vertical",fontSize:"0.8rem"}} placeholder="Notas internas, alertas..."/>
        </div>

        {/* ── C: Entrega ── */}
        <SecH>Entrega</SecH>
        <div style={{marginBottom:"0.7rem"}}>
          <Lbl>{esTransporte?"Dirección del cliente *":"Dirección *"}</Lbl>
          <textarea value={f.direccion} onChange={e=>set("direccion",e.target.value)} style={{...S.input,width:"100%",height:"52px",resize:"vertical"}} placeholder="Calle, número, piso/dpto"/>
        </div>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:"0.7rem",marginBottom:"0.7rem"}}>
          <div><Lbl>CP</Lbl><input value={f.cp} onChange={e=>set("cp",e.target.value)} style={{...S.input,width:"100%"}} placeholder="1642"/></div>
          <div><Lbl>Ciudad</Lbl><input value={f.ciudad||""} onChange={e=>set("ciudad",e.target.value)} style={{...S.input,width:"100%"}} placeholder="ej. San Isidro"/></div>
          <div><Lbl>Partido</Lbl><input value={f.partido} onChange={e=>set("partido",e.target.value)} style={{...S.input,width:"100%",color:f.partido?"#10b981":"#6b7280"}} placeholder="auto desde CP"/></div>
        </div>
        <div style={{marginBottom:"0.7rem"}}>
          <Lbl>Provincia</Lbl>
          <input list="lista-provincias" value={f.provincia||""} onChange={e=>set("provincia",e.target.value)} style={{...S.input,width:"100%",color:f.provincia?"#10b981":"#6b7280"}} placeholder="auto desde CP (o elegí una)"/>
          <datalist id="lista-provincias">{PROVINCIAS_AR.map(p=><option key={p} value={p}/>)}</datalist>
        </div>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"0.7rem",marginBottom:"0.7rem"}}>
          <div><Lbl>Fecha *</Lbl><input type="date" value={f.fecha} onChange={e=>set("fecha",e.target.value)} style={{...S.input,width:"100%"}}/></div>
          <div><Lbl>Turno</Lbl><div style={{display:"flex",gap:"3px",flexWrap:"wrap",paddingTop:"2px"}}>{TURNOS.map(t=><button key={t} onClick={()=>set("turno",f.turno===t?"":t)} style={S.btnSm(f.turno===t,"#8b5cf6")}>{t}</button>)}</div></div>
        </div>
        <div style={{marginBottom:"0.7rem"}}>
          <Lbl>Logística</Lbl>
          <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>{logActivas.map(l=><button key={l} onClick={()=>handleTrans(l)} style={S.btnSm(f.trans===l,lc[l]?.color||"#6366f1")}>{l}</button>)}</div>
        </div>
        <div style={{marginBottom:"0.9rem"}}>
          <Lbl>Tarifa log. ($)</Lbl>
          <input type="number" min="0" value={f.tarifaLog||""} onChange={e=>set("tarifaLog",parseFloat(e.target.value)||0)} placeholder="0" style={{...S.input,width:"160px"}}/>
        </div>

        <div style={{display:"flex",justifyContent:"flex-end",gap:"0.5rem"}}>
          <button onClick={()=>{setF(vacio);setErr("");setDirsCliente([]);resetTransporte();}} style={S.btn(false)}>Limpiar</button>
          <button onClick={guardar} disabled={saving} style={{...S.btn(true),background:"linear-gradient(135deg,#6366f1,#8b5cf6)",padding:"0.5rem 1.2rem",opacity:saving?0.6:1}}>
            {saving?"Guardando...":"Guardar envio"}
          </button>
        </div>
      </div>
    </div>
  );
}

// Pantalla para mover partidos entre zonas (la ZONA única de la app). Se guarda en config/zonasApp.
function ZonasAppEditor({zc={},sesion=null}){
  const partidosConocidos=useMemo(()=>{
    const set=new Set(Object.keys(ZONA_ML));
    Object.values(CP_P_INIT).forEach(p=>p&&set.add(p));
    Object.keys(ML_FINAL).forEach(p=>set.add(p));
    Object.values(zc||{}).forEach(c=>(c?.zonas||[]).forEach(z=>(z.partidos||[]).forEach(p=>set.add(p))));
    Object.values(ZONAS_APP_INIT).forEach(ps=>ps.forEach(p=>set.add(p)));
    return [...set].filter(Boolean).sort((a,b)=>a.localeCompare(b));
  },[zc]);
  const [draft,setDraft]=useState(()=>Object.fromEntries(partidosConocidos.map(p=>[p,getZonaML(p)||"GBA2"])));
  const [nuevo,setNuevo]=useState("");
  const [msg,setMsg]=useState("");
  const [filtro,setFiltro]=useState("");
  const lista=[...new Set([...partidosConocidos,...Object.keys(draft)])].sort((a,b)=>a.localeCompare(b));
  const porZona=z=>lista.filter(p=>(draft[p]||"GBA2")===z).length;
  const guardar=async()=>{
    const zonas={};ZONAS_ML_LIST.forEach(z=>{zonas[z]=[];});
    lista.forEach(p=>{zonas[draft[p]||"GBA2"].push(p);});
    try{
      await setDoc(doc(db,"config","zonasApp"),{zonas,actualizado:new Date().toISOString(),actualizadoPor:sesion?.usuario||sesion?.nombre||""});
      setMsg("✓ Guardado: las zonas ya se ven actualizadas en toda la app");
    }catch(e){setMsg("⚠ No se pudo guardar: "+e.message);}
    setTimeout(()=>setMsg(""),5000);
  };
  const restablecer=()=>{
    if(!window.confirm("¿Volver a la tabla original de zonas? Se descartan los cambios hechos (se aplica al guardar)."))return;
    const base=mapaDeZonas(ZONAS_APP_INIT);
    setDraft(Object.fromEntries(lista.map(p=>[p,base[p]||"GBA2"])));
  };
  const agregar=()=>{const p=nuevo.trim();if(!p)return;setDraft(d=>({...d,[p]:d[p]||"GBA2"}));setNuevo("");};
  const visibles=lista.filter(p=>!filtro||p.toLowerCase().includes(filtro.toLowerCase()));
  return(
    <div>
      <div style={{background:"#0d1119",border:"1px solid #1e2535",borderRadius:"8px",padding:"0.6rem 1rem",marginBottom:"0.75rem",color:"#6b7280",fontSize:"0.75rem"}}>
        La <strong style={{color:"#9ca3af"}}>zona</strong> es única para toda la app (igual a Tienda Nube): se usa en filtros, agrupados, lotes y Excel. <strong style={{color:"#9ca3af"}}>No define costos</strong>: el costo lo calculan los grupos de tarifa de cada logística. Los partidos que no figuran acá van a GBA2.
      </div>
      <div style={{display:"flex",gap:"6px",flexWrap:"wrap",marginBottom:"0.75rem"}}>
        {ZONAS_ML_LIST.map(z=><span key={z} style={{background:ZONA_ML_BG[z],color:ZONA_ML_COLOR[z],border:"1px solid "+ZONA_ML_COLOR[z]+"55",borderRadius:"6px",padding:"3px 10px",fontSize:"0.75rem",fontWeight:700}}>{z} · {porZona(z)}</span>)}
      </div>
      <div style={{display:"flex",gap:"8px",flexWrap:"wrap",alignItems:"center",marginBottom:"0.75rem"}}>
        <input value={filtro} onChange={e=>setFiltro(e.target.value)} placeholder="Buscar partido..." style={{...S.input,width:"200px",padding:"4px 10px",fontSize:"0.8rem"}}/>
        <input value={nuevo} onChange={e=>setNuevo(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")agregar();}} placeholder="Agregar partido nuevo" style={{...S.input,width:"200px",padding:"4px 10px",fontSize:"0.8rem"}}/>
        <button onClick={agregar} style={S.btnSm(false)}>+ Agregar</button>
        <button onClick={restablecer} style={{...S.btnSm(false),color:"#f59e0b",border:"1px solid #78350f"}}>Restablecer tabla original</button>
        <button onClick={guardar} style={{...S.btnSm(true,"#10b981")}}>Guardar zonas</button>
        {msg&&<span style={{fontSize:"0.75rem",color:msg.startsWith("✓")?"#10b981":"#f87171"}}>{msg}</span>}
      </div>
      <div style={{...S.card,padding:0,overflow:"hidden"}}>
        {visibles.map((p,i)=>{const z=draft[p]||"GBA2";return(
          <div key={p} style={{display:"flex",alignItems:"center",gap:"10px",padding:"0.4rem 1rem",borderBottom:i<visibles.length-1?"1px solid #1a1f2e":"none"}}>
            <span style={{flex:1,color:"#e5e7eb",fontSize:"0.82rem"}}>{p}</span>
            <select value={z} onChange={e=>setDraft(d=>({...d,[p]:e.target.value}))} style={{...S.input,width:"160px",padding:"3px 8px",fontSize:"0.78rem",color:ZONA_ML_COLOR[z],fontWeight:700}}>
              {ZONAS_ML_LIST.map(x=><option key={x} value={x}>{x}</option>)}
            </select>
          </div>);})}
      </div>
    </div>
  );
}

function TabTarifas({zc,setZc,lc,setLc,mlTarifas=ML_TARIFAS_INIT,setMlTarifas,sesion=null}){
  const [subTab,setSubTab]=useState("zonas");
  const [logSel,setLogSel]=useState("");
  const [tipoMx,setTipoMx]=useState("noflex");
  const [guardado,setGuardado]=useState(false);
  const [editando,setEditando]=useState(null);
  const [moverModal,setMoverModal]=useState(null);
  const [addModal,setAddModal]=useState(false);
  const [newZona,setNewZona]=useState({nombre:"",color:"#6366f1",precio:0});
  const [editML,setEditML]=useState(null); // {id, campo:"precio"|"nombre", val}
  const [moverPartidoML,setMoverPartidoML]=useState(null); // {partido, fromId}
  const elimLog=async(k,nombre)=>{
    if(!window.confirm(`¿Eliminar "${nombre}"? Esta acción no se puede deshacer.`))return;
    const newLc={...lc};
    delete newLc[k];
    setLc(newLc);
    await setDoc(doc(db,"config","logisticas"),newLc);
    if(logSel===k)setLogSel(Object.keys(newLc).find(x=>newLc[x].activa)||"");
  };
  const logActivas=Object.keys(lc).filter(k =>lc[k].activa);
  useEffect(()=>{if((!logSel||!lc[logSel]?.activa)&&logActivas.length>0)setLogSel(logActivas[0]);},[lc]);
  const cfg=zc[logSel]||{zonas:[]};
  const asig=new Set(cfg.zonas.flatMap(z=>z.partidos));
  const sinAsig=ALL_PARTIDOS.filter(p =>!asig.has(p));
  const upd=fn=>setZc(p=>({...p,[logSel]:{...p[logSel],zonas:fn(p[logSel]?.zonas||[])}}));
  const updP=(id,v)=>upd(zs=>zs.map(z=>z.id===id?{...z,precio:parseInt(v)||0}:z));
  const updC=(id,c)=>upd(zs=>zs.map(z=>z.id===id?{...z,color:c}:z));
  const updN=(id,n)=>upd(zs=>zs.map(z=>z.id===id?{...z,nombre:n}:z));
  const elimZ=id=>{if(!window.confirm("Eliminar zona?"))return;upd(zs=>zs.filter(z=>z.id!==id));};
  const moverP=(p,dest)=>upd(zs=>zs.map(z=>({...z,partidos:z.id===dest?[...new Set([...z.partidos,p])]:z.partidos.filter(x=>x!==p)})));
  const quitarP=p=>upd(zs=>zs.map(z=>({...z,partidos:z.partidos.filter(x=>x!==p)})));
  const addZ=()=>{if(!newZona.nombre.trim())return;const id=newZona.nombre.toUpperCase().replace(/\s+/g,"_")+"_"+Date.now();upd(zs=>[...zs,{id,...newZona,partidos:[]}]);setAddModal(false);setNewZona({nombre:"",color:"#6366f1",precio:0});};
  const toggleLog=k=>setLc(p=>({...p,[k]:{...p[k],activa:!p[k].activa}}));
  const updNombreFormal=(k,v)=>setLc(p=>({...p,[k]:{...p[k],nombreFormal:v}}));
  const updBulto=(k,b,p2)=>setLc(p=>({...p,[k]:{...p[k],preciosBultos:p[k].preciosBultos.map(x =>x.b===b?{...x,p:parseInt(p2)||0}:x)}}));
  const addBulto=k=>setLc(p=>{const lk=p[k];const maxB=Math.max(...(lk.preciosBultos||[]).map(x =>x.b),0);return{...p,[k]:{...lk,preciosBultos:[...(lk.preciosBultos||[]),{b:maxB+1,p:0}]}};});
  const delBulto=(k,b)=>setLc(p=>({...p,[k]:{...p[k],preciosBultos:p[k].preciosBultos.filter(x =>x.b!==b)}}));
  return(
    <div>
      <div style={{...S.card,padding:"0.65rem 1rem",marginBottom:"1rem",display:"flex",gap:"4px",flexWrap:"wrap",alignItems:"center"}}>
        <button onClick={()=>setSubTab("zonas")} style={S.btn(subTab==="zonas")}>Grupos de tarifa</button>
        <button onClick={()=>setSubTab("zonasTN")} style={S.btn(subTab==="zonasTN")}>Zonas (TN)</button>
        <button onClick={()=>setSubTab("bultos")} style={S.btn(subTab==="bultos")}>Matriz de precios</button>
        <button onClick={()=>setSubTab("logisticas")} style={S.btn(subTab==="logisticas")}>Logísticas</button>
        <button onClick={()=>setSubTab("mlTarifas")} style={{...S.btn(subTab==="mlTarifas","#f59e0b"),background:subTab==="mlTarifas"?"#1c1500":"transparent",color:subTab==="mlTarifas"?"#fbbf24":"#78350f",border:"1px solid "+(subTab==="mlTarifas"?"#f59e0b":"#1c1500")}}>Tarifas ML</button>
        {subTab!=="logisticas"&&subTab!=="mlTarifas"&&subTab!=="zonasTN"&&<><span style={{color:"#374151",fontSize:"0.65rem",margin:"0 4px"}}>|</span>{Object.entries(lc).filter(([,v])=>v.activa).map(([k,v])=><button key={k} onClick={()=>setLogSel(k)} style={S.btn(logSel===k,v.color)}>{k}</button>)}</>}
        {guardado&&<span style={{color:"#10b981",fontSize:"0.72rem",marginLeft:"8px"}}>✓ Guardado</span>}
        <button onClick={()=>{setZc(p=>{const next={...p};setDoc(doc(db,"config","zonas"),next).catch(console.error);return next;});setLc(p=>{const next={...p};setDoc(doc(db,"config","logisticas"),next).catch(console.error);return next;});setGuardado(true);setTimeout(()=>setGuardado(false),2000);}} style={{...S.btn(true),background:"linear-gradient(135deg,#6366f1,#8b5cf6)",padding:"0.35rem 1rem",marginLeft:"auto",fontSize:"0.78rem"}}>Guardar</button>
      </div>
      {subTab==="zonasTN"&&<ZonasAppEditor zc={zc} sesion={sesion}/>}
      {subTab==="zonas"&&<>
        <div style={{background:"#0d1119",border:"1px solid #1e2535",borderRadius:"8px",padding:"0.6rem 1rem",marginBottom:"0.75rem",color:"#6b7280",fontSize:"0.75rem"}}>
          Organizá los partidos de entrega en grupos de tarifa para cada logística (solo definen el costo; las zonas que se ven en los listados se editan en "Zonas (TN)"). El <strong style={{color:"#9ca3af"}}>precio base</strong> de cada grupo se usa para envíos <strong style={{color:"#9ca3af"}}>NO FLEX de 1 bulto</strong> cuando no hay un precio específico en la Matriz de precios. Para FLEX, la Matriz de precios tiene prioridad.
        </div>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(245px,1fr))",gap:"0.85rem",marginBottom:"0.9rem"}}>
          {cfg.zonas.map(zona=>(
            <div key={zona.id} style={{...S.card,borderTop:"3px solid "+zona.color,overflow:"hidden"}}>
              <div style={{padding:"0.55rem 0.9rem 0.45rem",display:"flex",alignItems:"center",gap:"0.45rem",borderBottom:"1px solid #1e2535"}}>
                <input type="color" value={zona.color} onChange={e=>updC(zona.id,e.target.value)} style={{width:"18px",height:"18px",border:"none",borderRadius:"50%",cursor:"pointer",padding:0,flexShrink:0}}/>
                <input value={zona.nombre} onChange={e=>updN(zona.id,e.target.value)} style={{...S.input,flex:1,padding:"0.2rem 0.4rem",background:"transparent",border:"none",color:zona.color,fontWeight:700,fontSize:"0.85rem"}}/>
                <button onClick={()=>elimZ(zona.id)} style={{background:"none",border:"none",color:"#374151",cursor:"pointer",fontSize:"0.85rem"}}>x</button>
              </div>
              <div style={{padding:"0.45rem 0.9rem",borderBottom:"1px solid #1e2535",display:"flex",alignItems:"center",gap:"0.6rem"}}>
                <span style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase"}}>Precio 1 bulto</span>
                {editando&&editando.id===zona.id?<input autoFocus value={editando.val} onChange={e=>setEditando({...editando,val:e.target.value})} onBlur={()=>{updP(zona.id,editando.val);setEditando(null);}} onKeyDown={e=>{if(e.key==="Enter"){updP(zona.id,editando.val);setEditando(null);}if(e.key==="Escape")setEditando(null);}} style={{...S.input,width:"100px",textAlign:"right",border:"1px solid "+zona.color,fontWeight:700}}/>:<span onDoubleClick={()=>setEditando({id:zona.id,val:String(zona.precio)})} style={{color:zona.precio>0?"#10b981":"#374151",fontWeight:800,fontSize:"1.1rem",cursor:"pointer",padding:"2px 8px",borderRadius:"5px"}}>{fmt(zona.precio)}</span>}
                <span style={{color:"#374151",fontSize:"0.65rem",marginLeft:"auto"}}>{zona.partidos.length}</span>
              </div>
              <div style={{padding:"0.45rem 0.65rem",minHeight:"50px",display:"flex",flexWrap:"wrap",gap:"0.25rem",alignContent:"flex-start"}}>
                {zona.partidos.length===0&&<div style={{color:"#374151",fontSize:"0.7rem",width:"100%",textAlign:"center"}}>Sin partidos</div>}
                {zona.partidos.map(p =><div key={p} style={{display:"flex",alignItems:"center",gap:"0.2rem",padding:"2px 6px",background:"#0f1420",border:"1px solid "+zona.color+"44",borderRadius:"5px"}}><button onClick={()=>setMoverModal({p,from:zona.id})} style={{background:"none",border:"none",color:"#d1d5db",cursor:"pointer",fontSize:"0.68rem",padding:0}}>{p}</button><button onClick={()=>quitarP(p)} style={{background:"none",border:"none",color:"#374151",cursor:"pointer",fontSize:"0.6rem",padding:0}}>x</button></div>)}
              </div>
            </div>
          ))}
          <div onClick={()=>setAddModal(true)} style={{...S.card,display:"flex",alignItems:"center",justifyContent:"center",flexDirection:"column",gap:"0.4rem",minHeight:"130px",cursor:"pointer",border:"1px dashed #252d40",background:"transparent"}}><span style={{color:"#374151",fontSize:"1.6rem"}}>+</span><span style={{color:"#4b5563",fontSize:"0.78rem"}}>Nueva zona</span></div>
        </div>
        {sinAsig.length>0&&<div style={{...S.card,padding:"0.65rem 1rem"}}><div style={{color:"#f59e0b",fontWeight:700,fontSize:"0.68rem",marginBottom:"0.4rem"}}>Sin asignar ({sinAsig.length})</div><div style={{display:"flex",flexWrap:"wrap",gap:"0.3rem"}}>{sinAsig.map(p =><button key={p} onClick={()=>setMoverModal({p,from:null})} style={{padding:"2px 8px",background:"#1c1500",border:"1px solid #78350f",borderRadius:"5px",color:"#fbbf24",fontSize:"0.7rem",cursor:"pointer"}}>{p}</button>)}</div></div>}
      </>}
      {subTab==="bultos"&&(()=>{
        const BULTOS_FIJOS=[1,2,3,10,11];
        const zonas=cfg.zonas||[];
        const mxKey=tipoMx==="flex"?"tarifaMatrixFlex":"tarifaMatrix";
        const matrix=lc[logSel]?.[mxKey]||{};
        const getM=(zid,b)=>(matrix[zid]?.[String(b)])||"";
        const setM=(zid,b,val)=>setLc(p=>({...p,[logSel]:{...p[logSel],[mxKey]:{...(p[logSel]?.[mxKey]||{}),[zid]:{...(p[logSel]?.[mxKey]?.[zid]||{}),[String(b)]:parseInt(val)||0}}}}));
        const vigDesde=lc[logSel]?.tarifaVigenciaDesde||"";
        const historial=lc[logSel]?.tarifaHistorial||[];
        const vigDesdeFlex=lc[logSel]?.tarifaMatrixFlexVigenciaDesde||"";
        const historialFlex=lc[logSel]?.tarifaHistorialFlex||[];
        const crearNuevaVigencia=()=>{
          const nuevaFecha=window.prompt("Vigencia desde (YYYY-MM-DD):",fechaHoy());
          if(!nuevaFecha)return;
          const matrizActual=lc[logSel]?.tarifaMatrix||{};
          const vigActual=lc[logSel]?.tarifaVigenciaDesde||"2000-01-01";
          const histActual=lc[logSel]?.tarifaHistorial||[];
          if(Object.keys(matrizActual).length>0){
            setLc(p=>({...p,[logSel]:{...p[logSel],
              tarifaMatrix:{},
              tarifaVigenciaDesde:nuevaFecha,
              tarifaHistorial:[...histActual,{vigenciaDesde:vigActual,tarifaMatrix:matrizActual}]
            }}));
          } else {
            setLc(p=>({...p,[logSel]:{...p[logSel],tarifaVigenciaDesde:nuevaFecha}}));
          }
        };
        const crearNuevaVigenciaFlex=()=>{
          const nuevaFecha=window.prompt("Vigencia desde (YYYY-MM-DD):",fechaHoy());
          if(!nuevaFecha)return;
          const matrizActual=lc[logSel]?.tarifaMatrixFlex||{};
          const vigActual=lc[logSel]?.tarifaMatrixFlexVigenciaDesde||"2000-01-01";
          const histActual=lc[logSel]?.tarifaHistorialFlex||[];
          if(Object.keys(matrizActual).length>0){
            setLc(p=>({...p,[logSel]:{...p[logSel],
              tarifaMatrixFlex:{},
              tarifaMatrixFlexVigenciaDesde:nuevaFecha,
              tarifaHistorialFlex:[...histActual,{vigenciaDesde:vigActual,tarifaMatrix:matrizActual}]
            }}));
          } else {
            setLc(p=>({...p,[logSel]:{...p[logSel],tarifaMatrixFlexVigenciaDesde:nuevaFecha}}));
          }
        };
        if(!zonas.length)return<div style={{...S.card,padding:"1.5rem",textAlign:"center",color:"#4b5563"}}>Primero creá grupos de tarifa en el tab "Grupos de tarifa"</div>;
        return(
          <div>
            <div style={{...S.card,padding:"0.65rem 1rem",marginBottom:"0.75rem",display:"flex",gap:"0.75rem",alignItems:"flex-start",flexWrap:"wrap"}}>
              <div style={{flex:1}}>
                <div style={{display:"flex",gap:"4px",marginBottom:"8px"}}>
                  <button onClick={()=>setTipoMx("noflex")} style={{...S.btn(tipoMx==="noflex"),padding:"3px 14px",fontSize:"0.75rem"}}>NO FLEX</button>
                  <button onClick={()=>setTipoMx("flex")} style={tipoMx==="flex"?{...S.btn(true,"#84cc16"),background:"#0d1c04",color:"#84cc16",border:"1px solid #84cc16",padding:"3px 14px",fontSize:"0.75rem"}:{...S.btn(false),color:"#4b7a10",border:"1px solid #1a3008",padding:"3px 14px",fontSize:"0.75rem"}}>FLEX</button>
                  {tipoMx==="flex"&&<span style={{color:"#6b7280",fontSize:"0.7rem",alignSelf:"center"}}>Si una celda está en 0, usa el precio de la matriz NO FLEX</span>}
                </div>
                <div style={{color:"#6b7280",fontSize:"0.75rem",marginBottom:"4px"}}>
                  Precio exacto por zona × bultos. <strong style={{color:"#9ca3af"}}>Prioridad:</strong> FLEX matrix → NO FLEX matrix → precio base de zona. Si un valor está en 0, usa el siguiente nivel.
                </div>
                <div style={{display:"flex",gap:"8px",alignItems:"center",flexWrap:"wrap"}}>
                  <span style={{color:"#4b5563",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase"}}>Vigente desde:</span>
                  {tipoMx==="noflex"&&<>
                    <span style={{color:vigDesde?"#10b981":"#f59e0b",fontWeight:700,fontSize:"0.82rem"}}>{vigDesde||"Sin fecha definida"}</span>
                    <button onClick={crearNuevaVigencia} style={{...S.btnSm(false),color:"#6366f1",border:"1px solid #6366f1",padding:"2px 10px",fontSize:"0.7rem"}}>+ Nueva vigencia</button>
                  </>}
                  {tipoMx==="flex"&&<>
                    <span style={{color:vigDesdeFlex?"#84cc16":"#f59e0b",fontWeight:700,fontSize:"0.82rem"}}>{vigDesdeFlex||"Sin fecha definida"}</span>
                    <button onClick={crearNuevaVigenciaFlex} style={{...S.btnSm(false),color:"#84cc16",border:"1px solid #84cc16",padding:"2px 10px",fontSize:"0.7rem"}}>+ Nueva vigencia</button>
                  </>}
                </div>
                <div style={{color:"#f59e0b",fontSize:"0.7rem",marginTop:"4px"}}>⚠ 4-10 bultos usa precio de "10 bultos" · 11+ usa "11 bultos"</div>
              </div>
              {tipoMx==="noflex"&&historial.length>0&&<div style={{minWidth:"220px"}}>
                <div style={{color:"#4b5563",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>Historial NO FLEX</div>
                {[...historial].sort((a,b)=>b.vigenciaDesde.localeCompare(a.vigenciaDesde)).map((h,i)=>(
                  <div key={i} style={{fontSize:"0.72rem",color:"#6b7280",padding:"4px 0",borderBottom:"1px solid #1a1f2e",display:"flex",alignItems:"center",gap:"6px"}}>
                    <span style={{flex:1}}>Desde {h.vigenciaDesde} · {Object.keys(h.tarifaMatrix||{}).length} zonas</span>
                    <button onClick={()=>{
                      if(!window.confirm(`¿Restaurar los valores de NO FLEX del ${h.vigenciaDesde} como activos?`))return;
                      const newHist=(lc[logSel]?.tarifaHistorial||[]).filter(x=>x.vigenciaDesde!==h.vigenciaDesde);
                      setLc(p=>({...p,[logSel]:{...p[logSel],tarifaMatrix:{...h.tarifaMatrix},tarifaVigenciaDesde:h.vigenciaDesde,tarifaHistorial:newHist}}));
                    }}
                      style={{...S.btnSm(false),color:"#f59e0b",borderColor:"#78350f",fontSize:"0.65rem",padding:"1px 6px",flexShrink:0}}>↩ Restaurar</button>
                  </div>
                ))}
              </div>}
              {tipoMx==="flex"&&historialFlex.length>0&&<div style={{minWidth:"220px"}}>
                <div style={{fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px",color:"#84cc16"}}>Historial FLEX</div>
                {[...historialFlex].sort((a,b)=>b.vigenciaDesde.localeCompare(a.vigenciaDesde)).map((h,i)=>(
                  <div key={i} style={{fontSize:"0.72rem",color:"#6b7280",padding:"4px 0",borderBottom:"1px solid #1a1f2e",display:"flex",alignItems:"center",gap:"6px"}}>
                    <span style={{flex:1}}>Desde {h.vigenciaDesde} · {Object.keys(h.tarifaMatrix||{}).length} zonas</span>
                    <button onClick={()=>{
                      if(!window.confirm(`¿Restaurar los valores de FLEX del ${h.vigenciaDesde} como activos?`))return;
                      const newHist=(lc[logSel]?.tarifaHistorialFlex||[]).filter(x=>x.vigenciaDesde!==h.vigenciaDesde);
                      setLc(p=>({...p,[logSel]:{...p[logSel],tarifaMatrixFlex:{...h.tarifaMatrix},tarifaMatrixFlexVigenciaDesde:h.vigenciaDesde,tarifaHistorialFlex:newHist}}));
                    }}
                      style={{...S.btnSm(false),color:"#f59e0b",borderColor:"#78350f",fontSize:"0.65rem",padding:"1px 6px",flexShrink:0}}>↩ Restaurar</button>
                  </div>
                ))}
              </div>}
            </div>
            <div style={{...S.card,overflow:"auto"}}>
              <table style={{width:"100%",borderCollapse:"collapse",fontSize:"0.82rem",minWidth:"500px"}}>
                <thead>
                  <tr style={{background:"#12172a",borderBottom:"1px solid #252d40"}}>
                    <th style={{...thSt,width:"80px"}}>Bultos</th>
                    {zonas.map(z=><th key={z.id} style={{...thSt,textAlign:"center"}}>
                      <span style={{color:z.color,fontWeight:700}}>{z.nombre}</span>
                    </th>)}
                  </tr>
                </thead>
                <tbody>
                  {BULTOS_FIJOS.map((b,i)=>(
                    <tr key={b} style={{borderBottom:"1px solid #1a1f2e",background:i%2===0?"transparent":"#0d1119"}}>
                      <td style={{...tdSt,fontWeight:700,color:"#e5e7eb",whiteSpace:"nowrap"}}>
                        {b===10?"4-10 bultos":b===11?"11+ bultos":b===1?"1 bulto":b+" bultos"}
                      </td>
                      {zonas.map(z=>{
                        const val=getM(z.id,b);
                        return(
                          <td key={z.id} style={{...tdSt,textAlign:"center",padding:"4px 8px"}}>
                            <input
                              type="number"
                              value={val||""}
                              onChange={ev=>setM(z.id,b,ev.target.value)}
                              placeholder="0"
                              style={{...S.input,width:"100px",padding:"4px 8px",textAlign:"right",fontSize:"0.8rem",border:val>0?"1px solid "+z.color+"66":"1px solid #252d40"}}
                            />
                            {val>0&&<div style={{color:"#10b981",fontSize:"0.68rem",marginTop:"1px"}}>{fmt(val)}</div>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}
      {subTab==="mlTarifas"&&(()=>{
        const grupos=mlTarifas?.grupos||[];
        const vigDesde=mlTarifas?.vigenciaDesde||"";
        const historial=mlTarifas?.historial||[];
        const asignadosML=new Set(grupos.flatMap(g=>g.partidos||[]));
        const sinAsignarML=ALL_PARTIDOS.filter(p=>!asignadosML.has(p));
        const updGruposML=fn=>{if(setMlTarifas)setMlTarifas(p=>({...p,grupos:fn(p.grupos||[])}));};
        const COLORES_ML=["#10b981","#6366f1","#f59e0b","#ef4444","#8b5cf6","#06b6d4","#f97316","#ec4899"];
        const crearNuevaVigenciaML=()=>{
          const nuevaFecha=window.prompt("Vigencia desde (YYYY-MM-DD):",fechaHoy());
          if(!nuevaFecha||!setMlTarifas)return;
          const snap=grupos.map(g=>({...g,partidos:[...(g.partidos||[])]}));
          const hist=[...(mlTarifas?.historial||[]),{vigenciaDesde:vigDesde,grupos:snap}];
          setMlTarifas(p=>({...p,vigenciaDesde:nuevaFecha,historial:hist}));
        };
        const guardarPrecioGrupo=(id,val)=>updGruposML(gs=>gs.map(g=>g.id===id?{...g,precio:parseInt(val)||0}:g));
        return(<div>
          {/* Descripción */}
          <div style={{background:"#0d1119",border:"1px solid #1e2535",borderRadius:"8px",padding:"0.6rem 1rem",marginBottom:"0.75rem",fontSize:"0.75rem",color:"#6b7280"}}>
            Lo que <strong style={{color:"#fbbf24"}}>Mercado Libre te acredita</strong> por cada envío FLEX según el partido de entrega. Editá el precio de cada grupo y asigná los partidos que correspondan. Se muestra en cada envío (ML $X) y en el Informe para calcular el margen.
          </div>
          {/* Cabecera vigencia */}
          <div style={{...S.card,padding:"0.65rem 1rem",marginBottom:"0.75rem",display:"flex",gap:"0.75rem",alignItems:"center",flexWrap:"wrap"}}>
            <div>
              <span style={{color:"#4b5563",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase"}}>Vigente desde: </span>
              <span style={{color:vigDesde?"#10b981":"#f59e0b",fontWeight:700,fontSize:"0.88rem"}}>{vigDesde||"Sin fecha definida"}</span>
            </div>
            <button onClick={crearNuevaVigenciaML} style={{...S.btnSm(false),color:"#f59e0b",border:"1px solid #f59e0b",padding:"2px 10px",fontSize:"0.7rem"}}>+ Nueva vigencia</button>
            {historial.length>0&&<span style={{marginLeft:"auto",fontSize:"0.7rem",color:"#4b5563"}}>{historial.length} vigencia{historial.length!==1?"s":""} anteriores</span>}
          </div>
          {/* Modal mover partido */}
          {moverPartidoML&&(
            <div style={{...S.card,border:"1px solid #f59e0b",marginBottom:"0.75rem",padding:"0.7rem 1rem"}}>
              <div style={{color:"#fbbf24",fontWeight:700,fontSize:"0.78rem",marginBottom:"6px"}}>Mover <strong>{moverPartidoML.partido}</strong> a:</div>
              <div style={{display:"flex",gap:"6px",flexWrap:"wrap",alignItems:"center"}}>
                {grupos.filter(g=>g.id!==moverPartidoML.fromId).map(g=>(
                  <button key={g.id} onClick={()=>{
                    updGruposML(gs=>gs.map(gg=>{
                      if(gg.id===g.id)return{...gg,partidos:[...new Set([...(gg.partidos||[]),moverPartidoML.partido])]};
                      if(gg.id===moverPartidoML.fromId)return{...gg,partidos:(gg.partidos||[]).filter(x=>x!==moverPartidoML.partido)};
                      return gg;
                    }));
                    setMoverPartidoML(null);
                  }} style={{...S.btnSm(false),color:g.color||"#f59e0b",borderColor:g.color||"#f59e0b",fontSize:"0.75rem"}}>{g.nombre}</button>
                ))}
                {moverPartidoML.fromId&&<button onClick={()=>{
                  updGruposML(gs=>gs.map(g=>g.id===moverPartidoML.fromId?{...g,partidos:(g.partidos||[]).filter(x=>x!==moverPartidoML.partido)}:g));
                  setMoverPartidoML(null);
                }} style={{...S.btnSm(false),color:"#6b7280",fontSize:"0.75rem"}}>Sin asignar</button>}
                <button onClick={()=>setMoverPartidoML(null)} style={{...S.btnSm(false),marginLeft:"auto",fontSize:"0.75rem"}}>Cancelar</button>
              </div>
            </div>
          )}
          {/* Cards de grupos */}
          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(245px,1fr))",gap:"0.85rem",marginBottom:"0.9rem"}}>
            {grupos.map(g=>(
              <div key={g.id} style={{...S.card,borderTop:"3px solid "+(g.color||"#f59e0b"),overflow:"hidden"}}>
                {/* Header nombre */}
                <div style={{padding:"0.55rem 0.9rem 0.45rem",display:"flex",alignItems:"center",gap:"0.45rem",borderBottom:"1px solid #1e2535"}}>
                  <input type="color" value={g.color||"#f59e0b"}
                    onChange={ev=>updGruposML(gs=>gs.map(x=>x.id===g.id?{...x,color:ev.target.value}:x))}
                    style={{width:"18px",height:"18px",border:"none",borderRadius:"50%",cursor:"pointer",padding:0,flexShrink:0}}/>
                  <input value={g.nombre||""} onChange={ev=>updGruposML(gs=>gs.map(x=>x.id===g.id?{...x,nombre:ev.target.value}:x))}
                    style={{...S.input,flex:1,padding:"0.2rem 0.4rem",background:"transparent",border:"none",color:g.color||"#f59e0b",fontWeight:700,fontSize:"0.85rem"}}/>
                  <button onClick={()=>{if(window.confirm("¿Eliminar grupo? Los partidos quedarán sin asignar."))updGruposML(gs=>gs.filter(x=>x.id!==g.id));}}
                    style={{background:"none",border:"none",color:"#374151",cursor:"pointer",fontSize:"0.85rem"}}>x</button>
                </div>
                {/* Precio */}
                <div style={{padding:"0.45rem 0.9rem",borderBottom:"1px solid #1e2535",display:"flex",alignItems:"center",gap:"0.6rem"}}>
                  <span style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase"}}>ML paga</span>
                  {editML?.id===g.id
                    ?<input autoFocus type="number" value={editML.val}
                        onChange={ev=>setEditML({...editML,val:ev.target.value})}
                        onBlur={()=>{guardarPrecioGrupo(g.id,editML.val);setEditML(null);}}
                        onKeyDown={ev=>{if(ev.key==="Enter"){guardarPrecioGrupo(g.id,editML.val);setEditML(null);}if(ev.key==="Escape")setEditML(null);}}
                        style={{...S.input,width:"100px",textAlign:"right",border:"1px solid "+(g.color||"#f59e0b"),fontWeight:700}}/>
                    :<span onClick={()=>setEditML({id:g.id,val:String(g.precio||0)})}
                        style={{color:g.precio>0?"#fbbf24":"#374151",fontWeight:800,fontSize:"1.1rem",cursor:"pointer",padding:"2px 8px",borderRadius:"5px"}}>{fmt(g.precio)}</span>
                  }
                  <span style={{color:"#374151",fontSize:"0.65rem",marginLeft:"auto"}}>{(g.partidos||[]).length}</span>
                </div>
                {/* Partidos */}
                <div style={{padding:"0.45rem 0.65rem",minHeight:"50px",display:"flex",flexWrap:"wrap",gap:"0.25rem",alignContent:"flex-start"}}>
                  {!(g.partidos||[]).length&&<div style={{color:"#374151",fontSize:"0.7rem",width:"100%",textAlign:"center"}}>Sin partidos</div>}
                  {(g.partidos||[]).sort().map(p=>(
                    <div key={p} style={{display:"flex",alignItems:"center",gap:"0.2rem",padding:"2px 6px",background:"#0f1420",border:"1px solid "+(g.color||"#f59e0b")+"44",borderRadius:"5px"}}>
                      <button onClick={()=>setMoverPartidoML({partido:p,fromId:g.id})}
                        style={{background:"none",border:"none",color:"#d1d5db",cursor:"pointer",fontSize:"0.68rem",padding:0}}>{p}</button>
                      <button onClick={()=>updGruposML(gs=>gs.map(x=>x.id===g.id?{...x,partidos:(x.partidos||[]).filter(q=>q!==p)}:x))}
                        style={{background:"none",border:"none",color:"#374151",cursor:"pointer",fontSize:"0.6rem",padding:0}}>x</button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {/* Nuevo grupo */}
            <div onClick={()=>{const n=window.prompt("Nombre del grupo:","Nuevo grupo");if(!n)return;updGruposML(gs=>[...gs,{id:"ml_"+Date.now(),nombre:n,precio:0,color:COLORES_ML[gs.length%COLORES_ML.length],partidos:[]}]);}}
              style={{...S.card,display:"flex",alignItems:"center",justifyContent:"center",flexDirection:"column",gap:"0.4rem",minHeight:"130px",cursor:"pointer",border:"1px dashed #252d40",background:"transparent"}}>
              <span style={{color:"#374151",fontSize:"1.6rem"}}>+</span>
              <span style={{color:"#4b5563",fontSize:"0.78rem"}}>Nuevo grupo</span>
            </div>
          </div>
          {/* Sin asignar */}
          {sinAsignarML.length>0&&(
            <div style={{...S.card,padding:"0.65rem 1rem",marginBottom:"0.75rem"}}>
              <div style={{color:"#f59e0b",fontWeight:700,fontSize:"0.68rem",marginBottom:"0.4rem"}}>Sin asignar ({sinAsignarML.length})</div>
              <div style={{display:"flex",flexWrap:"wrap",gap:"0.3rem"}}>
                {sinAsignarML.map(p=>(
                  <button key={p} onClick={()=>setMoverPartidoML({partido:p,fromId:null})}
                    style={{padding:"2px 8px",background:"#1c1500",border:"1px solid #78350f",borderRadius:"5px",color:"#fbbf24",fontSize:"0.7rem",cursor:"pointer"}}>{p}</button>
                ))}
              </div>
            </div>
          )}
          {/* Historial */}
          {historial.length>0&&(
            <div style={{...S.card,padding:"0.75rem 1rem"}}>
              <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"8px",borderBottom:"1px solid #1e2535",paddingBottom:"4px"}}>Historial de vigencias</div>
              {[...historial].sort((a,b)=>b.vigenciaDesde.localeCompare(a.vigenciaDesde)).map((h,i)=>(
                <div key={i} style={{borderBottom:"1px solid #1e2535",paddingBottom:"8px",marginBottom:"8px"}}>
                  <div style={{color:"#9ca3af",fontSize:"0.72rem",fontWeight:700,marginBottom:"5px"}}>Desde {h.vigenciaDesde}</div>
                  <div style={{display:"flex",flexWrap:"wrap",gap:"4px 1rem"}}>
                    {(h.grupos||[]).map(g=>(
                      <span key={g.id} style={{fontSize:"0.68rem",color:"#6b7280"}}>
                        <span style={{color:g.color||"#f59e0b",fontWeight:700}}>{g.nombre}</span>: {fmt(g.precio)} · {(g.partidos||[]).length} partidos
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>);
      })()}
      {subTab==="logisticas"&&<div>
        <div style={{background:"#0d1119",border:"1px solid #1e2535",borderRadius:"8px",padding:"0.6rem 1rem",marginBottom:"0.75rem",color:"#6b7280",fontSize:"0.75rem"}}>
          Alta, baja y configuración general de logísticas. Las logísticas <strong style={{color:"#9ca3af"}}>activas</strong> aparecen como opción al asignar envíos. El <strong style={{color:"#9ca3af"}}>nombre formal</strong> se usa en reportes y facturas.
        </div>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(200px,1fr))",gap:"0.85rem",marginBottom:"1rem"}}>
          {Object.entries(lc).map(([k,v])=>(
            <div key={k} style={{...S.card,borderTop:"3px solid "+(v.activa?v.color:"#374151"),overflow:"hidden",opacity:v.activa?1:0.6}}>
              <div style={{padding:"0.75rem 1rem",display:"flex",alignItems:"center",justifyContent:"space-between",gap:"6px"}}>
                <span style={{color:v.activa?v.color:"#6b7280",fontWeight:800,fontSize:"1rem",flex:1}}>{v.nombre}</span>
                <button onClick={()=>elimLog(k,v.nombre||k)} title="Eliminar" style={{background:"none",border:"none",color:"#4b5563",cursor:"pointer",fontSize:"0.78rem",padding:"2px 4px"}}>🗑️</button>
                <button onClick={()=>toggleLog(k)} style={{...S.btnSm(v.activa,v.color),padding:"4px 12px"}}>{v.activa?"Activa":"Desactivar"}</button>
              </div>
              <div style={{padding:"0 1rem 0.75rem",display:"flex",flexDirection:"column",gap:"6px"}}>
                <div style={{color:"#4b5563",fontSize:"0.75rem"}}>{v.activa?"Visible en la app":"No aparece en asignacion ni filtros"}</div>
                {v.activa&&<div style={{display:"flex",flexDirection:"column",gap:"4px"}}>
                  <span style={{color:"#4b5563",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase"}}>Nombre formal (reportes)</span>
                  <input value={v.nombreFormal||""} onChange={e=>updNombreFormal(k,e.target.value)} placeholder={k} style={{...S.input,fontSize:"0.78rem",padding:"4px 8px"}}/>
                </div>}
                {v.activa&&<div style={{display:"flex",alignItems:"center",gap:"8px"}}>
                  <div onClick={()=>setLc(p=>({...p,[k]:{...p[k],mostrarImporteLg:!p[k].mostrarImporteLg}}))} style={{width:"32px",height:"18px",borderRadius:"9px",background:v.mostrarImporteLg?"#6366f1":"#252d40",cursor:"pointer",position:"relative",transition:"background 0.2s"}}>
                    <div style={{position:"absolute",top:"2px",left:v.mostrarImporteLg?"14px":"2px",width:"14px",height:"14px",borderRadius:"50%",background:"white",transition:"left 0.2s"}}/>
                  </div>
                  <span style={{color:"#6b7280",fontSize:"0.7rem"}}>Mostrar importe a logistica</span>
                </div>}
              </div>
            </div>
          ))}
        </div>
        {/* Agregar nueva logistica */}
        <div style={{...S.card,padding:"1rem"}}>
          <div style={{fontWeight:700,fontSize:"0.85rem",marginBottom:"0.75rem",color:"#e5e7eb"}}>+ Nueva logistica</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 100px 80px auto",gap:"0.5rem",alignItems:"center"}}>
            <input id="nl-nombre" placeholder="Nombre (ej. NUEVO)" style={{...S.input,textTransform:"uppercase"}}/>
            <input id="nl-color" type="color" defaultValue="#6366f1" style={{height:"36px",width:"100%",border:"1px solid #252d40",borderRadius:"7px",background:"#0f1420",cursor:"pointer"}}/>
            <span style={{color:"#6b7280",fontSize:"0.72rem",textAlign:"center"}}>Color</span>
            <button onClick={()=>{
              const nombre=document.getElementById("nl-nombre")?.value?.trim().toUpperCase();
              const color=document.getElementById("nl-color")?.value||"#6366f1";
              if(!nombre)return;
              const key=nombre.replace(/\s+/g,"_");
              if(lc[key])return;
              const r=parseInt(color.slice(1,3),16),g=parseInt(color.slice(3,5),16),b=parseInt(color.slice(5,7),16);
              const bg="rgba("+r+","+g+","+b+",0.15)";
              setLc(p=>({...p,[key]:{nombre,color,bg,activa:true,preciosBultos:[{b:1,p:0},{b:2,p:0},{b:3,p:0}]}}));
              document.getElementById("nl-nombre").value="";
            }} style={{...S.btn(true),whiteSpace:"nowrap"}}>Agregar</button>
          </div>
        </div>
      </div>}
      {moverModal&&<div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.8)",zIndex:100,display:"flex",alignItems:"center",justifyContent:"center",padding:"1rem"}}><div style={{...S.card,padding:"1.1rem",width:"100%",maxWidth:"320px"}}><h3 style={{margin:"0 0 0.2rem",fontWeight:800,fontSize:"0.95rem"}}>Mover: {moverModal.p}</h3><p style={{margin:"0 0 0.9rem",color:"#9ca3af",fontSize:"0.82rem"}}>A que zona?</p><div style={{display:"grid",gap:"0.35rem"}}>{cfg.zonas.filter(z=>z.id!==moverModal.from).map(z=><button key={z.id} onClick={()=>{moverP(moverModal.p,z.id);setMoverModal(null);}} style={{padding:"0.5rem 0.9rem",background:"#0f1420",border:"1px solid "+z.color,borderRadius:"8px",color:z.color,fontWeight:700,cursor:"pointer",textAlign:"left",fontSize:"0.82rem",display:"flex",justifyContent:"space-between"}}><span>{z.nombre}</span><span style={{color:"#6b7280",fontWeight:400}}>{fmt(z.precio)}</span></button>)}</div><button onClick={()=>setMoverModal(null)} style={{...S.btn(false),marginTop:"0.65rem",width:"100%"}}>Cancelar</button></div></div>}
      {addModal&&<div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.8)",zIndex:100,display:"flex",alignItems:"center",justifyContent:"center",padding:"1rem"}}><div style={{...S.card,padding:"1.25rem",width:"100%",maxWidth:"320px"}}><h3 style={{margin:"0 0 0.9rem",fontWeight:800}}>Nueva zona - {logSel}</h3><div style={{display:"grid",gap:"0.65rem"}}><div><label style={{display:"block",color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Nombre</label><input value={newZona.nombre} onChange={e=>setNewZona(p=>({...p,nombre:e.target.value}))} style={{...S.input,width:"100%"}} placeholder="ej. ZONA 4"/></div><div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"0.65rem"}}><div><label style={{display:"block",color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Color</label><input type="color" value={newZona.color} onChange={e=>setNewZona(p=>({...p,color:e.target.value}))} style={{width:"100%",height:"34px",borderRadius:"7px",border:"1px solid #252d40",cursor:"pointer"}}/></div><div><label style={{display:"block",color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Precio</label><input type="number" value={newZona.precio} onChange={e=>setNewZona(p=>({...p,precio:parseInt(e.target.value)||0}))} style={{...S.input,width:"100%"}}/></div></div></div><div style={{display:"flex",gap:"0.5rem",marginTop:"1rem",justifyContent:"flex-end"}}><button onClick={()=>setAddModal(false)} style={S.btn(false)}>Cancelar</button><button onClick={addZ} style={{...S.btn(true),background:lc[logSel]?.color||"#6366f1"}}>Crear</button></div></div></div>}
    </div>
  );
}

function TabInforme({envios,zc,lc,mlTarifas={}}){
  const initSem=()=>{
    const d=new Date();const day=d.getDay()||7;
    const lun=new Date(d);lun.setDate(d.getDate()-(day-1));
    const dom=new Date(lun);dom.setDate(lun.getDate()+6);
    const s=x=>x.toISOString().split("T")[0];
    return{d:s(lun),h:s(dom)};
  };
  const sem=initSem();
  const [desde,setDesde]=useState(sem.d);
  const [hasta,setHasta]=useState(sem.h);
  const [logSel,setLogSel]=useState("TODAS");
  const [filTipos,setFilTipos]=useState(new Set());
  const [showCaros,setShowCaros]=useState(false);
  const toggleTipo=t=>setFilTipos(prev=>{const n=new Set(prev);n.has(t)?n.delete(t):n.add(t);return n;});
  // Histórico: cuando el rango cae antes del corte de 60 días
  const cutoff60=useMemo(()=>{const d=new Date();d.setDate(d.getDate()-60);return d.toISOString().split("T")[0];},[]);
  const [enviosHist,setEnviosHist]=useState(null);  // null=no cargado
  const [loadingHist,setLoadingHist]=useState(false);
  useEffect(()=>{setEnviosHist(null);},[desde,hasta]);
  const necesitaHist=desde<cutoff60;
  const enviosEfectivos=enviosHist!==null?enviosHist:envios;
  const cargarHistoricoInforme=async()=>{
    setLoadingHist(true);
    try{
      const snap=await getDocs(query(collection(db,"envios"),where("fechaVenta",">=",desde),where("fechaVenta","<=",hasta)));
      setEnviosHist(snap.docs.map(d=>({...d.data(),id:d.id})));
    }catch(e){console.error(e);}
    setLoadingHist(false);
  };
  const logActivas=Object.entries(lc).filter(([,v])=>v.activa).map(([k])=>k);
  const tmap=buildTarifaMap(zc);
  const getImp=e=>e.importeOverride>0?e.importeOverride:calcImp(e,tmap,lc,zc);
  const getTipo=e=>e.origen==="ML"?"FLEX":e.origen==="Tienda Nube"?"TN":"Manual";
  const envSem=enviosEfectivos.filter(e=>{
    const ds=e.fecha||e.fechaVenta||"";
    if(e.estado==="cancelado")return false;
    if(logSel!=="TODAS"&&e.trans!==logSel)return false;
    if(filTipos.size>0&&!filTipos.has(getTipo(e)))return false;
    return ds>=desde&&ds<=hasta;
  });
  const logsMost=logSel==="TODAS"?logActivas:[logSel];

  // Análisis FLEX vs ML
  const envFlex=envSem.filter(e=>e.origen==="ML");
  const flexCaros=envFlex.filter(e=>{const mlF=getMLRate(e.partido,mlTarifas);return mlF&&getImp(e)>mlF;});
  const totalMLPaga=envFlex.reduce((s,e)=>s+getMLRate(e.partido,mlTarifas),0);
  const totalCostoFlex=envFlex.reduce((s,e)=>s+getImp(e),0);
  const porPartidoFlex=(()=>{
    const m={};
    envFlex.forEach(e=>{
      const p=e.partido||"Sin partido";
      if(!m[p])m[p]={partido:p,mlFinal:getMLRate(e.partido,mlTarifas),count:0,costo:0,caros:[]};
      const imp=getImp(e);m[p].count++;m[p].costo+=imp;
      if(m[p].mlFinal>0&&imp>m[p].mlFinal)m[p].caros.push(e);
    });
    return Object.values(m).sort((a,b)=>b.count-a.count);
  })();

  if(!enviosEfectivos.length&&!necesitaHist)return<div style={{textAlign:"center",padding:"3rem",color:"#4b5563"}}><div style={{fontSize:"2rem"}}>📊</div><p>Sin envios para mostrar</p></div>;
  return(
    <div>
      {/* Filtros fecha */}
      <div style={{...S.card,padding:"0.65rem 1rem",marginBottom:"0.8rem",display:"flex",gap:"8px",alignItems:"center",flexWrap:"wrap"}}>
        <span style={{color:"#4b5563",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase"}}>Desde</span>
        <input type="date" value={desde} onChange={ev=>setDesde(ev.target.value)} style={{...S.input,padding:"4px 8px",width:"140px"}}/>
        <span style={{color:"#4b5563",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase"}}>Hasta</span>
        <input type="date" value={hasta} onChange={ev=>setHasta(ev.target.value)} style={{...S.input,padding:"4px 8px",width:"140px"}}/>
        <button onClick={()=>{const s=initSem();setDesde(s.d);setHasta(s.h);}} style={S.btnSm(false)}>Esta semana</button>
        {necesitaHist&&enviosHist===null&&<button onClick={cargarHistoricoInforme} disabled={loadingHist} style={{...S.btnSm(false),background:"#1e1b4b",borderColor:"#4338ca",color:"#a5b4fc"}}>{loadingHist?"Cargando...":"🔍 Buscar en histórico"}</button>}
        {enviosHist!==null&&<span style={{fontSize:"0.65rem",color:"#6b7280",marginLeft:"4px"}}>✓ Histórico cargado ({enviosHist.length} envíos)</span>}
      </div>
      {/* Filtro tipo */}
      <div style={{...S.card,padding:"0.55rem 1rem",marginBottom:"0.8rem",display:"flex",gap:"0.35rem",flexWrap:"wrap",alignItems:"center"}}>
        <span style={{color:"#4b5563",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",marginRight:"4px"}}>Tipo</span>
        {[{k:"FLEX",c:"#84cc16"},{k:"TN",c:"#38bdf8"},{k:"Manual",c:"#a78bfa"}].map(({k,c})=>(
          <button key={k} onClick={()=>toggleTipo(k)} style={{...S.btnSm(filTipos.has(k),c),opacity:filTipos.size>0&&!filTipos.has(k)?0.45:1}}>{k}</button>
        ))}
        {filTipos.size>0&&<button onClick={()=>setFilTipos(new Set())} style={{...S.btnSm(false),fontSize:"0.65rem",padding:"2px 8px",color:"#6b7280"}}>✕ Limpiar</button>}
      </div>
      {/* Filtro logística + Excel */}
      <div style={{...S.card,padding:"0.55rem 1rem",marginBottom:"0.8rem",display:"flex",gap:"0.35rem",flexWrap:"wrap",alignItems:"center"}}>
        <button onClick={()=>setLogSel("TODAS")} style={S.btn(logSel==="TODAS")}>TODAS</button>
        {logActivas.map(l=><button key={l} onClick={()=>setLogSel(l)} style={S.btn(logSel===l,lc[l]?.color||"#6366f1")}>{l}</button>)}
        <button onClick={()=>{
          const filas=envSem.map((e,i)=>{
            const tipo=getTipo(e);
            const mlF=tipo==="FLEX"?(getMLRate(e.partido,mlTarifas)||""):"";
            const imp=getImp(e);
            const dif=tipo==="FLEX"&&mlF!==""?mlF-imp:"";
            return{
              "#":i+1,
              Tipo:tipo,
              NroSeguimiento:e.nroSeguimiento||"",
              NroOrden:e.nroOrdenTN||"",
              Cliente:e.clienteNombre||"",
              Logistica:lc[e.trans]?.nombreFormal||e.trans||"",
              Partido:e.partido||"",
              Localidad:e.localidad||"",
              Direccion:e.direccion||"",
              Fecha:e.fecha||e.fechaVenta||"",
              Turno:e.turno||"",
              Bultos:e.bultos||1,
              Zona:(()=>{const zi=getZonaLogistica(zc,e.trans,e.partido);return zi?zi.nombre:"";})(),
              Importe:imp,
              MLFinal:mlF,
              Diferencia:dif,
              Cobranza:e.cobranza||"",
              EstadoPago:e.estadoPago||"",
              EstadoLiq:e.estadoLiq||"normal",
              NotaLiq:e.notaLiq||"",
            };
          });
          exportarXLSX(filas,"informe_"+desde+"_"+hasta);
        }} style={{...S.btnSm(false),color:"#10b981",border:"1px solid #10b981",marginLeft:"auto",padding:"3px 12px",fontSize:"0.72rem"}}>⬇ Excel</button>
      </div>

      {/* Tablas por logística */}
      {logsMost.map(l=>{
        const lcD=lc[l];const envL=envSem.filter(e=>e.trans===l);if(!envL.length)return null;
        const envLNormal=envL.filter(e=>!e.estadoLiq||e.estadoLiq==="normal");
        const envLNoAbonado=envL.filter(e=>e.estadoLiq==="cancelado_liq"||e.estadoLiq==="no_abonado");
        const porZona={};
        envLNormal.forEach(e=>{const zi=getZonaLogistica(zc,l,e.partido);const k=zi?zi.nombre:"Sin zona";if(!porZona[k])porZona[k]={nombre:k,color:zi?.color||"#374151",envios:[]};porZona[k].envios.push(e);});
        if(envLNoAbonado.length){if(!porZona["_no_abonado"])porZona["_no_abonado"]={nombre:"No abonados / Cancelados",color:"#f87171",envios:[]};envLNoAbonado.forEach(e=>porZona["_no_abonado"].envios.push(e));}
        const totalL=envLNormal.reduce((s,e)=>s+getImp(e),0);
        const totalNoAbonado=envLNoAbonado.reduce((s,e)=>s+getImp(e),0);
        return(
          <div key={l} style={{...S.card,marginBottom:"1rem",overflow:"hidden"}}>
            <div style={{padding:"0.7rem 1rem",background:"#12172a",borderBottom:"1px solid #252d40",display:"flex",alignItems:"center",gap:"0.75rem",flexWrap:"wrap"}}>
              <span style={{color:lcD.color,fontWeight:800,fontSize:"1rem"}}>{l}</span>
              <span style={{color:"#e5e7eb",fontWeight:700}}>{envL.length} envios</span>
              {envLNoAbonado.length>0&&<span style={{color:"#f87171",fontSize:"0.72rem"}}>({envLNoAbonado.length} no abonado{envLNoAbonado.length>1?"s":""})</span>}
              <span style={{color:"#10b981",fontWeight:700,marginLeft:"auto"}}>{fmt(totalL)}</span>
              {totalNoAbonado>0&&<span style={{color:"#f87171",fontSize:"0.72rem",textDecoration:"line-through"}}>{fmt(totalNoAbonado)}</span>}
            </div>
            <div style={{overflow:"auto"}}>
              <table style={{width:"100%",borderCollapse:"collapse",fontSize:"0.82rem"}}>
                <thead><tr style={{borderBottom:"1px solid #1e2535",background:"#0f1420"}}>
                  <th style={thSt}>Zona / Partido</th>
                  <th style={{...thSt,textAlign:"center"}}>Envios</th>
                  <th style={{...thSt,textAlign:"right"}}>Valor unitario</th>
                  <th style={{...thSt,textAlign:"right"}}>Total</th>
                </tr></thead>
                <tbody>
                  {Object.values(porZona).map(zona=>{
                    const porValor={};
                    zona.envios.forEach(e=>{
                      const imp=getImp(e);const vk=String(imp);
                      if(!porValor[vk])porValor[vk]={valor:imp,count:0,total:0,partidos:new Set(),tieneCaro:false};
                      porValor[vk].count++;porValor[vk].total+=imp;porValor[vk].partidos.add(e.partido);
                      if(e.origen==="ML"&&getMLRate(e.partido,mlTarifas)&&imp>getMLRate(e.partido,mlTarifas))porValor[vk].tieneCaro=true;
                    });
                    const zonaTotal=zona.envios.reduce((s,e)=>s+getImp(e),0);
                    return([
                      <tr key={zona.nombre+"_h"} style={{background:"#12172a",borderTop:"1px solid #252d40"}}>
                        <td colSpan={4} style={{...tdSt,padding:"0.35rem 0.8rem"}}>
                          <span style={{display:"inline-block",padding:"1px 8px",borderRadius:"5px",background:zona.color+"22",color:zona.color,fontWeight:700,fontSize:"0.75rem"}}>{zona.nombre}</span>
                          <span style={{color:"#4b5563",fontSize:"0.7rem",marginLeft:"8px"}}>{zona.envios.length} envios · {fmt(zonaTotal)}</span>
                        </td>
                      </tr>,
                      ...Object.values(porValor).sort((a,b)=>b.valor-a.valor).map(({valor,count,total,partidos,tieneCaro})=>(
                        <tr key={zona.nombre+valor} style={{borderBottom:"1px solid #1a1f2e"}}>
                          <td style={{...tdSt,color:"#6b7280",paddingLeft:"1.5rem",fontSize:"0.75rem",whiteSpace:"normal"}}>{[...partidos].join(", ")}</td>
                          <td style={{...tdSt,textAlign:"center",color:"#e5e7eb"}}>{count}</td>
                          <td style={{...tdSt,textAlign:"right",color:"#9ca3af"}}>
                            {fmt(valor)}{tieneCaro&&<span title="Algún envío cuesta más que lo que paga ML" style={{marginLeft:"5px",fontSize:"0.75rem",cursor:"default"}}>⚠️</span>}
                          </td>
                          <td style={{...tdSt,textAlign:"right",color:"#10b981",fontWeight:600}}>{fmt(total)}</td>
                        </tr>
                      ))
                    ]);
                  })}
                </tbody>
                <tfoot>
                  <tr style={{borderTop:"2px solid #252d40",background:"#12172a"}}>
                    <td style={{...tdSt,color:lcD.color,fontWeight:800}}>TOTAL {l}</td>
                    <td style={{...tdSt,textAlign:"center",color:"#e5e7eb",fontWeight:700}}>{envL.length}</td>
                    <td style={tdSt}></td>
                    <td style={{...tdSt,textAlign:"right",color:"#10b981",fontWeight:800}}>{fmt(totalL)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        );
      })}

      {/* Sección Análisis FLEX vs ML */}
      {envFlex.length>0&&(()=>{
        const difNeta=totalMLPaga-totalCostoFlex;
        return(
          <div style={{...S.card,marginBottom:"1rem",overflow:"hidden",border:"1px solid #1a3008"}}>
            <div style={{padding:"0.7rem 1rem",background:"#0a1a04",borderBottom:"1px solid #1a3008",display:"flex",alignItems:"center",gap:"0.75rem",flexWrap:"wrap"}}>
              <span style={{color:"#84cc16",fontWeight:800,fontSize:"1rem"}}>📦 Análisis FLEX vs ML</span>
              <span style={{color:"#6b7280",fontSize:"0.75rem"}}>{envFlex.length} envíos FLEX en el período</span>
              {flexCaros.length>0&&(
                <button onClick={()=>setShowCaros(p=>!p)} style={{marginLeft:"auto",...S.btnSm(showCaros,"#f59e0b"),border:"1px solid #f59e0b",fontSize:"0.72rem"}}>
                  ⚠️ {flexCaros.length} más caro{flexCaros.length>1?"s":""} que ML {showCaros?"▲":"▼"}
                </button>
              )}
            </div>
            {/* Cards resumen */}
            <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(155px,1fr))",gap:"0.65rem",padding:"0.75rem 1rem",borderBottom:"1px solid #1a3008"}}>
              <div style={{background:"#0f1420",borderRadius:"8px",padding:"0.65rem 0.85rem",border:"1px solid #1a3008"}}>
                <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>ML paga (total)</div>
                <div style={{color:"#84cc16",fontWeight:800,fontSize:"1.05rem"}}>{fmt(totalMLPaga)}</div>
              </div>
              <div style={{background:"#0f1420",borderRadius:"8px",padding:"0.65rem 0.85rem",border:"1px solid #1a3008"}}>
                <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Nuestro costo FLEX</div>
                <div style={{color:"#10b981",fontWeight:800,fontSize:"1.05rem"}}>{fmt(totalCostoFlex)}</div>
              </div>
              <div style={{background:"#0f1420",borderRadius:"8px",padding:"0.65rem 0.85rem",border:"1px solid "+(difNeta>=0?"#1a3008":"#7f1d1d")}}>
                <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Diferencia neta</div>
                <div style={{color:difNeta>=0?"#4ade80":"#f87171",fontWeight:800,fontSize:"1.05rem"}}>{difNeta>=0?"+":""}{fmt(difNeta)}</div>
                <div style={{color:"#374151",fontSize:"0.6rem"}}>{difNeta>=0?"ML cubre el costo":"Costo supera lo que paga ML"}</div>
              </div>
              {flexCaros.length>0&&(
                <div style={{background:"#1c0a00",borderRadius:"8px",padding:"0.65rem 0.85rem",border:"1px solid #92400e"}}>
                  <div style={{color:"#f59e0b",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Caros ({flexCaros.length})</div>
                  <div style={{color:"#f87171",fontWeight:800,fontSize:"1.05rem"}}>{fmt(flexCaros.reduce((s,e)=>s+(getImp(e)-getMLRate(e.partido,mlTarifas)),0))}</div>
                  <div style={{color:"#6b7280",fontSize:"0.6rem"}}>exceso sobre lo que paga ML</div>
                </div>
              )}
            </div>
            {/* Tabla por partido */}
            <div style={{overflow:"auto"}}>
              <table style={{width:"100%",borderCollapse:"collapse",fontSize:"0.8rem"}}>
                <thead>
                  <tr style={{background:"#0a1a04",borderBottom:"1px solid #1a3008"}}>
                    <th style={{...thSt,color:"#84cc16"}}>Partido</th>
                    <th style={{...thSt,textAlign:"center"}}>Envíos</th>
                    <th style={{...thSt,textAlign:"right"}}>ML paga</th>
                    <th style={{...thSt,textAlign:"right"}}>Nuestro costo (prom.)</th>
                    <th style={{...thSt,textAlign:"right"}}>Dif. unit.</th>
                    <th style={{...thSt,textAlign:"center"}}>⚠️</th>
                  </tr>
                </thead>
                <tbody>
                  {porPartidoFlex.map(({partido,mlFinal,count,costo,caros})=>{
                    const costoUnit=count?Math.round(costo/count):0;
                    const dif=mlFinal?mlFinal-costoUnit:null;
                    const esCaro=dif!==null&&dif<0;
                    return(
                      <tr key={partido} style={{borderBottom:"1px solid #1a1f2e",background:esCaro?"rgba(127,29,29,0.15)":"transparent"}}>
                        <td style={{...tdSt,color:"#e5e7eb",fontWeight:600}}>{partido}</td>
                        <td style={{...tdSt,textAlign:"center",color:"#9ca3af"}}>{count}</td>
                        <td style={{...tdSt,textAlign:"right",color:"#84cc16",fontWeight:600}}>{mlFinal?fmt(mlFinal):"—"}</td>
                        <td style={{...tdSt,textAlign:"right",color:"#10b981"}}>{fmt(costoUnit)}</td>
                        <td style={{...tdSt,textAlign:"right",fontWeight:dif!==null?700:400,color:dif===null?"#6b7280":dif>=0?"#4ade80":"#f87171"}}>
                          {dif===null?"—":(dif>=0?"+":"")+fmt(dif)}
                        </td>
                        <td style={{...tdSt,textAlign:"center",color:caros.length>0?"#f59e0b":"#374151",fontWeight:700}}>
                          {caros.length>0?caros.length:"—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {/* Lista de envíos caros (expandible) */}
            {showCaros&&flexCaros.length>0&&(
              <div style={{borderTop:"1px solid #1a3008",padding:"0.75rem 1rem"}}>
                <div style={{color:"#f59e0b",fontWeight:700,fontSize:"0.78rem",marginBottom:"0.6rem"}}>
                  Envíos donde el costo supera lo que paga ML
                </div>
                <div style={{display:"flex",flexDirection:"column",gap:"5px"}}>
                  {flexCaros.map(e=>{
                    const imp=getImp(e);const mlF=getMLRate(e.partido,mlTarifas);const exceso=imp-mlF;
                    const nroRef=e.nroSeguimiento||("#"+(e.nroOrdenTN||e.id.slice(-10)));
                    return(
                      <div key={e.id} style={{display:"flex",gap:"8px",alignItems:"center",padding:"6px 10px",background:"#1c0a00",borderRadius:"6px",border:"1px solid #92400e",flexWrap:"wrap"}}>
                        <span style={{color:"#fbbf24",fontFamily:"monospace",fontSize:"0.75rem",flexShrink:0}}>{nroRef}</span>
                        <span style={{color:"#e5e7eb",fontSize:"0.78rem",flex:1,minWidth:"120px"}}>{e.direccion}</span>
                        <span style={{color:"#9ca3af",fontSize:"0.72rem",flexShrink:0}}>{e.partido}</span>
                        <span style={{color:"#f87171",fontWeight:700,fontSize:"0.78rem",flexShrink:0}}>
                          {fmt(imp)} <span style={{color:"#6b7280",fontWeight:400,fontSize:"0.72rem"}}>vs ML {fmt(mlF)}</span>
                        </span>
                        <span style={{color:"#f87171",fontWeight:700,fontSize:"0.75rem",background:"#7f1d1d",padding:"1px 7px",borderRadius:"4px",flexShrink:0}}>
                          +{fmt(exceso)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* Total período */}
      {logSel==="TODAS"&&(()=>{
        const totNorm=envSem.filter(e=>!e.estadoLiq||e.estadoLiq==="normal").reduce((s,e)=>s+getImp(e),0);
        const totNoAb=envSem.filter(e=>e.estadoLiq==="cancelado_liq"||e.estadoLiq==="no_abonado").reduce((s,e)=>s+getImp(e),0);
        return<div style={{...S.card,padding:"0.8rem 1rem",background:"#12172a",display:"flex",gap:"1.5rem",flexWrap:"wrap",alignItems:"center"}}>
          <span style={{color:"#6366f1",fontWeight:800,fontSize:"0.9rem"}}>TOTAL PERIODO</span>
          <span style={{color:"#e5e7eb",fontWeight:700}}>{envSem.length} envios</span>
          <span style={{color:"#10b981",fontWeight:800,fontSize:"1rem"}}>{fmt(totNorm)}</span>
          {totNoAb>0&&<span style={{color:"#4b5563",fontSize:"0.78rem"}}>No abonado: <span style={{color:"#f87171",textDecoration:"line-through"}}>{fmt(totNoAb)}</span></span>}
        </div>;
      })()}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
// TAB MAPA
// ════════════════════════════════════════════════════════════════════
const LC_COLOR = {HNOS:"#8b5cf6",CARLOS:"#f59e0b",GUS:"#3b82f6",DELFRAN:"#10b981",SYM:"#ec4899"};
const TC_COLOR = {AM:"#60a5fa",MD:"#a78bfa",PM:"#f97316",Turbo:"#f472b6"};
const GEO_CACHE_KEY = "envhub_geocache";

function cargarLeaflet() {
  return new Promise(resolve => {
    if (window.L) return resolve();
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css";
    document.head.appendChild(css);
    const script = document.createElement("script");
    script.src = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js";
    script.onload = resolve;
    document.head.appendChild(script);
  });
}

async function geocodificar(direccion, cp, ciudad) {
  const cache = JSON.parse(localStorage.getItem(GEO_CACHE_KEY) || "{}");
  const key = (direccion + cp).replace(/\s+/g, "").toLowerCase();
  if (cache[key]) return cache[key];
  const query = encodeURIComponent(direccion + ", " + (ciudad || "") + ", Buenos Aires, Argentina");
  try {
    const res = await fetch("https://nominatim.openstreetmap.org/search?q=" + query + "&format=json&limit=1&countrycodes=ar", {
      headers: { "Accept-Language": "es", "User-Agent": "EnviosHub/1.2" }
    });
    const data = await res.json();
    if (data && data[0]) {
      const coords = { lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon) };
      cache[key] = coords;
      localStorage.setItem(GEO_CACHE_KEY, JSON.stringify(cache));
      return coords;
    }
  } catch(e) { /* sin red o error */ }
  return null;
}

function TabMapa({ envios, lc }) {
  const hoy = fechaHoy();
  const [modFecha, setModFecha] = useState("hoy");
  const [rangoD, setRangoD] = useState(hoy);
  const [rangoH, setRangoH] = useState(hoy);
  const [filTrans, setFilTrans] = useState("TODOS");
  const [filTurno, setFilTurno] = useState("TODOS");
  const [modColor, setModColor] = useState("logistica");
  const [geoData, setGeoData] = useState([]);
  const [cargando, setCargando] = useState(false);
  const [progreso, setProgreso] = useState(0);
  const [total, setTotal] = useState(0);
  const mapRef = useRef(null);
  const leafletMap = useRef(null);
  const markersRef = useRef([]);

  const logActivas = Object.entries(lc).filter(([,v]) => v.activa).map(([k]) => k);

  const getRango = () => {
    if (modFecha === "todos") return { d: "", h: "" };
    if (modFecha === "hoy")    return { d: hoy, h: hoy };
    if (modFecha === "ayer")   return { d: fechaAyer(), h: fechaAyer() };
    if (modFecha === "semana") return { d: fechaInicioSemana(), h: hoy };
    return { d: rangoD, h: rangoH };
  };

  const { d: desde, h: hasta } = getRango();

  const filtrados = envios.filter(e => {
    const f = e.fecha || e.fechaVenta || "";
    if (desde && f < desde) return false;
    if (hasta && f > hasta) return false;
    if (filTrans !== "TODOS" && e.trans !== filTrans) return false;
    if(filTurno==="SIN_TURNO"){if(e.turno)return false;}else if(filTurno!=="TODOS"&&e.turno!==filTurno)return false;
    return getEstado(e) !== "cancelado";
  });

  // Inicializar mapa
  useEffect(() => {
    cargarLeaflet().then(() => {
      if (!mapRef.current || leafletMap.current) return;
      leafletMap.current = window.L.map(mapRef.current, { center: [-34.62, -58.48], zoom: 10 });
      window.L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", {
        attribution: "CartoDB", maxZoom: 19
      }).addTo(leafletMap.current);
    });
    return () => {
      if (leafletMap.current) { leafletMap.current.remove(); leafletMap.current = null; }
    };
  }, []);

  // Geocodificar envios filtrados
  useEffect(() => {
    if (!filtrados.length) { setGeoData([]); return; }
    let cancelled = false;
    const run = async () => {
      setCargando(true); setProgreso(0); setTotal(filtrados.length);
      const results = [];
      for (let i = 0; i < filtrados.length; i++) {
        if (cancelled) break;
        const e = filtrados[i];
        const coords = await geocodificar(e.direccion, e.cp, e.ciudad);
        if (coords) results.push({ ...e, lat: coords.lat, lng: coords.lng });
        setProgreso(i + 1);
        if (i < filtrados.length - 1) await new Promise(r => setTimeout(r, 1100)); // respetar limite Nominatim
      }
      if (!cancelled) { setGeoData(results); setCargando(false); }
    };
    run();
    return () => { cancelled = true; };
  }, [filtrados.map(e => e.id + e.trans + e.turno).join(",")]);

  // Renderizar markers
  useEffect(() => {
    if (!leafletMap.current || !window.L) return;
    markersRef.current.forEach(m => leafletMap.current.removeLayer(m));
    markersRef.current = [];
    geoData.forEach(e => {
      const color = modColor === "logistica" ? (LC_COLOR[e.trans] || "#6b7280") : (TC_COLOR[e.turno] || "#6b7280");
      const icon = window.L.divIcon({
        html: `<div style="width:13px;height:13px;border-radius:50%;background:${color};border:2px solid rgba(255,255,255,0.4);box-shadow:0 0 5px ${color}88;"></div>`,
        className: "", iconSize: [13, 13], iconAnchor: [6, 6]
      });
      const m = window.L.marker([e.lat, e.lng], { icon }).addTo(leafletMap.current);
      m.bindPopup(`
        <div style="font-size:12px;font-weight:700;color:#e5e7eb;margin-bottom:4px;">${e.direccion}</div>
        <div style="margin-bottom:3px;">
          <span style="background:${LC_COLOR[e.trans] || "#252d40"}22;color:${LC_COLOR[e.trans] || "#6b7280"};padding:1px 7px;border-radius:4px;font-size:11px;font-weight:700;margin-right:4px;">${e.trans || "Sin asignar"}</span>
          <span style="background:${TC_COLOR[e.turno] || "#252d40"}22;color:${TC_COLOR[e.turno] || "#6b7280"};padding:1px 7px;border-radius:4px;font-size:11px;font-weight:700;">${e.turno || "-"}</span>
        </div>
        <div style="color:#6b7280;font-size:11px;">${e.partido}${e.fecha ? " · " + fmtCorta(e.fecha) : ""}</div>
      `);
      markersRef.current.push(m);
    });
  }, [geoData, modColor]);

  const pct = total > 0 ? Math.round((progreso / total) * 100) : 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.7rem" }}>
      {/* Filtros */}
      <div style={{ ...S.card, padding: "0.65rem 1rem", display: "flex", gap: "0.4rem", flexWrap: "wrap", alignItems: "center" }}>
        <span style={{ color: "#4b5563", fontSize: "0.65rem", fontWeight: 700, textTransform: "uppercase" }}>Fecha</span>
        {[{k:"todos",l:"Todos"},{k:"hoy",l:"Hoy"},{k:"ayer",l:"Ayer"},{k:"semana",l:"Semana"},{k:"rango",l:"Rango"}].map(x => (
          <button key={x.k} onClick={() => setModFecha(x.k)} style={S.btn(modFecha === x.k)}>{x.l}</button>
        ))}
        {modFecha === "rango" && <>
          <input type="date" value={rangoD} onChange={e => setRangoD(e.target.value)} style={{ ...S.input, padding: "4px 8px", width: "132px" }} />
          <input type="date" value={rangoH} onChange={e => setRangoH(e.target.value)} style={{ ...S.input, padding: "4px 8px", width: "132px" }} />
        </>}
        <span style={{ color: "#374151", fontSize: "0.6rem" }}>|</span>
        {["TODOS", ...logActivas].map(t => <button key={t} onClick={() => setFilTrans(t)} style={S.btnSm(filTrans === t, lc[t]?.color || "#6366f1")}>{t}</button>)}
        <span style={{ color: "#374151", fontSize: "0.6rem" }}>|</span>
        {["TODOS", ...TURNOS].map(t => <button key={t} onClick={() => setFilTurno(t)} style={S.btnSm(filTurno === t, "#8b5cf6")}>{t}</button>)}<button onClick={() => setFilTurno("SIN_TURNO")} style={S.btnSm(filTurno === "SIN_TURNO", "#6b7280")}>Sin turno</button>
        <span style={{ color: "#374151", fontSize: "0.6rem" }}>|</span>
        <span style={{ color: "#4b5563", fontSize: "0.65rem", fontWeight: 700, textTransform: "uppercase" }}>Color</span>
        <button onClick={() => setModColor("logistica")} style={S.btnSm(modColor === "logistica", "#6366f1")}>Logistica</button>
        <button onClick={() => setModColor("turno")} style={S.btnSm(modColor === "turno", "#8b5cf6")}>Turno</button>
      </div>

      {/* Barra de progreso geocodificacion */}
      {cargando && (
        <div style={{ ...S.card, padding: "0.65rem 1rem" }}>
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "6px" }}>
            <span style={{ color: "#9ca3af", fontSize: "0.78rem" }}>Geocodificando direcciones... {progreso}/{total}</span>
            <span style={{ color: "#6366f1", fontSize: "0.78rem", fontWeight: 700 }}>{pct}%</span>
          </div>
          <div style={{ background: "#0f1420", borderRadius: "4px", height: "6px", overflow: "hidden" }}>
            <div style={{ background: "linear-gradient(90deg,#6366f1,#8b5cf6)", height: "100%", width: pct + "%", borderRadius: "4px", transition: "width 0.3s" }} />
          </div>
          <div style={{ color: "#4b5563", fontSize: "0.7rem", marginTop: "4px" }}>Las direcciones se guardan en cache — la proxima vez es instantaneo</div>
        </div>
      )}

      {/* Info */}
      {!cargando && (
        <div style={{ ...S.card, padding: "0.55rem 1rem", display: "flex", gap: "1.25rem", flexWrap: "wrap", alignItems: "center" }}>
          <span style={{ color: "#e5e7eb", fontSize: "0.8rem" }}><span style={{ color: "#6366f1", fontWeight: 700 }}>{geoData.length}</span> envios en mapa</span>
          {filtrados.length > geoData.length && <span style={{ color: "#6b7280", fontSize: "0.75rem" }}>{filtrados.length - geoData.length} sin coordenadas</span>}
          {/* Leyenda */}
          <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", marginLeft: "auto" }}>
            {modColor === "logistica"
              ? logActivas.filter(l => geoData.some(e => e.trans === l)).map(l => (
                  <div key={l} style={{ display: "flex", alignItems: "center", gap: "5px" }}>
                    <div style={{ width: "10px", height: "10px", borderRadius: "50%", background: LC_COLOR[l] || "#6b7280" }} />
                    <span style={{ color: "#9ca3af", fontSize: "0.72rem" }}>{l}</span>
                  </div>
                ))
              : TURNOS.filter(t => geoData.some(e => e.turno === t)).map(t => (
                  <div key={t} style={{ display: "flex", alignItems: "center", gap: "5px" }}>
                    <div style={{ width: "10px", height: "10px", borderRadius: "50%", background: TC_COLOR[t] || "#6b7280" }} />
                    <span style={{ color: "#9ca3af", fontSize: "0.72rem" }}>{t}</span>
                  </div>
                ))
            }
          </div>
        </div>
      )}

      {/* Mapa */}
      <div ref={mapRef} style={{ height: "520px", borderRadius: "14px", overflow: "hidden", border: "1px solid #252d40", background: "#0f1420" }} />

      {envios.length === 0 && (
        <div style={{ textAlign: "center", padding: "3rem", color: "#4b5563" }}>
          <div style={{ fontSize: "2rem" }}>🗺️</div>
          <p style={{ marginTop: "0.5rem" }}>Carga un Excel primero</p>
        </div>
      )}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
// TAB LIQUIDACION — cobranzas y cambios/retiros pendientes
// ════════════════════════════════════════════════════════════════════
function TabLiquidacion({ envios, setEnvios, lc, sesion=null }) {
  const hoy=fechaHoy();
  const [seccion, setSeccion] = useState("cobranzas"); // cobranzas | retiros
  const [filTrans, setFilTrans] = useState("TODOS");
  const [filEstado, setFilEstado] = useState("pendiente"); // pendiente | recibido | todos
  const [filFecha, setFilFecha] = useState("todos"); // todos | hoy | ayer | rango
  const [rangoD, setRangoD] = useState(hoy);
  const [rangoH, setRangoH] = useState(hoy);
  const [notaModal, setNotaModal] = useState(null); // {id, tipo, nota}
  const [confirmModal, setConfirmModal] = useState(null); // {id, tipo:"cobranza"|"retiro", envio}
  const [busqueda, setBusqueda] = useState("");
  const logActivas = Object.entries(lc).filter(([,v]) => v.activa).map(([k]) => k);

  const [enviosLocalesLiq,setEnviosLocalesLiq]=useState(null);
  const [loadingHistLiq,setLoadingHistLiq]=useState(false);
  const enviosEfectivos=enviosLocalesLiq!==null?enviosLocalesLiq:envios;
  const cargarHistorialLiq=async()=>{
    setLoadingHistLiq(true);
    try{const snap=await getDocs(collection(db,"envios"));setEnviosLocalesLiq(snap.docs.map(d=>({...d.data(),id:d.id})));}
    catch(e){console.error(e);}
    setLoadingHistLiq(false);
  };

  // Envios con cobranza
  const conCobranza = enviosEfectivos.filter(e =>
    e.cobranza !== null && e.cobranza !== undefined && e.cobranza > 0 && getEstado(e) !== "cancelado"
  );
  // Envios con cambio, retiro, o devolución por cancelación tras despacho
  // También incluye envíos PV con queRetira aunque no sean subtipoEnvio="cambio"
  const conRetiro = enviosEfectivos.filter(e =>
    ((!!e.cambio || e.retiro !== null) && getEstado(e) !== "cancelado") ||
    (e.devolucionPendiente && !e.devolucionCancelacionRecibida) ||
    (e.pvCasoId && !!e.cambio && getEstado(e) !== "cancelado")
  );

  const lista = [...(seccion === "cobranzas" ? conCobranza : conRetiro)].filter(e => {
    if (filTrans !== "TODOS" && e.trans !== filTrans) return false;
    const recibido = seccion === "cobranzas" ? !!e.cobranzaRecibida : (e.devolucionPendiente ? !!e.devolucionCancelacionRecibida : !!e.retiroRecibido);
    if (filEstado === "pendiente" && recibido) return false;
    if (filEstado === "recibido" && !recibido) return false;
    const fEnv = e.fecha || e.fechaVenta || "";
    if (filFecha === "hoy" && fEnv !== hoy) return false;
    if (filFecha === "ayer" && fEnv !== fechaAyer()) return false;
    if (filFecha === "rango" && (fEnv < rangoD || fEnv > rangoH)) return false;
    if (busqueda) {
      const srch = norm(busqueda);
      return norm(e.direccion).includes(srch) ||
             (e.nroOrdenTN||"").includes(srch) ||
             (e.id||"").toLowerCase().includes(srch) ||
             ((e.pvCasoId||"")).toLowerCase().includes(srch) ||
             norm(e.clienteNombre).includes(srch);
    }
    return true;
  }).sort((a, b) => {
    // Ordenar por fecha de entrega ascendente (mas proxima primero)
    const fa = a.fecha || a.fechaVenta || "";
    const fb = b.fecha || b.fechaVenta || "";
    return fa.localeCompare(fb);
  });

  // Totales cobranzas
  const totalEsperado = conCobranza.filter(e => filTrans === "TODOS" || e.trans === filTrans).reduce((s,e) => s + (e.cobranza||0), 0);
  const totalRecibido = conCobranza.filter(e => (filTrans === "TODOS" || e.trans === filTrans) && e.cobranzaRecibida).reduce((s,e) => s + (e.cobranza||0), 0);
  const totalPendiente = totalEsperado - totalRecibido;

  // Por logistica - cobranzas
  const porLogCob = logActivas.map(l => {
    const envL = conCobranza.filter(e => e.trans === l);
    const total = envL.reduce((s,e) => s + (e.cobranza||0), 0);
    const recibido = envL.filter(e => e.cobranzaRecibida).reduce((s,e) => s + (e.cobranza||0), 0);
    return {
      l,
      total,
      recibido,
      pendienteImporte: total - recibido,
      pendienteN: envL.filter(e => !e.cobranzaRecibida).length,
    };
  }).filter(x => x.total > 0);

  // Por logistica - retiros
  const porLogRet = logActivas.map(l => {
    const envL = conRetiro.filter(e => e.trans === l);
    return {
      l,
      total: envL.length,
      pendiente: envL.filter(e => !e.retiroRecibido).length,
    };
  }).filter(x => x.total > 0);

  const marcarCobranza = (id, recibido) => {
    const a=mkAudit(sesion);
    setEnvios(p => p.map(e => e.id === id ? { ...e, cobranzaRecibida: recibido, cobranzaFecha: recibido ? fechaHoy() : null, ...(recibido&&a?{cobranzaRecibidaPor:a}:{}) } : e));
  };

  const marcarRetiro = (id, recibido) => {
    const a=mkAudit(sesion);
    const env=envios.find(e=>e.id===id);
    if(env?.devolucionPendiente){
      // Devolución por cancelación — usa campo propio
      setEnvios(p => p.map(e => e.id === id ? { ...e, devolucionCancelacionRecibida: recibido, devolucionCancelacionFecha: recibido ? fechaHoy() : null } : e));
    } else {
      setEnvios(p => p.map(e => e.id === id ? { ...e, retiroRecibido: recibido, retiroFecha: recibido ? fechaHoy() : null, ...(recibido&&a?{retiroRecibidoPor:a}:{}) } : e));
    }
  };

  const guardarNota = () => {
    if (!notaModal) return;
    const { id, tipo, nota } = notaModal;
    setEnvios(p => p.map(e => e.id === id ? { ...e, [tipo]: nota } : e));
    setNotaModal(null);
  };

  return (
    <div>
      {/* Selector seccion */}
      <div style={{ ...S.card, padding: "0.65rem 1rem", marginBottom: "0.8rem", display: "flex", gap: "4px", flexWrap: "wrap", alignItems: "center" }}>
        <button onClick={() => setSeccion("cobranzas")} style={S.btn(seccion === "cobranzas", "#f59e0b")}>💰 Cobranzas</button>
        <button onClick={() => setSeccion("retiros")} style={S.btn(seccion === "retiros", "#ec4899")}>🔄 Cambios y Retiros</button>
        <span style={{ color: "#374151", fontSize: "0.6rem" }}>|</span>
        <button onClick={() => setFilEstado("pendiente")} style={S.btnSm(filEstado === "pendiente", "#f59e0b")}>Pendientes</button>
        <button onClick={() => setFilEstado("recibido")} style={S.btnSm(filEstado === "recibido", "#10b981")}>Recibidos</button>
        <button onClick={() => setFilEstado("todos")} style={S.btnSm(filEstado === "todos")}>Todos</button>
        <span style={{ color: "#374151", fontSize: "0.6rem" }}>|</span>
        {["TODOS", ...logActivas].map(t => (
          <button key={t} onClick={() => setFilTrans(t)} style={S.btnSm(filTrans === t, lc[t]?.color || "#6366f1")}>{t}</button>
        ))}
        <span style={{ color: "#374151", fontSize: "0.6rem" }}>|</span>
        <span style={{color:"#4b5563",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase"}}>Fecha</span>
        {[{k:"todos",l:"Todos"},{k:"hoy",l:"Hoy"},{k:"ayer",l:"Ayer"},{k:"rango",l:"Rango"}].map(x =><button key={x.k} onClick={()=>setFilFecha(x.k)} style={S.btnSm(filFecha===x.k)}>{x.l}</button>)}
        {filFecha==="rango"&&<><input type="date" value={rangoD} onChange={e=>setRangoD(e.target.value)} style={{...S.input,padding:"3px 7px",width:"128px",fontSize:"0.75rem"}}/><input type="date" value={rangoH} onChange={e=>setRangoH(e.target.value)} style={{...S.input,padding:"3px 7px",width:"128px",fontSize:"0.75rem"}}/></>}
        <span style={{ color: "#374151", fontSize: "0.6rem" }}>|</span>
        <input value={busqueda} onChange={e=>setBusqueda(e.target.value)} placeholder="Buscar nro orden o dirección..." style={{...S.input,width:"200px",padding:"3px 8px",fontSize:"0.75rem"}}/>
        {busqueda&&<button onClick={()=>setBusqueda("")} style={{...S.btnSm(false),color:"#6b7280"}}>x</button>}
        {enviosLocalesLiq===null
          ?<button onClick={cargarHistorialLiq} disabled={loadingHistLiq} title="Carga toda la historia (antes de 60 días)" style={{...S.btnSm(false),background:"#1e1b4b",borderColor:"#4338ca",color:"#a5b4fc",fontSize:"0.65rem",whiteSpace:"nowrap"}}>{loadingHistLiq?"⏳":"🔍 +Histórico"}</button>
          :<span title="Historial completo cargado" style={{fontSize:"0.62rem",color:"#6b7280",whiteSpace:"nowrap"}}>✓ Hist.</span>
        }
        <button onClick={()=>{
          const filas=lista.map((e,i)=>{
            const recibido=seccion==="cobranzas"?!!e.cobranzaRecibida:!!e.retiroRecibido;
            const fechaR=seccion==="cobranzas"?e.cobranzaFecha:e.retiroFecha;
            return{"#":i+1,Logistica:lc[e.trans]?.nombreFormal||e.trans||"",Direccion:e.direccion,Partido:e.partido,
              NroOrden:e.nroOrdenTN?"#"+e.nroOrdenTN:e.id.slice(-8),
              Fecha:e.fecha||"",Turno:e.turno||"",
              Monto:seccion==="cobranzas"?(e.cobranza||""):"",
              Detalle:seccion==="retiros"?((e.cambio||"")+(e.retiro||"")):"",
              Estado:recibido?"Recibido":"Pendiente",FechaRecibido:fechaR||"",
            };
          });
          if(seccion==="cobranzas"){
            const totalMonto=lista.reduce((s,e)=>s+(e.cobranza||0),0);
            const totalPend=lista.filter(e=>!e.cobranzaRecibida).reduce((s,e)=>s+(e.cobranza||0),0);
            filas.push({"#":"","Logistica":"","Direccion":"","Partido":"","NroOrden":"","Fecha":"","Turno":"","Monto":"","Detalle":"","Estado":"","FechaRecibido":""});
            filas.push({"#":"TOTAL","Logistica":lista.length+" registros","Direccion":"","Partido":"","NroOrden":"","Fecha":"","Turno":"","Monto":totalMonto,"Detalle":"","Estado":"Pendiente: $"+totalPend.toLocaleString("es-AR"),"FechaRecibido":""});
          }
          exportarXLSX(filas,"liquidacion_"+seccion+"_"+fechaHoy());
        }} style={{...S.btnSm(false),color:"#10b981",border:"1px solid #10b981",padding:"3px 10px",fontSize:"0.72rem"}}>⬇ Excel</button>
        <button onClick={()=>{
          const ahora=new Date();
          const ts=ahora.toLocaleDateString("es-AR",{weekday:"long",day:"numeric",month:"long",year:"numeric"})+" "+ahora.toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit",hour12:false});
          const rows=lista.map((e,i)=>{
            const campo=seccion==="cobranzas"?"cobranzaRecibida":"retiroRecibido";
            const recibido=!!e[campo];
            const monto=seccion==="cobranzas"?("$"+Number(e.cobranza||0).toLocaleString("es-AR")):"-";
            const detalle=seccion==="retiros"?(e.cambio||e.retiro||"-"):"-";
            return`<tr style="background:${i%2===0?"#fff":"#f9f9f9"}"><td style="padding:3px 6px;border-bottom:0.5px solid #ddd;">${i+1}</td><td style="padding:3px 6px;border-bottom:0.5px solid #ddd;font-weight:500;">${e.direccion}</td><td style="padding:3px 6px;border-bottom:0.5px solid #ddd;font-family:monospace;font-size:9px;">${e.nroOrdenTN?"#"+e.nroOrdenTN:e.id.slice(-8)}</td><td style="padding:3px 6px;border-bottom:0.5px solid #ddd;">${e.trans||"-"}</td><td style="padding:3px 6px;border-bottom:0.5px solid #ddd;">${e.fecha?fmtCorta(e.fecha):"-"}</td><td style="padding:3px 6px;border-bottom:0.5px solid #ddd;font-weight:600;color:${seccion==="cobranzas"?"#b45309":"#555"};">${monto}</td><td style="padding:3px 6px;border-bottom:0.5px solid #ddd;color:${recibido?"#15803d":"#b45309"};font-weight:600;">${recibido?"Recibido":"Pendiente"}</td></tr>`;
          }).join("");
          const totalPDF=seccion==="cobranzas"?lista.reduce((s,e)=>s+(e.cobranza||0),0):0;
          const totalPendPDF=seccion==="cobranzas"?lista.filter(e=>!e.cobranzaRecibida).reduce((s,e)=>s+(e.cobranza||0),0):0;
          const footerExtra=seccion==="cobranzas"?`<span style="margin-left:20px;font-size:11px;font-weight:800;">Total: $${totalPDF.toLocaleString("es-AR")}</span><span style="margin-left:14px;font-size:11px;font-weight:700;color:#b45309;">Pendiente: $${totalPendPDF.toLocaleString("es-AR")}</span>`:"";
          const html=`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Liquidacion</title><style>@page{size:A4;margin:10mm;}body{font-family:Arial,sans-serif;font-size:10px;color:#111;}table{width:100%;border-collapse:collapse;}th{background:#e8e8e8;padding:3px 6px;text-align:left;font-size:8px;text-transform:uppercase;font-weight:700;border-bottom:1.5px solid #333;}@media print{button{display:none!important;}}</style></head><body><div style="display:flex;justify-content:space-between;margin-bottom:4px;"><strong style="font-size:12px;">Liquidacion — ${seccion==="cobranzas"?"Cobranzas":"Cambios y Retiros"}</strong><span style="font-size:8px;color:#888;">Impreso: ${ts}</span></div><table><thead><tr><th style="width:20px;">#</th><th>Direccion</th><th style="width:80px;">Nro orden</th><th style="width:60px;">Logistica</th><th style="width:48px;">Fecha</th><th style="width:70px;">${seccion==="cobranzas"?"Monto":"-"}</th><th style="width:65px;">Estado</th></tr></thead><tbody>${rows}</tbody></table><div style="border-top:1.5px solid #333;margin-top:4px;padding-top:3px;font-size:8px;color:#555;">${lista.length} registros${footerExtra}</div><script>window.onload=function(){window.print();}<\/script></body></html>`;
          const w=window.open("","_blank");if(!w){alert("Permite ventanas emergentes.");return;}w.document.write(html);w.document.close();
        }} style={{...S.btn(true),background:"#0f1420",border:"1px solid #252d40",marginLeft:"auto",padding:"0.3rem 0.8rem",fontSize:"0.72rem"}}>🖨️ Imprimir</button>
      </div>

      {/* Resumen cards */}
      {seccion === "cobranzas" && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: "0.55rem", marginBottom: "0.8rem" }}>
          <div onClick={() => setFilEstado(filEstado === "pendiente" ? "todos" : "pendiente")}
               style={{ ...S.card, padding: "0.75rem 1rem", borderLeft: "3px solid #f59e0b", cursor: "pointer",
                        opacity: filEstado === "todos" || filEstado === "pendiente" ? 1 : 0.65,
                        outline: filEstado === "pendiente" ? "2px solid #f59e0b" : "none", outlineOffset: "-2px" }}>
            <div style={{ color: "#f59e0b", fontWeight: 800, fontSize: "1.1rem" }}>{fmt(totalPendiente)}</div>
            <div style={{ color: "#6b7280", fontSize: "0.62rem", marginTop: "2px" }}>Pendiente</div>
          </div>
          {porLogCob.map(({ l, pendienteImporte, pendienteN }) => (
            <div key={l} onClick={() => setFilTrans(filTrans === l ? "TODOS" : l)}
                 style={{ ...S.card, padding: "0.75rem 1rem", borderLeft: "3px solid " + lc[l].color, cursor: "pointer",
                          opacity: filTrans === "TODOS" || filTrans === l ? 1 : 0.65,
                          outline: filTrans === l ? "2px solid " + lc[l].color : "none", outlineOffset: "-2px" }}>
              <div style={{ color: lc[l].color, fontWeight: 800, fontSize: "0.9rem" }}>{l}</div>
              <div style={{ color: "#f59e0b", fontWeight: 700, fontSize: "0.85rem" }}>{fmt(pendienteImporte)}</div>
              {pendienteN > 0 && <div style={{ color: "#6b7280", fontSize: "0.68rem", marginTop: "2px" }}>{pendienteN} pendiente{pendienteN !== 1 ? "s" : ""}</div>}
            </div>
          ))}
        </div>
      )}

      {seccion === "retiros" && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(130px,1fr))", gap: "0.55rem", marginBottom: "0.8rem" }}>
          <div onClick={() => setFilEstado("todos")}
               style={{ ...S.card, padding: "0.75rem 1rem", cursor: "pointer",
                        opacity: filEstado === "todos" ? 1 : 0.65,
                        outline: filEstado === "todos" ? "2px solid #ec4899" : "none", outlineOffset: "-2px" }}>
            <div style={{ color: "#ec4899", fontWeight: 800, fontSize: "1.8rem" }}>{conRetiro.length}</div>
            <div style={{ color: "#6b7280", fontSize: "0.62rem", marginTop: "2px" }}>Total</div>
          </div>
          <div onClick={() => setFilEstado(filEstado === "pendiente" ? "todos" : "pendiente")}
               style={{ ...S.card, padding: "0.75rem 1rem", borderLeft: "3px solid #f59e0b", cursor: "pointer",
                        opacity: filEstado === "todos" || filEstado === "pendiente" ? 1 : 0.65,
                        outline: filEstado === "pendiente" ? "2px solid #f59e0b" : "none", outlineOffset: "-2px" }}>
            <div style={{ color: "#f59e0b", fontWeight: 800, fontSize: "1.8rem" }}>{conRetiro.filter(e => !e.retiroRecibido).length}</div>
            <div style={{ color: "#6b7280", fontSize: "0.62rem", marginTop: "2px" }}>Pendientes</div>
          </div>
          <div onClick={() => setFilEstado(filEstado === "recibido" ? "todos" : "recibido")}
               style={{ ...S.card, padding: "0.75rem 1rem", borderLeft: "3px solid #10b981", cursor: "pointer",
                        opacity: filEstado === "todos" || filEstado === "recibido" ? 1 : 0.65,
                        outline: filEstado === "recibido" ? "2px solid #10b981" : "none", outlineOffset: "-2px" }}>
            <div style={{ color: "#10b981", fontWeight: 800, fontSize: "1.8rem" }}>{conRetiro.filter(e => e.retiroRecibido).length}</div>
            <div style={{ color: "#6b7280", fontSize: "0.62rem", marginTop: "2px" }}>Recibidos</div>
          </div>
          {porLogRet.map(({ l, total, pendiente }) => (
            <div key={l} onClick={() => setFilTrans(filTrans === l ? "TODOS" : l)}
                 style={{ ...S.card, padding: "0.75rem 1rem", borderLeft: "3px solid " + lc[l].color, cursor: "pointer",
                          opacity: filTrans === "TODOS" || filTrans === l ? 1 : 0.65,
                          outline: filTrans === l ? "2px solid " + lc[l].color : "none", outlineOffset: "-2px" }}>
              <div style={{ color: lc[l].color, fontWeight: 800, fontSize: "0.9rem" }}>{l}</div>
              <div style={{ color: "#e5e7eb", fontWeight: 700 }}>{total} items</div>
              {pendiente > 0 && <div style={{ color: "#f59e0b", fontSize: "0.68rem", marginTop: "2px" }}>{pendiente} pendiente{pendiente !== 1 ? "s" : ""}</div>}
            </div>
          ))}
        </div>
      )}

      {/* Lista */}
      {lista.length === 0 ? (
        <div style={{ textAlign: "center", padding: "3rem", color: "#4b5563" }}>
          <div style={{ fontSize: "2rem" }}>{seccion === "cobranzas" ? "💰" : "🔄"}</div>
          <p style={{ marginTop: "0.5rem" }}>No hay {seccion === "cobranzas" ? "cobranzas" : "cambios/retiros"} {filEstado === "pendiente" ? "pendientes" : filEstado === "recibido" ? "recibidos" : ""}</p>
        </div>
      ) : (
        <div style={{ display: "grid", gap: "4px" }}>
          {lista.map((e, i) => {
            const recibido = seccion === "cobranzas" ? !!e.cobranzaRecibida : (e.devolucionPendiente ? !!e.devolucionCancelacionRecibida : !!e.retiroRecibido);
            const fecha = seccion === "cobranzas" ? e.cobranzaFecha : (e.devolucionPendiente ? e.devolucionCancelacionFecha : e.retiroFecha);
            const nota = seccion === "cobranzas" ? e.cobranzaNota : e.retiroNota;
            const lci = lc[e.trans];
            return (
              <div key={e.id} style={{ ...S.card, padding: "0.6rem 1rem", display: "flex", alignItems: "flex-start", gap: "0.6rem", flexWrap: "wrap", opacity: recibido ? 0.6 : 1 }}>
                {/* Checkbox recibido */}
                <div style={{ paddingTop: "2px" }}>
                  <Chk checked={recibido} onChange={() => {
                    if(recibido){
                      seccion==="cobranzas"?marcarCobranza(e.id,false):marcarRetiro(e.id,false);
                    } else {
                      setConfirmModal({id:e.id, tipo:seccion==="cobranzas"?"cobranza":"retiro", envio:e});
                    }
                  }} size={18} />
                </div>
                <div style={{ flex: 1, minWidth: "160px" }}>
                  <div style={{ display: "flex", gap: "4px", flexWrap: "wrap", marginBottom: "3px", alignItems: "center" }}>
                    {e.trans && <Bdg label={e.trans} bg={lci?.bg || "#1a1f2e"} t={lci?.color || "#6b7280"} />}
                    {e.turno && <Bdg label={e.turno} bg={TURNO_C[e.turno]?.bg || "#130d2a"} t={TURNO_C[e.turno]?.c || "#a78bfa"} />}
                    {e.fechaVenta && <Bdg label={"V:"+fmtCorta(e.fechaVenta)} bg="#0d1a12" t="#4ade80" />}
                    {e.fecha && <Bdg label={"E:"+fmtCorta(e.fecha)} bg="#0c1628" t="#93c5fd" />}
                    {recibido && <Bdg label={"Recibido" + (fecha ? " " + fmtCorta(fecha) : "") + (seccion==="cobranzas"&&e.cobranzaRecibidaPor ? " · " + e.cobranzaRecibidaPor.nombre : seccion==="retiros"&&e.retiroRecibidoPor ? " · " + e.retiroRecibidoPor.nombre : "")} bg="#041f14" t="#34d399" />}
                  </div>
                  <div style={{ color: "#e5e7eb", fontSize: "0.82rem", lineHeight: 1.35 }}>{e.direccion}</div>
                  <div style={{ display:"flex", gap:"6px", alignItems:"center", marginTop:"3px", flexWrap:"wrap" }}>
                    {e.origen==="ML"
                      ? <span style={{fontWeight:700,fontSize:"0.75rem",color:"#84cc16"}}>{e.nroSeguimiento||e.id}</span>
                      : e.origen==="Tienda Nube"
                        ? <span style={{fontWeight:700,fontSize:"0.75rem",color:"#7dd3fc"}}>#{e.nroOrdenTN}</span>
                        : (e.pvCasoId||e.id?.startsWith("PV"))
                          ? <span style={{fontWeight:700,fontSize:"0.75rem",color:"#c084fc"}}>{e.id}</span>
                          : <span style={{fontWeight:700,fontSize:"0.75rem",color:"#f59e0b"}}>{e.nroOrdenTN?`#${e.nroOrdenTN}`:e.id}</span>
                    }
                    {e.partido&&<span style={{fontSize:"0.72rem",color:"#9ca3af"}}>· {e.partido}</span>}
                  </div>
                  {seccion === "cobranzas" && !!e.cambio && (
                    <div style={{ color: "#ec4899", fontSize: "0.72rem", marginTop: "2px" }}>Cambio: {e.cambio}</div>
                  )}
                  {seccion === "retiros" && e.devolucionPendiente && (
                    <div style={{ color: "#f87171", fontSize: "0.72rem", marginTop: "2px", fontWeight: 600 }}>⚠ Devolución por cancelación (despachado)</div>
                  )}
                  {seccion === "retiros" && !e.devolucionPendiente && (
                    <div style={{ marginTop: "3px" }}>
                      {!!e.cambio && <div style={{ color: "#ec4899", fontSize: "0.72rem" }}>Cambio: {e.cambio}</div>}
                      {e.retiro !== null && <div style={{ color: "#f97316", fontSize: "0.72rem" }}>Retiro: {e.retiro}</div>}
                    </div>
                  )}
                  {nota && <div style={{ color: "#6b7280", fontSize: "0.7rem", fontStyle: "italic", marginTop: "2px" }}>"{nota}"</div>}
                </div>
                <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: "4px", flexShrink: 0 }}>
                  {seccion === "cobranzas" && (
                    <div style={{ color: "#f59e0b", fontWeight: 800, fontSize: "1rem" }}>{fmt(e.cobranza)}</div>
                  )}
                  <button
                    onClick={() => setNotaModal({ id: e.id, tipo: seccion === "cobranzas" ? "cobranzaNota" : "retiroNota", nota: nota || "" })}
                    style={{ ...S.btnSm(false), padding: "2px 8px", fontSize: "0.68rem", color: "#6b7280" }}
                  >
                    {nota ? "ver nota" : "+ nota"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal nota */}
      {notaModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.8)", zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center", padding: "1rem" }}>
          <div style={{ ...S.card, padding: "1.25rem", width: "100%", maxWidth: "380px" }}>
            <h3 style={{ margin: "0 0 0.75rem", fontWeight: 800, fontSize: "0.95rem" }}>Nota</h3>
            <textarea
              autoFocus
              value={notaModal.nota}
              onChange={e => setNotaModal(p => ({ ...p, nota: e.target.value }))}
              placeholder="Escribi una nota opcional..."
              style={{ ...S.input, display: "block", width: "100%", height: "80px", resize: "vertical", marginBottom: "0.75rem" }}
            />
            <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end" }}>
              <button onClick={() => setNotaModal(null)} style={S.btn(false)}>Cancelar</button>
              <button onClick={guardarNota} style={{ ...S.btn(true), background: "linear-gradient(135deg,#6366f1,#8b5cf6)" }}>Guardar</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal confirmación cobranza/retiro ── */}
      {confirmModal&&(
        <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.6)",zIndex:2000,display:"flex",alignItems:"center",justifyContent:"center",padding:"1rem"}}>
          <div style={{background:"#12172a",border:"1px solid #252d40",borderRadius:"12px",padding:"1.4rem 1.5rem",width:"100%",maxWidth:"320px",display:"flex",flexDirection:"column",gap:"1rem"}}>
            <div style={{fontSize:"0.7rem",fontWeight:700,textTransform:"uppercase",letterSpacing:"0.06em",color:confirmModal.tipo==="cobranza"?"#f59e0b":"#f97316"}}>
              {confirmModal.tipo==="cobranza"?"Confirmar cobro recibido":"Confirmar retiro recibido"}
            </div>
            <div style={{display:"flex",flexDirection:"column",gap:"6px"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline"}}>
                <span style={{fontSize:"0.62rem",color:"#4b5563",fontWeight:700,textTransform:"uppercase"}}>Dirección</span>
                <span style={{fontSize:"0.82rem",color:"#e2e8f0",fontWeight:600,maxWidth:"200px",textAlign:"right"}}>{confirmModal.envio.direccion}</span>
              </div>
              {confirmModal.envio.trans&&(
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline"}}>
                  <span style={{fontSize:"0.62rem",color:"#4b5563",fontWeight:700,textTransform:"uppercase"}}>Logística</span>
                  <span style={{fontSize:"0.82rem",fontWeight:700,color:lc[confirmModal.envio.trans]?.color||"#9ca3af"}}>{confirmModal.envio.trans}</span>
                </div>
              )}
              <div style={{borderTop:"1px solid #1a2640",marginTop:"4px",paddingTop:"8px",display:"flex",justifyContent:"space-between",alignItems:"baseline"}}>
                <span style={{fontSize:"0.62rem",color:"#4b5563",fontWeight:700,textTransform:"uppercase"}}>{confirmModal.tipo==="cobranza"?"Monto":"Retira"}</span>
                {confirmModal.tipo==="cobranza"
                  ?<span style={{fontSize:"1.3rem",color:"#f59e0b",fontWeight:800}}>${Math.round(confirmModal.envio.cobranza||0).toLocaleString("es-AR")}</span>
                  :<span style={{fontSize:"0.85rem",color:"#f97316",fontWeight:700,maxWidth:"200px",textAlign:"right"}}>{confirmModal.envio.devolucionPendiente?"Devolución por cancelación":(confirmModal.envio.retiro||confirmModal.envio.cambio||"—")}</span>
                }
              </div>
            </div>
            <div style={{display:"flex",gap:"8px"}}>
              <button onClick={()=>setConfirmModal(null)} style={{...S.btn(false),flex:1}}>Cancelar</button>
              <button onClick={()=>{
                confirmModal.tipo==="cobranza"?marcarCobranza(confirmModal.id,true):marcarRetiro(confirmModal.id,true);
                setConfirmModal(null);
              }} style={{flex:2,padding:"0.5rem",borderRadius:"8px",fontWeight:700,fontSize:"0.82rem",cursor:"pointer",
                background:confirmModal.tipo==="cobranza"?"#0d2b0d":"#1c0d00",
                color:confirmModal.tipo==="cobranza"?"#4ade80":"#f97316",
                border:confirmModal.tipo==="cobranza"?"1px solid #1a4a1a":"1px solid #3d1f00"
              }}>
                {confirmModal.tipo==="cobranza"?"Confirmar cobro":"Confirmar retiro"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
// TAB LOCALIDADES — ver, editar y agregar CP → Partido
// ════════════════════════════════════════════════════════════════════
const CP_P_INIT = {"1601":"La Plata","1607":"San Isidro","1608":"Tigre","1609":"San Isidro","1610":"Tigre","1611":"Tigre","1612":"Malvinas Argentinas","1613":"Malvinas Argentinas","1614":"Malvinas Argentinas","1615":"Malvinas Argentinas","1616":"Malvinas Argentinas","1617":"Tigre","1618":"Tigre","1619":"Escobar","1620":"Escobar","1621":"Tigre","1622":"Escobar","1623":"Escobar","1624":"Tigre","1625":"Escobar","1626":"Escobar","1627":"Escobar","1628":"Escobar","1629":"Pilar","1630":"Pilar","1631":"Pilar","1632":"Pilar","1633":"Pilar","1634":"Pilar","1635":"Pilar","1636":"Vicente Lopez","1637":"Vicente Lopez","1638":"Vicente Lopez","1640":"San Isidro","1641":"San Isidro","1642":"San Isidro","1643":"San Isidro","1644":"San Fernando","1645":"San Fernando","1646":"San Fernando","1647":"Zarate","1648":"Tigre","1649":"San Fernando","1650":"San Martin","1651":"San Martin","1653":"San Martin","1655":"San Martin","1657":"San Martin","1659":"San Miguel","1660":"Jose C Paz","1661":"San Miguel","1662":"San Miguel","1663":"San Miguel","1664":"Pilar","1665":"Jose C Paz","1666":"Jose C Paz","1667":"Pilar","1669":"Pilar","1670":"Tigre","1671":"Tigre","1672":"San Martin","1674":"Tres de Febrero","1675":"Tres de Febrero","1676":"Tres de Febrero","1678":"Tres de Febrero","1682":"Tres de Febrero","1683":"Tres de Febrero","1684":"Moron","1685":"Moron","1686":"Hurlingham","1687":"Tres de Febrero","1688":"Hurlingham","1689":"La Matanza Norte","1692":"Tres de Febrero","1702":"Tres de Febrero","1703":"Tres de Febrero","1704":"La Matanza Norte","1706":"Moron","1707":"Moron","1708":"Moron","1712":"Moron","1713":"Ituzaingo","1714":"Ituzaingo","1715":"Ituzaingo","1716":"Merlo","1718":"Merlo","1721":"Merlo","1722":"Merlo","1723":"Merlo","1724":"Merlo","1727":"Marcos Paz","1736":"Moreno","1738":"Moreno","1740":"Moreno","1742":"Moreno","1743":"Moreno","1744":"Moreno","1745":"Moreno","1746":"Moreno","1748":"Gral. Rodriguez","1749":"Gral. Rodriguez","1751":"La Matanza Norte","1752":"La Matanza Norte","1753":"La Matanza Norte","1754":"La Matanza Norte","1755":"La Matanza Norte","1757":"La Matanza Sur","1758":"La Matanza Sur","1759":"La Matanza Sur","1761":"La Matanza Norte","1763":"La Matanza Sur","1764":"La Matanza Sur","1765":"La Matanza Sur","1766":"La Matanza Norte","1768":"La Matanza Norte","1770":"La Matanza Norte","1771":"La Matanza Norte","1772":"La Matanza Norte","1774":"La Matanza Norte","1778":"La Matanza Norte","1785":"La Matanza Norte","1786":"La Matanza Sur","1801":"Ezeiza","1802":"Ezeiza","1803":"Ezeiza","1804":"Ezeiza","1805":"Esteban Echeverria","1806":"Ezeiza","1807":"Ezeiza","1808":"Canuelas","1812":"Canuelas","1813":"Ezeiza","1814":"Canuelas","1815":"Canuelas","1816":"Canuelas","1821":"Lomas de Zamora","1822":"Lanus","1823":"Lanus","1824":"Lanus","1825":"Lanus","1826":"Lanus","1827":"Lomas de Zamora","1828":"Lomas de Zamora","1829":"Lomas de Zamora","1831":"Lomas de Zamora","1832":"Lomas de Zamora","1833":"Lomas de Zamora","1834":"Lomas de Zamora","1835":"Lomas de Zamora","1836":"Lomas de Zamora","1837":"Berazategui","1838":"Esteban Echeverria","1839":"Esteban Echeverria","1840":"Quilmes","1841":"Esteban Echeverria","1842":"Esteban Echeverria","1843":"Almirante Brown","1844":"Almirante Brown","1845":"Almirante Brown","1846":"Almirante Brown","1847":"Almirante Brown","1848":"Almirante Brown","1849":"Almirante Brown","1851":"Almirante Brown","1852":"Almirante Brown","1853":"Florencio Varela","1854":"Almirante Brown","1855":"Almirante Brown","1856":"Almirante Brown","1858":"Presidente Peron","1859":"Florencio Varela","1860":"Berazategui","1861":"Berazategui","1862":"Presidente Peron","1863":"Florencio Varela","1864":"San Vicente","1865":"San Vicente","1867":"Florencio Varela","1868":"Avellaneda","1869":"Avellaneda","1870":"Avellaneda","1871":"Avellaneda","1872":"Avellaneda","1873":"Avellaneda","1874":"Avellaneda","1875":"Avellaneda","1876":"Quilmes","1877":"Quilmes","1878":"Quilmes","1879":"Quilmes","1880":"Berazategui","1881":"Quilmes","1882":"Quilmes","1883":"Quilmes","1884":"Berazategui","1885":"Berazategui","1886":"Berazategui","1887":"Florencio Varela","1888":"Florencio Varela","1889":"Florencio Varela","1890":"Berazategui","1891":"Florencio Varela","1893":"Berazategui","1894":"La Plata","1895":"La Plata","1896":"La Plata","1897":"La Plata","1900":"La Plata","1901":"La Plata","1902":"La Plata","1903":"La Plata","1904":"La Plata","1905":"La Plata","1906":"La Plata","1907":"La Plata","1908":"La Plata","1909":"La Plata","1910":"La Plata","1912":"La Plata","1914":"La Plata","1923":"Berisso","1924":"Berisso","1925":"Ensenada","1926":"Ensenada","1927":"Ensenada","1929":"Berisso","1931":"Ensenada","1984":"San Vicente","2800":"Zarate","2801":"Zarate","2802":"Zarate","2804":"Campana","2805":"Campana","2806":"Zarate","2808":"Zarate","2812":"Campana","2814":"Ex.de la Cruz","2816":"Campana","6700":"Lujan","6701":"Lujan","6702":"Lujan","6703":"Ex.de la Cruz","6706":"Lujan","6708":"Lujan","6712":"Lujan"};


// Utilidad compartida: clave normalizada de cliente
function mkClienteKey(nombre){
  return (nombre||"").toLowerCase().trim().replace(/\s+/g,"_")||null;
}

// Saldo de un envío = deuda - pagado, tolerando diferencias de centavos (redondeo).
// Si la diferencia es menor a $1 se considera saldado (evita pedidos "pendientes" eternos
// por un desajuste de centavos entre el importe cargado y el pago registrado).
function saldoTolerante(monto,pagado){
  const s=(monto||0)-(pagado||0);
  return s>0.99?s:0;
}

// ════════════════════════════════════════════════════════════════════
// TAB CUENTAS CORRIENTES
// ════════════════════════════════════════════════════════════════════
function TabCtasCtes({envios,lc,sesion=null,pagosInicial=[],facturaClientes={},setFacturaCliente=()=>{}}){
  const pagos=pagosInicial; // real-time desde App(), sin listener duplicado
  const loadingPagos=false;
  const [vistaCliente,setVistaCliente]=useState(null);
  const [filtro,setFiltro]=useState("deuda");
  const [busqueda,setBusqueda]=useState("");
  const [sortCC,setSortCC]=useState({col:"saldo",dir:"desc"});
  const [modalPago,setModalPago]=useState(null);
  const [limites,setLimites]=useState({});
  const [telefonosCC,setTelefonosCC]=useState({}); // teléfono de contacto propio de la cuenta corriente, por cliente
  const [loadingLim,setLoadingLim]=useState(true);
  const [syncPagos,setSyncPagos]=useState(null); // null | "confirm" | "cargando" | {actualizados, pendientes, errores, detalle}
  const [syncDetalleOpen,setSyncDetalleOpen]=useState(false);
  const [borrandoPago,setBorrandoPago]=useState(null);
  const [pagoExpandido,setPagoExpandido]=useState(null); // id del pago con detalle visible
  const [mostrarTodosEnvios,setMostrarTodosEnvios]=useState(false);
  const [ccDesde,setCcDesde]=useState(""); // filtro por período (fecha del pedido); vacío = sin límite
  const [ccHasta,setCcHasta]=useState("");
  const [renombrando,setRenombrando]=useState(null); // null | {key, nombre, nuevoNombre}
  const [renombrandoLoading,setRenombrandoLoading]=useState(false);

  const ejecutarRenombre=async()=>{
    if(!renombrando||!renombrando.nuevoNombre.trim())return;
    setRenombrandoLoading(true);
    try{
      const nuevoNombre=renombrando.nuevoNombre.trim();
      // Buscar todos los envíos del cliente en el historial cargado
      const afectados=(enviosLocalesCC||envios).filter(e=>getClienteKey(e)===renombrando.key);
      // Actualizar en Firestore en lotes de 500
      const CHUNK=500;
      for(let i=0;i<afectados.length;i+=CHUNK){
        const batch=writeBatch(db);
        afectados.slice(i,i+CHUNK).forEach(e=>batch.update(doc(db,"envios",e.id),{clienteNombre:nuevoNombre}));
        await batch.commit();
      }
      // Actualizar copia local
      if(enviosLocalesCC){
        setEnviosLocalesCC(prev=>prev.map(e=>getClienteKey(e)===renombrando.key?{...e,clienteNombre:nuevoNombre}:e));
      }
      mostrarToast(`✓ ${afectados.length} pedidos renombrados a "${nuevoNombre}"`);
      setRenombrando(null);
    }catch(err){
      mostrarToast("⚠ Error al renombrar: "+err.message);
    }
    setRenombrandoLoading(false);
  };

  const [enviosLocalesCC,setEnviosLocalesCC]=useState(null);
  const [loadingHistCC,setLoadingHistCC]=useState(false);
  // Merge: envios (real-time, últimos 60 días) tiene prioridad sobre enviosLocalesCC (historial estático)
  // Así el sync de pagos actualiza la UI correctamente sin perder el historial completo
  const enviosEfectivos=useMemo(()=>{
    if(!enviosLocalesCC)return envios;
    const liveMap=new Map(envios.map(e=>[e.id,e]));
    return enviosLocalesCC.map(e=>liveMap.get(e.id)||e);
  },[envios,enviosLocalesCC]);
  const cargarHistorialCC=async()=>{
    setLoadingHistCC(true);
    try{const snap=await getDocs(collection(db,"envios"));setEnviosLocalesCC(snap.docs.map(d=>({...d.data(),id:d.id})));}
    catch(e){console.error(e);}
    setLoadingHistCC(false);
  };

  useEffect(()=>{setMostrarTodosEnvios(false);},[vistaCliente]);
  useEffect(()=>{cargarHistorialCC();},[]);

  const eliminarPago=async(id)=>{
    if(!window.confirm("¿Eliminar este pago? No se puede deshacer."))return;
    setBorrandoPago(id);
    try{await deleteDoc(doc(db,"pagosCC",id));}catch(e){alert("Error al eliminar el pago.");}
    setBorrandoPago(null);
  };

  const sincronizarPagosTN=async()=>{
    setSyncPagos("confirm");
  };
  const confirmarSync=async()=>{
    setSyncPagos("cargando");
    setSyncDetalleOpen(false);
    try{
      const resp=await apiFetch("/api/sync-pagos-pendientes",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({})});
      const d=await resp.json();
      setSyncPagos(d);
    }catch(e){
      setSyncPagos({error:e.message});
    }
  };

  useEffect(()=>{
    const unsub=onSnapshot(doc(db,"config","ctasCtes"),snap=>{
      if(snap.exists()){setLimites(snap.data().limites||{});setTelefonosCC(snap.data().telefonos||{});}
      setLoadingLim(false);
    });
    return()=>unsub();
  },[]);

  const setTelefonoCC=(key,tel)=>{
    const t=String(tel||"").trim();
    if((telefonosCC[key]||"")===t)return;
    const next={...telefonosCC};
    if(t)next[key]=t;else delete next[key];
    setTelefonosCC(next);
    setDoc(doc(db,"config","ctasCtes"),{telefonos:next},{merge:true}).catch(console.error);
  };
  const setLimiteCliente=(key,dias)=>{
    const next={...limites,[key]:parseInt(dias)||15};
    setLimites(next);
    setDoc(doc(db,"config","ctasCtes"),{limites:next},{merge:true}).catch(console.error);
  };

  // Derivar clienteKey normalizado (usa helper de módulo)
  const getClienteKey=(e)=>mkClienteKey(e.clienteNombre)||"sin_nombre_"+e.id;
  const getClienteNombre=(e)=>e.clienteNombre||"Sin nombre ("+e.id.slice(-6)+")";

  // Calcular deuda de cada envio
  const getDeudaEnvio=(e)=>{
    if(e.estado==="cancelado")return null;
    // Cobranza activa tiene prioridad máxima: si hay monto a cobrar por logística, siempre es Efectivo
    // independientemente de esCC o pagoEstado (evita que el CC manual pise un pedido COD)
    if(e.cobranza>0&&!e.cobranzaRecibida)return{monto:e.cobranza,tipo:"Efectivo",logistica:e.trans||""};
    if(e.pagoEstado==="cuenta_corriente"&&!e.cobranzaRecibida){const monto=e.importeCC>0?e.importeCC:(e.cobranza>0?e.cobranza:e.importeOrden);if(monto>0)return{monto,tipo:"TN CC",logistica:e.trans||""};}
    if(e.esCC&&e.importeCC>0&&!e.cobranzaRecibida)return{monto:e.importeCC,tipo:"Manual CC",logistica:e.trans||""};
    return null;
  };

  // Agrupar envios con deuda por cliente — tres mapas: combinado (para métricas), logística y CC
  const clientesMap={};
  const clientesMapLog={}; // Efectivo/COD
  const clientesMapCC={};  // TN CC / Manual CC
  const addToMap=(map,e,deuda)=>{
    const key=getClienteKey(e);
    if(!map[key])map[key]={key,nombre:getClienteNombre(e),envios:[],deudaTotal:0,logisticas:new Set(),fechaMin:e.fecha||""};
    map[key].envios.push({...e,_deuda:deuda});
    map[key].deudaTotal+=deuda.monto;
    if(deuda.logistica)map[key].logisticas.add(deuda.logistica);
    if(e.fecha&&e.fecha<map[key].fechaMin)map[key].fechaMin=e.fecha;
  };
  enviosEfectivos.forEach(e=>{
    const fe=e.fecha||e.fechaVenta||"";
    if(ccDesde&&(!fe||fe<ccDesde))return;
    if(ccHasta&&(!fe||fe>ccHasta))return;
    const deuda=getDeudaEnvio(e);
    if(!deuda)return;
    addToMap(clientesMap,e,deuda);
    if(deuda.tipo==="Efectivo")addToMap(clientesMapLog,e,deuda);
    else addToMap(clientesMapCC,e,deuda);
  });

  // Calcular pagos por cliente
  const pagosPorCliente={};
  pagos.forEach(p=>{
    if(!pagosPorCliente[p.clienteKey])pagosPorCliente[p.clienteKey]=0;
    pagosPorCliente[p.clienteKey]+=p.monto||0;
  });

  // Calcular antiguedad en dias
  const diasDeuda=(fechaMin)=>{
    if(!fechaMin)return 0;
    const hoy=new Date();hoy.setHours(0,0,0,0);
    const f=new Date(fechaMin+"T00:00:00");
    return Math.max(0,Math.round((hoy-f)/(1000*60*60*24)));
  };

  // Helper: calcular pago atribuido a un envío específico
  const calcPagEnvio=(envioId)=>pagos.filter(p=>p.envioIds?.includes(envioId)).reduce((s,p)=>{
    if(p.montosPorEnvio)return s+(p.montosPorEnvio[envioId]||0);
    if((p.envioIds?.length||0)===1)return s+(p.monto||0);
    return s;
  },0);

  // Helper para construir lista de clientes con saldo desde cualquier mapa
  const buildClientes=(map)=>Object.values(map).map(c=>{
    const cobradoTotal=pagosPorCliente[c.key]||0;
    let saldo=0,cobradoConSaldo=0,pendienteCount=0,fechaMinPendiente="";
    c.envios.forEach(e=>{
      const pagEnvio=calcPagEnvio(e.id);
      const saldoE=saldoTolerante(e._deuda?.monto,pagEnvio);
      saldo+=saldoE;
      if(saldoE>0){
        pendienteCount++;
        cobradoConSaldo+=((e._deuda?.monto||0)-saldoE);
        const fe=e.fecha||e.fechaVenta||"";
        if(fe&&(!fechaMinPendiente||fe<fechaMinPendiente))fechaMinPendiente=fe;
      }
    });
    const cobrado=c.deudaTotal-saldo;
    const diasReal=diasDeuda(fechaMinPendiente||c.fechaMin);
    return{...c,cobrado,cobradoConSaldo,cobradoTotal,pendienteCount,saldo,dias:diasReal,limite:limites[c.key]||15,logisticas:[...c.logisticas]};
  });

  // Lista de clientes con saldo (combinada para métricas, separada para las tablas)
  const clientes=buildClientes(clientesMap);
  const clientesLog=buildClientes(clientesMapLog);
  const clientesCC=buildClientes(clientesMapCC);

  const fmt=(n)=>"$"+Math.round(n).toLocaleString("es-AR");
  const hoy=new Date();hoy.setHours(0,0,0,0);

  // Lista combinada para métricas del top (sin duplicar sort)
  const clientesFiltrados=clientes.filter(c=>{
    if(filtro==="deuda"&&c.saldo===0)return false;
    if(filtro==="vencidos"&&c.dias<c.limite)return false;
    if(filtro==="saldados"&&c.saldo>0)return false;
    if(filtro==="fc_pend"&&!(facturaClientes[c.key]&&c.envios.some(e=>e.trans&&!e.nroFactura&&e.estado!=="cancelado")))return false;
    if(busqueda){const palabras=norm(busqueda).split(/\s+/).filter(Boolean);const haystack=norm([c.nombre,...c.envios.flatMap(e=>[e.direccion,e.localidad,e.partido,e.cp,String(e.nroOrdenTN||""),e.nroSeguimiento,String(e.nroVentaML||""),e.id,e.clienteNombre,String(e.nroFactura||"")].filter(Boolean))].join(" "));const ok=palabras.every(p=>haystack.includes(p));if(!ok)return false;}
    return true;
  });

  // Filtrar y ordenar cada sección por separado (así un cliente con historial mixto no aparece duplicado)
  const aplicarFiltroSort=(lista)=>lista.filter(c=>{
    if(filtro==="deuda"&&c.saldo===0)return false;
    if(filtro==="vencidos"&&c.dias<c.limite)return false;
    if(filtro==="saldados"&&c.saldo>0)return false;
    if(filtro==="fc_pend"&&!(facturaClientes[c.key]&&c.envios.some(e=>e.trans&&!e.nroFactura&&e.estado!=="cancelado")))return false;
    if(busqueda){const palabras=norm(busqueda).split(/\s+/).filter(Boolean);const haystack=norm([c.nombre,...c.envios.flatMap(e=>[e.direccion,e.localidad,e.partido,e.cp,String(e.nroOrdenTN||""),e.nroSeguimiento,String(e.nroVentaML||""),e.id,e.clienteNombre,String(e.nroFactura||"")].filter(Boolean))].join(" "));const ok=palabras.every(p=>haystack.includes(p));if(!ok)return false;}
    return true;
  }).sort((a,b)=>{
    const {col,dir}=sortCC;
    let va,vb;
    if(col==="nombre"){va=a.nombre.toLowerCase();vb=b.nombre.toLowerCase();}
    else if(col==="deudaTotal"){va=a.deudaTotal;vb=b.deudaTotal;}
    else if(col==="cobrado"){va=a.cobradoConSaldo;vb=b.cobradoConSaldo;}
    else if(col==="saldo"){va=a.saldo;vb=b.saldo;}
    else if(col==="dias"){va=a.dias;vb=b.dias;}
    else{va=a.saldo;vb=b.saldo;}
    if(va<vb)return dir==="asc"?-1:1;
    if(va>vb)return dir==="asc"?1:-1;
    return 0;
  });
  const clientesFiltradosLog=aplicarFiltroSort(clientesLog);
  const clientesFiltradosCC=aplicarFiltroSort(clientesCC);

  // Metricas globales
  const deudaTotal=clientesFiltrados.reduce((s,c)=>s+c.saldo,0);
  const vencidosTotal=clientesFiltrados.filter(c=>c.dias>=c.limite&&c.saldo>0).reduce((s,c)=>s+c.saldo,0);
  const cobradoMes=(()=>{
    const inicio=new Date();inicio.setDate(1);inicio.setHours(0,0,0,0);
    const keysFil=new Set(clientesFiltrados.map(c=>c.key));
    return pagos.filter(p=>{const f=p.creadoEn?.toDate?.();return f&&f>=inicio&&keysFil.has(p.clienteKey);}).reduce((s,p)=>s+(p.monto||0),0);
  })();
  const clientesActivos=clientesFiltrados.filter(c=>c.saldo>0).length;

  if(loadingPagos||loadingLim)return<div style={{padding:"2rem",color:"#6b7280",textAlign:"center"}}>Cargando cuentas corrientes...</div>;

  // Vista detalle de cliente
  if(vistaCliente){
    const c=clientes.find(cl=>cl.key===vistaCliente);
    if(!c)return null;
    const pagosCli=pagos.filter(p=>p.clienteKey===c.key).sort((a,b)=>b.creadoEn?.toDate?.()-(a.creadoEn?.toDate?.())||0);
    return(
      <div style={{maxWidth:"820px"}}>
        <button onClick={()=>setVistaCliente(null)} style={{...S.btn(false),marginBottom:"1rem",fontSize:"0.78rem"}}>← Volver</button>
        <div style={{...S.card,padding:"1rem 1.25rem",marginBottom:"1rem"}}>
          <div style={{display:"flex",alignItems:"flex-start",justifyContent:"space-between",flexWrap:"wrap",gap:"0.5rem",marginBottom:"0.75rem"}}>
            <div>
              <div style={{display:"flex",alignItems:"center",gap:"0.5rem",flexWrap:"wrap"}}>
                <div style={{fontWeight:800,fontSize:"1rem",color:"#e5e7eb"}}>{c.nombre}</div>
                <button onClick={()=>setRenombrando({key:c.key,nombre:c.nombre,nuevoNombre:c.nombre})} style={{...S.btnSm(false,"#6366f1"),fontSize:"0.68rem",padding:"2px 8px"}}>✏ Renombrar</button>
              </div>
              {renombrando?.key===c.key&&(
                <div style={{marginTop:"0.5rem",display:"flex",alignItems:"center",gap:"0.5rem",flexWrap:"wrap"}}>
                  <input value={renombrando.nuevoNombre} onChange={ev=>setRenombrando(p=>({...p,nuevoNombre:ev.target.value}))} style={{...S.input,width:"260px",padding:"4px 8px",fontSize:"0.8rem"}} placeholder="Nuevo nombre del cliente" autoFocus/>
                  <button onClick={ejecutarRenombre} disabled={renombrandoLoading||!renombrando.nuevoNombre.trim()||renombrando.nuevoNombre.trim()===c.nombre} style={{...S.btnSm(true,"#10b981"),fontSize:"0.72rem"}}>{renombrandoLoading?"⏳ Guardando...":"✓ Confirmar"}</button>
                  <button onClick={()=>setRenombrando(null)} style={{...S.btnSm(false,"#ef4444"),fontSize:"0.72rem"}}>✕</button>
                  <span style={{fontSize:"0.68rem",color:"#f59e0b"}}>⚠ Cambia el nombre en todos los pedidos de este cliente</span>
                </div>
              )}
              <div style={{fontSize:"0.72rem",color:"#6b7280",marginTop:"4px"}}>
                {c.logisticas.length>0&&<span>Logisticas: {c.logisticas.join(", ")} · </span>}
                Limite alerta: <input type="number" min="1" max="90" value={c.limite} onChange={ev=>setLimiteCliente(c.key,ev.target.value)} style={{...S.input,width:"48px",padding:"1px 6px",fontSize:"0.72rem",height:"20px",display:"inline-block"}}/> días
              </div>
              {(()=>{
                const telCli=(c.envios||[]).map(e=>e.telefono).find(t=>t&&String(t).trim())||"";
                const telCC=telefonosCC[c.key]||"";
                return(
                  <div style={{fontSize:"0.72rem",color:"#6b7280",marginTop:"4px",display:"flex",alignItems:"center",gap:"6px",flexWrap:"wrap"}}>
                    📞 Teléfono de contacto:
                    <input key={c.key+"|"+telCC} defaultValue={telCC} placeholder={telCli||"Sin teléfono"} onBlur={ev=>setTelefonoCC(c.key,ev.target.value)} onKeyDown={ev=>{if(ev.key==="Enter")ev.target.blur();}} style={{...S.input,width:"170px",padding:"1px 6px",fontSize:"0.72rem",height:"20px",display:"inline-block"}}/>
                    {(telCC||telCli)&&<button title="Copiar teléfono" onClick={ev=>{const btn=ev.currentTarget;const num=telCC||telCli;const ok=()=>{btn.textContent="✓ Copiado";setTimeout(()=>{btn.textContent="📋 Copiar";},1500);};try{navigator.clipboard.writeText(String(num)).then(ok,()=>alert("No se pudo copiar. Teléfono: "+num));}catch(e){alert("No se pudo copiar. Teléfono: "+num);}}} style={{...S.btnSm(false,"#38bdf8"),fontSize:"0.62rem",padding:"0 8px",height:"18px"}}>📋 Copiar</button>}
                    {telCC
                      ?<>{telCli&&telCC!==telCli&&<span>· del cliente: {telCli}</span>}<button onClick={()=>setTelefonoCC(c.key,"")} style={{...S.btnSm(false),fontSize:"0.62rem",padding:"0 6px",height:"18px"}}>Usar el del cliente</button></>
                      :<span>{telCli?"(usa el del cliente)":""}</span>}
                  </div>
                );
              })()}
            </div>
            <div style={{display:"flex",gap:"0.75rem",flexWrap:"wrap",alignItems:"flex-end"}}>
              <div style={{textAlign:"right"}}>
                <div style={{fontSize:"0.62rem",color:"#6b7280",textTransform:"uppercase",fontWeight:700}}>Total pedidos</div>
                <div style={{fontSize:"0.85rem",fontWeight:600,color:"#6b7280"}}>{fmt(c.deudaTotal)}</div>
              </div>
              <div style={{textAlign:"right"}}>
                <div style={{fontSize:"0.62rem",color:"#6b7280",textTransform:"uppercase",fontWeight:700}}>Cobrado</div>
                <div style={{fontSize:"0.85rem",fontWeight:600,color:"#10b981"}}>{fmt(c.cobrado)}</div>
              </div>
              <div style={{textAlign:"right"}}>
                <div style={{fontSize:"0.62rem",color:"#6b7280",textTransform:"uppercase",fontWeight:700}}>Pendiente</div>
                <div style={{fontSize:"1.25rem",fontWeight:800,color:c.saldo>0?"#ef4444":"#10b981"}}>{fmt(c.saldo)}</div>
              </div>
            </div>
          </div>
          <button onClick={()=>setModalPago({clienteKey:c.key,clienteNombre:c.nombre,saldoPendiente:c.saldo})} disabled={c.saldo===0} style={{...S.btn(true),background:"linear-gradient(135deg,#10b981,#059669)",padding:"0.4rem 1rem",fontSize:"0.8rem",opacity:c.saldo===0?0.4:1}}>Registrar pago</button>
        </div>

        {/* Pedidos con saldo / todos */}
        {(()=>{
          // Calcular saldo por envio para filtrar
          const enviosConSaldo=c.envios.map(e=>{
            const pagEnvio=calcPagEnvio(e.id);
            return{...e,_saldoEnvio:saldoTolerante(e._deuda?.monto,pagEnvio)};
          }).filter(e=>e._saldoEnvio>0);

          // Todos los pedidos del cliente (incluyendo sin deuda)
          const todosEnviosCliente=enviosEfectivos.filter(e=>getClienteKey(e)===c.key).sort((a,b)=>(b.fechaVenta||b.fecha||"").localeCompare(a.fechaVenta||a.fecha||""));

          const listaDeuda=mostrarTodosEnvios?null:enviosConSaldo;
          const listaTodos=mostrarTodosEnvios?todosEnviosCliente:null;

          return(
            <div style={{...S.card,marginBottom:"1rem",overflow:"hidden"}}>
              <div style={{padding:"0.6rem 1rem",background:"#12172a",borderBottom:"1px solid #1e2535",display:"flex",alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",gap:"0.5rem"}}>
                <span style={{fontSize:"0.72rem",fontWeight:700,color:"#6b7280",textTransform:"uppercase"}}>
                  {mostrarTodosEnvios?"Historial de pedidos":"Pedidos con saldo"}
                  {!mostrarTodosEnvios&&enviosConSaldo.length===0&&<span style={{color:"#10b981",marginLeft:"8px"}}>✓ todo cobrado</span>}
                </span>
                <div style={{display:"flex",gap:"4px"}}>
                  <button onClick={()=>setMostrarTodosEnvios(false)} style={{...S.btnSm(!mostrarTodosEnvios,"#ef4444"),fontSize:"0.65rem",padding:"2px 8px"}}>Con saldo</button>
                  <button onClick={()=>setMostrarTodosEnvios(true)} style={{...S.btnSm(mostrarTodosEnvios,"#6366f1"),fontSize:"0.65rem",padding:"2px 8px"}}>Todos ({todosEnviosCliente.length})</button>
                </div>
              </div>

              {!mostrarTodosEnvios&&(
                enviosConSaldo.length===0
                  ?<div style={{padding:"1rem",textAlign:"center",color:"#10b981",fontSize:"0.8rem"}}>Sin pedidos con saldo pendiente</div>
                  :enviosConSaldo.map((e,i)=>(
                    <div key={e.id} style={{padding:"0.65rem 1rem",borderBottom:i<enviosConSaldo.length-1?"1px solid #1a1f2e":"none",display:"flex",gap:"0.75rem",alignItems:"center",flexWrap:"wrap"}}>
                      <div style={{flex:1,minWidth:"200px"}}>
                        <div style={{fontSize:"0.82rem",color:"#d1d5db",fontWeight:500}}>{e.direccion?.slice(0,60)}</div>
                        <div style={{fontSize:"0.68rem",color:"#4b5563",marginTop:"2px"}}>
                          {e.nroOrdenTN?<span style={{color:"#7dd3fc",fontWeight:700}}>#{e.nroOrdenTN}</span>:<span>ID {e.id.slice(-8)}</span>}{e.fechaVenta?<span> · Venta: {fmtCorta(e.fechaVenta)}</span>:null}{e.fecha?<span> · Envio: {fmtCorta(e.fecha)}</span>:null}
                          {e.trans&&<span style={{marginLeft:"6px",padding:"1px 6px",background:lc[e.trans]?.color+"22",color:lc[e.trans]?.color,borderRadius:"4px",fontSize:"0.65rem",fontWeight:700}}>{e.trans}</span>}
                          {e.nroFactura&&<span style={{marginLeft:"6px",padding:"1px 7px",background:"#130d2a",color:"#c4b5fd",borderRadius:"4px",fontSize:"0.65rem",fontWeight:600,border:"1px solid #4c1d95",fontFamily:"monospace"}}>FC {e.nroFactura}</span>}
                        </div>
                      </div>
                      <div style={{display:"flex",gap:"0.75rem",alignItems:"center",flexWrap:"wrap"}}>
                        <span style={{fontSize:"0.7rem",padding:"2px 8px",background:e._deuda.tipo==="Efectivo"?"#1c0f00":"#130d2a",color:e._deuda.tipo==="Efectivo"?"#f59e0b":"#a78bfa",borderRadius:"4px",border:"1px solid "+(e._deuda.tipo==="Efectivo"?"#78350f":"#6d28d9")}}>{e._deuda.tipo}</span>
                        <div style={{textAlign:"right"}}>
                          <div style={{fontSize:"0.62rem",color:"#6b7280"}}>Importe</div>
                          <div style={{fontWeight:700,color:"#f59e0b"}}>{fmt(e._deuda.monto)}</div>
                        </div>
                        <div style={{textAlign:"right"}}>
                          <div style={{fontSize:"0.62rem",color:"#6b7280"}}>Saldo</div>
                          <div style={{fontWeight:700,color:e._saldoEnvio>0?"#ef4444":"#10b981"}}>{fmt(e._saldoEnvio)}</div>
                        </div>
                      </div>
                    </div>
                  ))
              )}

              {mostrarTodosEnvios&&(
                todosEnviosCliente.length===0
                  ?<div style={{padding:"1rem",textAlign:"center",color:"#6b7280",fontSize:"0.8rem"}}>Sin pedidos registrados</div>
                  :todosEnviosCliente.map((e,i)=>{
                    const deuda=getDeudaEnvio(e);
                    const pagEnvio=deuda?calcPagEnvio(e.id):0;
                    const saldoE=deuda?saldoTolerante(deuda.monto,pagEnvio):0;
                    const esCancelado=e.estado==="cancelado";
                    return(
                      <div key={e.id} style={{padding:"0.6rem 1rem",borderBottom:i<todosEnviosCliente.length-1?"1px solid #1a1f2e":"none",display:"flex",gap:"0.75rem",alignItems:"center",flexWrap:"wrap",opacity:esCancelado?0.45:1}}>
                        <div style={{flex:1,minWidth:"200px"}}>
                          <div style={{fontSize:"0.8rem",color:"#d1d5db",fontWeight:500,textDecoration:esCancelado?"line-through":"none"}}>{e.direccion?.slice(0,60)}</div>
                          <div style={{fontSize:"0.67rem",color:"#4b5563",marginTop:"2px"}}>
                            {e.nroOrdenTN?<span style={{color:"#7dd3fc",fontWeight:700}}>#{e.nroOrdenTN}</span>:<span>ID {e.id.slice(-8)}</span>}{e.fechaVenta?<span> · Venta: {fmtCorta(e.fechaVenta)}</span>:null}{e.fecha?<span> · Envio: {fmtCorta(e.fecha)}</span>:null}
                            {e.trans&&<span style={{marginLeft:"6px",padding:"1px 6px",background:lc[e.trans]?.color+"22",color:lc[e.trans]?.color,borderRadius:"4px",fontSize:"0.62rem",fontWeight:700}}>{e.trans}</span>}
                          </div>
                        </div>
                        <div style={{display:"flex",gap:"0.5rem",alignItems:"center"}}>
                          {deuda?(
                            <>
                              <span style={{fontSize:"0.68rem",padding:"1px 6px",background:deuda.tipo==="Efectivo"?"#1c0f00":"#130d2a",color:deuda.tipo==="Efectivo"?"#f59e0b":"#a78bfa",borderRadius:"4px",border:"1px solid "+(deuda.tipo==="Efectivo"?"#78350f":"#6d28d9")}}>{deuda.tipo}</span>
                              <div style={{textAlign:"right"}}>
                                <div style={{fontSize:"0.6rem",color:"#6b7280"}}>Importe</div>
                                <div style={{fontSize:"0.78rem",fontWeight:700,color:"#f59e0b"}}>{fmt(deuda.monto)}</div>
                              </div>
                              <div style={{textAlign:"right"}}>
                                <div style={{fontSize:"0.6rem",color:"#6b7280"}}>Saldo</div>
                                <div style={{fontSize:"0.78rem",fontWeight:700,color:saldoE>0?"#ef4444":"#10b981"}}>{fmt(saldoE)}</div>
                              </div>
                            </>
                          ):(
                            <span style={{fontSize:"0.68rem",padding:"1px 8px",background:"#0d1f0d",color:esCancelado?"#6b7280":"#10b981",borderRadius:"4px",border:"1px solid "+(esCancelado?"#374151":"#166534")}}>
                              {esCancelado?"Cancelado":"Sin deuda"}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })
              )}
            </div>
          );
        })()}

        {pagosCli.length>0&&(
          <div style={{...S.card,overflow:"hidden"}}>
            <div style={{padding:"0.6rem 1rem",background:"#12172a",borderBottom:"1px solid #1e2535",fontSize:"0.72rem",fontWeight:700,color:"#6b7280",textTransform:"uppercase"}}>Historial de pagos</div>
            {pagosCli.map((p,i)=>{
              const expandido=pagoExpandido===p._id;
              const enviosDePago=(p.envioIds||[]).map(eid=>{
                const env=envios.find(e=>e.id===eid);
                const monto=p.montosPorEnvio?p.montosPorEnvio[eid]||(p.envioIds.length===1?p.monto:null):(p.envioIds.length===1?p.monto:null);
                return{id:eid,env,monto};
              });
              return(
                <div key={p._id} style={{borderBottom:i<pagosCli.length-1?"1px solid #1a1f2e":"none"}}>
                  {/* Fila principal del pago */}
                  <div style={{padding:"0.55rem 1rem",display:"flex",justifyContent:"space-between",alignItems:"center",gap:"0.5rem",flexWrap:"wrap"}}>
                    <div style={{flex:1}}>
                      <div style={{display:"flex",alignItems:"center",gap:"0.5rem",flexWrap:"wrap"}}>
                        <div style={{fontSize:"0.82rem",color:"#10b981",fontWeight:700}}>{fmt(p.monto)}</div>
                        {p.nota&&<div style={{fontSize:"0.7rem",color:"#6b7280"}}>{p.nota}</div>}
                      </div>
                      <div style={{display:"flex",gap:"0.75rem",alignItems:"center",flexWrap:"wrap",marginTop:"2px"}}>
                        {p.registradoPor&&<div style={{fontSize:"0.62rem",color:"#374151"}}>por {p.registradoPor.nombre}</div>}
                        {enviosDePago.length>0&&(
                          <button onClick={()=>setPagoExpandido(expandido?null:p._id)}
                            style={{background:"none",border:"none",color:"#6366f1",fontSize:"0.65rem",cursor:"pointer",padding:0,fontWeight:600,textDecoration:"underline"}}>
                            {expandido?"▲ Ocultar":"▼ Ver"} {enviosDePago.length} pedido{enviosDePago.length!==1?"s":""}
                          </button>
                        )}
                      </div>
                    </div>
                    <div style={{display:"flex",gap:"0.5rem",alignItems:"center"}}>
                      <div style={{fontSize:"0.72rem",color:"#4b5563"}}>{p.fechaCobro||p.creadoEn?.toDate?.()?.toLocaleDateString("es-AR")||"—"}</div>
                      <button onClick={()=>eliminarPago(p._id)} disabled={borrandoPago===p._id} style={{background:"transparent",border:"1px solid #7f1d1d",borderRadius:"5px",color:"#ef4444",fontSize:"0.7rem",padding:"2px 7px",cursor:"pointer",opacity:borrandoPago===p._id?0.5:1}}>{borrandoPago===p._id?"...":"✕"}</button>
                    </div>
                  </div>
                  {/* Detalle expandido: pedidos cubiertos por este pago */}
                  {expandido&&enviosDePago.length>0&&(
                    <div style={{background:"#0a0e1a",borderTop:"1px solid #1e2535",padding:"0.5rem 1rem 0.6rem"}}>
                      {enviosDePago.map(({id,env,monto})=>(
                        <div key={id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"4px 0",borderBottom:"1px solid #12172a",gap:"0.5rem",flexWrap:"wrap"}}>
                          <div style={{flex:1,minWidth:"160px"}}>
                            <div style={{fontSize:"0.75rem",color:"#d1d5db",fontWeight:500}}>{env?.direccion?.slice(0,55)||<span style={{color:"#4b5563",fontStyle:"italic"}}>ID {id.slice(-8)}</span>}</div>
                            <div style={{fontSize:"0.65rem",color:"#4b5563",marginTop:"1px"}}>
                              {env?.nroOrdenTN?<span style={{color:"#7dd3fc"}}>#{env.nroOrdenTN}</span>:<span>{id.slice(-8)}</span>}
                              {env?.fecha?<span> · {fmtCorta(env.fecha)}</span>:null}
                              {env?.trans?<span style={{marginLeft:"5px",color:lc[env.trans]?.color||"#9ca3af",fontWeight:700}}>{env.trans}</span>:null}
                            </div>
                          </div>
                          {monto!=null&&<div style={{fontSize:"0.78rem",color:"#10b981",fontWeight:700,flexShrink:0}}>{fmt(monto)}</div>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      {modalPago&&<ModalRegistrarPago {...modalPago} onClose={()=>setModalPago(null)} envios={envios.filter(e=>{const deuda=getDeudaEnvio(e);return deuda&&getClienteKey(e)===modalPago.clienteKey;})} pagos={pagos.filter(p=>p.clienteKey===modalPago.clienteKey)} getDeudaEnvio={getDeudaEnvio} sesion={sesion}/>}
      </div>
    );
  }

  return(
    <div>
      {loadingHistCC&&<div style={{fontSize:"0.68rem",color:"#6b7280",marginBottom:"0.4rem"}}>⏳ Cargando historial...</div>}
      {!loadingHistCC&&enviosLocalesCC!==null&&<div style={{fontSize:"0.68rem",color:"#6b7280",marginBottom:"0.4rem"}}>✓ Historial completo cargado ({enviosLocalesCC.length} envíos)</div>}
      {/* Botón sync TN + resultado */}
      <div style={{display:"flex",alignItems:"center",gap:"0.75rem",marginBottom:"0.8rem",flexWrap:"wrap"}}>
        {syncPagos==="confirm"?(
          <>
            <span style={{fontSize:"0.78rem",color:"#fcd34d"}}>¿Actualizar pagos TN→Firestore?</span>
            <button onClick={confirmarSync} style={{...S.btnSm(false,"#22c55e"),padding:"0.3rem 0.7rem",fontSize:"0.75rem"}}>Sí, sincronizar</button>
            <button onClick={()=>setSyncPagos(null)} style={{...S.btnSm(false,"#6b7280"),padding:"0.3rem 0.7rem",fontSize:"0.75rem"}}>Cancelar</button>
          </>
        ):(
          <button onClick={sincronizarPagosTN} disabled={syncPagos==="cargando"}
            style={{...S.btnSm(false,"#38bdf8"),padding:"0.4rem 0.9rem",fontSize:"0.78rem",opacity:syncPagos==="cargando"?0.6:1}}>
            {syncPagos==="cargando"?"⏳ Sincronizando...":"🔄 Sincronizar pagos TN"}
          </button>
        )}
        {syncPagos&&syncPagos!=="cargando"&&syncPagos!=="confirm"&&(
          syncPagos.error
            ? <span style={{fontSize:"0.75rem",color:"#fca5a5"}}>Error: {syncPagos.error}</span>
            : <span style={{fontSize:"0.75rem",color:"#6b7280",display:"flex",alignItems:"center",gap:"8px",flexWrap:"wrap"}}>
                <span style={{color:"#34d399"}}>✓ {syncPagos.actualizados} actualizados</span>
                <span>· {syncPagos.pendientes} pendientes ·</span>
                <span style={{color:syncPagos.errores>0?"#f87171":"#6b7280"}}>{syncPagos.errores} errores</span>
                <span style={{color:"#4b5563"}}>({syncPagos.totalCC??0} CC + {syncPagos.totalEfectivo??0} efectivo + {syncPagos.totalPendientes??0} transf.)</span>
                <button onClick={()=>setSyncDetalleOpen(p=>!p)} style={{...S.btnSm(syncDetalleOpen,"#6366f1"),padding:"1px 8px",fontSize:"0.68rem"}}>
                  {syncDetalleOpen?"Ocultar detalle":"Ver detalle"}
                </button>
              </span>
        )}
      </div>

      {/* Panel detalle sync */}
      {syncPagos&&syncPagos.detalle&&syncDetalleOpen&&(()=>{
        const errores=(syncPagos.detalle||[]).filter(d=>d.error);
        const actualizados=(syncPagos.detalle||[]).filter(d=>d.resultado==="pagado");
        const pendientes=(syncPagos.detalle||[]).filter(d=>d.resultado&&d.resultado!=="pagado");
        return(
          <div style={{...S.card,padding:0,marginBottom:"1rem",overflow:"hidden"}}>
            {/* Header */}
            <div style={{padding:"0.6rem 1rem",background:"#0b1220",borderBottom:"1px solid #1a2640",display:"flex",alignItems:"center",gap:"1rem",flexWrap:"wrap"}}>
              <span style={{fontWeight:700,fontSize:"0.78rem",color:"#e2e8f0"}}>Detalle sincronización</span>
              <span style={{fontSize:"0.72rem",color:"#34d399"}}>✓ {actualizados.length} pagados</span>
              <span style={{fontSize:"0.72rem",color:"#6b7280"}}>⏳ {pendientes.length} pendientes</span>
              {errores.length>0&&<span style={{fontSize:"0.72rem",color:"#f87171"}}>✗ {errores.length} errores</span>}
              {errores.length>0&&<button onClick={()=>{
                const filas=errores.map(d=>({"Nro Orden":d.nro||"","Cliente":d.cliente||"","Error":d.error||"","ID":d.id||""}));
                exportarXLSX(filas,"errores_sync_tn_"+fechaHoy());
              }} style={{...S.btnSm(false),color:"#10b981",borderColor:"#10b981",padding:"2px 8px",fontSize:"0.68rem",marginLeft:"auto"}}>⬇ Exportar errores</button>}
            </div>
            {/* Errores */}
            {errores.length>0&&(
              <div style={{borderBottom:"1px solid #1a2640"}}>
                <div style={{padding:"5px 1rem",background:"#1c0a0a",fontSize:"0.65rem",fontWeight:700,color:"#f87171",textTransform:"uppercase",letterSpacing:"0.05em"}}>Errores ({errores.length})</div>
                {errores.map((d,i)=>(
                  <div key={i} style={{padding:"6px 1rem",borderBottom:"1px solid #0d1117",display:"flex",gap:"1rem",alignItems:"center",flexWrap:"wrap"}}>
                    <span style={{fontSize:"0.72rem",color:"#f87171",fontFamily:"monospace",fontWeight:700}}>#{d.nro||d.idFirestore||d.id||"—"}</span>
                    {d.cliente&&<span style={{fontSize:"0.72rem",color:"#9ca3af"}}>{d.cliente}</span>}
                    {d.idFirestore&&!d.nro&&<span style={{fontSize:"0.65rem",color:"#374151",fontFamily:"monospace"}}>id: {d.idFirestore.slice(-8)}</span>}
                    <span style={{fontSize:"0.72rem",color:"#6b7280",marginLeft:"auto",fontFamily:"monospace"}}>{d.error}</span>
                  </div>
                ))}
              </div>
            )}
            {/* Actualizados */}
            {actualizados.length>0&&(
              <div style={{borderBottom:"1px solid #1a2640"}}>
                <div style={{padding:"5px 1rem",background:"#041f14",fontSize:"0.65rem",fontWeight:700,color:"#34d399",textTransform:"uppercase",letterSpacing:"0.05em"}}>Marcados como pagados ({actualizados.length})</div>
                {actualizados.map((d,i)=>(
                  <div key={i} style={{padding:"6px 1rem",borderBottom:"1px solid #0d1117",display:"flex",gap:"1rem",alignItems:"center"}}>
                    <span style={{fontSize:"0.72rem",color:"#34d399",fontFamily:"monospace",fontWeight:700}}>#{d.nro||"—"}</span>
                    {d.cliente&&<span style={{fontSize:"0.72rem",color:"#9ca3af"}}>{d.cliente}</span>}
                  </div>
                ))}
              </div>
            )}
            {/* Pendientes */}
            {pendientes.length>0&&(
              <div>
                <div style={{padding:"5px 1rem",background:"#0b1220",fontSize:"0.65rem",fontWeight:700,color:"#6b7280",textTransform:"uppercase",letterSpacing:"0.05em"}}>Pendientes en TN ({pendientes.length})</div>
                {pendientes.map((d,i)=>(
                  <div key={i} style={{padding:"6px 1rem",borderBottom:"1px solid #0d1117",display:"flex",gap:"1rem",alignItems:"center"}}>
                    <span style={{fontSize:"0.72rem",color:"#6b7280",fontFamily:"monospace",fontWeight:700}}>#{d.nro||"—"}</span>
                    {d.cliente&&<span style={{fontSize:"0.72rem",color:"#4b5563"}}>{d.cliente}</span>}
                    <span style={{fontSize:"0.72rem",color:"#374151",marginLeft:"auto",fontFamily:"monospace"}}>{d.resultado}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {/* Alerta vencidos */}
      {clientes.filter(c=>c.dias>=c.limite&&c.saldo>0).length>0&&(
        <div style={{...S.card,padding:"0.65rem 1rem",marginBottom:"1rem",background:"#1c0a0a",border:"1px solid #7f1d1d",color:"#fca5a5",display:"flex",alignItems:"center",gap:"0.75rem"}}>
          <span style={{fontSize:"1rem"}}>⚠</span>
          <span style={{fontSize:"0.82rem"}}><strong>{clientes.filter(c=>c.dias>=c.limite&&c.saldo>0).length} clientes</strong> con deuda vencida según su límite configurado</span>
        </div>
      )}

      {/* Metricas */}
      <div style={{display:"grid",gridTemplateColumns:"repeat(4,minmax(0,1fr))",gap:"10px",marginBottom:"1rem"}}>
        {[
          {l:"Clientes activos",v:clientesActivos,c:"#e5e7eb"},
          {l:"Deuda total",v:fmt(deudaTotal),c:"#f59e0b"},
          {l:"Vencidas",v:fmt(vencidosTotal),c:"#ef4444"},
          {l:"Cobrado este mes",v:fmt(cobradoMes),c:"#10b981"},
        ].map(m=>(
          <div key={m.l} style={{background:"#12172a",borderRadius:"10px",padding:"0.75rem 1rem",border:"1px solid #1e2535"}}>
            <div style={{fontSize:"0.62rem",color:"#6b7280",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>{m.l}</div>
            <div style={{fontSize:"1.25rem",fontWeight:800,color:m.c}}>{m.v}</div>
          </div>
        ))}
      </div>

      {/* Filtros + Exportar */}
      <div style={{display:"flex",gap:"6px",flexWrap:"wrap",alignItems:"center",marginBottom:"0.85rem"}}>
        {[{k:"todos",l:"Todos"},{k:"deuda",l:"Con deuda"},{k:"vencidos",l:"Vencidos"},{k:"saldados",l:"Saldados"},{k:"fc_pend",l:"🧾 FC pend."}].map(f=>(
          <button key={f.k} onClick={()=>setFiltro(f.k)} style={S.btnSm(filtro===f.k,"#6366f1")}>{f.l}</button>
        ))}
        <span style={{color:"#6b7280",fontSize:"0.68rem",fontWeight:700,textTransform:"uppercase",marginLeft:"6px"}}>Período</span>
        <input type="date" value={ccDesde} onChange={e=>setCcDesde(e.target.value)} title="Desde (fecha del pedido)" style={{...S.input,width:"130px",padding:"3px 6px",fontSize:"0.75rem"}}/>
        <input type="date" value={ccHasta} onChange={e=>setCcHasta(e.target.value)} title="Hasta (fecha del pedido)" style={{...S.input,width:"130px",padding:"3px 6px",fontSize:"0.75rem"}}/>
        {[
          {l:"Este mes",fn:()=>{const d=new Date();const a=new Date(d.getFullYear(),d.getMonth(),1);const b=new Date(d.getFullYear(),d.getMonth()+1,0);const f=x=>new Date(x.getTime()-x.getTimezoneOffset()*60000).toISOString().split("T")[0];setCcDesde(f(a));setCcHasta(f(b));}},
          {l:"Mes anterior",fn:()=>{const d=new Date();const a=new Date(d.getFullYear(),d.getMonth()-1,1);const b=new Date(d.getFullYear(),d.getMonth(),0);const f=x=>new Date(x.getTime()-x.getTimezoneOffset()*60000).toISOString().split("T")[0];setCcDesde(f(a));setCcHasta(f(b));}},
          {l:"30 días",fn:()=>{const b=new Date();const a=new Date();a.setDate(a.getDate()-30);const f=x=>new Date(x.getTime()-x.getTimezoneOffset()*60000).toISOString().split("T")[0];setCcDesde(f(a));setCcHasta(f(b));}},
        ].map(b=><button key={b.l} onClick={b.fn} style={{...S.btnSm(false,"#6366f1"),fontSize:"0.68rem",padding:"2px 8px"}}>{b.l}</button>)}
        {(ccDesde||ccHasta)&&<button onClick={()=>{setCcDesde("");setCcHasta("");}} style={{...S.btnSm(false,"#ef4444"),fontSize:"0.68rem",padding:"2px 8px"}}>✕ Quitar período</button>}
        <input value={busqueda} onChange={e=>setBusqueda(e.target.value)} placeholder="Nombre, dirección o nro orden..." style={{...S.input,width:"240px",marginLeft:"auto"}}/>
        <button onClick={()=>{
          // Helper saldo por envio
          const saldoE=e=>{const pE=pagos.filter(p=>p.envioIds?.includes(e.id)).reduce((s,p)=>{if(p.montosPorEnvio)return s+(p.montosPorEnvio[e.id]||0);if((p.envioIds?.length||0)===1)return s+(p.monto||0);return s;},0);return saldoTolerante(e._deuda?.monto,pE);};
          const filas=[];
          clientesFiltrados.forEach((c,ci)=>{
            const vencido=c.saldo>0&&c.dias>=c.limite;
            // Fila resumen cliente
            filas.push({
              Tipo:"CLIENTE","#":ci+1,Cliente:c.nombre,
              Logisticas:c.logisticas.join(", "),
              Direccion:"","Nro Orden":"","Fecha Venta":"","Fecha Envio":"",
              "Tipo CC":"","Importe":"",
              "Cobrado a cta.":c.cobradoConSaldo,
              Saldo:c.saldo,
              "Antiguedad (dias)":c.saldo>0?c.dias:"",
              Estado:c.saldo===0?"Saldado":vencido?"Vencido":"Con deuda",
            });
            // Filas de pedidos pendientes
            c.envios.forEach(e=>{
              const se=saldoE(e);
              if(se<=0)return;
              filas.push({
                Tipo:"  pedido","#":"",Cliente:"",Logisticas:"",
                Direccion:e.direccion,
                "Nro Orden":e.nroOrdenTN?"#"+e.nroOrdenTN:e.id.slice(-8),
                "Fecha Venta":e.fechaVenta?fmtCorta(e.fechaVenta):"",
                "Fecha Envio":e.fecha?fmtCorta(e.fecha):"",
                "Tipo CC":e._deuda?.tipo||"",
                Importe:e._deuda?.monto||0,
                "Cobrado a cta.":e._deuda?.monto-se,
                Saldo:se,
                "Antiguedad (dias)":"",Estado:"",
              });
            });
            // Separador
            filas.push({Tipo:"","":" ","#":"",Cliente:"",Logisticas:"",Direccion:"","Nro Orden":"","Fecha Venta":"","Fecha Envio":"","Tipo CC":"",Importe:"","Cobrado a cta.":"",Saldo:"","Antiguedad (dias)":"",Estado:""});
          });
          exportarXLSX(filas,"ctas_ctes_"+fechaHoy());
        }} style={{...S.btnSm(false),color:"#10b981",border:"1px solid #10b981",padding:"3px 10px",fontSize:"0.72rem"}}>⬇ Excel</button>
        <button onClick={()=>{
          const ahora=new Date();
          const ts=ahora.toLocaleDateString("es-AR",{weekday:"long",day:"numeric",month:"long",year:"numeric"});
          const saldoE=e=>{const pE=pagos.filter(p=>p.envioIds?.includes(e.id)).reduce((s,p)=>{if(p.montosPorEnvio)return s+(p.montosPorEnvio[e.id]||0);if((p.envioIds?.length||0)===1)return s+(p.monto||0);return s;},0);return saldoTolerante(e._deuda?.monto,pE);};
          const rows=clientesFiltrados.map((c,ci)=>{
            const vencido=c.saldo>0&&c.dias>=c.limite;
            const estadoBg=c.saldo===0?"#dcfce7":vencido?"#fee2e2":"#fef3c7";
            const estadoC=c.saldo===0?"#166534":vencido?"#991b1b":"#92400e";
            const pedidosOrdenados=[...c.envios].sort((a,b)=>(a.fechaVenta||a.fecha||"").localeCompare(b.fechaVenta||b.fecha||""));
            const pedidosRows=pedidosOrdenados.map(e=>{
              const se=saldoE(e);
              if(se<=0)return"";
              return`<tr>
                <td style="padding:3px 6px 3px 18px;border-bottom:0.5px solid #eee;font-size:10px;color:#374151;">${e.direccion?.slice(0,55)||"—"}</td>
                <td style="padding:3px 6px;border-bottom:0.5px solid #eee;font-size:9px;font-family:monospace;color:#2563eb;">${e.nroOrdenTN?"#"+e.nroOrdenTN:e.id.slice(-8)}</td>
                <td style="padding:3px 6px;border-bottom:0.5px solid #eee;font-size:9px;color:#6b7280;">${e.fecha?fmtCorta(e.fecha):"—"}</td>
                <td style="padding:3px 6px;border-bottom:0.5px solid #eee;font-size:9px;color:#555;">${e.trans||"—"}</td>
                <td style="padding:3px 6px;border-bottom:0.5px solid #eee;font-size:9px;">${e._deuda?.tipo||""}</td>
                <td style="padding:3px 6px;border-bottom:0.5px solid #eee;text-align:right;font-size:10px;color:#92400e;">$${Math.round(e._deuda?.monto||0).toLocaleString("es-AR")}</td>
                <td style="padding:3px 6px;border-bottom:0.5px solid #eee;text-align:right;font-size:10px;font-weight:700;color:${se>0?"#dc2626":"#059669"};">$${Math.round(se).toLocaleString("es-AR")}</td>
              </tr>`;
            }).join("");
            return`
              <tr style="background:#f0f0f0;border-top:1.5px solid #bbb;">
                <td style="padding:5px 6px;font-weight:700;font-size:11px;">${ci+1}. ${c.nombre}</td>
                <td style="padding:5px 6px;font-size:9px;color:#555;">${c.logisticas.join(", ")}</td>
                <td style="padding:5px 6px;font-size:9px;text-align:center;color:#555;">${c.pendienteCount} pedido${c.pendienteCount!==1?"s":""}</td>
                <td style="padding:5px 6px;font-size:9px;text-align:center;color:#555;">${c.saldo===0?"—":c.dias+" días"}</td>
                <td colspan="2" style="padding:5px 6px;text-align:right;font-weight:800;font-size:11px;color:${c.saldo===0?"#059669":vencido?"#dc2626":"#d97706"};">$${Math.round(c.saldo).toLocaleString("es-AR")}</td>
                <td style="padding:5px 6px;text-align:center;"><span style="font-size:8.5px;padding:2px 6px;border-radius:3px;background:${estadoBg};color:${estadoC};font-weight:700;">${c.saldo===0?"Saldado":vencido?"Vencido":"Con deuda"}</span></td>
              </tr>
              ${pedidosRows}`;
          }).join("");
          const totalSaldo=clientesFiltrados.reduce((s,c)=>s+c.saldo,0);
          const html=`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Ctas. Ctes.</title>
            <style>@page{size:A4;margin:10mm;}body{font-family:Arial,sans-serif;font-size:11px;color:#111;}table{width:100%;border-collapse:collapse;}th{background:#d1d5db;padding:4px 6px;text-align:left;font-size:9px;text-transform:uppercase;font-weight:700;border-bottom:1.5px solid #333;}@media print{button{display:none!important;}}</style>
            </head><body>
            <div style="display:flex;justify-content:space-between;margin-bottom:6px;">
              <strong style="font-size:13px;">Cuentas Corrientes${busqueda?" — "+busqueda:""}</strong>
              <span style="font-size:8px;color:#888;">${ts}</span>
            </div>
            <table><thead><tr>
              <th>Cliente / Dirección</th>
              <th style="width:70px;">Logística</th>
              <th style="width:55px;text-align:center;">Pedidos</th>
              <th style="width:50px;text-align:center;">Antigüedad</th>
              <th style="width:75px;text-align:right;" colspan="2">Saldo</th>
              <th style="width:55px;text-align:center;">Estado</th>
            </tr></thead><tbody>${rows}</tbody></table>
            <div style="border-top:1.5px solid #333;margin-top:6px;padding-top:4px;display:flex;justify-content:space-between;font-size:9px;color:#555;">
              <span>${clientesFiltrados.length} clientes · ${clientesFiltrados.reduce((s,c)=>s+c.pendienteCount,0)} pedidos pendientes</span>
              <span style="font-weight:700;font-size:11px;">Saldo total: $${Math.round(totalSaldo).toLocaleString("es-AR")}</span>
            </div>
            <script>window.onload=function(){window.print();}<\/script></body></html>`;
          const w=window.open("","_blank");if(!w){alert("Permite ventanas emergentes.");return;}w.document.write(html);w.document.close();
        }} style={{...S.btn(true),background:"#0f1420",border:"1px solid #252d40",padding:"0.3rem 0.8rem",fontSize:"0.72rem"}}>🖨️ Imprimir</button>
      </div>

      {/* Tablas separadas por sección */}
      {(()=>{
        const renderTablaClientes=(lista)=>(
          <div style={{...S.card,overflow:"hidden"}}>
            <table style={{width:"100%",borderCollapse:"collapse"}}>
              <thead>
                <tr style={{background:"#12172a"}}>
                  {[
                    {label:"Cliente",col:"nombre",align:"left"},
                    {label:"Logísticas",col:null,align:"left"},
                    {label:"Facturas",col:null,align:"left"},
                    {label:"Cobrado a cta.",col:"cobrado",align:"right"},
                    {label:"Saldo",col:"saldo",align:"right"},
                    {label:"Antigüedad",col:"dias",align:"left"},
                    {label:"",col:null,align:"left"},
                  ].map(h=>{
                    const activo=sortCC.col===h.col&&h.col;
                    const flecha=activo?(sortCC.dir==="asc"?"▲":"▼"):"";
                    return(
                      <th key={h.label} onClick={h.col?()=>setSortCC(p=>p.col===h.col?{col:h.col,dir:p.dir==="asc"?"desc":"asc"}:{col:h.col,dir:"desc"}):undefined}
                        style={{padding:"8px 10px",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",
                          color:activo?"#a5b4fc":"#6b7280",textAlign:h.align,borderBottom:"1px solid #1e2535",
                          cursor:h.col?"pointer":"default",userSelect:"none",whiteSpace:"nowrap"}}>
                        {h.label}{flecha&&<span style={{marginLeft:"4px",fontSize:"0.6rem"}}>{flecha}</span>}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {lista.length===0&&(
                  <tr><td colSpan={7} style={{padding:"1.5rem",textAlign:"center",color:"#4b5563"}}>Sin resultados</td></tr>
                )}
                {lista.map((c,i)=>{
                  const vencido=c.saldo>0&&c.dias>=c.limite;
                  const cercano=c.saldo>0&&c.dias>=(c.limite*0.7)&&c.dias<c.limite;
                  return(
                    <tr key={c.key} style={{background:vencido?"#1c0a0a":i%2===0?"transparent":"#0d1119",borderBottom:"1px solid #1a1f2e"}}>
                      <td style={{padding:"10px 10px"}}>
                        <div style={{fontWeight:600,fontSize:"0.82rem",color:"#e5e7eb"}}>{c.nombre}</div>
                        <div style={{fontSize:"0.68rem",color:"#4b5563",marginTop:"1px"}}>{c.pendienteCount} pedido{c.pendienteCount!==1?"s":""} pendiente{c.pendienteCount!==1?"s":""}</div>
                      </td>
                      <td style={{padding:"10px 10px"}}>
                        <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>
                          {c.logisticas.map(l=><span key={l} style={{fontSize:"0.65rem",padding:"1px 6px",background:lc[l]?.color+"22",color:lc[l]?.color,borderRadius:"4px",fontWeight:700}}>{l}</span>)}
                        </div>
                      </td>
                      <td style={{padding:"10px 10px"}}>
                        {(()=>{
                          const facts=[...new Set(c.envios.filter(e=>e.nroFactura&&calcPagEnvio&&saldoTolerante(e._deuda?.monto,calcPagEnvio(e.id))>0).map(e=>e.nroFactura))];
                          return facts.length>0
                            ?<div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>{facts.map(f=><span key={f} style={{fontSize:"0.68rem",padding:"1px 7px",background:"#130d2a",color:"#c4b5fd",borderRadius:"4px",border:"1px solid #4c1d95",fontWeight:600,fontFamily:"monospace"}}>{f}</span>)}</div>
                            :<span style={{color:"#374151",fontSize:"0.72rem"}}>—</span>;
                        })()}
                      </td>
                      <td style={{padding:"10px 10px",textAlign:"right",color:c.cobradoConSaldo>0?"#10b981":"#4b5563"}}>{c.cobradoConSaldo>0?fmt(c.cobradoConSaldo):"—"}</td>
                      <td style={{padding:"10px 10px",textAlign:"right",fontWeight:800,color:c.saldo===0?"#10b981":vencido?"#ef4444":"#f59e0b"}}>{fmt(c.saldo)}</td>
                      <td style={{padding:"10px 10px"}}>
                        <span style={{fontSize:"0.72rem",padding:"2px 8px",borderRadius:"20px",fontWeight:700,
                          background:vencido?"#7f1d1d":cercano?"#78350f":"#1a1f2e",
                          color:vencido?"#fca5a5":cercano?"#fbbf24":"#6b7280"}}>
                          {c.saldo===0?"—":c.dias+" días"}
                        </span>
                      </td>
                      <td style={{padding:"10px 10px"}}>
                        <div style={{display:"flex",gap:"4px"}}>
                          <button onClick={()=>setVistaCliente(c.key)} style={{...S.btnSm(false,"#6366f1"),fontSize:"0.68rem"}}>Ver</button>
                          {c.saldo>0&&<button onClick={()=>setModalPago({clienteKey:c.key,clienteNombre:c.nombre,saldoPendiente:c.saldo})} style={{...S.btnSm(false,"#10b981"),fontSize:"0.68rem"}}>Cobrar</button>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
        return(
          <>
            {/* Sección Cuenta corriente (TN CC / Manual CC) */}
            {clientesFiltradosCC.length>0&&(
              <div style={{marginBottom:"1.25rem"}}>
                <div style={{display:"flex",alignItems:"center",gap:"0.6rem",marginBottom:"0.5rem"}}>
                  <span style={{fontSize:"0.72rem",fontWeight:700,color:"#818cf8",textTransform:"uppercase",letterSpacing:"0.08em"}}>📋 Cuenta corriente</span>
                  <span style={{fontSize:"0.7rem",color:"#6b7280"}}>{clientesFiltradosCC.length} cliente{clientesFiltradosCC.length!==1?"s":""}</span>
                  <span style={{marginLeft:"auto",fontSize:"0.78rem",fontWeight:800,color:"#818cf8"}}>{fmt(clientesFiltradosCC.reduce((s,c)=>s+c.saldo,0))}</span>
                </div>
                {renderTablaClientes(clientesFiltradosCC)}
              </div>
            )}
            {/* Sección A cobrar con logística (Efectivo/COD) */}
            {clientesFiltradosLog.length>0&&(
              <div>
                <div style={{display:"flex",alignItems:"center",gap:"0.6rem",marginBottom:"0.5rem"}}>
                  <span style={{fontSize:"0.72rem",fontWeight:700,color:"#f59e0b",textTransform:"uppercase",letterSpacing:"0.08em"}}>💵 A cobrar con logística</span>
                  <span style={{fontSize:"0.7rem",color:"#6b7280"}}>{clientesFiltradosLog.length} cliente{clientesFiltradosLog.length!==1?"s":""}</span>
                  <span style={{marginLeft:"auto",fontSize:"0.78rem",fontWeight:800,color:"#f59e0b"}}>{fmt(clientesFiltradosLog.reduce((s,c)=>s+c.saldo,0))}</span>
                </div>
                {renderTablaClientes(clientesFiltradosLog)}
              </div>
            )}
            {clientesFiltrados.length===0&&(
              <div style={{...S.card,padding:"1.5rem",textAlign:"center",color:"#4b5563"}}>
                <div>Sin resultados</div>
                {busqueda&&clientes.length>0&&(
                  <details style={{marginTop:"0.8rem",textAlign:"left",maxWidth:"600px",margin:"0.8rem auto 0"}}>
                    <summary style={{cursor:"pointer",color:"#6b7280",fontSize:"0.72rem",userSelect:"none"}}>🔍 Debug: ver pedidos indexados por cliente ({clientes.length} clientes)</summary>
                    <div style={{marginTop:"0.5rem",fontSize:"0.68rem",color:"#9ca3af",fontFamily:"monospace",background:"#0d1119",padding:"0.7rem",borderRadius:"6px",maxHeight:"200px",overflowY:"auto"}}>
                      {clientes.map(c=>(
                        <div key={c.key} style={{marginBottom:"0.4rem"}}>
                          <span style={{color:"#e5e7eb",fontWeight:700}}>{c.nombre}</span>
                          {" · saldo: $"}{Math.round(c.saldo).toLocaleString("es-AR")}
                          {" · pedidos: "}{c.envios.map(e=>`${e.nroOrdenTN?"#"+e.nroOrdenTN:"ID:"+e.id.slice(-6)}`).join(", ")}
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </div>
            )}
          </>
        );
      })()}

      {/* Modal registro de pago */}
      {modalPago&&<ModalRegistrarPago {...modalPago} onClose={()=>setModalPago(null)} envios={envios.filter(e=>{const deuda=getDeudaEnvio(e);return deuda&&getClienteKey(e)===modalPago.clienteKey;})} pagos={pagos.filter(p=>p.clienteKey===modalPago.clienteKey)} getDeudaEnvio={getDeudaEnvio} sesion={sesion}/>}
    </div>
  );
}

function ModalRegistrarPago({clienteKey,clienteNombre,saldoPendiente,onClose,envios,pagos,getDeudaEnvio,sesion=null}){
  const hoy=new Date().toISOString().slice(0,10);
  const [seleccion,setSeleccion]=useState({});
  const [monto,setMonto]=useState("");
  const [montoManual,setMontoManual]=useState(false);
  const [nota,setNota]=useState("");
  const [fechaCobro,setFechaCobro]=useState(hoy);
  const [guardando,setGuardando]=useState(false);
  const fmt=(n)=>"$"+Math.round(n).toLocaleString("es-AR");

  // Calcular saldo pendiente por envio (descontando pagos ya registrados)
  const saldoEnvio=(e)=>{
    const pagEnvio=pagos.filter(p=>p.envioIds?.includes(e.id)).reduce((s,p)=>{
      // Nuevo formato: monto por envio guardado explicitamente
      if(p.montosPorEnvio) return s+(p.montosPorEnvio[e.id]||0);
      // Pago de un solo envio (formato viejo, compatibilidad)
      if((p.envioIds?.length||0)===1) return s+(p.monto||0);
      // Pago generico con multiples envioIds (formato viejo bugueado): ignorar a nivel individual
      return s;
    },0);
    return saldoTolerante(getDeudaEnvio(e)?.monto,pagEnvio);
  };

  const toggleEnvio=(id,importe)=>{
    const next={...seleccion};
    if(next[id])delete next[id];
    else next[id]=importe;
    setSeleccion(next);
    if(!montoManual){
      const total=Object.values(next).reduce((s,v)=>s+v,0);
      setMonto(total>0?String(total):"");
    }
  };

  const montoSeleccionado=Object.values(seleccion).reduce((s,v)=>s+v,0);
  const haySeleccion=Object.keys(seleccion).length>0;

  const guardar=async()=>{
    const m=parseFloat(monto);
    if(!m||m<=0){alert("Ingresa un monto valido.");return;}
    setGuardando(true);
    // Construir montosPorEnvio: distribuir el monto ingresado respetando el saldo de cada envio seleccionado
    let montosPorEnvio=null;
    let enviosIds=[];
    if(haySeleccion){
      enviosIds=Object.keys(seleccion);
      // Distribuir: llenar cada envio en orden hasta agotar el monto
      let restante=m;
      montosPorEnvio={};
      for(const id of enviosIds){
        const cap=seleccion[id];
        const asignado=Math.min(cap,restante);
        montosPorEnvio[id]=asignado;
        restante-=asignado;
        if(restante<=0)break;
      }
    }
    try{
      const auditCC=mkAudit(sesion);
      await addDoc(collection(db,"pagosCC"),{
        clienteKey,clienteNombre,monto:m,nota:nota.trim(),
        envioIds:enviosIds,
        ...(montosPorEnvio?{montosPorEnvio}:{}),
        fechaCobro,
        creadoEn:serverTimestamp(),
        ...(auditCC?{registradoPor:auditCC}:{}),
      });
      onClose();
    }catch(err){console.error(err);alert("Error al guardar el pago.");}
    setGuardando(false);
  };

  return(
    <div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.75)",zIndex:3000,display:"flex",alignItems:"center",justifyContent:"center",padding:"1rem"}}>
      <div style={{background:"#12172a",border:"1px solid #10b981",borderRadius:"16px",padding:"1.5rem",minWidth:"380px",maxWidth:"520px",width:"100%",maxHeight:"90vh",overflowY:"auto"}}>
        <div style={{fontWeight:800,fontSize:"0.95rem",color:"#e5e7eb",marginBottom:"4px"}}>Registrar pago</div>
        <div style={{fontSize:"0.75rem",color:"#6b7280",marginBottom:"1rem"}}>{clienteNombre} · Saldo pendiente: <strong style={{color:"#f59e0b"}}>{fmt(saldoPendiente)}</strong></div>

        {/* Seleccion de pedidos */}
        <div style={{marginBottom:"1rem"}}>
          <label style={{display:"block",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",color:"#6b7280",marginBottom:"6px"}}>Pedidos a cancelar</label>
          <div style={{display:"flex",flexDirection:"column",gap:"4px"}}>
            {envios.map(e=>{
              const sl=saldoEnvio(e);
              if(sl<=0)return null;
              const sel=!!seleccion[e.id];
              return(
                <div key={e.id} onClick={()=>toggleEnvio(e.id,sl)} style={{display:"flex",alignItems:"center",gap:"8px",padding:"7px 10px",borderRadius:"8px",border:"1px solid "+(sel?"#10b981":"#1e2535"),background:sel?"#041f14":"#0d1119",cursor:"pointer"}}>
                  <div style={{width:"14px",height:"14px",borderRadius:"3px",border:"2px solid "+(sel?"#10b981":"#4b5563"),background:sel?"#10b981":"transparent",flexShrink:0,display:"flex",alignItems:"center",justifyContent:"center"}}>
                    {sel&&<span style={{color:"#fff",fontSize:"9px",fontWeight:900}}>✓</span>}
                  </div>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontSize:"0.78rem",color:"#d1d5db",fontWeight:500,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{e.direccion?.slice(0,45)}</div>
                    <div style={{fontSize:"0.65rem",color:"#4b5563",marginTop:"1px"}}>
                      {e.nroOrdenTN?"#"+e.nroOrdenTN:e.id.slice(-8)}
                      {e.fechaVenta&&" · "+fmtCorta(e.fechaVenta)}
                    </div>
                  </div>
                  <div style={{fontWeight:700,color:sel?"#10b981":"#f59e0b",fontSize:"0.82rem",flexShrink:0}}>{fmt(sl)}</div>
                </div>
              );
            })}
          </div>
          {haySeleccion&&<div style={{fontSize:"0.7rem",color:"#10b981",marginTop:"5px",textAlign:"right"}}>Seleccionado: {fmt(montoSeleccionado)}</div>}
          {!haySeleccion&&<div style={{fontSize:"0.68rem",color:"#f59e0b",marginTop:"4px"}}>⚠ Sin seleccion — el pago se registra solo a nivel cliente, no descuenta deuda de pedidos individuales</div>}
        </div>

        {/* Monto */}
        <div style={{marginBottom:"0.75rem"}}>
          <label style={{display:"block",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",color:"#6b7280",marginBottom:"4px"}}>Monto cobrado</label>
          <div style={{display:"flex",gap:"6px",alignItems:"center"}}>
            <input type="number" value={monto} onChange={e=>{setMonto(e.target.value);setMontoManual(true);}} placeholder="0" style={{...S.input,flex:1}}/>
            <button onClick={()=>{setMonto(String(haySeleccion?montoSeleccionado:saldoPendiente));setMontoManual(false);}} style={{...S.btnSm(false,"#10b981"),whiteSpace:"nowrap",fontSize:"0.7rem"}}>Total</button>
          </div>
        </div>

        {/* Fecha cobro */}
        <div style={{marginBottom:"0.75rem"}}>
          <label style={{display:"block",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",color:"#6b7280",marginBottom:"4px"}}>Fecha del cobro</label>
          <input type="date" value={fechaCobro} onChange={e=>setFechaCobro(e.target.value)} style={{...S.input,width:"100%"}}/>
        </div>

        {/* Nota */}
        <div style={{marginBottom:"1rem"}}>
          <label style={{display:"block",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",color:"#6b7280",marginBottom:"4px"}}>Nota (opcional)</label>
          <input value={nota} onChange={e=>setNota(e.target.value)} placeholder="ej. Transferencia, efectivo..." style={{...S.input,width:"100%"}}/>
        </div>

        <div style={{display:"flex",justifyContent:"flex-end",gap:"0.5rem"}}>
          <button onClick={onClose} style={S.btn(false)}>Cancelar</button>
          <button onClick={guardar} disabled={guardando||!monto} style={{...S.btn(true),background:"linear-gradient(135deg,#10b981,#059669)",opacity:guardando||!monto?0.5:1}}>
            {guardando?"Guardando...":"Guardar pago"}
          </button>
        </div>
      </div>
    </div>
  );
}

function TabLocalidades({cpExtra,setCpExtra}) {
  const tabla={...CP_P_INIT,...cpExtra};
  const [busqueda, setBusqueda] = useState("");
  const [editCP, setEditCP] = useState(null);
  const [editVal, setEditVal] = useState("");
  const [newCP, setNewCP] = useState("");
  const [newPartido, setNewPartido] = useState("");
  const [toast, setToast] = useState("");

  const mostrarToast = msg => { setToast(msg); setTimeout(() => setToast(""), 2000); };
  const partidos = [...new Set(Object.values(tabla))].sort();
  const filas = Object.entries(tabla)
    .filter(([cp, p]) => {
      if (!busqueda) return true;
      const srch = norm(busqueda);
      return cp.includes(srch) || norm(p).includes(srch);
    })
    .sort(([a], [b]) => parseInt(a) - parseInt(b));

  const guardar = (cp, partido) => {
    const nuevaExtra={...cpExtra};
    if(!CP_P_INIT[cp]||CP_P_INIT[cp]!==partido) nuevaExtra[cp]=partido;
    else delete nuevaExtra[cp];
    setDoc(doc(db,"config","cp_extra"),nuevaExtra).catch(console.error);
    setCpExtra(nuevaExtra);
    CP_P[cp]=partido;
    setEditCP(null);
    mostrarToast("Guardado en Firebase ✓");
  };

  const eliminar = (cp) => {
    if (!window.confirm("Eliminar CP " + cp + "?")) return;
    const nuevaExtra={...cpExtra};
    delete nuevaExtra[cp];
    setDoc(doc(db,"config","cp_extra"),nuevaExtra).catch(console.error);
    setCpExtra(nuevaExtra);
    if(CP_P_INIT[cp]) CP_P[cp]=CP_P_INIT[cp]; else delete CP_P[cp];
    mostrarToast("Eliminado");
  };

  const agregar = () => {
    if (!newCP.trim() || !newPartido.trim()) return;
    guardar(newCP.trim(), newPartido.trim());
    setNewCP(""); setNewPartido("");
  };

  return (
    <div style={{ maxWidth: "700px" }}>
      {toast && <div style={{ ...S.card, padding: "0.5rem 1rem", marginBottom: "0.75rem", background: "#041f14", border: "1px solid #10b981", color: "#34d399", fontSize: "0.82rem" }}>{toast}</div>}
      <div style={{ ...S.card, padding: "0.75rem 1rem", marginBottom: "0.9rem" }}>
        <div style={{ color: "#6b7280", fontSize: "0.72rem", marginBottom: "0.5rem" }}>
          La app detecta el partido automaticamente a partir del codigo postal. Si hay un CP que no esta o esta mal asignado, lo podes corregir aca.
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "100px 1fr auto", gap: "0.5rem", alignItems: "center" }}>
          <input value={newCP} onChange={e => setNewCP(e.target.value)} style={{ ...S.input, width: "100%" }} placeholder="CP (ej. 1900)" />
          <input value={newPartido} onChange={e => setNewPartido(e.target.value)} style={{ ...S.input, width: "100%" }} placeholder="Partido (ej. La Plata)" list="partidos-list" />
          <datalist id="partidos-list">{partidos.map(p => <option key={p} value={p} />)}</datalist>
          <button onClick={agregar} style={{ ...S.btn(true), background: "linear-gradient(135deg,#6366f1,#8b5cf6)", whiteSpace: "nowrap" }}>+ Agregar</button>
        </div>
      </div>

      <div style={{ ...S.card, padding: "0.65rem 1rem", marginBottom: "0.75rem" }}>
        <input value={busqueda} onChange={e => setBusqueda(e.target.value)} placeholder="Buscar por CP o partido..." style={{ ...S.input, width: "100%" }} />
      </div>

      <div style={{ ...S.card, overflow: "auto" }}>
        <div style={{ padding: "0.5rem 1rem", borderBottom: "1px solid #252d40", display: "flex", gap: "0", color: "#6b7280", fontSize: "0.65rem", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.06em" }}>
          <span style={{ width: "90px" }}>CP</span>
          <span style={{ flex: 1 }}>Partido</span>
          <span style={{ width: "80px" }}>Zona</span>
          <span style={{ width: "80px" }}></span>
        </div>
        {filas.map(([cp, partido], i) => {
          const esCustom = CP_P_INIT[cp] !== partido || !CP_P_INIT[cp];
          const zml = getZonaMLExt(partido, "");
          const isEdit = editCP === cp;
          return (
            <div key={cp} style={{ padding: "0.45rem 1rem", borderBottom: i < filas.length - 1 ? "1px solid #1a1f2e" : "none", display: "flex", alignItems: "center", gap: "0", background: esCustom ? "#0d1119" : "transparent" }}>
              <span style={{ width: "90px", fontFamily: "monospace", color: "#9ca3af", fontSize: "0.82rem" }}>
                {cp}
                {esCustom && <span style={{ marginLeft: "4px", background: "#1c1500", color: "#f59e0b", borderRadius: "4px", padding: "0 4px", fontSize: "0.6rem", fontWeight: 700 }}>CUSTOM</span>}
              </span>
              {isEdit ? (
                <input autoFocus value={editVal} onChange={e => setEditVal(e.target.value)} onKeyDown={e => { if (e.key === "Enter") guardar(cp, editVal); if (e.key === "Escape") setEditCP(null); }} style={{ ...S.input, flex: 1, padding: "3px 8px", fontSize: "0.82rem" }} list="partidos-list" />
              ) : (
                <span style={{ flex: 1, color: "#e5e7eb", fontSize: "0.82rem" }}>{partido}</span>
              )}
              <span style={{ width: "80px" }}>
                {zml && <span style={{ background: ZONA_ML_BG[zml] || "#1a1f2e", color: ZONA_ML_COLOR[zml] || "#6b7280", borderRadius: "5px", padding: "1px 7px", fontSize: "0.68rem", fontWeight: 700 }}>{zml}</span>}
              </span>
              <div style={{ width: "80px", display: "flex", gap: "4px", justifyContent: "flex-end" }}>
                {isEdit ? (
                  <>
                    <button onClick={() => guardar(cp, editVal)} style={{ ...S.btnSm(true, "#6366f1"), padding: "2px 8px" }}>OK</button>
                    <button onClick={() => setEditCP(null)} style={{ ...S.btnSm(false), padding: "2px 6px" }}>x</button>
                  </>
                ) : (
                  <>
                    <button onClick={() => { setEditCP(cp); setEditVal(partido); }} style={{ ...S.btnSm(false), padding: "2px 7px", fontSize: "0.68rem", color: "#6b7280" }}>editar</button>
                    {esCustom && <button onClick={() => eliminar(cp)} style={{ ...S.btnSm(false), padding: "2px 6px", fontSize: "0.68rem", color: "#f87171" }}>x</button>}
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <div style={{ color: "#374151", fontSize: "0.72rem", marginTop: "0.75rem", textAlign: "right" }}>{filas.length} registros · CABA = CPs 1000–1499</div>
    </div>
  );
}


// ════════════════════════════════════════════════════════════════════
// PANTALLA ASIGNACION TN — agrupa por fecha+turno, pre-rellena fecha/turno
// ════════════════════════════════════════════════════════════════════
function PantallaAsignacionTN({borrador,envios:enviosFresh=[],onConfirmar,onCancelar,lc,sesion=null}){
  const logActivas=Object.entries(lc).filter(([,v])=>v.activa).map(([k])=>k);
  // Pre-inicializar asig con los datos actuales de cada pedido
  const initAsig=()=>{const a={};borrador.forEach(e=>{a[e.id]={trans:e.trans||"",fecha:e.fecha||"",turno:e.turno||"",notaPendiente:e.notaPendiente||""};});return a;};
  const [asig,setAsig]=useState(initAsig);
  const getA=id=>asig[id]||{trans:"",fecha:"",turno:"",notaPendiente:""};

  // touched: set de IDs que el usuario modificó explícitamente en este panel.
  // Separa "el usuario limpió trans" de "otra pestaña asignó el pedido".
  const [touched,setTouched]=useState(new Set());
  const addTouched=(ids)=>setTouched(prev=>{const n=new Set(prev);(Array.isArray(ids)?ids:[ids]).forEach(id=>n.add(id));return n;});

  const setA=(id,k,v)=>{addTouched(id);setAsig(p=>({...p,[id]:{...getA(id),[k]:v}}));};
  const setGrupo=(ids,k,v)=>{addTouched(ids);setAsig(p=>{const n={...p};ids.forEach(id=>{n[id]={...getA(id),[k]:v}});return n;});};
  const getGrupo=(ids,k)=>{const vals=[...new Set(ids.map(id=>getA(id)[k]||""))];return vals.length===1?vals[0]:"";};

  // Sync de Firestore: solo actualiza pedidos que el usuario NO tocó.
  // Evita que el sync restaure valores que el usuario borró explícitamente.
  useEffect(()=>{
    if(!enviosFresh.length)return;
    const map=Object.fromEntries(enviosFresh.map(e=>[e.id,e]));
    setAsig(prev=>{
      let changed=false;
      const next={...prev};
      borrador.forEach(e=>{
        if(touched.has(e.id))return; // el usuario ya eligió — no pisar
        const fresh=map[e.id];
        if(!fresh)return;
        const cur=next[e.id]||{trans:"",fecha:"",turno:"",notaPendiente:""};
        const newFecha=cur.fecha||fresh.fecha||"";
        const newTurno=cur.turno||fresh.turno||"";
        if(newFecha!==cur.fecha||newTurno!==cur.turno){
          next[e.id]={...cur,fecha:newFecha,turno:newTurno};
          changed=true;
        }
      });
      return changed?next:prev;
    });
  },[enviosFresh]);

  // Filtrar en tiempo real pedidos que ya no son elegibles:
  // - cancelados en Firestore
  // - asignados desde OTRA pestaña (fresh.trans existe, local no, y el usuario no tocó este pedido)
  const freshMap=Object.fromEntries(enviosFresh.map(e=>[e.id,e]));
  const borradorActivo=borrador.filter(e=>{
    const fresh=freshMap[e.id];
    if(!fresh)return true;
    if(fresh.estado==="cancelado")return false;
    const localTrans=getA(e.id).trans;
    // Solo filtrar si el usuario NO tocó el pedido — si lo tocó, él decidió dejar trans vacío
    if(fresh.trans&&!localTrans&&!touched.has(e.id))return false;
    if(fresh.despachado&&!touched.has(e.id))return false;
    return true;
  });
  const canceladosEnVivo=borrador.length-borradorActivo.length;

  // Agrupar por fecha + turno, luego sub-agrupar por zona ML dentro de cada grupo
  const grupos={};
  borradorActivo.forEach(e=>{
    const a=getA(e.id);
    const key=(a.fecha||"Sin fecha")+"|"+(a.turno||"Sin turno");
    if(!grupos[key])grupos[key]={fecha:a.fecha||"",turno:a.turno||"",zonas:{}};
    const zona=getZonaMLExt(e.partido,e.cp)||"Otra";
    if(!grupos[key].zonas[zona])grupos[key].zonas[zona]={nombre:zona,color:ZONA_ML_COLOR[zona]||"#6b7280",envios:[]};
    grupos[key].zonas[zona].envios.push(e);
  });
  // Pendientes (sin fecha) primero, luego cronológico
  const grupoKeys=Object.keys(grupos).sort((a,b)=>{
    const af=grupos[a].fecha;const bf=grupos[b].fecha;
    if(!af&&!bf)return a.localeCompare(b);
    if(!af)return -1; // sin fecha va arriba
    if(!bf)return 1;
    return a.localeCompare(b);
  });
  const totalAsig=borradorActivo.filter(e=>getA(e.id).trans).length;
  // Bloquea confirmar si algún pedido quedó con logística asignada pero sin turno
  const incompletosTN=borradorActivo.filter(e=>{const a=getA(e.id);return a.trans&&!a.turno;});
  const puedeConfirmarTN=incompletosTN.length===0;
  const [confirmando,setConfirmando]=useState(false);
  const auditTN=mkAudit(sesion);
  const confirmar=()=>{if(confirmando||!puedeConfirmarTN)return;setConfirmando(true);onConfirmar(borradorActivo.map(e=>{const a=getA(e.id);const esPendienteManual=!a.trans&&!a.fecha&&!a.turno;return{...e,...a,estado:a.trans?"asignado":"sin_asignar",...(a.trans&&auditTN?{asignadoPor:auditTN}:{}),sinFechaManual:!!esPendienteManual};}));};
  const btnConfirmarTN=(padding="")=>(
    <button onClick={confirmar} disabled={confirmando||!puedeConfirmarTN} style={{...S.btn(true),background:confirmando?"#0a1520":"#0d1c2e",border:"1px solid #38bdf8",color:confirmando?"#4b5563":"#38bdf8",...(padding?{padding}:{}),display:"flex",alignItems:"center",gap:"6px",opacity:(confirmando||!puedeConfirmarTN)?0.7:1}}>
      {confirmando&&<span style={{width:"10px",height:"10px",border:"2px solid #38bdf8",borderTopColor:"transparent",borderRadius:"50%",display:"inline-block",animation:"spin 0.7s linear infinite"}}/>}
      {confirmando?`Guardando ${borradorActivo.length} envíos...`:`Confirmar (${totalAsig}/${borradorActivo.length})`}
      {!puedeConfirmarTN&&!confirmando&&<span style={{fontSize:"0.68rem",marginLeft:"5px",color:"#f59e0b"}}>⚠ {incompletosTN.length}</span>}
    </button>
  );

  return(
    <div style={{minHeight:"100vh",background:"#0a0e1a",color:"#fff",fontFamily:"sans-serif"}}>
      <style>{`*{box-sizing:border-box;}`}</style>
      <div style={{position:"sticky",top:0,zIndex:100,background:"#0f1420",borderBottom:"1px solid #1a1f2e",padding:"0.75rem 1rem",display:"flex",alignItems:"center",gap:"0.75rem",flexWrap:"wrap"}}>
        <div style={{width:"28px",height:"28px",background:"#0d1c2e",border:"1px solid #38bdf8",borderRadius:"7px",display:"flex",alignItems:"center",justifyContent:"center",fontSize:"0.85rem"}}>TN</div>
        <div><div style={{fontWeight:800,fontSize:"0.95rem"}}>Asignar pedidos Tienda Nube</div><div style={{color:"#4b5563",fontSize:"0.62rem"}}>{borrador.length} pedidos sin asignar · agrupados por fecha/turno y zona</div></div>
        <div style={{marginLeft:"auto",display:"flex",gap:"0.5rem",alignItems:"center"}}>
          <span style={{color:totalAsig===borradorActivo.length?"#10b981":"#f59e0b",fontSize:"0.82rem",fontWeight:700}}>{totalAsig}/{borradorActivo.length}</span>
          <button onClick={onCancelar} style={S.btn(false)}>Cancelar</button>
          {btnConfirmarTN()}
        </div>
      </div>
      <div style={{padding:"1rem",maxWidth:"980px",margin:"0 auto"}}>
        {incompletosTN.length>0&&(
          <div style={{background:"#1c0a00",border:"1px solid #92400e",borderRadius:"8px",padding:"8px 14px",marginBottom:"0.75rem",display:"flex",alignItems:"center",gap:"8px",flexWrap:"wrap"}}>
            <span style={{color:"#fbbf24",fontSize:"0.78rem",fontWeight:700}}>⚠ {incompletosTN.length} envío{incompletosTN.length>1?"s":""} con logística asignada pero sin turno</span>
            <span style={{color:"#78350f",fontSize:"0.72rem"}}>Asigná el turno antes de confirmar — no se puede dejar un pedido asignado sin turno</span>
          </div>
        )}
        {grupoKeys.map(key=>{
          const grupo=grupos[key];
          const zonaOrder=[...ZONAS_ML_LIST,"Otra"];
          const zonaKeys=zonaOrder.filter(z=>grupo.zonas[z]);
          const allEnvios=zonaKeys.flatMap(z=>grupo.zonas[z].envios);
          const ids=allEnvios.map(e=>e.id);
          const idsPagados=allEnvios.filter(e=>puedeAsignar(e)).map(e=>e.id);
          const gTu=getGrupo(ids,"turno");
          const turnoC=TURNO_C[grupo.turno]||{c:"#6b7280",bg:"#1a1f2e"};
          const asigCount=ids.filter(id=>getA(id).trans).length;
          const esPendiente=!grupo.fecha;
          return(
            <div key={key} style={{...S.card,marginBottom:"0.75rem",overflow:"hidden",...(esPendiente?{background:"#1c0a00",border:"1px solid #92400e"}:{})}}>
              {/* Header: fecha + turno */}
              <div style={{padding:"0.6rem 1rem",background:esPendiente?"#1c0a00":"#12172a",borderBottom:"1px solid "+(esPendiente?"#92400e":"#1e2535")}}>
                <div style={{display:"flex",alignItems:"center",gap:"0.5rem",marginBottom:"0.5rem",flexWrap:"wrap"}}>
                  {!grupo.fecha&&<span style={{background:"#1c0a00",color:"#f59e0b",padding:"2px 10px",borderRadius:"5px",fontWeight:700,fontSize:"0.8rem",border:"1px solid #92400e"}}>⏳ Pendiente</span>}
                  {grupo.fecha&&<span style={{background:"#0c1a2e",color:"#60a5fa",padding:"2px 10px",borderRadius:"5px",fontWeight:700,fontSize:"0.8rem"}}>{fmtCorta(grupo.fecha)}</span>}
                  {grupo.turno&&<span style={{background:turnoC.bg,color:turnoC.c,padding:"2px 10px",borderRadius:"5px",fontWeight:700,fontSize:"0.8rem",border:"1px solid "+turnoC.c}}>{grupo.turno}</span>}
                  <span style={{color:"#4b5563",fontSize:"0.72rem"}}>{allEnvios.length} pedidos</span>
                  <span style={{color:asigCount===allEnvios.length?"#10b981":"#4b5563",fontSize:"0.7rem",marginLeft:"auto"}}>{asigCount}/{allEnvios.length}</span>
                </div>
                <div style={{display:"flex",alignItems:"center",gap:"0.5rem",flexWrap:"wrap",marginBottom:"0.4rem"}}>
                  <span style={{color:"#6b7280",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase"}}>Fecha:</span>
                  <input type="date" value={grupo.fecha||""} onChange={ev=>setGrupo(ids,"fecha",ev.target.value)} style={{background:"#0c1420",border:"1px solid #253055",borderRadius:"5px",color:"#c0d0f0",padding:"1px 6px",fontSize:"0.7rem",height:"22px",width:"130px"}}/>
                </div>
                <div style={{display:"flex",alignItems:"center",gap:"0.5rem",flexWrap:"wrap"}}>
                  <span style={{color:"#6b7280",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase"}}>Turno:</span>
                  {TURNOS.map(t=><button key={t} onClick={()=>setGrupo(idsPagados,"turno",gTu===t?"":t)} style={S.btnSm(gTu===t,"#8b5cf6")} disabled={idsPagados.length===0}>{t}</button>)}
                  {gTu&&<button onClick={()=>setGrupo(idsPagados,"turno","")} style={{...S.btnSm(false),color:"#6b7280"}}>x</button>}
                </div>
              </div>
              {/* Sub-grupos por zona */}
              {zonaKeys.map((zonaKey,zi)=>{
                const zonaData=grupo.zonas[zonaKey];
                const zIds=zonaData.envios.map(e=>e.id);
                const zIdsPagados=zonaData.envios.filter(e=>puedeAsignar(e)).map(e=>e.id);
                const gT=getGrupo(zIds,"trans");
                const zAsigCount=zIds.filter(id=>getA(id).trans).length;
                return(
                  <div key={zonaKey}>
                    {/* Sub-header zona: logística masiva por zona */}
                    <div style={{padding:"0.35rem 1rem",background:"#0d1322",borderBottom:"1px solid #1e2535",borderTop:zi>0?"1px solid #1e2535":undefined,display:"flex",alignItems:"center",gap:"0.4rem",flexWrap:"wrap"}}>
                      <span style={{width:"7px",height:"7px",borderRadius:"50%",background:zonaData.color,display:"inline-block",flexShrink:0}}/>
                      <span style={{color:zonaData.color,fontWeight:700,fontSize:"0.7rem",minWidth:"34px"}}>{zonaKey}</span>
                      <span style={{color:"#374151",fontSize:"0.63rem"}}>({zonaData.envios.length})</span>
                      <span style={{color:"#1e2535",margin:"0 2px"}}>|</span>
                      {logActivas.map(l=><button key={l} onClick={()=>setGrupo(zIdsPagados,"trans",gT===l?"":l)} style={S.btnSm(gT===l,lc[l]?.color||"#6366f1")} disabled={zIdsPagados.length===0}>{l}</button>)}
                      {gT&&<button onClick={()=>setGrupo(zIdsPagados,"trans","")} style={{...S.btnSm(false),color:"#6b7280"}}>x</button>}
                      <span style={{color:zAsigCount===zonaData.envios.length?"#10b981":"#374151",fontSize:"0.65rem",marginLeft:"auto"}}>{zAsigCount}/{zonaData.envios.length}</span>
                    </div>
                    {/* Filas de envíos de esta zona */}
                    {zonaData.envios.map((e,i)=>{
                      const a=getA(e.id);
                      const zml=getZonaMLExt(e.partido,e.cp);
                      const incompletoTN=a.trans&&!a.turno;
                      return(
                        <div key={e.id} style={{padding:"0.45rem 1rem",borderBottom:i<zonaData.envios.length-1?"1px solid #1a1f2e":"none",display:"flex",alignItems:"center",gap:"0.75rem",flexWrap:"wrap",opacity:!puedeAsignar(e)?0.5:1,background:incompletoTN?"#1c0a00":undefined,borderLeft:incompletoTN?"3px solid #f59e0b":"3px solid transparent"}}>
                          <div style={{flex:1,minWidth:"180px"}}>
                            <div style={{display:"flex",gap:"6px",alignItems:"baseline"}}>
                              <span style={{color:"#7dd3fc",fontWeight:700,fontSize:"0.75rem"}}>#{e.nroOrdenTN}</span>
                              {e.clienteNombre&&<span style={{color:"#e5e7eb",fontSize:"0.78rem",fontWeight:600}}>{e.clienteNombre}</span>}
                              {!puedeAsignar(e)&&<span style={{color:"#fb923c",fontSize:"0.65rem",fontWeight:700}}>⚠ Pago pendiente</span>}
                            </div>
                            <div style={{color:"#9ca3af",fontSize:"0.72rem"}}>{e.direccion}</div>
                            <div style={{color:"#4b5563",fontSize:"0.68rem"}}>{e.localidad?e.localidad+" · ":""}{e.partido}{zml?" · "+zml:""}</div>
                            {e.notasCliente&&<div style={{color:"#6b7280",fontSize:"0.68rem",marginTop:"2px",fontStyle:"italic"}}>{e.notasCliente}</div>}
                          </div>
                          <div style={{display:"flex",gap:"3px",flexWrap:"wrap",alignItems:"center"}}>
                            {/* Fecha individual */}
                            <input type="date" value={a.fecha||""} onChange={ev=>setA(e.id,"fecha",ev.target.value)}
                              style={{background:"#0c1420",border:"1px solid #253055",borderRadius:"5px",color:a.fecha?"#93c5fd":"#374151",padding:"1px 4px",fontSize:"0.68rem",height:"22px",width:"115px"}}
                              title="Fecha de entrega de este pedido"/>
                            {/* Turno */}
                            {TURNOS.map(t=><button key={t} onClick={()=>setA(e.id,"turno",a.turno===t?"":t)} style={S.btnSm(a.turno===t,"#8b5cf6")} disabled={!puedeAsignar(e)}>{t}</button>)}
                            {a.turno&&<button onClick={()=>setA(e.id,"turno","")} style={{...S.btnSm(false),color:"#6b7280",padding:"1px 5px",fontSize:"0.63rem"}} title="Quitar turno">✕</button>}
                            <span style={{color:"#252d40",padding:"0 2px"}}>|</span>
                            {/* Logística */}
                            {logActivas.map(l=><button key={l} onClick={()=>setA(e.id,"trans",a.trans===l?"":l)} style={S.btnSm(a.trans===l,lc[l].color)} disabled={!puedeAsignar(e)}>{l}</button>)}
                            {/* Dejar pendiente: limpia fecha/turno/trans y marca como touched */}
                            {(a.fecha||a.turno||a.trans)&&<button onClick={()=>{addTouched(e.id);setAsig(p=>({...p,[e.id]:{...getA(e.id),trans:"",fecha:"",turno:""}}));}} style={{...S.btnSm(false),color:"#f59e0b",padding:"1px 5px",fontSize:"0.63rem",borderColor:"#92400e"}} title="Mover a pendientes">⏳</button>}
                          </div>
                          {/* Nota de pendiente — solo visible cuando el pedido está sin asignar */}
                          {(!a.trans&&!a.fecha&&!a.turno)&&(
                            <input
                              value={a.notaPendiente||""}
                              onChange={ev=>setA(e.id,"notaPendiente",ev.target.value)}
                              placeholder="Nota del pendiente (ej: esperando pago, cliente pidió reprogramar...)"
                              style={{width:"100%",marginTop:"4px",background:"#0c1420",border:"1px solid #3d2600",borderRadius:"5px",color:"#fbbf24",padding:"3px 8px",fontSize:"0.68rem",outline:"none"}}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          );
        })}
        <div style={{display:"flex",justifyContent:"flex-end",gap:"0.75rem",marginTop:"1rem",paddingBottom:"2rem"}}>
          <button onClick={onCancelar} style={S.btn(false)}>Cancelar</button>
          {btnConfirmarTN("0.55rem 1.4rem")}
        </div>
      </div>
    </div>
  );
}


// ════════════════════════════════════════════════════════════════════
// TAB USUARIOS — solo admin
// ════════════════════════════════════════════════════════════════════
function TabUsuarios({lc,configExpedicion={},setConfigExpedicion=()=>{},esAdmin=false}){
  const [usuarios,setUsuarios]=useState([]);
  const [loading,setLoading]=useState(true);
  const [form,setForm]=useState({usuario:"",password:"",rol:"colaborador",logistica:"",alias:"",armadorId:"",esChofer:false,activo:true});
  const [editId,setEditId]=useState(null);
  const [toast,setToast]=useState("");
  const [permsOpenId,setPermsOpenId]=useState(null);
  const [tooltipKey,setTooltipKey]=useState(null);
  const [verMatriz,setVerMatriz]=useState(false);
  const [selId,setSelId]=useState(null);      // id del usuario elegido, "nuevo" o null
  const [tabU,setTabU]=useState("permisos");
  const [busqU,setBusqU]=useState("");
  const [permBusq,setPermBusq]=useState("");
  const [nuevoArmador,setNuevoArmador]=useState("");
  const [editingArmId,setEditingArmId]=useState(null);
  const [editingArmNombre,setEditingArmNombre]=useState("");
  const armadoresConfig=configExpedicion.armadores||[];
  const impresionHabilitada=configExpedicion.impresionHabilitada||false;

  const confirmarRenombre=(armId)=>{
    const nombre=editingArmNombre.trim();
    if(!nombre){setEditingArmId(null);return;}
    setConfigExpedicion(p=>({...p,armadores:p.armadores.map(a=>a.id===armId?{...a,nombre}:a)}));
    setEditingArmId(null);setEditingArmNombre("");
  };

  const toggleActivoArmador=(armId,actual)=>{
    setConfigExpedicion(p=>({...p,armadores:p.armadores.map(a=>a.id===armId?{...a,activo:!actual}:a)}));
  };

  const agregarArmador=()=>{
    const nombre=nuevoArmador.trim();
    if(!nombre)return;
    const id="arm_"+Date.now();
    const color=ARM_COLORS[armadoresConfig.length%ARM_COLORS.length];
    setConfigExpedicion(p=>({...p,armadores:[...(p.armadores||[]),{id,nombre,color}]}));
    setNuevoArmador("");
  };
  const logActivas=Object.keys(lc).filter(k=>lc[k].activa);

  const mostrarToast=msg=>{setToast(msg);setTimeout(()=>setToast(""),2500);};

  useEffect(()=>{
    const unsub=onSnapshot(collection(db,"usuarios"),snap=>{
      setUsuarios(snap.docs.map(d=>({id:d.id,...d.data()})));
      setLoading(false);
    });
    return()=>unsub();
  },[]);

  const guardar=async()=>{
    if(!form.usuario||(!editId&&!form.password)){mostrarToast("Completá usuario y contraseña");return;}
    if(form.password&&form.password.length<6){mostrarToast("La contraseña debe tener al menos 6 caracteres");return;}
    if(form.rol==="logistica"&&!form.logistica){mostrarToast("Selecciona la logistica para este usuario");return;}
    if(form.rol==="armador"&&!form.armadorId){mostrarToast("Selecciona el armador para este usuario");return;}
    const id=editId||("usr_"+Date.now());
    const {password:pw,...resto}=form;
    // La contraseña NUNCA se guarda en texto plano: se manda al servidor, que la hashea.
    await setDoc(doc(db,"usuarios",id),{...resto,usuario:form.usuario.toLowerCase().trim()},{merge:true});
    if(pw){
      try{
        const r=await apiFetch("/api/admin-usuarios",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({accion:"set-password",id,password:pw})});
        if(!r.ok){const d=await r.json().catch(()=>({}));mostrarToast("⚠ No se pudo guardar la contraseña: "+(d.error||r.status));return;}
      }catch(e){mostrarToast("⚠ No se pudo guardar la contraseña");return;}
    }
    mostrarToast(editId?"Usuario actualizado":"Usuario creado");
    setSelId(id);setEditId(id);setForm(p=>({...p,usuario:p.usuario.toLowerCase().trim(),password:""}));setTabU(form.rol==="colaborador"?"permisos":"datos");
  };

  const toggleActivo=async(u)=>{
    await setDoc(doc(db,"usuarios",u.id),{activo:!u.activo},{merge:true});
  };

  const editar=u=>{setForm({usuario:u.usuario,password:"",rol:u.rol,logistica:u.logistica||"",alias:u.alias||"",armadorId:u.armadorId||"",esChofer:u.esChofer||false,activo:u.activo});setEditId(u.id);};

  const togglePerm=async(u,featureKey)=>{
    const actual=(u.permisos||{})[featureKey];
    const defOff=FEATURES.find(f=>f.key===featureKey)?.defaultOff;
    const nuevoVal=defOff?actual!==true:(actual===false?true:false); // normal: false→true, resto→false; defaultOff: true→false, resto→true
    const nuevosPermisos={...(u.permisos||{}),[featureKey]:nuevoVal};
    setUsuarios(prev=>prev.map(x=>x.id===u.id?{...x,permisos:nuevosPermisos}:x));
    await setDoc(doc(db,"usuarios",u.id),{permisos:nuevosPermisos},{merge:true});
  };

  // Habilita/deshabilita que un armador puntual pueda pasar a modo Salida (despacho) sin re-loguearse.
  // Default-deny: a diferencia de "permisos" (colaborador), acá lo que falta significa NO habilitado.
  const toggleSalidaArmador=async(u)=>{
    const nuevo=!u.puedeSalida;
    setUsuarios(prev=>prev.map(x=>x.id===u.id?{...x,puedeSalida:nuevo}:x));
    await setDoc(doc(db,"usuarios",u.id),{puedeSalida:nuevo},{merge:true});
  };

  const eliminarUsuario=async(u)=>{
    if(!window.confirm(`¿Eliminar a "${u.usuario}" permanentemente? Esta acción no se puede deshacer.`))return;
    try{
      await deleteDoc(doc(db,"usuarios",u.id));
      setSelId(null);setEditId(null);
      mostrarToast("Usuario eliminado");
    }catch(err){
      console.error("Error al eliminar usuario:",err);
      mostrarToast("Error al eliminar usuario");
    }
  };

  const ROL_C={admin:{label:"Admin",color:"#6366f1"},colaborador:{label:"Colaborador",color:"#10b981"},logistica:{label:"Logistica",color:"#8b5cf6"},expedicion:{label:"Expedicion",color:"#f59e0b"},armador:{label:"Armador",color:"#06b6d4"}};

  const FORM_VACIO={usuario:"",password:"",rol:"colaborador",logistica:"",alias:"",armadorId:"",esChofer:false,activo:true};
  const ORDEN_ROLES=["admin","colaborador","armador","expedicion","logistica"];
  const GRUPO_ROL={admin:"Administradores",colaborador:"Gestión (colaboradores)",armador:"Armadores",expedicion:"Expedición",logistica:"Logísticas"};
  const inicialesU=u=>String(u.alias||u.usuario||"?").trim().slice(0,2).toUpperCase();
  const selUser=usuarios.find(x=>x.id===selId)||null;
  const usuariosFiltrados=usuarios.filter(u=>!busqU.trim()||((u.usuario||"")+" "+(u.alias||"")).toLowerCase().includes(busqU.trim().toLowerCase()));
  const nuevoUsuario=()=>{setForm(FORM_VACIO);setEditId(null);setSelId("nuevo");setTabU("datos");};
  const elegirUsuario=u=>{editar(u);setSelId(u.id);setTabU(u.rol==="colaborador"?"permisos":"datos");};

  // Panel de permisos de un colaborador (se llama como función, no como componente, para no perder el foco del buscador)
  const renderPermisos=(u)=>{
    if(u.rol==="admin")return<div style={{padding:"1.5rem",color:"#9ca3af",fontSize:"0.85rem"}}>El administrador tiene acceso total. No se configuran permisos.</div>;
    if(u.rol!=="colaborador")return<div style={{padding:"1.2rem",color:"#9ca3af",fontSize:"0.85rem"}}>Este usuario tiene acceso según su rol ({(ROL_C[u.rol]||{}).label}), no por permisos individuales. Los datos de acceso están en la pestaña "Datos y acceso".</div>;
    const perms=u.permisos||{};
    const hab=f=>f.defaultOff?perms[f.key]===true:perms[f.key]!==false;
    const base=f=>!f.defaultOff;               // estado del perfil base (Colaborador)
    const cambios=FEATURES.filter(f=>hab(f)!==base(f));
    const mas=cambios.filter(f=>hab(f)).length,menos=cambios.length-mas;
    const q=permBusq.trim().toLowerCase();
    const grupos=[{id:"tabs",label:"Pestañas"},{id:"acciones",label:"Acciones"}];
    const guardarTodo=async(obj)=>{setUsuarios(prev=>prev.map(x=>x.id===u.id?{...x,permisos:obj}:x));await setDoc(doc(db,"usuarios",u.id),{permisos:obj},{merge:true});};
    return(
      <div>
        <div style={{display:"flex",alignItems:"center",gap:"8px",flexWrap:"wrap",marginBottom:"0.7rem"}}>
          <span style={{fontSize:"0.72rem",color:"#6b7280"}}>Perfil base</span>
          <span style={{padding:"3px 10px",borderRadius:"8px",fontSize:"0.72rem",border:"1px solid "+(cambios.length?"#252d40":"#4f46e5"),background:cambios.length?"transparent":"#1a1f3a",color:cambios.length?"#9ca3af":"#a5b4fc"}}>Colaborador</span>
          {cambios.length>0&&<span style={{padding:"3px 10px",borderRadius:"8px",fontSize:"0.72rem",border:"1px solid #4f46e5",background:"#1a1f3a",color:"#a5b4fc"}}>Personalizado ({mas>0?"+"+mas:"0"} / −{menos})</span>}
          <input value={permBusq} onChange={e=>setPermBusq(e.target.value)} placeholder="Buscar función" style={{...S.input,marginLeft:"auto",width:"150px",padding:"4px 8px",fontSize:"0.76rem"}}/>
        </div>
        {grupos.map(g=>{
          const feats=FEATURES.filter(f=>f.grupo===g.id&&(!q||(f.label+" "+f.desc).toLowerCase().includes(q)));
          if(!feats.length)return null;
          return(
            <div key={g.id}>
              <div style={{fontSize:"0.66rem",fontWeight:700,letterSpacing:"0.07em",textTransform:"uppercase",color:"#6b7280",margin:"10px 0 2px"}}>{g.label}</div>
              {feats.map(f=>{
                const on=hab(f),dif=on!==base(f);
                return(
                  <div key={f.key} onClick={()=>togglePerm(u,f.key)} style={{display:"flex",alignItems:"center",gap:"10px",padding:"7px 4px",borderBottom:"1px solid #1a1f2e",cursor:"pointer"}}>
                    <div style={{width:"32px",height:"18px",borderRadius:"9px",background:on?"#10b981":"#374151",position:"relative",flexShrink:0,transition:"background 0.2s"}}>
                      <div style={{position:"absolute",top:"2px",left:on?"16px":"2px",width:"14px",height:"14px",borderRadius:"50%",background:"#fff",transition:"left 0.2s"}}/>
                    </div>
                    <div style={{flex:1,minWidth:0}}>
                      <div style={{fontSize:"0.82rem",fontWeight:600,color:on?"#e5e7eb":"#9ca3af"}}>{f.label}</div>
                      <div style={{fontSize:"0.7rem",color:"#6b7280"}}>{f.desc}</div>
                    </div>
                    {dif&&<span style={{padding:"1px 7px",borderRadius:"6px",fontSize:"0.62rem",fontWeight:700,background:"#1c1500",color:"#fbbf24",flexShrink:0}}>cambiado: {on?"encendido":"apagado"}</span>}
                    {f.defaultOff&&!on&&<span style={{fontSize:"0.62rem",color:"#6b7280",flexShrink:0}}>sensible · apagada</span>}
                  </div>
                );
              })}
            </div>
          );
        })}
        <div style={{display:"flex",gap:"8px",marginTop:"12px",flexWrap:"wrap"}}>
          <button onClick={async()=>{if(!window.confirm("¿Volver a los permisos del perfil Colaborador (se descartan los cambios de este usuario)?"))return;setUsuarios(prev=>prev.map(x=>x.id===u.id?{...x,permisos:{}}:x));await updateDoc(doc(db,"usuarios",u.id),{permisos:{}});}} style={{...S.btnSm(false),fontSize:"0.7rem"}}>Restablecer al perfil</button>
          <button onClick={()=>{const todo={};FEATURES.forEach(f=>{todo[f.key]=true;});guardarTodo(todo);}} style={{...S.btnSm(false),color:"#10b981",borderColor:"#065f46",fontSize:"0.7rem"}}>Habilitar todo</button>
          <button onClick={()=>{const nada={};FEATURES.forEach(f=>{nada[f.key]=false;});guardarTodo(nada);}} style={{...S.btnSm(false),color:"#f87171",borderColor:"#7f1d1d",fontSize:"0.7rem"}}>Deshabilitar todo</button>
          <button onClick={()=>setVerMatriz(true)} style={{...S.btnSm(false,"#6366f1"),fontSize:"0.7rem",marginLeft:"auto"}}>Ver matriz de todos ↗</button>
        </div>
      </div>
    );
  };

  if(loading)return<div style={{textAlign:"center",padding:"2rem",color:"#4b5563"}}>Cargando...</div>;

  return(
    <div>
      {toast&&<div style={{position:"fixed",top:"16px",right:"16px",zIndex:999,background:"#041f14",border:"1px solid #10b981",borderRadius:"10px",padding:"0.6rem 1.1rem",color:"#34d399",fontWeight:700,fontSize:"0.82rem"}}>{toast}</div>}

      {/* Matriz de permisos: quién puede qué (solo lectura) */}
      <div style={{marginBottom:"1rem"}}>
        <button onClick={()=>setVerMatriz(v=>!v)} style={S.btnSm(verMatriz,"#6366f1")}>🔐 {verMatriz?"Ocultar":"Ver"} matriz de permisos</button>
        {verMatriz&&(()=>{
          const cols=usuarios.filter(u=>u.rol==="colaborador"&&u.activo!==false);
          const celda=(u,f)=>puedeVer({rol:"colaborador",permisos:u.permisos||{}},f.key);
          return(
            <div style={{...S.card,padding:"0.9rem",marginTop:"0.6rem",overflowX:"auto"}}>
              <div style={{color:"#6b7280",fontSize:"0.72rem",marginBottom:"0.6rem"}}>Admin: acceso total. Armador, Expedición y Logística: acceso según su rol (no depende de esta tabla). Acá se ven los colaboradores activos; se cambian desde "Permisos" de cada usuario.</div>
              {cols.length===0?<div style={{color:"#4b5563",fontSize:"0.8rem"}}>No hay colaboradores activos.</div>:(
                <table style={{borderCollapse:"collapse",fontSize:"0.74rem",width:"100%"}}>
                  <thead><tr>
                    <th style={{textAlign:"left",padding:"4px 8px",color:"#9ca3af",borderBottom:"1px solid #252d40"}}>Función</th>
                    {cols.map(u=><th key={u.id} style={{padding:"4px 8px",color:"#e5e7eb",borderBottom:"1px solid #252d40",whiteSpace:"nowrap"}}>{u.alias||u.usuario}</th>)}
                  </tr></thead>
                  <tbody>
                    {FEATURES.map(f=>(
                      <tr key={f.key}>
                        <td style={{padding:"3px 8px",color:"#cbd5e1",borderBottom:"1px solid #12182a",whiteSpace:"nowrap"}}>{f.grupo==="tabs"?"Tab · ":"Acción · "}{f.label}{f.defaultOff&&<span style={{marginLeft:"6px",color:"#f59e0b",fontSize:"0.62rem"}}>apagada por defecto</span>}</td>
                        {cols.map(u=>{const ok=celda(u,f);return<td key={u.id} style={{textAlign:"center",padding:"3px 8px",borderBottom:"1px solid #12182a",color:ok?"#10b981":"#4b5563",fontWeight:700}}>{ok?"✓":"—"}</td>;})}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          );
        })()}
      </div>

      {/* ═══ Usuarios y permisos: lista a la izquierda, detalle a la derecha ═══ */}
      <div style={{display:"flex",gap:"12px",alignItems:"flex-start",flexWrap:"wrap"}}>
        {/* Lista */}
        <div style={{...S.card,padding:"8px",width:"270px",flex:"0 0 270px",maxWidth:"100%"}}>
          <div style={{display:"flex",gap:"6px",padding:"2px 2px 8px"}}>
            <input value={busqU} onChange={e=>setBusqU(e.target.value)} placeholder="Buscar usuario" style={{...S.input,flex:1,minWidth:0,padding:"5px 8px",fontSize:"0.8rem"}}/>
            <button onClick={nuevoUsuario} style={{...S.btnSm(selId==="nuevo","#6366f1"),whiteSpace:"nowrap"}}>+ Nuevo</button>
          </div>
          {usuarios.length===0&&<div style={{padding:"1.2rem",textAlign:"center",color:"#4b5563",fontSize:"0.8rem"}}>No hay usuarios creados</div>}
          {ORDEN_ROLES.map(r=>{
            const lista=usuariosFiltrados.filter(u=>(ROL_C[u.rol]?u.rol:"colaborador")===r);
            if(!lista.length)return null;
            return(
              <div key={r}>
                <div style={{fontSize:"0.62rem",fontWeight:700,letterSpacing:"0.07em",color:"#6b7280",textTransform:"uppercase",padding:"8px 8px 3px"}}>{GRUPO_ROL[r]}</div>
                {lista.map(u=>{
                  const on=selId===u.id;
                  return(
                    <div key={u.id} onClick={()=>elegirUsuario(u)} style={{display:"flex",alignItems:"center",gap:"8px",padding:"6px 8px",borderRadius:"8px",cursor:"pointer",background:on?"#1a1f3a":"transparent",border:"1px solid "+(on?"#4f46e5":"transparent"),opacity:u.activo?1:0.5}}>
                      <div style={{width:"28px",height:"28px",borderRadius:"50%",background:(ROL_C[u.rol]||ROL_C.colaborador).color+"33",color:(ROL_C[u.rol]||ROL_C.colaborador).color,display:"flex",alignItems:"center",justifyContent:"center",fontSize:"0.68rem",fontWeight:800,flexShrink:0}}>{inicialesU(u)}</div>
                      <div style={{flex:1,minWidth:0}}>
                        <div style={{fontSize:"0.82rem",fontWeight:600,color:"#e5e7eb",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{u.alias||u.usuario}</div>
                        {(u.rol==="logistica"&&u.logistica)||(u.armadorId&&armadoresConfig.find(a=>a.id===u.armadorId))?<div style={{fontSize:"0.65rem",color:"#6b7280",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{u.rol==="logistica"?u.logistica:armadoresConfig.find(a=>a.id===u.armadorId)?.nombre}</div>:null}
                      </div>
                      <div title={u.activo?"Activo":"Inactivo"} style={{width:"7px",height:"7px",borderRadius:"50%",background:u.activo?"#10b981":"#4b5563",flexShrink:0}}/>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>

        {/* Detalle */}
        <div style={{...S.card,padding:"1rem 1.1rem",flex:"1 1 340px",minWidth:0}}>
          {!selId&&<div style={{padding:"3rem 1rem",textAlign:"center",color:"#4b5563",fontSize:"0.85rem"}}>Elegí un usuario de la lista o creá uno nuevo.</div>}
          {selId&&(()=>{
            const u=selId==="nuevo"?null:selUser;
            if(selId!=="nuevo"&&!u)return<div style={{padding:"2rem",textAlign:"center",color:"#4b5563"}}>Usuario no encontrado.</div>;
            const rc=ROL_C[(u?u.rol:form.rol)]||ROL_C.colaborador;
            const tab=u?tabU:"datos";
            return(
              <div>
                <div style={{display:"flex",alignItems:"center",gap:"10px",marginBottom:"0.8rem",flexWrap:"wrap"}}>
                  <div style={{width:"38px",height:"38px",borderRadius:"50%",background:rc.color+"33",color:rc.color,display:"flex",alignItems:"center",justifyContent:"center",fontSize:"0.8rem",fontWeight:800}}>{u?inicialesU(u):"+"}</div>
                  <div style={{minWidth:0}}>
                    <div style={{fontSize:"1rem",fontWeight:700,color:"#e5e7eb"}}>{u?(u.alias||u.usuario):"Nuevo usuario"}</div>
                    {u&&<div style={{fontSize:"0.7rem",color:"#6b7280"}}>{u.usuario}</div>}
                  </div>
                  <span style={{padding:"2px 9px",background:rc.color+"22",color:rc.color,borderRadius:"6px",fontSize:"0.68rem",fontWeight:700}}>{rc.label}</span>
                  {u&&!u.activo&&<span style={{padding:"2px 9px",background:"#1c0a0a",color:"#f87171",borderRadius:"6px",fontSize:"0.68rem",fontWeight:700}}>Inactivo</span>}
                  {u&&<div style={{marginLeft:"auto",display:"flex",gap:"6px"}}>
                    <button onClick={()=>toggleActivo(u)} style={S.btnSm(u.activo,u.activo?"#ef4444":"#10b981")}>{u.activo?"Desactivar":"Activar"}</button>
                    {esAdmin&&<button onClick={()=>eliminarUsuario(u)} title="Eliminar" style={{...S.btnSm(false),color:"#f87171",borderColor:"#7f1d1d",fontSize:"0.7rem"}}>🗑</button>}
                  </div>}
                </div>
                {u&&<div style={{display:"flex",gap:"4px",borderBottom:"1px solid #252d40",marginBottom:"0.9rem"}}>
                  {[["permisos","Permisos"],["datos","Datos y acceso"]].map(([k,l])=>(
                    <div key={k} onClick={()=>setTabU(k)} style={{padding:"6px 14px",fontSize:"0.8rem",cursor:"pointer",fontWeight:tab===k?700:500,color:tab===k?"#e5e7eb":"#6b7280",borderBottom:"2px solid "+(tab===k?"#6366f1":"transparent")}}>{l}</div>
                  ))}
                </div>}

                {tab==="permisos"&&u&&renderPermisos(u)}

                {tab==="datos"&&(
                  <div>
                    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:"0.65rem",marginBottom:"0.9rem"}}>
                      <div>
                        <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>Usuario</div>
                        <input value={form.usuario} onChange={e=>setForm(p=>({...p,usuario:e.target.value}))} placeholder="nombre.usuario" style={{...S.input,width:"100%"}}/>
                      </div>
                      <div>
                        <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>Contraseña</div>
                        <input type="password" autoComplete="new-password" value={form.password} onChange={e=>setForm(p=>({...p,password:e.target.value}))} placeholder={editId?"(dejar vacío para no cambiarla)":"contraseña (mín. 6)"} style={{...S.input,width:"100%"}}/>
                      </div>
                      <div>
                        <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>Rol</div>
                        <select value={form.rol} onChange={e=>setForm(p=>({...p,rol:e.target.value,logistica:"",alias:"",armadorId:""}))} style={{...S.input,width:"100%"}}>
                          <option value="admin">Administrador</option>
                          <option value="colaborador">Colaborador</option>
                          <option value="logistica">Logistica</option>
                          <option value="expedicion">Expedicion</option>
                          <option value="armador">Armador</option>
                        </select>
                      </div>
                      {form.rol==="logistica"&&<div>
                        <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>Nombre visible para la logística</div>
                        <input value={form.alias||""} onChange={ev=>setForm(p=>({...p,alias:ev.target.value}))} placeholder="Ej: Logística 1" style={{...S.input,width:"100%",marginBottom:"8px"}}/>
                        <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>Logistica asignada</div>
                        <select value={form.logistica} onChange={e=>setForm(p=>({...p,logistica:e.target.value}))} style={{...S.input,width:"100%"}}>
                          <option value="">Elegir...</option>
                          {logActivas.map(l=><option key={l} value={l}>{l}</option>)}
                        </select>
                      </div>}
                      {(form.rol==="armador"||form.rol==="colaborador")&&<div>
                        <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>
                          Armador vinculado{form.rol==="colaborador"&&<span style={{fontWeight:400,marginLeft:"4px"}}>(opcional)</span>}
                        </div>
                        <select value={form.armadorId} onChange={e=>setForm(p=>({...p,armadorId:e.target.value}))} style={{...S.input,width:"100%"}}>
                          <option value="">{form.rol==="armador"?"Elegir...":"Ninguno"}</option>
                          {armadoresConfig.map(a=><option key={a.id} value={a.id}>{a.nombre}</option>)}
                        </select>
                        {form.rol==="armador"&&armadoresConfig.length===0&&<div style={{color:"#f59e0b",fontSize:"0.7rem",marginTop:"4px"}}>No hay armadores configurados todavía — agregá uno en la sección Expedición más abajo.</div>}
                      </div>}
                    </div>
                    {u&&u.rol==="armador"&&(
                      <div onClick={()=>toggleSalidaArmador(u)} style={{display:"flex",alignItems:"center",gap:"10px",padding:"8px 10px",borderRadius:"8px",background:"#12172a",border:"1px solid #252d40",cursor:"pointer",marginBottom:"0.9rem"}}>
                        <div style={{width:"32px",height:"18px",borderRadius:"9px",background:u.puedeSalida?"#a78bfa":"#374151",position:"relative",flexShrink:0}}><div style={{position:"absolute",top:"2px",left:u.puedeSalida?"16px":"2px",width:"14px",height:"14px",borderRadius:"50%",background:"#fff",transition:"left 0.2s"}}/></div>
                        <div><div style={{fontSize:"0.82rem",fontWeight:600,color:"#e5e7eb"}}>🚚 Puede pasar a modo Salida</div><div style={{fontSize:"0.7rem",color:"#6b7280"}}>Permite que este armador despache sin volver a iniciar sesión.</div></div>
                      </div>
                    )}
                    <div style={{display:"flex",gap:"0.5rem",flexWrap:"wrap"}}>
                      <button onClick={guardar} style={{...S.btn(true),background:"linear-gradient(135deg,#6366f1,#8b5cf6)"}}>{editId?"Guardar cambios":"Crear usuario"}</button>
                      {!u&&<button onClick={()=>{setSelId(null);setEditId(null);setForm(FORM_VACIO);}} style={S.btn(false)}>Cancelar</button>}
                      {esAdmin&&<button onClick={async()=>{
                        if(!window.confirm("Convierte todas las contraseñas que sigan en texto plano a formato protegido (hash). No cambia ninguna contraseña. ¿Continuar?"))return;
                        try{const r=await apiFetch("/api/admin-usuarios",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({accion:"migrar"})});const d=await r.json();mostrarToast(r.ok?`🔒 ${d.migrados} contraseña(s) protegidas (de ${d.total} usuarios)`:"⚠ "+(d.error||r.status));}catch(e){mostrarToast("⚠ No se pudo ejecutar");}
                      }} style={{...S.btn(false),color:"#10b981",borderColor:"#065f46"}}>🔒 Proteger contraseñas</button>}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </div>
      </div>

      {/* ═══ Configuración Expedición ═══ */}
      <div style={{...S.card,padding:0,overflow:"hidden",marginTop:"1.5rem"}}>
        <div style={{padding:"0.75rem 1rem",background:"#12172a",borderBottom:"1px solid #252d40",display:"flex",alignItems:"center",gap:"8px"}}>
          <span style={{fontSize:"0.72rem",fontWeight:700,color:"#f59e0b",textTransform:"uppercase",letterSpacing:"0.06em"}}>⚙ Expedición</span>
          <span style={{fontSize:"0.65rem",color:"#4b5563"}}>Configuración del tab de armado y expedición</span>
        </div>
        <div style={{padding:"1rem"}}>
          {/* Toggle impresión */}
          <div style={{display:"flex",alignItems:"center",gap:"12px",marginBottom:"1.25rem",padding:"0.85rem 1rem",background:"#12172a",borderRadius:"10px",border:"1px solid #252d40",cursor:"pointer"}}
            onClick={()=>setConfigExpedicion(p=>({...p,impresionHabilitada:!p.impresionHabilitada}))}>
            <div style={{width:"42px",height:"24px",borderRadius:"12px",background:impresionHabilitada?"#10b981":"#374151",position:"relative",flexShrink:0,transition:"background 0.2s"}}>
              <div style={{position:"absolute",top:"3px",left:impresionHabilitada?"21px":"3px",width:"18px",height:"18px",borderRadius:"50%",background:"#fff",transition:"left 0.2s"}}/>
            </div>
            <div>
              <div style={{fontSize:"0.88rem",fontWeight:600,color:"#e5e7eb"}}>Impresión automática de etiquetas</div>
              <div style={{fontSize:"0.72rem",color:"#6b7280",marginTop:"2px"}}>
                {impresionHabilitada?"Habilitada — al marcar armado se imprimen las etiquetas Umpapel de todos los bultos (Tienda Nube y manuales; Flex solo con más de 1 bulto)":"Deshabilitada — las etiquetas no se imprimirán automáticamente al escanear"}
              </div>
            </div>
          </div>
          {/* Lista armadores */}
          <div style={{fontSize:"0.65rem",color:"#6b7280",fontWeight:700,textTransform:"uppercase",marginBottom:"8px"}}>Armadores ({armadoresConfig.filter(a=>a.activo!==false).length} activos)</div>
          {armadoresConfig.length===0&&<div style={{padding:"0.75rem",background:"#12172a",borderRadius:"8px",color:"#4b5563",fontSize:"0.8rem",marginBottom:"8px"}}>Sin armadores. Agregá los nombres del equipo de preparación.</div>}
          <div style={{display:"grid",gap:"6px",marginBottom:"0.75rem"}}>
            {armadoresConfig.map((arm,i)=>{
              const inactivo=arm.activo===false;
              const editando=editingArmId===arm.id;
              return(
              <div key={arm.id} style={{display:"flex",alignItems:"center",gap:"8px",padding:"8px 12px",background:inactivo?"#0c0e14":"#12172a",borderRadius:"8px",border:"1px solid "+(inactivo?"#1e2535":"#252d40"),opacity:inactivo?0.6:1}}>
                <span style={{fontSize:"0.8rem",fontWeight:800,color:"#374151",minWidth:"18px"}}>{i+1}</span>
                {editando
                  ?<input autoFocus value={editingArmNombre} onChange={e=>setEditingArmNombre(e.target.value)}
                      onKeyDown={e=>{if(e.key==="Enter")confirmarRenombre(arm.id);if(e.key==="Escape"){setEditingArmId(null);}}}
                      style={{...S.input,flex:1,padding:"3px 8px",fontSize:"0.85rem"}}/>
                  :<span style={{flex:1,fontSize:"0.9rem",fontWeight:600,color:inactivo?"#6b7280":arm.color||"#e5e7eb"}}>
                    {arm.nombre}{inactivo&&<span style={{marginLeft:"6px",fontSize:"0.62rem",background:"#374151",color:"#9ca3af",padding:"1px 5px",borderRadius:"4px",fontWeight:700}}>INACTIVO</span>}
                  </span>
                }
                {editando
                  ?<button onClick={()=>confirmarRenombre(arm.id)} style={{padding:"3px 8px",borderRadius:"5px",fontSize:"0.65rem",fontWeight:700,cursor:"pointer",background:"#0a2a1c",border:"1px solid #10b981",color:"#34d399"}}>✓</button>
                  :<button onClick={()=>{setEditingArmId(arm.id);setEditingArmNombre(arm.nombre);}} title="Renombrar"
                      style={{background:"none",border:"1px solid #374151",borderRadius:"5px",color:"#9ca3af",cursor:"pointer",fontSize:"0.7rem",padding:"2px 6px",flexShrink:0}}>✏️</button>
                }
                {/* Toggle activo */}
                <button onClick={()=>toggleActivoArmador(arm.id,arm.activo!==false)} title={inactivo?"Reactivar":"Desactivar"}
                  style={{padding:"3px 8px",borderRadius:"5px",fontSize:"0.65rem",fontWeight:700,cursor:"pointer",flexShrink:0,
                    background:inactivo?"#12172a":"#1c0a0a",border:"1px solid "+(inactivo?"#374151":"#b91c1c"),color:inactivo?"#6b7280":"#f87171"}}>
                  {inactivo?"Reactivar":"Desactivar"}
                </button>
                {/* Toggle controlador */}
                {!inactivo&&<button onClick={()=>setConfigExpedicion(p=>({...p,armadores:p.armadores.map(a=>a.id===arm.id?{...a,puedeControlar:!a.puedeControlar}:a)}))}
                  style={{padding:"3px 8px",borderRadius:"5px",fontSize:"0.65rem",fontWeight:700,cursor:"pointer",flexShrink:0,
                    background:arm.puedeControlar?"#0a2a1c":"#12172a",
                    border:"1px solid "+(arm.puedeControlar?"#10b981":"#374151"),
                    color:arm.puedeControlar?"#34d399":"#4b5563"}}>
                  🔍 {arm.puedeControlar?"Control: ON":"Control: OFF"}
                </button>}
                {!inactivo&&<div style={{display:"flex",gap:"4px",flexWrap:"wrap"}}>
                  {ARM_COLORS.map(c=>(
                    <button key={c} onClick={()=>setConfigExpedicion(p=>({...p,armadores:p.armadores.map(a=>a.id===arm.id?{...a,color:c}:a)}))}
                      style={{width:"16px",height:"16px",borderRadius:"50%",background:c,border:arm.color===c?"2px solid #fff":"2px solid transparent",cursor:"pointer",padding:0,flexShrink:0}}/>
                  ))}
                </div>}
              </div>
            );})}
          </div>
          <div style={{display:"flex",gap:"8px"}}>
            <input value={nuevoArmador} onChange={e=>setNuevoArmador(e.target.value)}
              onKeyDown={e=>{if(e.key==="Enter")agregarArmador();}}
              placeholder="Nombre del armador..." style={{...S.input,flex:1}}/>
            <button onClick={agregarArmador} style={{...S.btn(true),background:"linear-gradient(135deg,#6366f1,#8b5cf6)",whiteSpace:"nowrap"}}>+ Agregar</button>
          </div>

        </div>
      </div>

    </div>
  );
}


// ════════════════════════════════════════════════════════════════════
// VISTA LOGISTICA — solo lectura, filtrada por su empresa
// ════════════════════════════════════════════════════════════════════
function VistaLogistica({envios,sesion,lc}){
  const hoy=fechaHoy();
  const [modFecha,setModFecha]=useState("proximos");
  const [rangoD,setRangoD]=useState(hoy);
  const [rangoH,setRangoH]=useState(hoy);
  const [filTurno,setFilTurno]=useState("TODOS");
  const [filTipo,setFilTipo]=useState("TODOS");
  const [busqueda,setBusqueda]=useState("");
  const [expandId,setExpandId]=useState(null);
  const logNombre=sesion.logistica;
  const mostrarImporte=lc[logNombre]?.mostrarImporteLg===true;

  // proximos = hoy + 7 dias futuros
  const d7=new Date(hoy+"T00:00:00");d7.setDate(d7.getDate()+7);
  const hasta7=d7.toISOString().split("T")[0];

  const filtrados=[...envios].filter(e=>{
    if(e.trans!==logNombre)return false;
    if(getEstado(e)==="cancelado")return false;
    const fEnv=e.fecha||e.fechaVenta||"";
    if(modFecha==="hoy"&&fEnv!==hoy)return false;
    if(modFecha==="proximos"&&(fEnv<hoy||fEnv>hasta7))return false;
    if(modFecha==="rango"&&(fEnv<rangoD||fEnv>rangoH))return false;
    if(filTurno==="SIN_TURNO"){if(e.turno)return false;}else if(filTurno!=="TODOS"&&e.turno!==filTurno)return false;
    if(filTipo==="FLEX"&&e.origen!=="ML")return false;
    if(filTipo==="NOFLEX"&&e.origen==="ML")return false;
    if(busqueda){const srch=norm(busqueda);return norm(e.direccion).includes(srch)||norm(e.partido).includes(srch)||norm(e.clienteNombre).includes(srch)||(e.nroOrdenTN||"").includes(srch);}
    return true;
  }).sort((a,b)=>{
    const la=a.loteImportacion||"9";const lb=b.loteImportacion||"9";
    if(la!==lb)return la.localeCompare(lb);
    const fa=a.fecha||a.fechaVenta||"";const fb=b.fecha||b.fechaVenta||"";
    if(fa!==fb)return fa.localeCompare(fb);
    const ta=TURNOS.indexOf(a.turno);const tb=TURNOS.indexOf(b.turno);
    return ta-tb;
  });

  const lcD=lc[logNombre]||{color:"#6366f1",bg:"#0c1a2e"};
  const cobPendiente=filtrados.filter(e=>e.cobranza!==null&&!e.cobranzaRecibida).reduce((s,e)=>s+(e.cobranza||0),0);

  return(
    <div style={{minHeight:"100vh",background:"#0a0e1a",color:"#fff",fontFamily:"sans-serif"}}>
      <style>{`*{box-sizing:border-box;}::-webkit-scrollbar{width:4px;}::-webkit-scrollbar-thumb{background:#252d40;border-radius:3px;}`}</style>
      <div style={{position:"sticky",top:0,zIndex:100,background:"#0f1420",borderBottom:"1px solid #1a1f2e",padding:"0.7rem 1rem",display:"flex",alignItems:"center",gap:"0.75rem",flexWrap:"wrap"}}>
        <div style={{width:"26px",height:"26px",background:"linear-gradient(135deg,#6366f1,#8b5cf6)",borderRadius:"7px",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>🛵</div>
        <div>
          <div style={{fontWeight:800,fontSize:"0.92rem"}}>EnviosHub<VersionChip/></div>
          <BuildTime/>
          <div style={{color:lcD.color,fontSize:"0.65rem",fontWeight:700}}>{logNombre}</div>
        </div>
        <div style={{display:"flex",gap:"3px",flexWrap:"wrap",marginLeft:"8px"}}>
          {[{k:"hoy",l:"Hoy"},{k:"proximos",l:"Proximos 7 dias"},{k:"todos",l:"Todos"},{k:"rango",l:"Rango"}].map(x =><button key={x.k} onClick={()=>setModFecha(x.k)} style={{...S.btn(modFecha===x.k),padding:"0.28rem 0.6rem",fontSize:"0.72rem"}}>{x.l}</button>)}
          {modFecha==="rango"&&<><input type="date" value={rangoD} onChange={e=>setRangoD(e.target.value)} style={{...S.input,padding:"3px 8px",width:"130px",fontSize:"0.72rem"}}/><input type="date" value={rangoH} onChange={e=>setRangoH(e.target.value)} style={{...S.input,padding:"3px 8px",width:"130px",fontSize:"0.72rem"}}/></>}
          <span style={{color:"#374151",fontSize:"0.6rem",alignSelf:"center"}}>|</span>
          {["TODOS",...TURNOS].map(t =><button key={t} onClick={()=>setFilTurno(t)} style={{...S.btnSm(filTurno===t,"#8b5cf6"),padding:"0.28rem 0.6rem",fontSize:"0.72rem"}}>{t}</button>)}<button onClick={()=>setFilTurno("SIN_TURNO")} style={{...S.btnSm(filTurno==="SIN_TURNO","#6b7280"),padding:"0.28rem 0.6rem",fontSize:"0.72rem"}}>Sin turno</button>
          <span style={{color:"#374151",fontSize:"0.6rem",alignSelf:"center"}}>|</span>
          <button onClick={()=>setFilTipo("TODOS")} style={{...S.btnSm(filTipo==="TODOS"),padding:"0.28rem 0.6rem",fontSize:"0.72rem"}}>Todos</button>
          <button onClick={()=>setFilTipo("FLEX")} style={{padding:"0.28rem 0.6rem",fontSize:"0.72rem",borderRadius:"6px",fontWeight:700,cursor:"pointer",background:filTipo==="FLEX"?"#0d1c04":"#0f1420",color:filTipo==="FLEX"?"#84cc16":"#4b7a10",border:"1px solid "+(filTipo==="FLEX"?"#84cc16":"#1a3008")}}>FLEX</button>
          <button onClick={()=>setFilTipo("NOFLEX")} style={{...S.btnSm(filTipo==="NOFLEX","#6366f1"),padding:"0.28rem 0.6rem",fontSize:"0.72rem"}}>NO FLEX</button>
        </div>
        <input value={busqueda} onChange={e=>setBusqueda(e.target.value)} placeholder="Buscar..." style={{...S.input,width:"160px",padding:"0.3rem 0.65rem",fontSize:"0.78rem"}}/>
        <div style={{marginLeft:"auto",display:"flex",alignItems:"center",gap:"0.5rem",flexWrap:"wrap"}}>
          <button onClick={()=>{
            const filas=filtrados.sort((a,b)=>(a.loteImportacion||"9").localeCompare(b.loteImportacion||"9")).map((e,i)=>{
              const esFlex=e.origen==="ML";
              const lote=e.loteImportacion?new Date(e.loteImportacion).toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit",hour12:false}):"";
              const nroRef=esFlex?(e.nroSeguimiento||""):("#"+(e.nroOrdenTN||""));
              const zona=getZonaMLExt(e.partido,e.cp)||"";
              return{"#":i+1,
                Lote:lote,
                Tipo:e.tipoEntrega==="COMERCIAL"?"COM":e.tipoEntrega==="RESIDENCIAL"?"RES":"",
                Direccion:[e.direccion,e.localidad,e.partido,e.cp].filter(Boolean).join(" · "),
                Referencia:(e.referencia&&!e.direccion.toLowerCase().includes(e.referencia.toLowerCase().slice(0,20)))?e.referencia:"",
                NroEnvio:esFlex?nroRef:"",
                NroOrden:esFlex?"":nroRef,
                Zona:zona,
                Turno:e.turno||"",
                Fecha:e.fecha||"",
                Bultos:e.bultos||1,
                Cobrar:e.cobranza||""};
            });
            exportarXLSX(filas,"envios_"+logNombre+"_"+fechaHoy());
          }} style={{...S.btnSm(false),border:"1px solid #10b981",color:"#10b981",padding:"4px 10px",fontSize:"0.72rem"}}>⬇ Excel</button>
          <button onClick={()=>{
            const ahora=new Date();
            const ts=ahora.toLocaleDateString("es-AR",{weekday:"long",day:"numeric",month:"long",year:"numeric"})+" "+ahora.toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit",hour12:false});
            const hayCobro=filtrados.some(e=>e.cobranza!==null&&e.cobranza>0);
            const rows=filtrados.map((e,i)=>{
              const esFlex=e.origen==="ML";
              const dir=[e.direccion,e.localidad,e.partido,e.cp].filter(Boolean).join(" · ");
              const nroRef=esFlex?(e.nroSeguimiento||e.id.slice(-10)):("#"+(e.nroOrdenTN||e.id.slice(-8)));
              const lote=esFlex&&e.loteImportacion?new Date(e.loteImportacion).toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit",hour12:false}):"—";
              const tipo=e.tipoEntrega==="COMERCIAL"?"COM":e.tipoEntrega==="RESIDENCIAL"?"RES":"—";
              const cobrar=e.cobranza?"$"+Number(e.cobranza).toLocaleString("es-AR"):"—";
              return`<tr style="background:${i%2===0?"#fff":"#f9f9f9"}"><td style="text-align:center;padding:3px 4px;color:#888;border-bottom:0.5px solid #ddd;">${i+1}</td><td style="padding:3px 4px;border-bottom:0.5px solid #ddd;color:#16a34a;font-size:9px;font-weight:700;">${lote}</td><td style="padding:3px 4px;border-bottom:0.5px solid #ddd;text-align:center;font-size:9px;font-weight:700;background:${e.tipoEntrega==="COMERCIAL"?"#dbeafe":e.tipoEntrega?"#dcfce7":"transparent"};color:${e.tipoEntrega==="COMERCIAL"?"#1d4ed8":e.tipoEntrega?"#15803d":"#aaa"};">${tipo}</td><td style="padding:3px 4px;border-bottom:0.5px solid #ddd;font-weight:500;">${dir}${(e.referencia&&!e.direccion.toLowerCase().includes(e.referencia.toLowerCase().slice(0,20)))?" — "+e.referencia:""}</td><td style="padding:3px 4px;border-bottom:0.5px solid #ddd;font-family:monospace;font-size:9px;color:#444;">${nroRef}</td><td style="padding:3px 4px;border-bottom:0.5px solid #ddd;text-align:center;">${e.turno||"—"}</td><td style="padding:3px 4px;border-bottom:0.5px solid #ddd;text-align:center;">${e.fecha?fmtCorta(e.fecha):"—"}</td><td style="padding:3px 4px;border-bottom:0.5px solid #ddd;text-align:center;font-weight:${e.preparado&&(e.bultos||1)>1?700:400};color:${!e.preparado?"#d97706":"inherit"};">${e.preparado?(e.bultos||1):"N/P"}</td>${hayCobro?`<td style="padding:3px 4px;border-bottom:0.5px solid #ddd;text-align:right;font-weight:${e.cobranza?"600":"400"};color:${e.cobranza?"#b45309":"#aaa"};">${cobrar}</td>`:""}<td style="padding:3px 4px;border-bottom:0.5px solid #ddd;text-align:center;"><div style="width:11px;height:11px;border:1px solid #aaa;border-radius:1px;display:inline-block;"></div></td></tr>`;
            }).join("");
            const html=`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Envios ${logNombre}</title><style>@page{size:A4 landscape;margin:8mm 10mm;}body{font-family:Arial,sans-serif;font-size:11px;margin:0;color:#111;}table{width:100%;border-collapse:collapse;}th{background:#e8e8e8;padding:3px 4px;text-align:left;font-size:9px;font-weight:700;text-transform:uppercase;color:#555;border-bottom:1.5px solid #333;}@media print{button{display:none!important;}}</style></head><body><div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:3px;"><span style="font-weight:700;font-size:13px;">Envios — ${logNombre} · ${ts}</span><span style="font-size:10px;color:#888;">${filtrados.length} envios</span></div><table><thead><tr><th style="width:20px;">#</th><th style="width:55px;">Lote</th><th style="width:38px;text-align:center;">Tipo</th><th>Direccion · Localidad · Partido · CP · Referencia</th><th style="width:100px;">Nro envio</th><th style="width:32px;text-align:center;">Turno</th><th style="width:42px;text-align:center;">Fecha</th><th style="width:28px;text-align:center;">Blts</th>${hayCobro?"<th style='width:72px;text-align:right;'>Cobrar</th>":""}<th style="width:18px;text-align:center;">Chk</th></tr></thead><tbody>${rows}</tbody></table><div style="border-top:1.5px solid #333;margin-top:4px;padding-top:3px;font-size:9px;color:#555;">${filtrados.length} envios</div><script>window.onload=function(){window.print();}<\/script></body></html>`;
            const w=window.open("","_blank");if(!w){alert("Permite ventanas emergentes.");return;}w.document.write(html);w.document.close();
          }} style={{...S.btnSm(true),background:"linear-gradient(135deg,#6366f1,#8b5cf6)",padding:"4px 10px",fontSize:"0.72rem",border:"none"}}>Imprimir</button>
          <span style={{color:"#4b5563",fontSize:"0.72rem"}}>{sesion.usuario}</span>
          <button onClick={()=>{clearSession();window.location.reload();}} style={{...S.btnSm(false),color:"#f87171"}}>Salir</button>
        </div>
      </div>
      <div style={{padding:"0.85rem 1rem",maxWidth:"900px",margin:"0 auto"}}>
        <div style={{display:"flex",gap:"8px",marginBottom:"0.75rem",flexWrap:"wrap"}}>
          <div style={{...S.card,padding:"0.75rem 1rem",flex:1}}>
            <div style={{color:lcD.color,fontWeight:800,fontSize:"1.6rem",lineHeight:1}}>{filtrados.length}</div>
            <div style={{color:"#6b7280",fontSize:"0.62rem",marginTop:"2px"}}>Envios</div>
          </div>
          <div style={{...S.card,padding:"0.75rem 1rem",flex:1}}>
            <div style={{color:"#f59e0b",fontWeight:800,fontSize:"1.1rem"}}>{filtrados.filter(e=>getEstado(e)==="sin_asignar").length}</div>
            <div style={{color:"#6b7280",fontSize:"0.62rem",marginTop:"2px"}}>Sin asignar</div>
          </div>
          {cobPendiente>0&&<div style={{...S.card,padding:"0.75rem 1rem",flex:1,borderLeft:"3px solid #fbbf24"}}>
            <div style={{color:"#fbbf24",fontWeight:800,fontSize:"0.95rem"}}>{fmt(cobPendiente)}</div>
            <div style={{color:"#6b7280",fontSize:"0.62rem",marginTop:"2px"}}>A cobrar</div>
          </div>}
          {mostrarImporte&&<div style={{...S.card,padding:"0.75rem 1rem",flex:1}}>
            <div style={{color:"#10b981",fontWeight:800,fontSize:"0.95rem"}}>{fmt(filtrados.reduce((s,e)=>s+(getTarifaLog(e)),0))}</div>
            <div style={{color:"#6b7280",fontSize:"0.62rem",marginTop:"2px"}}>Total</div>
          </div>}
        </div>
        <div style={{display:"grid",gap:"4px"}}>
          {filtrados.length===0&&<div style={{textAlign:"center",padding:"3rem",color:"#4b5563"}}><div style={{fontSize:"2rem"}}>📭</div><p>Sin envios en este periodo</p></div>}
          {filtrados.map(e=>{
            const zml=getZonaMLExt(e.partido,e.cp);
            const estKey=getEstado(e);
            const estC=ESTADO_C[estKey]||ESTADO_C.sin_asignar;
            const esTN=e.origen==="Tienda Nube";
            const isExp=expandId===e.id;
            return(
              <div key={e.id} style={{...S.card,padding:"0.6rem 0.75rem",opacity:estKey==="cancelado"?0.4:1,cursor:"pointer"}} onClick={()=>setExpandId(isExp?null:e.id)}>
                <div style={{display:"flex",gap:"3px",flexWrap:"wrap",alignItems:"center",marginBottom:"3px"}}>
                  <Bdg label={estC.label} bg={estC.bg} t={estC.t}/>
                  {e.origen==="ML"&&e.loteImportacion&&<Bdg label={new Date(e.loteImportacion).toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit",hour12:false})} bg="#0d1c04" t="#84cc16"/>}
                  {e.tipoEntrega&&<span style={{padding:"1px 6px",background:e.tipoEntrega==="COMERCIAL"?"#0c1a40":"#0a1a0a",color:e.tipoEntrega==="COMERCIAL"?"#38bdf8":"#86efac",borderRadius:"4px",fontSize:"0.65rem",fontWeight:700}}>{e.tipoEntrega==="COMERCIAL"?"COM":"RES"}</span>}
                  {zml&&<Bdg label={zml} bg={ZONA_ML_BG[zml]||"#1a1f2e"} t={ZONA_ML_COLOR[zml]||"#6b7280"}/>}
                  {e.turno&&<Bdg label={e.turno} bg={TURNO_C[e.turno]?.bg||"#130d2a"} t={TURNO_C[e.turno]?.c||"#a78bfa"}/>}
                  {e.fecha&&<Bdg label={fmtCorta(e.fecha)} bg="#12172a" t="#9ca3af"/>}
                  {e.preparado
                    ?<Bdg label={(e.bultos||1)+" bulto"+((e.bultos||1)===1?"":"s")} bg="#0c1a2e" t="#60a5fa"/>
                    :<Bdg label="No preparado" bg="#1c1200" t="#f59e0b"/>
                  }
                  {e.cobranza!==null&&<Bdg label={"Cobrar $"+Number(e.cobranza).toLocaleString("es-AR")} bg="#1c1500" t="#fbbf24"/>}
                  {(!!e.cambio||e.pvSubtipo==="cambio")&&<Bdg label="Cambio" bg="#1c0514" t="#ec4899"/>}
                  {e.retiro!==null&&<Bdg label="Retiro" bg="#1c1000" t="#f97316"/>}
                </div>
                {(()=>{
                  const esFlex=e.origen==="ML";
                  const esPV=e.pvCasoId||e.id?.startsWith("PV");
                  const nombre=e.clienteNombre||e.destinatario||"";
                  let nroColor,nroLabel;
                  if(esTN){nroColor="#7dd3fc";nroLabel=`#${e.nroOrdenTN}`;}
                  else if(esFlex){nroColor="#84cc16";nroLabel=e.nroSeguimiento||e.id;}
                  else if(esPV){nroColor="#c084fc";nroLabel=e.id;}
                  else{nroColor="#f59e0b";nroLabel=e.nroOrdenTN?`#${e.nroOrdenTN}`:e.id;}
                  return(
                    <div style={{display:"flex",gap:"8px",alignItems:"baseline",marginBottom:"1px"}}>
                      <span style={{color:nroColor,fontWeight:700,fontSize:"0.82rem",flexShrink:0}}>{nroLabel}</span>
                      {nombre&&<span style={{color:"#e5e7eb",fontWeight:600,fontSize:"0.82rem",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{nombre}</span>}
                    </div>);
                })()}
                <div style={{color:e.clienteNombre||e.destinatario?"#9ca3af":"#e5e7eb",fontSize:"0.82rem",fontWeight:500}}>{e.direccion}{e.referencia&&!e.direccion.toLowerCase().includes(e.referencia.toLowerCase().slice(0,20))?<span style={{color:"#6b7280",fontWeight:400}}> — {e.referencia}</span>:null}</div>
                <div style={{color:"#6b7280",fontSize:"0.72rem",marginTop:"1px"}}>{e.localidad?e.localidad+" · ":""}{e.partido}{e.cp?" · CP "+e.cp:""}</div>
                {e.telefono&&<div style={{color:"#6b7280",fontSize:"0.72rem"}}>📞 {e.telefono}</div>}
                {/* Info expandida */}
                {isExp&&<div style={{marginTop:"8px",borderTop:"1px solid #252d40",paddingTop:"8px",display:"grid",gap:"6px"}}>
                  {e.notasCliente&&<div style={{background:"#0d1119",borderRadius:"7px",padding:"6px 10px"}}>
                    <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"2px"}}>Notas del cliente</div>
                    <div style={{color:"#e5e7eb",fontSize:"0.78rem",fontStyle:"italic"}}>"{e.notasCliente}"</div>
                  </div>}
                  {e.notasOrden&&<div style={{background:"#0d1119",borderRadius:"7px",padding:"6px 10px"}}>
                    <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"2px"}}>Notas de la orden</div>
                    <div style={{color:"#9ca3af",fontSize:"0.75rem"}}>{e.notasOrden}</div>
                  </div>}
                  {e.observaciones&&<div style={{background:"#0d1119",borderRadius:"7px",padding:"6px 10px"}}>
                    <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"2px"}}>Observaciones</div>
                    <div style={{color:"#9ca3af",fontSize:"0.75rem"}}>{e.observaciones}</div>
                  </div>}
                  {e.cambio&&<div style={{background:"#1c0514",borderRadius:"7px",padding:"6px 10px"}}>
                    <div style={{color:"#ec4899",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"2px"}}>Cambio</div>
                    <div style={{color:"#f9a8d4",fontSize:"0.78rem"}}>{e.cambio}</div>
                  </div>}
                  {e.retiro&&<div style={{background:"#1c1000",borderRadius:"7px",padding:"6px 10px"}}>
                    <div style={{color:"#f97316",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"2px"}}>Retiro</div>
                    <div style={{color:"#fdba74",fontSize:"0.78rem"}}>{e.retiro}</div>
                  </div>}
                  {e.cobranza!==null&&<div style={{background:"#1c1500",borderRadius:"7px",padding:"6px 10px",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                    <div>
                      <div style={{color:"#6b7280",fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",marginBottom:"2px"}}>Cobranza</div>
                      <div style={{color:"#fbbf24",fontWeight:800,fontSize:"1rem"}}>{fmt(e.cobranza)}</div>
                    </div>
                    <div style={{color:e.formaPago==="Efectivo"?"#fbbf24":"#9ca3af",fontSize:"0.75rem"}}>{e.formaPago||"Efectivo"}</div>
                  </div>}
                  {mostrarImporte&&getTarifaLog(e)>0&&<div style={{color:"#10b981",fontWeight:700,fontSize:"0.82rem",paddingTop:"2px"}}>Tarifa: {fmt(getTarifaLog(e))}</div>}
                </div>}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}



// Motivos de entrega fallida
const MOTIVOS_FALLO=[
  {k:"cerrado_no_atendio",l:"Cerrado / No atendió",icon:"🔒"},
  {k:"sin_efectivo",l:"Cliente sin efectivo",icon:"💸"},
  {k:"rechazo",l:"Rechazo del pedido",icon:"📦"},
  {k:"otro",l:"Otro motivo",icon:"✏️"},
];

// ════════════════════════════════════════════════════════════════════
// VISTA ARMADOR — escaneo simple para celular propio, sesión personal
// ════════════════════════════════════════════════════════════════════
// ── Helpers compartidos del flujo de armado (vista del armador y Expedición) ──
function nroVisibleEnvio(e){
  return e.nroSeguimiento||(e.nroOrdenTN?"#"+e.nroOrdenTN:(e.pvCasoId?e.id:String(e.id).slice(-8)));
}
function tipoEnvioInfo(e){
  return e.pvCasoId?{l:"Post venta",bg:"#1e1b4b",c:"#a5b4fc",b:"#4338ca"}
    :e.origen==="ML"?{l:"Flex",bg:"#0d1c04",c:"#84cc16",b:"#3f6212"}
    :e.origen==="Tienda Nube"?{l:"Tienda Nube",bg:"#0c1a2e",c:"#38bdf8",b:"#0c4a6e"}
    :{l:e.origen||"Envío",bg:"#1a1f2e",c:"#9ca3af",b:"#374151"};
}
// Candidatos por código escaneado. Si es el nro de caso PV sin la E (etiquetas viejas), prueba con la E.
function buscarEnviosParaArmar(envios,srch){
  const buscar=s=>{const n=s.replace(/\D/g,"");return envios.map(e=>({e,score:scoreBusqueda(e,s,n)})).filter(x=>x.score>0).sort((a,b)=>b.score-a.score);};
  let c=buscar(srch);
  if(c.length===0&&/^PV\d+$/i.test(srch))c=buscar(srch.toUpperCase()+"E");
  return c;
}
// Alertas antes de armar. bloqueo = no se puede armar; aviso = se arma con atención; info = solo informativo.
function alertasArmado(e,hoy){
  const a=[];
  if(getEstado(e)==="cancelado")a.push({nivel:"bloqueo",msg:"Envío cancelado. No se arma."});
  else if(e.preparado&&e.armadorNombre){
    const h=e.armadoTs?new Date(e.armadoTs).toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit"}):"";
    a.push({nivel:"bloqueo",msg:"Ya preparado por "+e.armadorNombre+(h?" · "+h:"")});
  }
  if(!e.trans)a.push({nivel:"aviso",msg:"Sin logística asignada"});
  const f=e.fecha||e.fechaVenta||"";
  if(f&&f!==hoy)a.push({nivel:"aviso",msg:"Entrega "+fmtCorta(f)+" (no es hoy)"});
  if(e.pagoEstado==="pendiente")a.push({nivel:"info",msg:"Pago pendiente (se puede armar)"});
  return a;
}

function VistaArmador({envios,setEnvios,colectas=[],setColectas,sesion,lc,armador,armadores=[],gapUmbralMin=5,otrosPedidos=[]}){
  // Vista liviana para celular: escaneo → tarjeta de confirmación (bultos + alertas) → armado. Sin listado de envíos.
  const hoy=fechaHoy();
  const [modo,setModo]=useState("armado"); // "armado" | "salida"
  const [qrInput,setQrInput]=useState("");
  const [pendiente,setPendiente]=useState(null); // {tipo,obj,bultos,alertas,bloqueado}
  const [ultimo,setUltimo]=useState(null);       // último armado, para deshacer
  const [guardado,setGuardado]=useState(null);   // null | guardando | ok | error
  const [reintento,setReintento]=useState(null);
  const [overlayRes,setOverlayRes]=useState(null);
  const [sesionContador,setSesionContador]=useState(0);
  const [controladorSel,setControladorSel]=useState(null);
  const [sesionActiva,setSesionActiva]=useState(false);
  const [sesionInicioTs,setSesionInicioTs]=useState(null);
  const [camara,setCamara]=useState(false);
  const [teclado,setTeclado]=useState(false); // false = no abre el teclado del celular (escáner/cámara); true = tipeo manual
  const [colectasArmadas,setColectasArmadas]=useState([]);
  const soportaCamera=typeof window!=="undefined"&&"mediaDevices" in navigator&&!!navigator.mediaDevices?.getUserMedia;
  const inputRef=useRef(null);
  const videoRef=useRef(null);
  const canvasRef=useRef(null);
  const sesionGapRef=useRef(null);
  const gapMsRef=useRef(gapUmbralMin*60*1000);
  gapMsRef.current=gapUmbralMin*60*1000;
  const pausaRef=useRef(false);          // pausa la lectura de la cámara mientras hay una tarjeta abierta
  const ultimoLeidoRef=useRef({v:"",t:0}); // evita doble lectura del mismo código
  const procesarRef=useRef(null);

  const resetGapTimer=useCallback(()=>{
    if(sesionGapRef.current)clearTimeout(sesionGapRef.current);
    sesionGapRef.current=setTimeout(()=>{
      setSesionActiva(false);setSesionInicioTs(null);setControladorSel(null);setPendiente(null);
      setOverlayRes({ok:false,msg:"Sesión cerrada por inactividad"});
      setTimeout(()=>setOverlayRes(null),2500);
    },gapMsRef.current);
  },[]);
  const iniciarSesion=useCallback(()=>{
    setSesionActiva(true);setSesionInicioTs(Date.now());setSesionContador(0);
    resetGapTimer();
    if(inputRef.current)inputRef.current.focus();
  },[resetGapTimer]);
  const cerrarSesion=useCallback(()=>{
    if(sesionGapRef.current)clearTimeout(sesionGapRef.current);
    setSesionActiva(false);setSesionInicioTs(null);setControladorSel(null);setPendiente(null);
  },[]);

  useEffect(()=>{if(inputRef.current)inputRef.current.focus();},[]);
  useEffect(()=>{pausaRef.current=!!pendiente;},[pendiente]);
  // El botón Deshacer vive 20 s
  useEffect(()=>{
    if(!ultimo)return;
    const t=setTimeout(()=>setUltimo(null),20000);
    return()=>clearTimeout(t);
  },[ultimo]);
  // Colectas ya armadas hoy (para avisar si se re-escanea una)
  useEffect(()=>{
    const q=query(collection(db,"colectas"),where("estado","==","armada"),limit(300));
    const unsub=onSnapshot(q,snap=>setColectasArmadas(snap.docs.map(d=>({id:d.id,...d.data()})).filter(c=>c.fechaArmado===hoy)),()=>{});
    return()=>unsub();
  },[hoy]);

  // Cuánto falta hoy (solo un número, sin listado)
  const faltanHoy=useMemo(()=>envios.filter(e=>{const f=e.fecha||e.fechaVenta||"";return f===hoy&&getEstado(e)==="asignado"&&!e.preparado;}).length,[envios,hoy]);

  const feedback=(ok,msg)=>{
    setOverlayRes({ok,msg});
    setTimeout(()=>setOverlayRes(null),ok===true?1200:2200);
  };

  // Guarda con timeout y reintento visible. Los ids son fijos, así que reintentar no duplica.
  const correr=useCallback(async(fn)=>{
    setGuardado("guardando");setReintento(null);
    try{
      await Promise.race([fn(),new Promise((_,rej)=>setTimeout(()=>rej(new Error("timeout")),10000))]);
      setGuardado("ok");setTimeout(()=>setGuardado(g=>g==="ok"?null:g),2500);
    }catch(err){
      console.error("guardar armado:",err);
      setGuardado("error");
      setReintento(()=>()=>correr(fn));
    }
  },[]);

  const procesarScan=useCallback((raw)=>{
    const srch=parseQrBulto(raw).base.replace(/^#/,"");if(!srch)return;
    resetGapTimer();
    setUltimo(null);
    // 1) Envíos
    const cands=buscarEnviosParaArmar(envios,srch);
    if(cands.length>0){
      const e=cands[0].e;
      const alertas=alertasArmado(e,hoy);
      const bloqueado=alertas.some(a=>a.nivel==="bloqueo");
      if(bloqueado)beepYaDespachado();
      setPendiente({tipo:"envio",obj:e,bultos:e.bultos>1?e.bultos:1,alertas,bloqueado});
      return;
    }
    const n=srch.replace(/\D/g,"");
    // 2) Colectas pendientes
    const cc=colectas.map(c=>({c,score:scoreBusqueda(c,srch,n)})).filter(x=>x.score>0).sort((a,b)=>b.score-a.score);
    if(cc.length>0){setPendiente({tipo:"colecta",obj:cc[0].c,bultos:1,alertas:[],bloqueado:false});return;}
    // 3) Otros pedidos
    const oo=otrosPedidos.filter(p=>["en_expedicion","por_preparar"].includes(p.estado)&&(String(p.nroOrdenTN)===srch||String(p.id)===srch||String(p.nroOrdenTN).includes(srch)));
    if(oo.length>0){setPendiente({tipo:"otro",obj:oo[0],bultos:1,alertas:[],bloqueado:false});return;}
    // 4) Colecta ya armada
    const ca=colectasArmadas.map(c=>({c,score:scoreBusqueda(c,srch,n)})).filter(x=>x.score>0).sort((a,b)=>b.score-a.score);
    if(ca.length>0){beepYaDespachado();feedback("ya","Colecta ya preparada por "+(ca[0].c.armadorNombre||"un armador"));return;}
    beepError();
    feedback(false,"No encontrado: "+srch.slice(0,20));
  },[envios,colectas,otrosPedidos,colectasArmadas,hoy,resetGapTimer]);
  procesarRef.current=procesarScan;

  const cambiarBultos=(d)=>setPendiente(p=>p?{...p,bultos:Math.max(1,Math.min(99,(p.bultos||1)+d))}:p);

  const confirmar=useCallback(()=>{
    if(!pendiente||pendiente.bloqueado)return;
    const {tipo,obj,bultos}=pendiente;
    const ts=new Date().toISOString();
    const ctrl=controladorSel||null;
    const armId=doc(collection(db,"armados")).id;
    const base={
      armadorId:armador.id,armadorNombre:armador.nombre,
      controladorId:ctrl?.id||"",controladorNombre:ctrl?.nombre||"",
      ts,esEdicion:false,
    };
    if(tipo==="envio"){
      const prev={preparado:!!obj.preparado,bultos:obj.bultos||1};
      setEnvios(pv=>pv.map(x=>x.id===obj.id?{...x,preparado:true,bultos,armadorId:armador.id,armadorNombre:armador.nombre,armadoTs:ts}:x));
      setUltimo({tipo,obj,armId,prev,label:nroVisibleEnvio(obj)});
      correr(async()=>{
        await setDoc(doc(db,"armados",armId),{...base,envioId:obj.id,nroSeguimiento:obj.nroSeguimiento||"",nroOrdenTN:String(obj.nroOrdenTN||""),fecha:obj.fecha||obj.fechaVenta||"",bultos,logistica:obj.trans||"",direccion:obj.direccion||"",partido:obj.partido||"",esFlex:obj.origen==="ML"});
        await setDoc(doc(db,"envios",obj.id),{preparado:true,bultos,armadorId:armador.id,armadorNombre:armador.nombre,armadoTs:ts,controladorId:ctrl?.id||"",controladorNombre:ctrl?.nombre||""},{merge:true});
      });
    }else if(tipo==="colecta"){
      if(setColectas)setColectas(pv=>pv.filter(c=>c.id!==obj.id));
      setUltimo({tipo,obj,armId,prev:{estado:obj.estado},label:"Colecta"});
      correr(async()=>{
        await updateDoc(doc(db,"colectas",obj.id),{estado:"armada",armadorId:armador.id,armadorNombre:armador.nombre,controladorId:ctrl?.id||"",controladorNombre:ctrl?.nombre||"",fechaArmado:hoy,horaArmado:ts});
        await setDoc(doc(db,"armados",armId),{...base,envioId:obj.id,nroSeguimiento:obj.nroSeguimiento||"",nroOrdenTN:"",nroVenta:obj.nroVenta||"",nroPackId:obj.nroPackId||"",destinatario:obj.destinatario||"",usuario:obj.usuario||"",fecha:obj.fecha||hoy,bultos:1,logistica:"Colecta",direccion:obj.direccion||"",partido:obj.partido||"",esFlex:false,esColecta:true});
      });
    }else{
      setUltimo({tipo,obj,armId,prev:{estado:obj.estado},label:"#"+obj.nroOrdenTN});
      correr(async()=>{
        await updateDoc(doc(db,"otrosPedidos",obj.id),{estado:"preparado",armadorId:armador.id||"",armadorNombre:armador.nombre||"",controladorId:ctrl?.id||"",controladorNombre:ctrl?.nombre||"",armadoTs:ts,bultos});
        await setDoc(doc(db,"armados",armId),{...base,envioId:obj.id,nroSeguimiento:"",nroOrdenTN:String(obj.nroOrdenTN||""),clienteNombre:obj.clienteNombre||"",fecha:hoy,bultos,logistica:obj.carrier||obj.tipoOtro||"",direccion:obj.direccion||"",partido:obj.partido||"",esFlex:false,esOtro:true,tipoOtro:obj.tipoOtro||"",carrier:obj.carrier||""});
      });
    }
    setSesionContador(c=>c+1);
    setPendiente(null);
    resetGapTimer();
    beepOK();
    if(!camara&&inputRef.current)inputRef.current.focus();
  },[pendiente,controladorSel,armador,hoy,setEnvios,setColectas,correr,resetGapTimer,camara]);

  const deshacer=useCallback(()=>{
    if(!ultimo)return;
    const {tipo,obj,armId,prev}=ultimo;
    setUltimo(null);setSesionContador(c=>Math.max(0,c-1));resetGapTimer();
    if(tipo==="envio"){
      setEnvios(pv=>pv.map(x=>x.id===obj.id?{...x,preparado:prev.preparado,bultos:prev.bultos,armadorId:null,armadorNombre:null,armadoTs:null}:x));
      correr(async()=>{
        await setDoc(doc(db,"envios",obj.id),{preparado:prev.preparado,bultos:prev.bultos,armadorId:null,armadorNombre:null,armadoTs:null,controladorId:"",controladorNombre:""},{merge:true});
        await deleteDoc(doc(db,"armados",armId));
      });
    }else if(tipo==="colecta"){
      if(setColectas)setColectas(pv=>pv.some(c=>c.id===obj.id)?pv:[...pv,obj]);
      correr(async()=>{
        await updateDoc(doc(db,"colectas",obj.id),{estado:prev.estado||"pendiente",armadorId:null,armadorNombre:null,controladorId:"",controladorNombre:"",fechaArmado:null,horaArmado:null});
        await deleteDoc(doc(db,"armados",armId));
      });
    }else{
      correr(async()=>{
        await updateDoc(doc(db,"otrosPedidos",obj.id),{estado:prev.estado||"por_preparar",armadorId:"",armadorNombre:"",controladorId:"",controladorNombre:"",armadoTs:null});
        await deleteDoc(doc(db,"armados",armId));
      });
    }
    feedback("ya","Armado deshecho");
  },[ultimo,setEnvios,setColectas,correr,resetGapTimer]);

  // Cámara continua: el stream queda abierto; se pausa la lectura mientras hay una tarjeta abierta.
  useEffect(()=>{
    if(!camara)return;
    let stream=null,rafId=null,activo=true;
    const start=async()=>{
      try{
        stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:"environment",width:{ideal:1280},height:{ideal:720}}});
        if(!videoRef.current||!activo)return;
        videoRef.current.srcObject=stream;
        await videoRef.current.play();
        const nativo=typeof window.BarcodeDetector!=="undefined";
        const detector=nativo?new window.BarcodeDetector({formats:["qr_code","code_128","code_39","ean_13"]}):null;
        if(!canvasRef.current)canvasRef.current=document.createElement("canvas");
        const canvas=canvasRef.current;
        const ctx=canvas.getContext("2d",{willReadFrequently:true});
        const scan=async()=>{
          if(!activo)return;
          const v=videoRef.current;
          if(!v||v.readyState<2||pausaRef.current){rafId=requestAnimationFrame(scan);return;}
          try{
            let val=null;
            if(nativo){const b=await detector.detect(v);if(b.length>0)val=b[0].rawValue;}
            else{
              const w=v.videoWidth,h=v.videoHeight;
              if(w&&h){canvas.width=w;canvas.height=h;ctx.drawImage(v,0,0,w,h);const code=jsQR(ctx.getImageData(0,0,w,h).data,w,h);if(code)val=code.data;}
            }
            const now=Date.now();
            if(val&&!(val===ultimoLeidoRef.current.v&&now-ultimoLeidoRef.current.t<3000)){
              ultimoLeidoRef.current={v:val,t:now};
              if(navigator.vibrate)navigator.vibrate(60);
              procesarRef.current(val);
            }
          }catch(e){}
          if(activo)rafId=setTimeout(()=>requestAnimationFrame(scan),nativo?0:120);
        };
        rafId=requestAnimationFrame(scan);
      }catch(err){
        feedback(false,"No se pudo acceder a la cámara");
        setCamara(false);
      }
    };
    start();
    return()=>{
      activo=false;
      if(rafId){cancelAnimationFrame(rafId);clearTimeout(rafId);}
      if(stream)stream.getTracks().forEach(t=>t.stop());
    };
  },[camara]);

  if(!armador){
    return(
      <div style={{minHeight:"100vh",background:"#0a0e1a",color:"#fff",fontFamily:"sans-serif",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",padding:"2rem",textAlign:"center"}}>
        <div style={{fontSize:"2rem",marginBottom:"0.75rem"}}>⚠️</div>
        <div style={{fontWeight:700,fontSize:"1rem",marginBottom:"0.5rem"}}>Usuario sin armador vinculado</div>
        <div style={{color:"#9ca3af",fontSize:"0.85rem",marginBottom:"1.5rem",maxWidth:"320px"}}>Tu cuenta no está vinculada a ningún armador activo. Pedile al administrador que lo revise en Usuarios.</div>
        <button onClick={()=>{clearSession();window.location.reload();}} style={{...S.btnSm(false),color:"#f87171"}}>Salir</button>
      </div>
    );
  }

  const ctrls=(armadores.some(a=>a.puedeControlar)?armadores.filter(a=>a.puedeControlar):armadores).filter(a=>a.id!==armador?.id);
  const colorArm=armador.color||"#06b6d4";
  const nivelC={bloqueo:{bg:"#1c0404",b:"#7f1d1d",c:"#f87171"},aviso:{bg:"#1c1200",b:"#78350f",c:"#fbbf24"},info:{bg:"#0c1a2e",b:"#0c4a6e",c:"#7dd3fc"}};

  // Tarjeta de confirmación
  const renderPendiente=()=>{
    if(!pendiente)return null;
    const {tipo,obj,bultos,alertas,bloqueado}=pendiente;
    const t=tipo==="envio"?tipoEnvioInfo(obj):tipo==="colecta"?{l:"Colecta",bg:"#1a1400",c:"#fbbf24",b:"#78350f"}:{l:"Otro pedido",bg:"#1a1f2e",c:"#9ca3af",b:"#374151"};
    const nro=tipo==="envio"?nroVisibleEnvio(obj):tipo==="colecta"?(obj.nroSeguimiento||obj.nroVenta||""):("#"+(obj.nroOrdenTN||""));
    const cliente=tipo==="colecta"?obj.destinatario:obj.clienteNombre;
    const dir=obj.direccion||"";
    const enviaPV=tipo==="envio"&&obj.pvCasoId?(String(obj.observaciones||"").split(" | ").find(p=>p.startsWith("Envía:"))||""):"";
    return(
      <div style={{...S.card,padding:"0.9rem",marginBottom:"0.75rem",border:"2px solid "+(bloqueado?"#7f1d1d":"#6366f1")}}>
        <div style={{display:"flex",alignItems:"center",gap:"8px",flexWrap:"wrap",marginBottom:"6px"}}>
          <span style={{background:t.bg,color:t.c,border:"1px solid "+t.b,padding:"2px 9px",borderRadius:"5px",fontSize:"0.78rem",fontWeight:800}}>{t.l}</span>
          <span style={{fontFamily:"monospace",fontSize:"1.05rem",fontWeight:800,color:"#fff"}}>{nro}</span>
        </div>
        {cliente&&<div style={{fontWeight:700,fontSize:"0.95rem",color:"#e5e7eb"}}>{cliente}</div>}
        {dir&&<div style={{fontSize:"0.85rem",color:"#9ca3af",marginTop:"2px"}}>{dir}</div>}
        <div style={{display:"flex",gap:"10px",flexWrap:"wrap",marginTop:"4px",fontSize:"0.8rem"}}>
          {obj.trans&&<span style={{color:lc[obj.trans]?.color||"#9ca3af",fontWeight:800}}>🚚 {obj.trans}</span>}
          {obj.turno&&<span style={{color:"#a78bfa",fontWeight:700}}>{obj.turno}</span>}
        </div>
        {enviaPV&&<div style={{marginTop:"6px",padding:"6px 8px",background:"#0d1c04",border:"1px solid #3f6212",borderRadius:"6px",color:"#bef264",fontSize:"0.85rem",fontWeight:700}}>{enviaPV}</div>}
        {alertas.map((a,i)=>(
          <div key={i} style={{marginTop:"6px",padding:"7px 10px",borderRadius:"7px",background:nivelC[a.nivel].bg,border:"1px solid "+nivelC[a.nivel].b,color:nivelC[a.nivel].c,fontWeight:800,fontSize:"0.85rem"}}>
            {a.nivel==="bloqueo"?"⛔ ":a.nivel==="aviso"?"⚠ ":"ℹ "}{a.msg}
          </div>
        ))}
        {!bloqueado&&tipo!=="colecta"&&(
          <div style={{display:"flex",alignItems:"center",justifyContent:"center",gap:"18px",margin:"12px 0 4px"}}>
            <button onClick={()=>cambiarBultos(-1)} style={{width:"52px",height:"52px",borderRadius:"12px",background:"#12172a",border:"1px solid #374151",color:"#e5e7eb",fontSize:"1.6rem",fontWeight:800,cursor:"pointer"}}>−</button>
            <div style={{textAlign:"center",minWidth:"80px"}}>
              <div style={{fontSize:"2.2rem",fontWeight:900,lineHeight:1,color:"#fff"}}>{bultos}</div>
              <div style={{fontSize:"0.65rem",color:"#6b7280",textTransform:"uppercase"}}>bulto{bultos!==1?"s":""}</div>
            </div>
            <button onClick={()=>cambiarBultos(1)} style={{width:"52px",height:"52px",borderRadius:"12px",background:"#12172a",border:"1px solid #374151",color:"#e5e7eb",fontSize:"1.6rem",fontWeight:800,cursor:"pointer"}}>+</button>
          </div>
        )}
        <div style={{display:"flex",gap:"8px",marginTop:"10px"}}>
          <button onClick={()=>{setPendiente(null);if(inputRef.current)inputRef.current.focus();}} style={{flex:1,padding:"0.8rem",borderRadius:"10px",background:"#12172a",border:"1px solid #374151",color:"#9ca3af",fontWeight:800,fontSize:"0.9rem",cursor:"pointer"}}>{bloqueado?"Cerrar":"Cancelar"}</button>
          {!bloqueado&&<button onClick={confirmar} style={{flex:2,padding:"0.8rem",borderRadius:"10px",background:"linear-gradient(135deg,#10b981,#059669)",border:"none",color:"#fff",fontWeight:900,fontSize:"1rem",cursor:"pointer"}}>✓ Confirmar armado</button>}
        </div>
      </div>
    );
  };

  return(
    <div style={{minHeight:"100vh",background:"#0a0e1a",color:"#fff",fontFamily:"sans-serif",maxWidth:modo==="salida"?"720px":"500px",margin:"0 auto"}}>
      <style>{`*{box-sizing:border-box;}`}</style>

      {overlayRes&&(
        <div onClick={()=>setOverlayRes(null)} style={{position:"fixed",inset:0,zIndex:9999,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",
          background:overlayRes.ok===true?"rgba(4,31,20,0.96)":overlayRes.ok==="ya"?"rgba(10,14,26,0.96)":"rgba(28,4,4,0.96)",cursor:"pointer"}}>
          <div style={{fontSize:"5rem",lineHeight:1,marginBottom:"0.5rem"}}>{overlayRes.ok===true?"✓":overlayRes.ok==="ya"?"⏸":"✗"}</div>
          <div style={{fontSize:"1.1rem",fontWeight:700,color:overlayRes.ok===true?"#34d399":overlayRes.ok==="ya"?"#9ca3af":"#f87171",textAlign:"center",padding:"0 2rem",maxWidth:"340px"}}>{overlayRes.msg}</div>
        </div>
      )}

      {/* Header */}
      <div style={{position:"sticky",top:0,zIndex:100,background:"#0f1420",borderBottom:"1px solid #1a1f2e"}}>
        <div style={{padding:"0.6rem 1rem",display:"flex",alignItems:"center",gap:"0.6rem",flexWrap:"wrap"}}>
          <div>
            <div style={{fontWeight:800,fontSize:"0.9rem"}}>EnviosHub<VersionChip/></div>
            <BuildTime/>
            <div style={{color:colorArm,fontSize:"0.72rem",fontWeight:700}}>{armador.nombre}</div>
          </div>
          {sesion.puedeSalida&&(
            <button onClick={()=>{if(modo==="armado"){cerrarSesion();setCamara(false);}setModo(p=>p==="armado"?"salida":"armado");}}
              style={{padding:"0.35rem 0.7rem",borderRadius:"8px",fontWeight:700,fontSize:"0.72rem",cursor:"pointer",
                background:modo==="salida"?"#1a0f2e":"#0d1c04",color:modo==="salida"?"#a78bfa":"#84cc16",border:"1px solid "+(modo==="salida"?"#a78bfa":"#84cc16")}}>
              {modo==="salida"?"📦 Volver a Armado":"🚚 Modo Salida"}
            </button>
          )}
          <div style={{marginLeft:"auto",display:"flex",alignItems:"center",gap:"0.6rem"}}>
            <span style={{color:"#4b5563",fontSize:"0.7rem"}}>{sesion.usuario}</span>
            <button onClick={()=>{clearSession();window.location.reload();}} style={{...S.btnSm(false),color:"#f87171"}}>Salir</button>
          </div>
        </div>
        {modo==="armado"&&sesionActiva&&(
          <div style={{padding:"0 1rem 0.55rem",display:"flex",alignItems:"center",gap:"10px",flexWrap:"wrap",fontSize:"0.72rem"}}>
            <span style={{color:colorArm,fontWeight:900,fontSize:"1.1rem"}}>{sesionContador}</span><span style={{color:"#6b7280"}}>armado{sesionContador!==1?"s":""}</span>
            <span style={{color:"#374151"}}>·</span>
            <span style={{color:"#f59e0b",fontWeight:800}}>Faltan {faltanHoy} hoy</span>
            <span style={{marginLeft:"auto",color:controladorSel?"#34d399":"#4b5563",fontWeight:700}}>
              {controladorSel?<>🔍 Ctrl: {controladorSel.nombre} <span onClick={()=>setControladorSel(null)} style={{cursor:"pointer",color:"#f87171"}}>✕</span></>:"Sin controlador"}
            </span>
          </div>
        )}
        {guardado&&modo==="armado"&&(
          <div style={{padding:"4px 1rem",fontSize:"0.72rem",fontWeight:800,background:guardado==="error"?"#1c0404":guardado==="ok"?"#041f14":"#12172a",color:guardado==="error"?"#f87171":guardado==="ok"?"#34d399":"#9ca3af",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
            <span>{guardado==="guardando"?"Guardando…":guardado==="ok"?"✓ Guardado":"⚠ No se pudo guardar. Revisá la conexión."}</span>
            {guardado==="error"&&reintento&&<button onClick={reintento} style={{padding:"2px 10px",borderRadius:"6px",background:"#7f1d1d",border:"none",color:"#fff",fontWeight:800,fontSize:"0.72rem",cursor:"pointer"}}>Reintentar</button>}
          </div>
        )}
      </div>

      {modo==="salida"?(
        <div style={{padding:"14px"}}>
          <TabSalida envios={envios} setEnvios={setEnvios} lc={lc} sesion={sesion}/>
        </div>
      ):(
      <div style={{padding:"14px"}}>
        {!sesionActiva?(
          <div style={{...S.card,padding:"1.1rem 1rem",marginBottom:"0.85rem",textAlign:"center",borderLeft:"3px solid "+colorArm}}>
            <div style={{color:"#4b5563",fontSize:"0.65rem",textTransform:"uppercase",marginBottom:"0.5rem"}}>Sesión no iniciada</div>
            <button onClick={iniciarSesion} style={{padding:"0.7rem 2rem",borderRadius:"12px",fontWeight:800,fontSize:"1rem",cursor:"pointer",background:"linear-gradient(135deg,#6366f1,#8b5cf6)",border:"none",color:"#fff"}}>▶ Iniciar sesión</button>
          </div>
        ):(
          <>
            {/* Controlador */}
            {ctrls.length>0&&(
              <div style={{...S.card,padding:"0.5rem 0.7rem",marginBottom:"0.6rem",display:"flex",alignItems:"center",gap:"6px",flexWrap:"wrap"}}>
                <span style={{fontSize:"0.6rem",color:"#6b7280",fontWeight:700,textTransform:"uppercase"}}>🔍 Ctrl:</span>
                {ctrls.map(a=>(
                  <button key={a.id} onClick={()=>setControladorSel(c=>c?.id===a.id?null:a)}
                    style={{padding:"4px 10px",borderRadius:"6px",fontWeight:700,fontSize:"0.75rem",cursor:"pointer",background:controladorSel?.id===a.id?"#13102a":"#12172a",border:"1px solid "+(controladorSel?.id===a.id?"#6366f1":"#252d40"),color:controladorSel?.id===a.id?(a.color||"#a78bfa"):"#6b7280"}}>{a.nombre}</button>
                ))}
              </div>
            )}

            {/* Escaneo */}
            <div style={{...S.card,padding:"0.8rem 0.9rem",marginBottom:"0.75rem",border:"1px solid #6366f133"}}>
              <div style={{display:"flex",gap:"8px",marginBottom:camara?"8px":"0"}}>
                <input ref={inputRef} value={qrInput} onChange={e=>setQrInput(e.target.value)}
                  inputMode={teclado?"text":"none"}
                  onKeyDown={e=>{if(e.key==="Enter"){procesarScan(qrInput);setQrInput("");}}}
                  placeholder={teclado?"Ingresá el nro...":"Escaneá el código..."}
                  style={{...S.input,flex:1,fontSize:"0.95rem",padding:"11px 12px"}} autoComplete="off"/>
                <button onClick={()=>{procesarScan(qrInput);setQrInput("");}} style={{...S.btn(true),background:"#12172a",border:"1px solid #6366f1",color:"#a78bfa",padding:"8px 14px",fontWeight:700}}>OK</button>
                <button onClick={()=>{setTeclado(t=>{const n=!t;if(!n&&inputRef.current)inputRef.current.blur();return n;});setTimeout(()=>inputRef.current&&inputRef.current.focus(),50);}}
                  title="Escribir a mano"
                  style={{...S.btn(teclado),background:teclado?"#12172a":"#0f1420",border:"1px solid "+(teclado?"#6366f1":"#252d40"),color:teclado?"#a78bfa":"#6b7280",padding:"8px 12px",fontSize:"1.1rem"}}>⌨</button>
                {soportaCamera&&(
                  <button onClick={()=>setCamara(p=>!p)} style={{...S.btn(camara),background:camara?"#0d1c04":"#0f1420",border:"1px solid "+(camara?"#84cc16":"#252d40"),color:camara?"#84cc16":"#6b7280",padding:"8px 12px",fontSize:"1.2rem"}}>📷</button>
                )}
              </div>
              {camara&&(
                <div style={{borderRadius:"10px",overflow:"hidden",background:"#000",position:"relative"}}>
                  <video ref={videoRef} style={{width:"100%",maxHeight:"200px",objectFit:"cover",display:"block",opacity:pendiente?0.35:1}} playsInline muted/>
                  <div style={{position:"absolute",top:"50%",left:"50%",transform:"translate(-50%,-50%)",width:"130px",height:"130px",border:"2px solid "+(pendiente?"#6b7280":"#84cc16"),borderRadius:"8px"}}/>
                  <div style={{position:"absolute",bottom:"6px",left:0,right:0,textAlign:"center",fontSize:"0.7rem",fontWeight:700,color:pendiente?"#fbbf24":"#84cc16"}}>{pendiente?"Confirmá o cancelá para seguir":"Apuntá al código"}</div>
                </div>
              )}
            </div>

            {renderPendiente()}

            {ultimo&&!pendiente&&(
              <div style={{padding:"8px 12px",borderRadius:"8px",background:"#041f14",border:"1px solid #065f46",display:"flex",alignItems:"center",justifyContent:"space-between",gap:"8px"}}>
                <span style={{color:"#34d399",fontWeight:700,fontSize:"0.82rem"}}>✓ Armado {ultimo.label}</span>
                <button onClick={deshacer} style={{padding:"6px 14px",borderRadius:"8px",background:"#1c1200",border:"1px solid #78350f",color:"#fbbf24",fontWeight:800,fontSize:"0.8rem",cursor:"pointer"}}>↩ Deshacer</button>
              </div>
            )}

            <div style={{textAlign:"center",marginTop:"14px"}}>
              <button onClick={cerrarSesion} style={{padding:"6px 14px",borderRadius:"7px",background:"none",border:"1px solid #374151",color:"#6b7280",cursor:"pointer",fontSize:"0.72rem",fontWeight:700}}>⏹ Cerrar sesión</button>
              {sesionInicioTs&&<div style={{color:"#374151",fontSize:"0.62rem",marginTop:"4px"}}>desde {new Date(sesionInicioTs).toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit"})} · cierra tras {gapUmbralMin} min sin actividad</div>}
            </div>
          </>
        )}
      </div>
      )}
    </div>
  );
}

function VistaChofer({envios,setEnvios,sesion,lc}){
  const hoy=fechaHoy();
  const [tab,setTab]=useState("pendientes");
  const [expandFallo,setExpandFallo]=useState(null); // id del envio con panel fallo abierto
  const [motivoSel,setMotivoSel]=useState({});  // {id: motivo}
  const [notaFallo,setNotaFallo]=useState({});  // {id: texto}
  const [notaModal,setNotaModal]=useState(null); // {id, nota}
  const [notaTemp,setNotaTemp]=useState("");
  const logNombre=sesion.logistica;
  const lcD=lc[logNombre]||{color:"#6366f1"};

  const misEnvios=[...envios].filter(e=>{
    if(e.trans!==logNombre)return false;
    if(getEstado(e)==="cancelado")return false;
    const f=e.fecha||e.fechaVenta||"";
    return f===hoy;
  }).sort((a,b)=>{
    const ta=TURNOS.indexOf(a.turno),tb=TURNOS.indexOf(b.turno);
    return ta-tb;
  });

  const pendientes=misEnvios.filter(e=>!e.entregado&&getEstado(e)!=="fallido");
  const entregados=misEnvios.filter(e=>e.entregado);
  const fallidos=misEnvios.filter(e=>e.estadoEntrega==="fallido"&&!e.entregado);
  const total=misEnvios.length;
  const pct=total>0?Math.round(entregados.length/total*100):0;

  const marcarEntregado=useCallback((envio)=>{
    setEnvios(pv=>pv.map(e=>e.id===envio.id?{...e,entregado:true,estadoEntrega:"entregado",fechaEntrega:hoy,cobranzaRecibida:envio.cobranza!==null?true:e.cobranzaRecibida}:e));
    setExpandFallo(null);
  },[setEnvios,hoy]);

  const confirmarFallo=useCallback((envio)=>{
    const motivo=motivoSel[envio.id]||"";
    if(!motivo)return;
    const nota=notaFallo[envio.id]||"";
    const motivoLabel=MOTIVOS_FALLO.find(m=>m.k===motivo)?.l||motivo;
    const obs=motivoLabel+(nota?" — "+nota:"");
    setEnvios(pv=>pv.map(e=>e.id===envio.id?{...e,estadoEntrega:"fallido",motivoFallo:motivo,observacionFallo:obs}:e));
    setExpandFallo(null);
  },[motivoSel,notaFallo,setEnvios]);

  const guardarNota=useCallback(()=>{
    if(!notaModal)return;
    setEnvios(pv=>pv.map(e=>e.id===notaModal.id?{...e,observaciones:notaTemp}:e));
    setNotaModal(null);
  },[notaModal,notaTemp,setEnvios]);

  const lista=tab==="pendientes"?[...pendientes,...fallidos]:entregados;

  return(
    <div style={{minHeight:"100vh",background:"#0a0e1a",color:"#fff",fontFamily:"sans-serif",maxWidth:"500px",margin:"0 auto"}}>
      <style>{`*{box-sizing:border-box;}`}</style>

      {/* Header */}
      <div style={{position:"sticky",top:0,zIndex:100,background:"#0f1420",borderBottom:"1px solid #1a1f2e"}}>
        <div style={{padding:"0.7rem 1rem",display:"flex",alignItems:"center",gap:"0.75rem"}}>
          <div style={{width:"26px",height:"26px",background:"linear-gradient(135deg,#6366f1,#8b5cf6)",borderRadius:"7px",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0,fontSize:"14px"}}>🛵</div>
          <div>
            <div style={{fontWeight:800,fontSize:"0.92rem"}}>EnviosHub<VersionChip/></div>
          <BuildTime/>
            <div style={{color:lcD.color,fontSize:"0.65rem",fontWeight:700}}>{logNombre}</div>
          </div>
          <div style={{marginLeft:"auto",display:"flex",alignItems:"center",gap:"0.75rem"}}>
            <span style={{color:"#4b5563",fontSize:"0.7rem"}}>{sesion.usuario}</span>
            <button onClick={()=>{clearSession();window.location.reload();}} style={{...S.btnSm(false),color:"#f87171"}}>Salir</button>
          </div>
        </div>
        {/* Tabs */}
        <div style={{display:"flex",borderTop:"1px solid #1a1f2e"}}>
          {[{k:"pendientes",l:`Pendientes (${pendientes.length+fallidos.length})`},{k:"entregados",l:`Entregados (${entregados.length})`}].map(t=>(
            <button key={t.k} onClick={()=>setTab(t.k)} style={{flex:1,padding:"10px",fontSize:"0.72rem",fontWeight:700,background:"none",border:"none",borderBottom:"2px solid "+(tab===t.k?"#6366f1":"transparent"),color:tab===t.k?"#fff":"#4b5563",cursor:"pointer"}}>{t.l}</button>
          ))}
        </div>
      </div>

      <div style={{padding:"12px"}}>
        {/* Resumen */}
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr 1fr",gap:"6px",marginBottom:"10px"}}>
          {[
            {n:total,l:"Total",c:"#6366f1"},
            {n:entregados.length,l:"Entregados",c:"#10b981"},
            {n:fallidos.length,l:"Fallidos",c:"#f87171"},
            {n:pendientes.length,l:"Pendientes",c:"#f59e0b"},
          ].map((x,i)=>(
            <div key={i} style={{background:"#1a1f2e",borderRadius:"10px",padding:"8px",textAlign:"center"}}>
              <div style={{fontWeight:800,fontSize:"1.3rem",color:x.c,lineHeight:1}}>{x.n}</div>
              <div style={{color:"#6b7280",fontSize:"0.58rem",textTransform:"uppercase",marginTop:"2px"}}>{x.l}</div>
            </div>
          ))}
        </div>
        <div style={{background:"#1a1f2e",borderRadius:"6px",overflow:"hidden",marginBottom:"14px"}}>
          <div style={{height:"6px",background:"#0f1420"}}>
            <div style={{width:pct+"%",height:"100%",background:pct>=80?"#10b981":pct>=50?"#f59e0b":"#6366f1",transition:"width 0.3s"}}/>
          </div>
          <div style={{display:"flex",justifyContent:"space-between",padding:"3px 10px",fontSize:"10px",color:"#4b5563"}}>
            <span>Progreso del día</span>
            <span style={{color:pct>=80?"#10b981":pct>=50?"#f59e0b":"#6366f1",fontWeight:700}}>{pct}%</span>
          </div>
        </div>

        {/* Lista */}
        {lista.length===0&&<div style={{textAlign:"center",padding:"3rem",color:"#4b5563"}}>
          <div style={{fontSize:"2rem"}}>{tab==="entregados"?"✅":"📦"}</div>
          <p style={{marginTop:"8px"}}>{tab==="entregados"?"Sin entregas aún":"Sin pendientes"}</p>
        </div>}

        {lista.map(envio=>{
          const esFallido=envio.estadoEntrega==="fallido";
          const esTN=envio.origen==="Tienda Nube";
          const falloAbierto=expandFallo===envio.id;
          return(
            <div key={envio.id} style={{background:"#1a1f2e",border:"1px solid "+(esFallido?"#7f1d1d":envio.entregado?"#065f46":"#252d40"),borderRadius:"12px",overflow:"hidden",marginBottom:"8px",opacity:envio.entregado?0.6:1}}>
              {/* Info */}
              <div style={{padding:"12px 14px"}}>
                <div style={{display:"flex",gap:"4px",flexWrap:"wrap",marginBottom:"5px"}}>
                  {esFallido&&<span style={{background:"#1c0404",color:"#f87171",border:"1px solid #f87171",padding:"1px 7px",borderRadius:"4px",fontSize:"9px",fontWeight:700}}>❌ Entrega fallida</span>}
                  {envio.entregado&&<span style={{background:"#041f14",color:"#10b981",border:"1px solid #10b981",padding:"1px 7px",borderRadius:"4px",fontSize:"9px",fontWeight:700}}>✓ Entregado</span>}
                  {!esFallido&&!envio.entregado&&<span style={{background:"#1a1f2e",color:"#9ca3af",border:"1px solid #374151",padding:"1px 7px",borderRadius:"4px",fontSize:"9px",fontWeight:700}}>Sin entregar</span>}
                  {envio.turno&&<Bdg label={envio.turno} bg={TURNO_C[envio.turno]?.bg||"#130d2a"} t={TURNO_C[envio.turno]?.c||"#a78bfa"}/>}
                  {esTN&&<span style={{background:"#0d1c2e",color:"#38bdf8",border:"1px solid #38bdf8",padding:"1px 7px",borderRadius:"4px",fontSize:"9px",fontWeight:700}}>#{envio.nroOrdenTN}</span>}
                  {envio.bultos>0&&<span style={{background:"#12172a",color:"#60a5fa",padding:"1px 7px",borderRadius:"4px",fontSize:"9px",fontWeight:700}}>{envio.bultos} bulto{envio.bultos>1?"s":""}</span>}
                </div>
                <div style={{color:"#e5e7eb",fontSize:"0.88rem",fontWeight:600,marginBottom:"2px"}}>{envio.direccion}</div>
                <div style={{color:"#6b7280",fontSize:"0.72rem"}}>{envio.localidad?envio.localidad+" · ":""}{envio.partido}{envio.cp?" · CP "+envio.cp:""}</div>
                {esFallido&&envio.observacionFallo&&<div style={{marginTop:"5px",color:"#f87171",fontSize:"0.72rem"}}>⚠ {envio.observacionFallo}</div>}
                {envio.observaciones&&!esFallido&&<div style={{marginTop:"5px",color:"#9ca3af",fontSize:"0.72rem",fontStyle:"italic"}}>"{envio.observaciones}"</div>}
                {envio.notasCliente&&<div style={{marginTop:"5px",background:"#0d1119",borderRadius:"6px",padding:"5px 8px",color:"#9ca3af",fontSize:"0.72rem"}}>📋 {envio.notasCliente}</div>}
              </div>

              {/* Cobranza */}
              {envio.cobranza!==null&&!envio.entregado&&<div style={{background:"#1c1500",padding:"8px 14px",borderTop:"1px solid #252d40",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                <div>
                  <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase"}}>💰 Cobrar en efectivo</div>
                  <div style={{color:"#fbbf24",fontWeight:800,fontSize:"1rem"}}>{fmt(envio.cobranza)}</div>
                </div>
                <div style={{color:"#6b7280",fontSize:"0.68rem",textAlign:"right"}}>{envio.formaPago||"Efectivo"}</div>
              </div>}
              {envio.entregado&&envio.cobranza!==null&&<div style={{background:"#041f14",padding:"6px 14px",borderTop:"1px solid #065f46",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                <div style={{color:"#10b981",fontSize:"0.72rem",fontWeight:700}}>✓ Cobrado</div>
                <div style={{color:"#10b981",fontWeight:700}}>{fmt(envio.cobranza)}</div>
              </div>}

              {/* Acciones — solo si no está entregado */}
              {!envio.entregado&&!falloAbierto&&<div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"6px",padding:"10px 14px",background:"#12172a",borderTop:"1px solid #1a1f2e"}}>
                <button onClick={()=>marcarEntregado(envio)} style={{padding:"9px",borderRadius:"8px",fontWeight:700,fontSize:"0.78rem",background:"#041f14",color:"#10b981",border:"1px solid #10b981",cursor:"pointer",display:"flex",flexDirection:"column",alignItems:"center",gap:"2px"}}>
                  <span style={{fontSize:"16px"}}>✅</span><small style={{fontSize:"0.62rem"}}>Entregar</small>
                </button>
                <button onClick={()=>setExpandFallo(envio.id)} style={{padding:"9px",borderRadius:"8px",fontWeight:700,fontSize:"0.78rem",background:"#1c0404",color:"#f87171",border:"1px solid #f87171",cursor:"pointer",display:"flex",flexDirection:"column",alignItems:"center",gap:"2px"}}>
                  <span style={{fontSize:"16px"}}>❌</span><small style={{fontSize:"0.62rem"}}>Fallo</small>
                </button>
                <button onClick={()=>{setNotaTemp(envio.observaciones||"");setNotaModal({id:envio.id});}} style={{padding:"9px",borderRadius:"8px",fontWeight:700,fontSize:"0.78rem",background:"#0f1420",color:"#9ca3af",border:"1px solid #252d40",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",gap:"6px",gridColumn:"1/-1"}}>
                  <span style={{fontSize:"14px"}}>📝</span><small style={{fontSize:"0.72rem"}}>{envio.observaciones?"Editar nota":"Agregar nota"}</small>
                </button>
              </div>}

              {/* Panel fallo */}
              {falloAbierto&&<div style={{padding:"12px 14px",background:"#1c0404",borderTop:"1px solid #7f1d1d"}}>
                <div style={{color:"#f87171",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",marginBottom:"8px"}}>¿Por qué no se entregó?</div>
                <div style={{display:"flex",flexDirection:"column",gap:"5px",marginBottom:"8px"}}>
                  {MOTIVOS_FALLO.map(m=>(
                    <button key={m.k} onClick={()=>setMotivoSel(pv=>({...pv,[envio.id]:m.k}))} style={{padding:"9px 12px",borderRadius:"8px",background:motivoSel[envio.id]===m.k?"#1c0404":"#12172a",border:"1px solid "+(motivoSel[envio.id]===m.k?"#f87171":"#374151"),color:motivoSel[envio.id]===m.k?"#f87171":"#e5e7eb",fontSize:"0.78rem",textAlign:"left",cursor:"pointer",display:"flex",alignItems:"center",gap:"8px"}}>
                      <span style={{fontSize:"15px"}}>{m.icon}</span>{m.l}
                    </button>
                  ))}
                </div>
                <textarea value={notaFallo[envio.id]||""} onChange={ev=>setNotaFallo(pv=>({...pv,[envio.id]:ev.target.value}))} placeholder="Nota adicional (opcional)..." style={{...S.input,width:"100%",height:"56px",resize:"none",fontSize:"0.8rem",marginBottom:"8px"}}/>
                <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"6px"}}>
                  <button onClick={()=>setExpandFallo(null)} style={{padding:"10px",borderRadius:"8px",background:"#12172a",border:"1px solid #374151",color:"#9ca3af",fontWeight:700,cursor:"pointer"}}>Cancelar</button>
                  <button onClick={()=>confirmarFallo(envio)} disabled={!motivoSel[envio.id]} style={{padding:"10px",borderRadius:"8px",background:motivoSel[envio.id]?"#f87171":"#374151",color:"#fff",fontWeight:700,cursor:"pointer",opacity:motivoSel[envio.id]?1:0.5}}>Confirmar</button>
                </div>
              </div>}
            </div>
          );
        })}
      </div>

      {/* Modal nota */}
      {notaModal&&<div style={{position:"fixed",inset:0,background:"rgba(0,0,0,0.8)",zIndex:200,display:"flex",alignItems:"center",justifyContent:"center",padding:"1rem"}}>
        <div style={{...S.card,padding:"1.2rem",width:"100%",maxWidth:"360px"}}>
          <div style={{fontWeight:700,fontSize:"0.9rem",marginBottom:"10px"}}>Nota del envío</div>
          <textarea value={notaTemp} onChange={ev=>setNotaTemp(ev.target.value)} placeholder="Escribí una nota..." style={{...S.input,width:"100%",height:"80px",resize:"none",marginBottom:"10px"}}/>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"6px"}}>
            <button onClick={()=>setNotaModal(null)} style={{...S.btn(false),padding:"0.5rem"}}>Cancelar</button>
            <button onClick={guardarNota} style={{...S.btn(true),padding:"0.5rem"}}>Guardar</button>
          </div>
        </div>
      </div>}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
// TAB CLIENTES
// ════════════════════════════════════════════════════════════════════
function TabClientes({envios,lc,pagosCC=[],facturaClientes={},setFacturaCliente=()=>{},sesion=null}){
  const fmt=(n)=>"$"+Math.round(n).toLocaleString("es-AR");
  const [busqueda,setBusqueda]=useState("");
  const [vistaCliente,setVistaCliente]=useState(null);
  const [clientesMeta,setClientesMeta]=useState({}); // {key:{telefono,notas}}
  const [editando,setEditando]=useState({}); // {key:{telefono,notas}}
  const [guardando,setGuardando]=useState({});

  const [enviosLocalesCli,setEnviosLocalesCli]=useState(null);
  const [loadingHistCli,setLoadingHistCli]=useState(false);
  const enviosEfectivosCli=enviosLocalesCli!==null?enviosLocalesCli:envios;
  const cargarHistorialCli=async()=>{
    setLoadingHistCli(true);
    try{const snap=await getDocs(collection(db,"envios"));setEnviosLocalesCli(snap.docs.map(d=>({...d.data(),id:d.id})));}
    catch(e){console.error(e);}
    setLoadingHistCli(false);
  };

  // Cargar metadata editable de clientes desde Firestore
  useEffect(()=>{
    const unsub=onSnapshot(collection(db,"clientes"),snap=>{
      const m={};
      snap.docs.forEach(d=>{ m[d.id]={...d.data(),_id:d.id}; });
      setClientesMeta(m);
    });
    return()=>unsub();
  },[]);

  const guardarMeta=async(key,data)=>{
    setGuardando(p=>({...p,[key]:true}));
    try{ await setDoc(doc(db,"clientes",key),data,{merge:true}); }
    catch(e){ console.error(e); }
    finally{ setGuardando(p=>({...p,[key]:false})); }
  };

  // Solo Manual + TN (sin ML)
  const enviosFiltrados=useMemo(()=>enviosEfectivosCli.filter(e=>e.origen!=="ML"),[enviosEfectivosCli]);

  // Agrupar por clienteKey
  const clientes=useMemo(()=>{
    const map={};
    enviosFiltrados.forEach(e=>{
      const key=mkClienteKey(e.clienteNombre)||"sin_nombre_"+e.id;
      if(!map[key])map[key]={key,nombre:e.clienteNombre||"Sin nombre",envios:[],origenes:new Set(),fechaUltimo:"",telefono:e.telefono||""};
      map[key].envios.push(e);
      if(e.origen)map[key].origenes.add(e.origen);
      if(e.telefono&&!map[key].telefono)map[key].telefono=e.telefono;
      const f=e.fechaVenta||e.fecha||"";
      if(f>map[key].fechaUltimo)map[key].fechaUltimo=f;
    });
    return Object.values(map).sort((a,b)=>b.fechaUltimo.localeCompare(a.fechaUltimo));
  },[enviosFiltrados]);

  // Calcular saldo CC por cliente
  const saldoCC=useMemo(()=>{
    const res={};
    clientes.forEach(c=>{
      let deuda=0;
      c.envios.forEach(e=>{
        if(e.estado==="cancelado")return;
        if(e.pagoEstado==="cuenta_corriente"&&e.importeOrden>0)deuda+=(e.cobranza>0?e.cobranza:e.importeOrden);
        else if(e.esCC&&e.importeCC>0&&!(e.pagoEstado==="pagado"&&e.importeCC===e.importeOrden))deuda+=e.importeCC;
      });
      if(deuda===0){res[c.key]=0;return;}
      const cobrado=pagosCC.filter(p=>p.clienteKey===c.key).reduce((s,p)=>s+(p.monto||0),0);
      res[c.key]=Math.max(0,deuda-cobrado);
    });
    return res;
  },[clientes,pagosCC]);

  const norm=s=>(s||"").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g,"");
  const clientesFiltrados=useMemo(()=>{
    if(!busqueda)return clientes;
    const s=norm(busqueda);
    return clientes.filter(c=>norm(c.nombre).includes(s)||(c.telefono||"").includes(s));
  },[clientes,busqueda]);

  // ── Vista detalle de un cliente ──
  if(vistaCliente){
    const c=clientes.find(cl=>cl.key===vistaCliente);
    if(!c)return null;
    const meta=clientesMeta[c.key]||{};
    const edit=editando[c.key]||{telefono:meta.telefono||c.telefono||"",notas:meta.notas||""};
    const setEdit=(k,v)=>setEditando(p=>({...p,[c.key]:{...edit,[k]:v}}));
    const saveEdit=()=>guardarMeta(c.key,{telefono:edit.telefono,notas:edit.notas});
    const enviosOrdenados=[...c.envios].sort((a,b)=>(b.fechaVenta||b.fecha||"").localeCompare(a.fechaVenta||a.fecha||""));
    const saldo=saldoCC[c.key]||0;

    return(
      <div style={{maxWidth:"820px"}}>
        <button onClick={()=>setVistaCliente(null)} style={{...S.btn(false),marginBottom:"1rem",fontSize:"0.78rem"}}>← Volver</button>

        {/* Header cliente */}
        <div style={{...S.card,padding:"1rem 1.25rem",marginBottom:"1rem"}}>
          <div style={{display:"flex",justifyContent:"space-between",flexWrap:"wrap",gap:"0.75rem",marginBottom:"0.75rem"}}>
            <div>
              <div style={{fontWeight:800,fontSize:"1rem",color:"#e5e7eb"}}>{c.nombre}</div>
              <div style={{display:"flex",gap:"4px",marginTop:"4px",flexWrap:"wrap"}}>
                {[...c.origenes].map(o=><span key={o} style={{fontSize:"0.65rem",padding:"1px 7px",background:"#12172a",color:"#94a3b8",borderRadius:"4px",border:"1px solid #1e2535"}}>{o}</span>)}
                {facturaClientes[c.key]&&<span style={{fontSize:"0.65rem",padding:"1px 7px",background:"#1c0d00",color:"#fb923c",borderRadius:"4px",border:"1px solid #c2410c"}}>🧾 Factura impresa</span>}
              </div>
            </div>
            <div style={{display:"flex",gap:"1rem",flexWrap:"wrap",alignItems:"flex-end"}}>
              <div style={{textAlign:"right"}}>
                <div style={{fontSize:"0.6rem",color:"#6b7280",textTransform:"uppercase",fontWeight:700}}>Pedidos</div>
                <div style={{fontSize:"1.1rem",fontWeight:800,color:"#e5e7eb"}}>{c.envios.length}</div>
              </div>
              {saldo>0&&<div style={{textAlign:"right"}}>
                <div style={{fontSize:"0.6rem",color:"#6b7280",textTransform:"uppercase",fontWeight:700}}>Saldo CC</div>
                <div style={{fontSize:"1.1rem",fontWeight:800,color:"#ef4444"}}>{fmt(saldo)}</div>
              </div>}
            </div>
          </div>

          {/* Edición teléfono + notas */}
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"0.6rem",marginBottom:"0.6rem"}}>
            <div>
              <div style={{fontSize:"0.62rem",color:"#6b7280",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Teléfono</div>
              <input value={edit.telefono} onChange={ev=>setEdit("telefono",ev.target.value)} style={{...S.input,width:"100%",fontSize:"0.82rem"}} placeholder="Ej. 1165432100"/>
            </div>
            <div>
              <div style={{fontSize:"0.62rem",color:"#6b7280",fontWeight:700,textTransform:"uppercase",marginBottom:"3px"}}>Notas</div>
              <input value={edit.notas} onChange={ev=>setEdit("notas",ev.target.value)} style={{...S.input,width:"100%",fontSize:"0.82rem"}} placeholder="Observaciones del cliente..."/>
            </div>
          </div>
          <div style={{display:"flex",gap:"0.5rem",alignItems:"center"}}>
            <button onClick={saveEdit} disabled={guardando[c.key]} style={{...S.btn(true),background:"linear-gradient(135deg,#6366f1,#8b5cf6)",padding:"0.3rem 0.9rem",fontSize:"0.78rem"}}>
              {guardando[c.key]?"Guardando...":"Guardar"}
            </button>
            <button onClick={()=>setFacturaCliente(c.key,!facturaClientes[c.key])} style={{...S.btnSm(!!facturaClientes[c.key],"#f97316"),fontSize:"0.72rem",border:"1px solid "+(facturaClientes[c.key]?"#f97316":"#374151")}}>
              🧾 Factura impresa {facturaClientes[c.key]?"✓":"—"}
            </button>
          </div>
        </div>

        {/* Historial de pedidos */}
        <div style={{...S.card,overflow:"hidden"}}>
          <div style={{padding:"0.6rem 1rem",background:"#12172a",borderBottom:"1px solid #1e2535",fontSize:"0.72rem",fontWeight:700,color:"#6b7280",textTransform:"uppercase"}}>
            Historial de pedidos ({enviosOrdenados.length})
          </div>
          {enviosOrdenados.map((e,i)=>{
            const est=getEstado(e);
            const estC=ESTADO_C[est]||ESTADO_C.sin_asignar;
            return(
              <div key={e.id} style={{padding:"0.6rem 1rem",borderBottom:i<enviosOrdenados.length-1?"1px solid #1a1f2e":"none",display:"flex",gap:"0.75rem",alignItems:"center",flexWrap:"wrap",opacity:est==="cancelado"?0.45:1}}>
                <div style={{flex:1,minWidth:"200px"}}>
                  <div style={{fontSize:"0.82rem",color:"#d1d5db",fontWeight:500,textDecoration:est==="cancelado"?"line-through":"none"}}>{e.direccion?.slice(0,55)}</div>
                  <div style={{display:"flex",gap:"5px",marginTop:"3px",flexWrap:"wrap",alignItems:"center"}}>
                    <span style={{fontSize:"0.68rem",padding:"1px 5px",background:estC.bg,color:estC.t,borderRadius:"4px",fontWeight:700}}>{estC.label}</span>
                    {e.trans&&<span style={{fontSize:"0.65rem",padding:"1px 5px",background:lc[e.trans]?.color+"22",color:lc[e.trans]?.color,borderRadius:"4px",fontWeight:700}}>{e.trans}</span>}
                    {e.nroOrdenTN&&<span style={{fontFamily:"monospace",fontSize:"0.68rem",color:"#7dd3fc",fontWeight:700}}>#{e.nroOrdenTN}</span>}
                    {e.nroFactura&&<span style={{fontFamily:"monospace",fontSize:"0.65rem",padding:"1px 6px",background:"#130d2a",color:"#c4b5fd",borderRadius:"4px",border:"1px solid #4c1d95"}}>FC {e.nroFactura}</span>}
                    {facturaClientes[c.key]&&e.trans&&!e.nroFactura&&est!=="cancelado"&&<span style={{fontSize:"0.65rem",padding:"1px 6px",background:"#1c0d00",color:"#fb923c",borderRadius:"4px",border:"1px solid #c2410c",fontWeight:700}}>FC ⚠</span>}
                  </div>
                </div>
                <div style={{textAlign:"right",flexShrink:0}}>
                  {e.fechaVenta&&<div style={{fontSize:"0.68rem",color:"#6b7280"}}>Venta {fmtCorta(e.fechaVenta)}</div>}
                  {e.fecha&&<div style={{fontSize:"0.68rem",color:"#94a3b8"}}>Envío {fmtCorta(e.fecha)}</div>}
                  {(e.cobranza>0||(e.importeCC>0&&e.esCC)||(e.importeOrden>0&&e.pagoEstado==="cuenta_corriente"))&&
                    <div style={{fontSize:"0.78rem",fontWeight:700,color:"#f59e0b",marginTop:"2px"}}>{fmt(e.cobranza||e.importeCC||e.importeOrden||0)}</div>}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // ── Lista de clientes ──
  return(
    <div>
      <div style={{display:"flex",gap:"0.5rem",alignItems:"center",marginBottom:"1rem",flexWrap:"wrap"}}>
        <h2 style={{margin:0,fontWeight:800,fontSize:"1rem",color:"#e5e7eb"}}>Clientes</h2>
        <span style={{fontSize:"0.72rem",color:"#4b5563",background:"#12172a",padding:"2px 8px",borderRadius:"10px"}}>{clientesFiltrados.length} clientes · Manual + TN</span>
        {enviosLocalesCli===null
          ?<button onClick={cargarHistorialCli} disabled={loadingHistCli} title="Carga toda la historia (antes de 60 días)" style={{...S.btnSm(false),background:"#1e1b4b",borderColor:"#4338ca",color:"#a5b4fc",fontSize:"0.65rem",whiteSpace:"nowrap"}}>{loadingHistCli?"⏳":"🔍 +Histórico"}</button>
          :<span title="Historial completo cargado" style={{fontSize:"0.62rem",color:"#6b7280",whiteSpace:"nowrap"}}>✓ Hist.</span>
        }
        <input value={busqueda} onChange={e=>setBusqueda(e.target.value)} placeholder="Buscar por nombre o teléfono..." style={{...S.input,width:"260px",marginLeft:"auto",padding:"0.3rem 0.7rem",fontSize:"0.78rem"}}/>
      </div>

      <div style={{...S.card,overflow:"hidden"}}>
        <table style={{width:"100%",borderCollapse:"collapse"}}>
          <thead>
            <tr style={{background:"#12172a"}}>
              {["Cliente","Teléfono","Origen","Pedidos","Último pedido","Saldo CC",""].map((h,i)=>(
                <th key={i} style={{padding:"8px 10px",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",color:"#6b7280",textAlign:i>1?"center":"left",borderBottom:"1px solid #1e2535",whiteSpace:"nowrap"}}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {clientesFiltrados.length===0&&(
              <tr><td colSpan={7} style={{padding:"2rem",textAlign:"center",color:"#4b5563"}}>Sin resultados</td></tr>
            )}
            {clientesFiltrados.map((c,i)=>{
              const meta=clientesMeta[c.key]||{};
              const tel=meta.telefono||c.telefono||"";
              const saldo=saldoCC[c.key]||0;
              const factPendientes=facturaClientes[c.key]?c.envios.filter(e=>e.trans&&!e.nroFactura&&getEstado(e)!=="cancelado").length:0;
              return(
                <tr key={c.key} style={{background:i%2===0?"transparent":"#0d1119",borderBottom:"1px solid #1a1f2e",cursor:"pointer"}} onClick={()=>setVistaCliente(c.key)}>
                  <td style={{padding:"10px 10px"}}>
                    <div style={{fontWeight:600,fontSize:"0.82rem",color:"#e5e7eb",display:"flex",gap:"6px",alignItems:"center"}}>
                      {c.nombre}
                      {factPendientes>0&&<span style={{fontSize:"0.62rem",padding:"1px 6px",background:"#1c0d00",color:"#fb923c",borderRadius:"10px",border:"1px solid #c2410c",fontWeight:800}}>FC ⚠ {factPendientes}</span>}
                    </div>
                    {meta.notas&&<div style={{fontSize:"0.65rem",color:"#4b5563",marginTop:"1px"}}>{meta.notas.slice(0,50)}</div>}
                  </td>
                  <td style={{padding:"10px 10px",fontSize:"0.78rem",color:"#94a3b8",fontFamily:"monospace"}}>{tel||"—"}</td>
                  <td style={{padding:"10px 10px",textAlign:"center"}}>
                    <div style={{display:"flex",gap:"3px",justifyContent:"center",flexWrap:"wrap"}}>
                      {[...c.origenes].map(o=><span key={o} style={{fontSize:"0.62rem",padding:"1px 5px",background:"#12172a",color:"#6b7280",borderRadius:"4px"}}>{o}</span>)}
                    </div>
                  </td>
                  <td style={{padding:"10px 10px",textAlign:"center",color:"#e5e7eb",fontWeight:600}}>{c.envios.length}</td>
                  <td style={{padding:"10px 10px",textAlign:"center",color:"#6b7280",fontSize:"0.78rem"}}>{c.fechaUltimo?fmtCorta(c.fechaUltimo):"—"}</td>
                  <td style={{padding:"10px 10px",textAlign:"center",fontWeight:700,color:saldo>0?"#ef4444":"#4b5563"}}>{saldo>0?fmt(saldo):"—"}</td>
                  <td style={{padding:"10px 10px"}}>
                    <button onClick={ev=>{ev.stopPropagation();setVistaCliente(c.key);}} style={{...S.btnSm(false,"#6366f1"),fontSize:"0.68rem"}}>Ver</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function TabTablero({envios,lc,zc,pagosCC=[]}){
  const hoy=fechaHoy();
  const [ccOpen,setCcOpen]=useState(false);
  const [cobOpen,setCobOpen]=useState(false);
  const tmap=buildTarifaMap(zc);
  const getImp=e=>calcImp(e,tmap,lc,zc);

  // Envios de hoy
  const deHoy=envios.filter(e=>{
    const f=e.fecha||e.fechaVenta||"";
    return f===hoy&&e.estado!=="cancelado";
  });
  const flex=deHoy.filter(e=>e.origen==="ML");
  const noflex=deHoy.filter(e=>e.origen!=="ML");
  const total=deHoy.length;
  const sinAsignar=deHoy.filter(e=>getEstado(e)==="sin_asignar");
  const asignados=deHoy.filter(e=>getEstado(e)==="asignado");
  const preparados=deHoy.filter(e=>e.preparado);
  const pct=total>0?Math.round(preparados.length/total*100):0;

  const flexSinAsig=flex.filter(e=>getEstado(e)==="sin_asignar");
  const noflexSinAsig=noflex.filter(e=>getEstado(e)==="sin_asignar");
  const flexPrep=flex.filter(e=>e.preparado);
  const noflexPrep=noflex.filter(e=>e.preparado);
  const flexPct=flex.length>0?Math.round(flexPrep.length/flex.length*100):0;
  const noflexPct=noflex.length>0?Math.round(noflexPrep.length/noflex.length*100):0;

  const logActivas=Object.entries(lc).filter(([,v])=>v.activa).map(([k])=>k);

  // Alertas
  const sinDir=envios.filter(e=>e.alertaDireccion&&getEstado(e)!=="cancelado");
  const pagoPend=envios.filter(e=>e.pagoEstado==="pendiente"&&getEstado(e)!=="cancelado");
  const sinAsigHoy=sinAsignar.length;

  // Cobranzas acumuladas
  const cobPorLog=logActivas.map(l =>{
    const envsLog=envios.filter(e=>e.trans===l&&e.cobranza!==null&&e.cobranza>0&&getEstado(e)!=="cancelado");
    const deudaAnterior=envsLog.filter(e=>{const f=e.fecha||"";return f<hoy&&!e.cobranzaRecibida;}).reduce((s,e)=>s+(e.cobranza||0),0);
    const diasDeuda=envsLog.filter(e=>{const f=e.fecha||"";return f<hoy&&!e.cobranzaRecibida;}).reduce((max,e)=>{
      const dias=Math.floor((new Date(hoy)-new Date(e.fecha||hoy))/86400000);
      return Math.max(max,dias);
    },0);
    const saleHoy=envsLog.filter(e=>(e.fecha||"")==hoy&&!e.cobranzaRecibida).reduce((s,e)=>s+(e.cobranza||0),0);
    return{l,deudaAnterior,saleHoy,total:deudaAnterior+saleHoy,diasDeuda};
  }).filter(x =>x.total>0||x.saleHoy>0);

  // CC pendiente por cliente — con matching de pagos por pedido para calcular fechaMin correcta
  const ccPorCliente=(()=>{
    const map={};
    envios.forEach(e=>{
      if(getEstado(e)==="cancelado")return;
      const esTNCC=e.pagoEstado==="cuenta_corriente"&&e.importeOrden>0;
      const esManualCC=e.esCC&&e.importeCC>0&&!(e.pagoEstado==="pagado"&&e.importeCC===e.importeOrden);
      if(!esTNCC&&!esManualCC)return;
      const montoOrig=esTNCC?(e.cobranza>0?e.cobranza:e.importeOrden):e.importeCC;
      // Calcular saldo real de este pedido descontando pagos específicos
      const pagadoEnvio=pagosCC.filter(p=>p.envioIds?.includes(e.id)).reduce((s,p)=>{
        if(p.montosPorEnvio)return s+(p.montosPorEnvio[e.id]||0);
        if((p.envioIds?.length||0)===1)return s+(p.monto||0);
        return s;
      },0);
      const saldoE=saldoTolerante(montoOrig,pagadoEnvio);
      if(saldoE<=0)return; // ya pago, no cuenta para fechaMin
      const nombre=e.clienteNombre||"Sin nombre";
      const fecha=e.fecha||e.fechaVenta||"";
      if(!map[nombre])map[nombre]={nombre,deuda:0,fechaMin:fecha};
      map[nombre].deuda+=saldoE;
      if(fecha&&(!map[nombre].fechaMin||fecha<map[nombre].fechaMin))map[nombre].fechaMin=fecha;
    });
    return Object.values(map).filter(c=>c.deuda>0).map(c=>{
      const dias=c.fechaMin?Math.max(0,Math.floor((new Date(hoy)-new Date(c.fechaMin+"T00:00:00"))/86400000)):0;
      return{...c,dias};
    }).sort((a,b)=>b.dias-a.dias);
  })();
  const totalCC=ccPorCliente.reduce((s,c)=>s+c.deuda,0);

  const cardSt={background:"#1a1f2e",border:"1px solid #252d40",borderRadius:"12px",padding:"14px 16px"};
  const pillFlex={background:"#0d1c04",color:"#84cc16",border:"1px solid #84cc16",padding:"2px 8px",borderRadius:"5px",fontSize:"10px",fontWeight:700};
  const pillNoflex={background:"#12172a",color:"#6366f1",border:"1px solid #6366f1",padding:"2px 8px",borderRadius:"5px",fontSize:"10px",fontWeight:700};
  const pb=(pct2,color)=>(
    <div style={{marginTop:"8px"}}>
      <div style={{height:"6px",background:"#0f1420",borderRadius:"3px",overflow:"hidden"}}>
        <div style={{width:pct2+"%",height:"100%",background:color,borderRadius:"3px"}}/>
      </div>
      <div style={{display:"flex",justifyContent:"space-between",fontSize:"9px",color:"#4b5563",marginTop:"2px"}}>
        <span>Preparados</span><span style={{color}}>{pct2}%</span>
      </div>
    </div>
  );

  return(
    <div style={{display:"flex",flexDirection:"column",gap:"16px",paddingBottom:"40px"}}>
      {/* Fecha */}
      <div style={{color:"#4b5563",fontSize:"0.72rem"}}>{new Date().toLocaleDateString("es-AR",{weekday:"long",day:"numeric",month:"long",year:"numeric"})}</div>

      {/* 1. RESUMEN */}
      <div>
        <div style={{color:"#4b5563",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",letterSpacing:".08em",marginBottom:"8px"}}>Resumen del día</div>
        <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:"8px"}}>
          {[
            {num:total,label:"Total envíos",color:"#6366f1",fl:flex.length,nfl:noflex.length},
            {num:sinAsignar.length,label:"Sin asignar",color:"#f59e0b",fl:flexSinAsig.length,nfl:noflexSinAsig.length},
            {num:asignados.length,label:"Asignados",color:"#38bdf8",fl:flex.filter(e=>getEstado(e)==="asignado").length,nfl:noflex.filter(e=>getEstado(e)==="asignado").length},
            {num:preparados.length,label:"Preparados",color:"#10b981",fl:flexPrep.length,nfl:noflexPrep.length,showPb:true,pct},
          ].map((x,i)=>(
            <div key={i} style={{...cardSt,borderLeft:"3px solid "+x.color}}>
              <div style={{fontWeight:800,fontSize:"2rem",color:x.color,lineHeight:1}}>{x.num}</div>
              <div style={{color:"#6b7280",fontSize:"0.62rem",textTransform:"uppercase",marginBottom:"6px"}}>{x.label}</div>
              <div style={{display:"flex",gap:"5px"}}>
                <span style={pillFlex}>FLEX {x.fl}</span>
                <span style={pillNoflex}>NO FLEX {x.nfl}</span>
              </div>
              {x.showPb&&pb(x.pct,"#10b981")}
            </div>
          ))}
        </div>
      </div>

      {/* 2. DETALLE POR TIPO */}
      <div>
        <div style={{color:"#4b5563",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",letterSpacing:".08em",marginBottom:"8px"}}>Detalle por tipo</div>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"10px"}}>
          {[
            {label:"FLEX — Mercado Libre",via:"QR scan",items:flex,prep:flexPrep,sinAsig2:flexSinAsig,pct2:flexPct,color:"#84cc16",border:"#84cc1644"},
            {label:"NO FLEX — TN + Manual",via:"carga bultos",items:noflex,prep:noflexPrep,sinAsig2:noflexSinAsig,pct2:noflexPct,color:"#6366f1",border:"#6366f144"},
          ].map((t,i)=>(
            <div key={i} style={{background:"#12172a",borderRadius:"10px",padding:"12px",border:"1px solid "+t.border}}>
              <div style={{display:"flex",alignItems:"center",gap:"8px",marginBottom:"10px"}}>
                <span style={{...i===0?pillFlex:pillNoflex,fontSize:"11px",padding:"3px 10px"}}>{t.label}</span>
                <span style={{color:"#4b5563",fontSize:"0.65rem",marginLeft:"auto"}}>vía {t.via}</span>
              </div>
              <div style={{display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:"6px"}}>
                {[
                  {n:t.items.length,l:"Total",c:"#6366f1"},
                  {n:t.sinAsig2.length,l:"Sin asignar",c:"#f59e0b"},
                  {n:t.prep.length,l:"Preparados",c:"#10b981"},
                  {n:t.items.filter(e=>getEstado(e)==="asignado").length,l:"Asignados",c:"#38bdf8"},
                  {n:t.items.filter(e=>e.preparado===undefined||!e.preparado).length,l:"Sin preparar",c:"#9ca3af"},
                  {n:t.pct2+"%",l:"% listo",c:t.color},
                ].map((m,j)=>(
                  <div key={j} style={{background:"#0f1420",borderRadius:"8px",padding:"8px 10px"}}>
                    <div style={{fontWeight:800,fontSize:"1.3rem",color:m.c,lineHeight:1}}>{m.n}</div>
                    <div style={{color:"#6b7280",fontSize:"0.58rem",textTransform:"uppercase",marginTop:"2px"}}>{m.l}</div>
                  </div>
                ))}
              </div>
              {pb(t.pct2,t.color)}
            </div>
          ))}
        </div>
      </div>

      {/* 3. POR LOGISTICA */}
      {logActivas.length>0&&<div>
        <div style={{color:"#4b5563",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",letterSpacing:".08em",marginBottom:"8px"}}>Por logística</div>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(220px,1fr))",gap:"10px"}}>
          {logActivas.map(l =>{
            const lcD=lc[l];
            const envL=deHoy.filter(e=>e.trans===l);
            if(!envL.length)return null;
            const prepL=envL.filter(e=>e.preparado);
            const pctL=envL.length>0?Math.round(prepL.length/envL.length*100):0;
            const flexL=envL.filter(e=>e.origen==="ML");
            const noflexL=envL.filter(e=>e.origen!=="ML");
            const flexPrepL=flexL.filter(e=>e.preparado);
            const noflexPrepL=noflexL.filter(e=>e.preparado);
            const pctColor=pctL>=80?"#10b981":pctL>=50?"#f59e0b":"#f87171";
            const circ=138; // 2*pi*22
            const dash=Math.round(circ*pctL/100);
            const amTurno=envL.filter(e=>e.turno==="AM").length;
            const pmTurno=envL.filter(e=>e.turno==="PM").length;
            return(
              <div key={l} style={{background:"#1a1f2e",border:"1px solid #252d40",borderRadius:"12px",overflow:"hidden",borderTop:"3px solid "+lcD.color}}>
                <div style={{padding:"10px 14px",display:"flex",alignItems:"center",gap:"8px",borderBottom:"1px solid #252d40"}}>
                  <span style={{color:lcD.color,fontWeight:800,fontSize:"0.92rem"}}>{l}</span>
                  <div style={{marginLeft:"auto",display:"flex",gap:"3px"}}>
                    {amTurno>0&&<span style={{background:"#0c1a2e",color:"#60a5fa",padding:"1px 6px",borderRadius:"4px",fontSize:"9px",fontWeight:700}}>AM {amTurno}</span>}
                    {pmTurno>0&&<span style={{background:"#130d2a",color:"#a78bfa",padding:"1px 6px",borderRadius:"4px",fontSize:"9px",fontWeight:700}}>PM {pmTurno}</span>}
                  </div>
                </div>
                <div style={{padding:"12px 14px"}}>
                  <div style={{display:"flex",alignItems:"center",gap:"12px",marginBottom:"12px"}}>
                    <div style={{position:"relative",width:"60px",height:"60px",flexShrink:0}}>
                      <svg width="60" height="60" viewBox="0 0 60 60" style={{transform:"rotate(-90deg)"}}>
                        <circle cx="30" cy="30" r="22" fill="none" stroke="#252d40" strokeWidth="9"/>
                        <circle cx="30" cy="30" r="22" fill="none" stroke={pctColor} strokeWidth="9" strokeDasharray={dash+" "+(circ-dash)} strokeLinecap="round"/>
                      </svg>
                      <div style={{position:"absolute",inset:0,display:"flex",alignItems:"center",justifyContent:"center"}}>
                        <span style={{fontSize:"13px",fontWeight:800,color:pctColor}}>{pctL}%</span>
                      </div>
                    </div>
                    <div style={{flex:1,fontSize:"11px",display:"grid",gap:"2px"}}>
                      <div style={{display:"flex",justifyContent:"space-between"}}><span style={{color:"#6b7280"}}>Total</span><span style={{fontWeight:700}}>{envL.length}</span></div>
                      <div style={{display:"flex",justifyContent:"space-between"}}><span style={{color:"#10b981"}}>Preparados</span><span style={{fontWeight:700,color:"#10b981"}}>{prepL.length}</span></div>
                      <div style={{display:"flex",justifyContent:"space-between"}}><span style={{color:"#38bdf8"}}>Pendientes</span><span style={{fontWeight:700,color:"#38bdf8"}}>{envL.length-prepL.length}</span></div>
                    </div>
                  </div>
                  {flexL.length>0&&<div style={{marginBottom:"5px"}}>
                    <div style={{display:"flex",justifyContent:"space-between",fontSize:"9px",marginBottom:"2px"}}>
                      <span style={{color:flexPrepL.length===0&&flexL.length>0?"#f87171":"#84cc16",fontWeight:700}}>FLEX{flexPrepL.length===0&&flexL.length>0?" ⚠":""}</span>
                      <span style={{color:flexPrepL.length===0&&flexL.length>0?"#f87171":"#84cc16"}}>{flexPrepL.length}/{flexL.length}</span>
                    </div>
                    <div style={{height:"6px",background:"#0f1420",borderRadius:"3px",overflow:"hidden"}}>
                      <div style={{width:(flexL.length>0?Math.round(flexPrepL.length/flexL.length*100):0)+"%",height:"100%",background:flexPrepL.length===0&&flexL.length>0?"#f87171":"#84cc16",borderRadius:"3px"}}/>
                    </div>
                  </div>}
                  {noflexL.length>0&&<div>
                    <div style={{display:"flex",justifyContent:"space-between",fontSize:"9px",marginBottom:"2px"}}>
                      <span style={{color:"#6366f1",fontWeight:700}}>NO FLEX</span>
                      <span style={{color:"#6366f1"}}>{noflexPrepL.length}/{noflexL.length}</span>
                    </div>
                    <div style={{height:"6px",background:"#0f1420",borderRadius:"3px",overflow:"hidden"}}>
                      <div style={{width:(noflexL.length>0?Math.round(noflexPrepL.length/noflexL.length*100):0)+"%",height:"100%",background:"#6366f1",borderRadius:"3px"}}/>
                    </div>
                  </div>}
                </div>
              </div>
            );
          })}
        </div>
      </div>}

      {/* 4. ALERTAS + COBRANZAS */}
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"12px"}}>
        <div>
          <div style={{color:"#4b5563",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",letterSpacing:".08em",marginBottom:"8px"}}>Alertas</div>
          {sinAsigHoy>0&&<div style={{display:"flex",gap:"10px",padding:"10px 14px",borderRadius:"10px",marginBottom:"6px",background:"#1c0404",border:"1px solid #7f1d1d",color:"#f87171",fontSize:"0.75rem"}}><span>🔴</span><div><div style={{fontWeight:700,marginBottom:"2px"}}>{sinAsigHoy} pedidos sin asignar hoy</div><div style={{fontSize:"0.68rem",opacity:.7}}>FLEX: {flexSinAsig.length} · NO FLEX: {noflexSinAsig.length}</div></div></div>}
          {pagoPend.length>0&&<div style={{display:"flex",gap:"10px",padding:"10px 14px",borderRadius:"10px",marginBottom:"6px",background:"#1c1400",border:"1px solid #78350f",color:"#f59e0b",fontSize:"0.75rem"}}><span>🟡</span><div><div style={{fontWeight:700,marginBottom:"2px"}}>{pagoPend.length} pedidos con pago pendiente</div><div style={{fontSize:"0.68rem",opacity:.7}}>Revisar autorización Cta. Corriente</div></div></div>}
          {sinDir.length>0&&<div style={{display:"flex",gap:"10px",padding:"10px 14px",borderRadius:"10px",marginBottom:"6px",background:"#1c1400",border:"1px solid #78350f",color:"#f59e0b",fontSize:"0.75rem"}}><span>🟡</span><div><div style={{fontWeight:700,marginBottom:"2px"}}>{sinDir.length} pedidos sin dirección completa</div><div style={{fontSize:"0.68rem",opacity:.7}}>Contactar al cliente antes de despachar</div></div></div>}
          {preparados.length>0&&<div style={{display:"flex",gap:"10px",padding:"10px 14px",borderRadius:"10px",marginBottom:"6px",background:"#041f14",border:"1px solid #065f46",color:"#34d399",fontSize:"0.75rem"}}><span>🟢</span><div><div style={{fontWeight:700,marginBottom:"2px"}}>{preparados.length} pedidos preparados y listos</div><div style={{fontSize:"0.68rem",opacity:.7}}>FLEX: {flexPrep.length} · NO FLEX: {noflexPrep.length}</div></div></div>}
          {sinAsigHoy===0&&pagoPend.length===0&&sinDir.length===0&&<div style={{display:"flex",gap:"10px",padding:"10px 14px",borderRadius:"10px",background:"#041f14",border:"1px solid #065f46",color:"#34d399",fontSize:"0.75rem"}}><span>✅</span><div style={{fontWeight:700}}>Sin alertas pendientes</div></div>}
        </div>

        <div>
          <div style={{color:"#4b5563",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",letterSpacing:".08em",marginBottom:"8px"}}>Cobranzas logística + CC clientes</div>
          <div style={{...cardSt,padding:0,overflow:"hidden"}}>
            {/* Header colapsable logística */}
            <div onClick={()=>setCobOpen(p=>!p)} style={{background:"#12172a",padding:"8px 14px",borderBottom:cobOpen?"1px solid #252d40":"none",display:"flex",alignItems:"center",gap:"10px",cursor:"pointer",userSelect:"none"}}>
              <span style={{color:"#f87171",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",flex:1}}>
                {cobPorLog.length} logística{cobPorLog.length!==1?"s":""} · <span style={{color:"#f87171",fontWeight:800}}>{fmt(cobPorLog.reduce((s,x)=>s+x.total,0))}</span>
                {cobPorLog.some(x=>x.diasDeuda>=2)&&<span style={{marginLeft:"8px",background:"#450a0a",color:"#f87171",border:"1px solid #7f1d1d",padding:"1px 6px",borderRadius:"4px",fontSize:"9px",fontWeight:700}}>⚠ Atrasadas</span>}
              </span>
              <span style={{color:"#4b5563",fontSize:"0.7rem"}}>{cobOpen?"▲":"▼"}</span>
            </div>
            {cobOpen&&(
              <>
                <div style={{background:"#12172a",padding:"5px 14px",borderBottom:"1px solid #1a1f2e",display:"grid",gridTemplateColumns:"80px 1fr 1fr 1fr",gap:"8px"}}>
                  {["Logística","Deuda anterior","Sale hoy","Total"].map((h,i)=>(
                    <div key={i} style={{color:i===1?"#f87171":i===2?"#f59e0b":"#6b7280",fontSize:"0.58rem",fontWeight:700,textTransform:"uppercase",textAlign:i>0?"right":"left"}}>{h}</div>
                  ))}
                </div>
                {cobPorLog.length===0&&<div style={{padding:"1rem",color:"#4b5563",fontSize:"0.75rem",textAlign:"center"}}>Sin cobranzas pendientes</div>}
                {cobPorLog.map(({l,deudaAnterior,saleHoy,total:tot,diasDeuda})=>{
                  const lcD2=lc[l];
                  const atrasado=diasDeuda>=2;
                  const revisar=diasDeuda===1;
                  return(
                    <div key={l} style={{display:"grid",gridTemplateColumns:"80px 1fr 1fr 1fr",gap:"8px",padding:"8px 14px",borderBottom:"1px solid #1a1f2e",alignItems:"center",background:atrasado?"#1c0404":revisar?"#1c1000":"transparent"}}>
                      <div>
                        <div style={{color:lcD2.color,fontWeight:700,fontSize:"0.82rem"}}>{l}</div>
                        {atrasado&&<div style={{background:"#450a0a",color:"#f87171",border:"1px solid #7f1d1d",padding:"1px 6px",borderRadius:"4px",fontSize:"9px",fontWeight:700,marginTop:"2px",display:"inline-block"}}>⚠ Atrasado</div>}
                        {revisar&&<div style={{background:"#1c1000",color:"#f59e0b",border:"1px solid #78350f",padding:"1px 6px",borderRadius:"4px",fontSize:"9px",fontWeight:700,marginTop:"2px",display:"inline-block"}}>⚠ Revisar</div>}
                      </div>
                      <div style={{textAlign:"right"}}>
                        {deudaAnterior>0?<><div style={{color:"#f87171",fontWeight:700,fontSize:"0.78rem"}}>{fmt(deudaAnterior)}</div><div style={{color:"#6b7280",fontSize:"9px"}}>{diasDeuda} día{diasDeuda>1?"s":""} pend.</div></>:<span style={{color:"#4b5563"}}>—</span>}
                      </div>
                      <div style={{textAlign:"right"}}>
                        {saleHoy>0?<span style={{color:"#f59e0b",fontWeight:700,fontSize:"0.78rem"}}>{fmt(saleHoy)}</span>:<span style={{color:"#4b5563"}}>—</span>}
                      </div>
                      <div style={{textAlign:"right"}}>
                        <span style={{color:atrasado?"#f87171":"#e5e7eb",fontWeight:700,fontSize:"0.82rem"}}>{fmt(tot)}</span>
                      </div>
                    </div>
                  );
                })}
                {cobPorLog.length>0&&(()=>{
                  const totDeu=cobPorLog.reduce((s,x)=>s+x.deudaAnterior,0);
                  const totHoy=cobPorLog.reduce((s,x)=>s+x.saleHoy,0);
                  const totTot=cobPorLog.reduce((s,x)=>s+x.total,0);
                  return<div style={{display:"grid",gridTemplateColumns:"80px 1fr 1fr 1fr",gap:"8px",padding:"8px 14px",background:"#12172a",borderTop:"2px solid #252d40"}}>
                    <span style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase"}}>Total</span>
                    <div style={{textAlign:"right",color:"#f87171",fontWeight:800,fontSize:"0.82rem"}}>{totDeu>0?fmt(totDeu):"—"}</div>
                    <div style={{textAlign:"right",color:"#f59e0b",fontWeight:800,fontSize:"0.82rem"}}>{totHoy>0?fmt(totHoy):"—"}</div>
                    <div style={{textAlign:"right",color:"#e5e7eb",fontWeight:800,fontSize:"0.88rem"}}>{fmt(totTot)}</div>
                  </div>;
                })()}
              </>
            )}
          </div>

          {/* Sección CC clientes */}
          {ccPorCliente.length>0&&(
            <div style={{marginTop:"1rem"}}>
              <div style={{color:"#4b5563",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",letterSpacing:".08em",marginBottom:"8px"}}>Cuentas corrientes pendientes (clientes)</div>
              <div style={{...cardSt,padding:0,overflow:"hidden"}}>
                {/* Header colapsable */}
                <div onClick={()=>setCcOpen(p=>!p)} style={{background:"#12172a",padding:"8px 14px",borderBottom:ccOpen?"1px solid #252d40":"none",display:"flex",alignItems:"center",gap:"10px",cursor:"pointer",userSelect:"none"}}>
                  <span style={{color:"#a78bfa",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",flex:1}}>
                    {ccPorCliente.length} cliente{ccPorCliente.length!==1?"s":""} · <span style={{color:"#a78bfa",fontWeight:800}}>{fmt(totalCC)}</span>
                  </span>
                  <span style={{color:"#4b5563",fontSize:"0.7rem"}}>{ccOpen?"▲":"▼"}</span>
                </div>
                {ccOpen&&(
                  <>
                    <div style={{background:"#12172a",padding:"5px 14px",borderBottom:"1px solid #1a1f2e",display:"grid",gridTemplateColumns:"1fr 60px auto",gap:"8px"}}>
                      <div style={{color:"#6b7280",fontSize:"0.58rem",fontWeight:700,textTransform:"uppercase"}}>Cliente</div>
                      <div style={{color:"#6b7280",fontSize:"0.58rem",fontWeight:700,textTransform:"uppercase",textAlign:"center"}}>Días</div>
                      <div style={{color:"#6b7280",fontSize:"0.58rem",fontWeight:700,textTransform:"uppercase",textAlign:"right"}}>Saldo</div>
                    </div>
                    {ccPorCliente.map((c,i)=>{
                      const vencido=c.dias>=30;
                      const revisar=c.dias>=15&&c.dias<30;
                      return(
                        <div key={i} style={{display:"grid",gridTemplateColumns:"1fr 60px auto",gap:"8px",padding:"7px 14px",borderBottom:"1px solid #1a1f2e",alignItems:"center",background:vencido?"#1c0a1c":revisar?"#130d2a":"transparent"}}>
                          <div style={{color:"#e2e8f0",fontSize:"0.78rem",fontWeight:600}}>{c.nombre}</div>
                          <div style={{textAlign:"center"}}>
                            {c.dias>0
                              ?<span style={{background:vencido?"#3b0764":revisar?"#1e1b4b":"#1a1f2e",color:vencido?"#e879f9":revisar?"#a78bfa":"#6b7280",border:`1px solid ${vencido?"#7e22ce":revisar?"#4c1d95":"#252d40"}`,padding:"1px 6px",borderRadius:"4px",fontSize:"9px",fontWeight:700}}>{c.dias}d</span>
                              :<span style={{color:"#374151",fontSize:"9px"}}>—</span>
                            }
                          </div>
                          <div style={{color:vencido?"#e879f9":"#a78bfa",fontWeight:700,fontSize:"0.78rem",textAlign:"right"}}>{fmt(c.deuda)}</div>
                        </div>
                      );
                    })}
                    <div style={{display:"grid",gridTemplateColumns:"1fr 60px auto",gap:"8px",padding:"8px 14px",background:"#12172a",borderTop:"2px solid #252d40"}}>
                      <span style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase"}}>Total</span>
                      <div/>
                      <div style={{textAlign:"right",color:"#a78bfa",fontWeight:800,fontSize:"0.88rem"}}>{fmt(totalCC)}</div>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}


function VistaExpedicion({envios,setEnvios,colectas=[],setColectas,sesion,lc,configExpedicion={},esAdmin=false,otrosPedidos=[]}){
  const {impresionHabilitada=false,armadores=[]}=configExpedicion;
  // Solo activos para selección (los inactivos se preservan en historial pero no aparecen en pickers)
  const armadoresActivos=armadores.filter(a=>a.activo!==false);
  // Lista efectiva de controladores: armadores con puedeControlar=true; fallback a todos si ninguno lo tiene
  const listaControladores=armadoresActivos.some(a=>a.puedeControlar)?armadoresActivos.filter(a=>a.puedeControlar):armadoresActivos;
  const hoy=fechaHoy();
  const [subTab,setSubTab]=useState("escaneo");
  const [fecha,setFecha]=useState(hoy);
  const [qrInput,setQrInput]=useState("");
  const [scanPendiente,setScanPendiente]=useState(null);
  const [bultosSel,setBultosSel]=useState(1);
  const [resultado,setResultado]=useState(null);
  const [overlayRes,setOverlayRes]=useState(null); // fullscreen feedback al escanear
  const [ultimoArmador,setUltimoArmador]=useState(null);
  const [matchesPendientes,setMatchesPendientes]=useState([]); // candidatos para disambiguation
  const [modoEdicion,setModoEdicion]=useState(false);          // true cuando se edita un pedido ya preparado
  const [armadorActivo,setArmadorActivo]=useState(null);       // armador "bloqueado" para escaneo rápido
  const [sesionContador,setSesionContador]=useState(0);        // pedidos confirmados en la sesión activa
  // Auto-seleccionar armador si el usuario tiene armadorId (colaborador o expedicion con armador propio)
  const autoSelArmRef=useRef(false);
  useEffect(()=>{
    if(autoSelArmRef.current||!sesion?.armadorId||!armadores.length)return;
    const arm=armadores.find(a=>a.id===sesion.armadorId);
    if(arm){setArmadorActivo(arm);autoSelArmRef.current=true;}
  },[sesion?.armadorId,armadores]);
  const [filLog,setFilLog]=useState("TODOS");
  const [soloPendientes,setSoloPendientes]=useState(true);
  const [filTipo,setFilTipo]=useState("TODOS");
  const [filTurno,setFilTurno]=useState("TODOS");
  const [busqueda,setBusqueda]=useState("");
  const [colectasArmadasAll,setColectasArmadasAll]=useState([]); // armadas (últimas 300), cualquier fecha
  const colectasArmadasHoy=useMemo(()=>colectasArmadasAll.filter(c=>c.fechaArmado===fecha),[colectasArmadasAll,fecha]);
  const [controladorSel,setControladorSel]=useState(null); // sticky por sesión

  const [camara,setCamara]=useState(false);
  // BarcodeDetector solo existe en Chrome Android — ocultar botón si no hay soporte
  const soportaCamera=typeof window!=="undefined"&&"BarcodeDetector" in window&&"mediaDevices" in navigator;

  const inputRef=useRef(null);
  const videoRef=useRef(null);
  const timeoutRef=useRef(null);
  const armadorTimerRef=useRef(null); // timer de inactividad del armador activo
  const logActivas=Object.entries(lc).filter(([,v])=>v.activa).map(([k])=>k);

  // Reinicia el timer de inactividad del armador (10s sin escanear → desactiva)
  const resetArmadorTimer=useCallback(()=>{
    if(armadorTimerRef.current)clearTimeout(armadorTimerRef.current);
    armadorTimerRef.current=setTimeout(()=>{
      setArmadorActivo(null);setSesionContador(0);
      setResultado({ok:false,msg:"Armador desactivado por inactividad."});
      setTimeout(()=>setResultado(null),4000);
      if(inputRef.current)inputRef.current.blur();
    },10000);
  },[]);

  const ayer=()=>{const d=new Date(hoy+"T00:00:00");d.setDate(d.getDate()-1);return d.toISOString().split("T")[0];};
  const manana=()=>{const d=new Date(hoy+"T00:00:00");d.setDate(d.getDate()+1);return d.toISOString().split("T")[0];};

  const deFecha=useMemo(()=>envios.filter(e=>{const f=e.fecha||e.fechaVenta||"";return f===fecha&&getEstado(e)==="asignado"&&e.origen!=="ML"&&!(e.origen==="Tienda Nube"&&e.tnEmpaquetado===false);}),[envios,fecha]);
  const flexFecha=useMemo(()=>envios.filter(e=>{const f=e.fecha||e.fechaVenta||"";return e.origen==="ML"&&f===fecha&&getEstado(e)==="asignado";}),[envios,fecha]);
  const todosLista=useMemo(()=>[...deFecha,...flexFecha],[deFecha,flexFecha]);

  const filtrados=useMemo(()=>todosLista.filter(e=>{
    if(filLog==="__COLECTAS__")return false;
    if(filLog!=="TODOS"&&e.trans!==filLog)return false;
    if(filTipo==="FLEX"&&e.origen!=="ML")return false;
    if(filTipo==="NOFLEX"&&e.origen==="ML")return false;
    if(filTurno!=="TODOS"){if(filTurno==="SIN_TURNO"){if(e.turno)return false;}else if(e.turno!==filTurno)return false;}
    if(soloPendientes&&e.preparado)return false;
    if(busqueda){const s=norm(busqueda.replace(/^#/,""));return norm(e.direccion).includes(s)||String(e.nroOrdenTN||"").includes(s)||String(e.nroSeguimiento||"").includes(s)||norm(String(e.id||"")).includes(s)||norm(e.clienteNombre||"").includes(s)||norm(e.partido).includes(s);}
    return true;
  }).sort((a,b)=>{
    if(a.trans!==b.trans)return(a.trans||"").localeCompare(b.trans||"");
    if(a.origen!==b.origen)return a.origen==="ML"?1:-1;
    return TURNOS.indexOf(a.turno)-TURNOS.indexOf(b.turno);
  }),[todosLista,filLog,filTipo,filTurno,soloPendientes,busqueda]);

  const preparados=todosLista.filter(e=>e.preparado).length;
  const total=todosLista.length;
  const prepNoflex=deFecha.filter(e=>e.preparado).length;
  const prepFlex=flexFecha.filter(e=>e.preparado).length;

  // Colectas pendientes de armar, ordenadas por fecha (más antiguas primero) para monitorear demoras
  // Fecha de despacho de la colecta (viene de "Despachar:" en la etiqueta). Las de fecha anterior a hoy ya no son pendientes.
  const cfDesp=c=>c.fecha||c.fechaArmado||"";
  const hoyReal=fechaHoy();
  const colectasVig=useMemo(()=>colectas.filter(c=>!cfDesp(c)||cfDesp(c)>=hoyReal),[colectas,hoyReal]);
  const colectasOrdenadas=useMemo(()=>[...colectasVig].sort((a,b)=>(a.fecha||"").localeCompare(b.fecha||"")),[colectasVig]);

  // Colectas armadas: se piden por fecha (sin límite arbitrario) para que el conteo del tablero sea exacto.
  //  A) las de despacho en la fecha seleccionada o posterior (para "del día" y "próx. días")
  //  B) las armadas en la fecha seleccionada (para el listado)
  const [colArmA,setColArmA]=useState([]);
  const [colArmB,setColArmB]=useState([]);
  useEffect(()=>{
    if(!fecha)return;
    const qa=query(collection(db,"colectas"),where("fecha",">=",fecha));
    const ua=onSnapshot(qa,snap=>setColArmA(snap.docs.map(d=>({id:d.id,...d.data(),_isColecta:true})).filter(c=>c.estado==="armada")),err=>console.error("colectasArmadasA:",err));
    const qb=query(collection(db,"colectas"),where("fechaArmado","==",fecha));
    const ub=onSnapshot(qb,snap=>setColArmB(snap.docs.map(d=>({id:d.id,...d.data(),_isColecta:true})).filter(c=>c.estado==="armada")),err=>console.error("colectasArmadasB:",err));
    return()=>{ua();ub();};
  },[fecha]);
  useEffect(()=>{
    const m=new Map();
    [...colArmA,...colArmB].forEach(c=>m.set(c.id,c));
    setColectasArmadasAll([...m.values()]);
  },[colArmA,colArmB]);

  // Cómputos por logística para las cards de resumen
  const statsPorLog=useMemo(()=>{
    const m={};
    todosLista.forEach(e=>{
      const k=e.trans||"Sin asignar";
      if(!m[k])m[k]={flex:{total:0,arm:0},noflex:{total:0,arm:0}};
      const esFlex=e.origen==="ML";
      if(esFlex){m[k].flex.total++;if(e.preparado)m[k].flex.arm++;}
      else{m[k].noflex.total++;if(e.preparado)m[k].noflex.arm++;}
    });
    return m;
  },[todosLista]);

  const pct=total>0?Math.round(preparados/total*100):0;

  // ── Abre el panel de armadores para un envío específico ───────────
  const abrirPanelArmador=useCallback((found,edicion=false)=>{
    setMatchesPendientes([]);
    setModoEdicion(edicion);
    setScanPendiente(found);
    setBultosSel(found.bultos||1);
    if(!edicion)beepOK();
    if(timeoutRef.current)clearTimeout(timeoutRef.current);
    timeoutRef.current=setTimeout(()=>{
      setScanPendiente(null);setModoEdicion(false);
      setResultado({ok:false,msg:"Tiempo agotado. Escaneá de nuevo."});
      setTimeout(()=>setResultado(null),5000);
      if(inputRef.current)inputRef.current.blur();
    },30000);
  },[]);

  // ── Cancela cualquier panel abierto ──────────────────────────────
  const cancelarPanel=useCallback(()=>{
    if(timeoutRef.current)clearTimeout(timeoutRef.current);
    setMatchesPendientes([]);setScanPendiente(null);setModoEdicion(false);
    if(inputRef.current)inputRef.current.focus();
  },[]);

  // ── Lógica base de confirmación (debe ir ANTES de procesarScan) ───
  const showOverlay=useCallback((ok,msg)=>{
    setOverlayRes({ok,msg});
    setTimeout(()=>setOverlayRes(null),1800);
  },[]);

  const ejecutarArmado=useCallback((envio,armador,bultos,controlador,esEdit=false)=>{
    const ts=new Date().toISOString();
    // Etiquetas Umpapel: TN y manuales siempre; Flex solo si tiene más de 1 bulto.
    // Se imprimen UNA vez al armar; al editar un armado solo se reimprime si cambió la cantidad de bultos.
    const debeEtiq=impresionHabilitada&&(envio.origen!=="ML"||bultos>1);
    const imprime=debeEtiq&&(!esEdit||bultos!==(envio.bultos||1));
    let etiq;                       // undefined = no se toca el registro
    if(imprime)etiq=mkEtiqImpresa(envio,bultos,sesion,esEdit);
    else if(esEdit&&!debeEtiq&&envio.etiqImpresa)etiq=null; // ya no lleva etiqueta
    setEnvios(pv=>pv.map(e=>e.id===envio.id?{...e,preparado:true,bultos,armadorId:armador.id,armadorNombre:armador.nombre,armadoTs:ts,...(etiq!==undefined?{etiqImpresa:etiq}:{})}:e));
    setUltimoArmador(armador);
    const msg=(esEdit?"✏️ Editado: ":"✓ ")+armador.nombre+(bultos>1?" · "+bultos+" bultos":"")+(controlador?" — ctrl: "+controlador.nombre:"");
    setResultado({ok:true,envio,bultos,msg});
    showOverlay(true,msg);
    setTimeout(()=>setResultado(null),5000);
    if(inputRef.current)inputRef.current.focus();
    addDoc(collection(db,"armados"),{
      envioId:envio.id,
      nroSeguimiento:envio.nroSeguimiento||"",
      nroOrdenTN:String(envio.nroOrdenTN||""),
      armadorId:armador.id,armadorNombre:armador.nombre,
      controladorId:controlador?.id||"",controladorNombre:controlador?.nombre||"",
      ts,fecha:envio.fecha||envio.fechaVenta||"",
      bultos,logistica:envio.trans||"",
      direccion:envio.direccion||"",
      partido:envio.partido||"",
      esFlex:envio.origen==="ML",
      esEdicion:esEdit,
    }).catch(err=>console.error("Error guardando armado:",err));
    // Persistir preparado en Firestore para que el check "Ya preparado" funcione
    // entre sesiones y evitar dobles armados por re-escaneo accidental
    setDoc(doc(db,"envios",envio.id),{
      preparado:true,bultos,
      armadorId:armador.id,armadorNombre:armador.nombre,
      armadoTs:ts,
      controladorId:controlador?.id||"",controladorNombre:controlador?.nombre||"",
      ...(etiq!==undefined?{etiqImpresa:etiq}:{}),
    },{merge:true}).catch(err=>{console.error("Error persistiendo preparado:",err);alert("⚠️ El armado se registró pero no se pudo actualizar el estado del envío. Anotá el pedido y avisá al administrador.");});
    if(imprime)imprimirEtiquetaUmpapel(envio,bultos);
  },[setEnvios,lc,impresionHabilitada,showOverlay,sesion]);

  // ── Lógica de confirmación para colectas ML (circuito separado de envios) ──
  const ejecutarArmadoColecta=useCallback((colecta,armador,controlador)=>{
    const ts=new Date().toISOString();
    if(setColectas)setColectas(pv=>pv.filter(c=>c.id!==colecta.id));
    setUltimoArmador(armador);
    const msgC="📋 Colecta · "+armador.nombre+(controlador?" — ctrl: "+controlador.nombre:"");
    setResultado({ok:true,envio:colecta,bultos:1,msg:msgC});
    showOverlay(true,msgC);
    setTimeout(()=>setResultado(null),5000);
    if(inputRef.current)inputRef.current.focus();
    updateDoc(doc(db,"colectas",colecta.id),{
      estado:"armada",armadorId:armador.id,armadorNombre:armador.nombre,
      controladorId:controlador?.id||"",controladorNombre:controlador?.nombre||"",
      fechaArmado:fechaHoy(),horaArmado:ts,
    }).catch(err=>console.error("Error actualizando colecta:",err));
    addDoc(collection(db,"armados"),{
      envioId:colecta.id,
      nroSeguimiento:colecta.nroSeguimiento||"",
      nroOrdenTN:"",
      nroVenta:colecta.nroVenta||"",
      nroPackId:colecta.nroPackId||"",
      destinatario:colecta.destinatario||"",
      usuario:colecta.usuario||"",
      armadorId:armador.id,armadorNombre:armador.nombre,
      controladorId:controlador?.id||"",controladorNombre:controlador?.nombre||"",
      ts,fecha:colecta.fecha||fechaHoy(),
      bultos:1,logistica:"Colecta",
      direccion:colecta.direccion||"",
      partido:colecta.partido||"",
      esFlex:false,esColecta:true,esEdicion:false,
    }).catch(err=>console.error("Error guardando armado:",err));
  },[setColectas,showOverlay]);

  // ── Lógica de confirmación para otros pedidos (retiro/courier/a_convenir) ──
  const ejecutarArmadoOtro=useCallback((otro,armador,controlador,bultos=1)=>{
    const ts=new Date().toISOString();
    const hoy2=new Date().toISOString().split("T")[0];
    setUltimoArmador(armador);
    const msgO="🏪 Otro · #"+otro.nroOrdenTN+" · "+armador.nombre+(controlador?" — ctrl: "+controlador.nombre:"");
    setResultado({ok:true,envio:{...otro,nroSeguimiento:"",direccion:otro.direccion||otro.clienteNombre||"",bultos},bultos,msg:msgO});
    showOverlay(true,msgO);
    setTimeout(()=>setResultado(null),5000);
    if(inputRef.current)inputRef.current.focus();
    updateDoc(doc(db,"otrosPedidos",otro.id),{
      estado:"preparado",
      armadorId:armador.id||"",armadorNombre:armador.nombre||"",
      controladorId:controlador?.id||"",controladorNombre:controlador?.nombre||"",
      armadoTs:ts,bultos,
    }).catch(err=>console.error("Error otrosPedidos:",err));
    addDoc(collection(db,"armados"),{
      envioId:otro.id,
      nroSeguimiento:"",
      nroOrdenTN:String(otro.nroOrdenTN||""),
      clienteNombre:otro.clienteNombre||"",
      armadorId:armador.id||"",armadorNombre:armador.nombre||"",
      controladorId:controlador?.id||"",controladorNombre:controlador?.nombre||"",
      ts,fecha:hoy2,
      bultos,
      logistica:otro.carrier||otro.tipoOtro||"",
      direccion:otro.direccion||"",
      partido:otro.partido||"",
      esFlex:false,esOtro:true,
      tipoOtro:otro.tipoOtro||"",
      carrier:otro.carrier||"",
      esEdicion:false,
    }).catch(err=>console.error("Error armado otro:",err));
  },[showOverlay]);

  // ── Scan handler con scoring ──────────────────────────────────────
  const procesarScan=useCallback((nro)=>{
    const srch=parseQrBulto(nro).base.replace(/^#/,"");if(!srch)return;
    setResultado(null);
    const nums=srch.replace(/\D/g,"");
    // Envío cancelado: no se arma
    if(!envios.some(e=>getEstado(e)!=="cancelado"&&scoreBusqueda(e,srch,nums)>0)&&envios.some(e=>getEstado(e)==="cancelado"&&scoreBusqueda(e,srch,nums)===3)){
      const msgC="Envío cancelado. No se arma.";
      setResultado({ok:false,msg:msgC});showOverlay(false,msgC);beepError();setTimeout(()=>setResultado(null),5000);return;
    }
    // Helper: busca contra colectas pendientes (ML, circuito separado) — SIN filtro de fecha,
    // porque Maxi puede cargar colectas para el día siguiente con anticipación.
    const buscarOtro=()=>otrosPedidos.filter(p=>["en_expedicion","por_preparar"].includes(p.estado)&&(String(p.nroOrdenTN)===srch||String(p.id)===srch||String(p.nroOrdenTN).includes(srch)));
    const buscarColecta=()=>colectas
      .map(c=>({c,score:scoreBusqueda(c,srch,nums)}))
      .filter(x=>x.score>0)
      .sort((a,b)=>b.score-a.score);
    const buscarColectaArmada=()=>colectasArmadasHoy
      .map(c=>({c,score:scoreBusqueda(c,srch,nums)}))
      .filter(x=>x.score>0)
      .sort((a,b)=>b.score-a.score);
    // Modo armador activo: buscar y confirmar automáticamente sin panel
    if(armadorActivo){
      const candidatos=envios.filter(e=>getEstado(e)!=="cancelado")
        .map(e=>({e,score:scoreBusqueda(e,srch,nums)}))
        .filter(x=>x.score>0)
        .sort((a,b)=>b.score-a.score);
      if(candidatos.length===0){
        const candColecta=buscarColecta();
        if(candColecta.length>0){
          ejecutarArmadoColecta(candColecta[0].c,armadorActivo,controladorSel||null);
          setSesionContador(p=>p+1);
          resetArmadorTimer();
          beepOK();
          return;
        }
        const candOtro=buscarOtro();
        if(candOtro.length>0){
          ejecutarArmadoOtro(candOtro[0],armadorActivo,controladorSel||null);
          setSesionContador(p=>p+1);
          resetArmadorTimer();
          beepOK();
          return;
        }
        // Verificar si es una colecta ya preparada hoy
        const candColectaArm=buscarColectaArmada();
        if(candColectaArm.length>0){
          const msgYAC="Colecta ya preparada por "+(candColectaArm[0].c.armadorNombre||"un armador");
          setResultado({ok:"ya",msg:msgYAC});
          showOverlay("ya",msgYAC);
          beepYaDespachado();
          setTimeout(()=>setResultado(null),4000);return;
        }
        const msgNF="No encontrado: "+srch.slice(0,20);
        setResultado({ok:false,msg:msgNF});
        showOverlay(false,msgNF);
        beepError();
        setTimeout(()=>setResultado(null),5000);return;
      }
      const found=candidatos[0].e;
      if(found.preparado&&found.armadorNombre){
        const msgYA="Ya preparado por "+found.armadorNombre;
        setResultado({ok:"ya",envio:found,msg:msgYA});
        showOverlay("ya",msgYA);
        beepYaDespachado();
        setTimeout(()=>setResultado(null),4000);return;
      }
      ejecutarArmado(found,armadorActivo,found.bultos||1,controladorSel||null);
      setSesionContador(p=>p+1);
      resetArmadorTimer(); // reinicia el contador de inactividad
      beepOK();
      return;
    }
    // Puntuar todos los envíos y ordenar por relevancia
    const candidatos=envios.filter(e=>getEstado(e)!=="cancelado")
      .map(e=>({e,score:scoreBusqueda(e,srch,nums)}))
      .filter(x=>x.score>0)
      .sort((a,b)=>b.score-a.score);
    if(candidatos.length===0){
      // Fallback: no matcheó en envíos → probar contra colectas pendientes
      const candColecta=buscarColecta();
      if(candColecta.length===0){
        // Probar contra otros pedidos por_preparar
        const candOtro=buscarOtro();
        if(candOtro.length===0){
          // Verificar si es una colecta ya preparada hoy
          const candColectaArm2=buscarColectaArmada();
          if(candColectaArm2.length>0){
            const msgYAC2="Colecta ya preparada por "+(candColectaArm2[0].c.armadorNombre||"un armador");
            setResultado({ok:"ya",msg:msgYAC2});
            showOverlay("ya",msgYAC2);
            beepYaDespachado();
            setTimeout(()=>setResultado(null),4000);return;
          }
          const msgNF2="No encontrado: "+srch.slice(0,20);
          setResultado({ok:false,msg:msgNF2});
          showOverlay(false,msgNF2);
          beepError();
          setTimeout(()=>setResultado(null),8000);return;
        }
        abrirPanelArmador({...candOtro[0],_isOtro:true});return;
      }
      if(candColecta.length===1){
        abrirPanelArmador({...candColecta[0].c,_isColecta:true});return;
      }
      // Múltiples colectas candidatas → mismo panel de disambiguation, tageado
      setMatchesPendientes(candColecta.map(x=>({...x.c,_isColecta:true,_score:x.score})));
      if(timeoutRef.current)clearTimeout(timeoutRef.current);
      timeoutRef.current=setTimeout(()=>{
        setMatchesPendientes([]);
        setResultado({ok:false,msg:"Tiempo agotado. Escaneá de nuevo."});
        setTimeout(()=>setResultado(null),5000);
        if(inputRef.current)inputRef.current.blur();
      },30000);
      return;
    }
    // Un único resultado → siempre directo, sin importar el score
    if(candidatos.length===1){
      const found=candidatos[0].e;
      if(found.preparado&&found.armadorNombre){
        const msgYA2="Ya preparado por "+found.armadorNombre+" · "+(found.bultos||1)+" bulto"+(found.bultos>1?"s":"");
        setResultado({ok:"ya",envio:found,msg:msgYA2});
        showOverlay("ya",msgYA2);
        beepYaDespachado();
        setTimeout(()=>setResultado(null),8000);return;
      }
      abrirPanelArmador(found);return;
    }
    // Múltiples candidatos: exacto único → directo; resto → panel de selección
    const topScore=candidatos[0].score;
    const topCands=candidatos.filter(x=>x.score===topScore);
    if(topCands.length===1&&topScore===3){
      const found=topCands[0].e;
      if(found.preparado&&found.armadorNombre){
        const msgYA3="Ya preparado por "+found.armadorNombre+" · "+(found.bultos||1)+" bulto"+(found.bultos>1?"s":"");
        setResultado({ok:"ya",envio:found,msg:msgYA3});
        showOverlay("ya",msgYA3);
        beepYaDespachado();
        setTimeout(()=>setResultado(null),8000);return;
      }
      abrirPanelArmador(found);return;
    }
    // Genuina ambigüedad → panel de selección
    setMatchesPendientes(candidatos.map(x=>({...x.e,_score:x.score})));
    if(timeoutRef.current)clearTimeout(timeoutRef.current);
    timeoutRef.current=setTimeout(()=>{
      setMatchesPendientes([]);
      setResultado({ok:false,msg:"Tiempo agotado. Escaneá de nuevo."});
      setTimeout(()=>setResultado(null),5000);
      if(inputRef.current)inputRef.current.blur();
    },30000);
  },[envios,colectas,colectasArmadasHoy,otrosPedidos,armadorActivo,ejecutarArmado,ejecutarArmadoColecta,ejecutarArmadoOtro,abrirPanelArmador,resetArmadorTimer,showOverlay]);

  // ── Confirmar armado desde el panel flotante ──────────────────────
  const confirmarArmado=useCallback((armador)=>{
    if(!scanPendiente)return;
    if(timeoutRef.current)clearTimeout(timeoutRef.current);
    const item=scanPendiente;
    const bultos=bultosSel;
    const esEdit=modoEdicion;
    if(!item._isColecta&&!window.confirm("¿Confirmás que son "+bultos+" bulto"+(bultos!==1?"s":"")+"?"+(impresionHabilitada&&(item.origen!=="ML"||bultos>1)?"\n\nSe van a imprimir "+(esEdit&&bultos===(item.bultos||1)?"0 etiquetas (no cambió la cantidad)":bultos+" etiqueta"+(bultos!==1?"s":""))+".":"")))return;
    const ctrl=controladorSel||null;
    setScanPendiente(null);setModoEdicion(false);
    if(item._isColecta){
      ejecutarArmadoColecta(item,armador,ctrl);
    } else if(item._isOtro){
      ejecutarArmadoOtro(item,armador,ctrl,bultos);
    } else {
      ejecutarArmado(item,armador,bultos,ctrl,esEdit);
    }
  },[scanPendiente,bultosSel,modoEdicion,controladorSel,ejecutarArmado,ejecutarArmadoColecta,ejecutarArmadoOtro,impresionHabilitada]);

  useEffect(()=>{if(inputRef.current)inputRef.current.focus();},[]);

  // Escaneo QR/barcode via cámara — BarcodeDetector API (Chrome Android nativo)
  useEffect(()=>{
    if(!camara)return;
    let stream=null;let rafId=null;let activo=true;
    const startCam=async()=>{
      try{
        stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:"environment",width:{ideal:1280},height:{ideal:720}}});
        if(!videoRef.current||!activo)return;
        videoRef.current.srcObject=stream;
        await videoRef.current.play();
        if(!("BarcodeDetector" in window)){
          setResultado({ok:false,msg:"Tu navegador no soporta escaneo. Usá el campo de texto."});
          setCamara(false);return;
        }
        const detector=new window.BarcodeDetector({formats:["qr_code","code_128","code_39","ean_13"]});
        const scan=async()=>{
          if(!activo||!videoRef.current||videoRef.current.readyState<2){rafId=requestAnimationFrame(scan);return;}
          try{
            const barcodes=await detector.detect(videoRef.current);
            if(barcodes.length>0){
              const val=barcodes[0].rawValue;
              setResultado({ok:"scanning",msg:"Escaneando..."});
              await new Promise(r=>setTimeout(r,800));
              if(!activo)return;
              procesarScan(val);
              setCamara(false);return;
            }
          }catch(e){}
          if(activo)rafId=requestAnimationFrame(scan);
        };
        rafId=requestAnimationFrame(scan);
      }catch(err){
        setResultado({ok:false,msg:"No se pudo acceder a la cámara. Verificá los permisos."});
        setCamara(false);
      }
    };
    startCam();
    return()=>{
      activo=false;
      if(rafId)cancelAnimationFrame(rafId);
      if(stream)stream.getTracks().forEach(t=>t.stop());
    };
  },[camara,procesarScan]);

  // Teclado numérico — funciona en modo disambiguation y modo armador
  useEffect(()=>{
    const panelAbierto=matchesPendientes.length>0||scanPendiente;
    if(!panelAbierto)return;
    const h=ev=>{
      if(ev.key==="Escape"){cancelarPanel();return;}
      const n=parseInt(ev.key);
      if(isNaN(n)||n<1)return;
      if(matchesPendientes.length>0&&!scanPendiente){
        // Modo disambiguation: seleccionar candidato
        const cand=matchesPendientes[n-1];
        if(cand)abrirPanelArmador(cand,!!cand.preparado);
      }else if(scanPendiente&&n<=armadoresActivos.length){
        // Modo armador: seleccionar armador
        confirmarArmado(armadoresActivos[n-1]);
      }
    };
    window.addEventListener("keydown",h);
    return()=>window.removeEventListener("keydown",h);
  },[matchesPendientes,scanPendiente,armadores,confirmarArmado,abrirPanelArmador,cancelarPanel]);

  // Grupos para el listado
  const grupos={};
  filtrados.forEach(e=>{const k=e.trans||"Sin asignar";if(!grupos[k])grupos[k]=[];grupos[k].push(e);});
  // Avance por logística: se calcula sobre el total (armados + pendientes), aunque esté activo "Solo pendientes"
  const avancePorLog={};
  todosLista.forEach(e=>{
    if(filLog!=="TODOS"&&e.trans!==filLog)return;
    if(filTipo==="FLEX"&&e.origen!=="ML")return;
    if(filTipo==="NOFLEX"&&e.origen==="ML")return;
    if(filTurno!=="TODOS"){if(filTurno==="SIN_TURNO"){if(e.turno)return;}else if(e.turno!==filTurno)return;}
    if(busqueda){const q=norm(busqueda.replace(/^#/,""));if(!(norm(e.direccion).includes(q)||String(e.nroOrdenTN||"").includes(q)||String(e.nroSeguimiento||"").includes(q)||norm(String(e.id||"")).includes(q)||norm(e.clienteNombre||"").includes(q)||norm(e.partido).includes(q)))return;}
    const k=e.trans||"Sin asignar";
    if(!avancePorLog[k])avancePorLog[k]={arm:0,tot:0};
    avancePorLog[k].tot++;if(e.preparado)avancePorLog[k].arm++;
  });

  return(
    <div style={{minHeight:"100vh",background:"#0a0e1a",color:"#fff",fontFamily:"sans-serif"}}>
      <style>{`*{box-sizing:border-box;}`}</style>

      {/* ── Overlay fullscreen resultado de escaneo ──────────────── */}
      {overlayRes&&(
        <div onClick={()=>setOverlayRes(null)} style={{position:"fixed",inset:0,zIndex:9999,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",
          background:overlayRes.ok===true?"rgba(4,31,20,0.96)":overlayRes.ok==="ya"?"rgba(10,14,26,0.96)":"rgba(28,4,4,0.96)",
          cursor:"pointer"}}>
          <div style={{fontSize:"5rem",lineHeight:1,marginBottom:"0.5rem",color:overlayRes.ok===true?"#34d399":overlayRes.ok==="ya"?"#9ca3af":"#f87171"}}>
            {overlayRes.ok===true?"✓":overlayRes.ok==="ya"?"⏸":"✗"}
          </div>
          <div style={{fontSize:"1.1rem",fontWeight:700,color:overlayRes.ok===true?"#34d399":overlayRes.ok==="ya"?"#9ca3af":"#f87171",textAlign:"center",padding:"0 2rem",maxWidth:"340px"}}>
            {overlayRes.msg}
          </div>
          <div style={{position:"absolute",bottom:"2rem",fontSize:"0.75rem",color:"#4b5563"}}>Tocá para cerrar</div>
        </div>
      )}

      {/* ── Panel flotante (disambiguation + armador) ──────────────── */}
      {(matchesPendientes.length>0||scanPendiente)&&(
        <div style={{position:"fixed",inset:0,zIndex:500,background:"rgba(0,0,0,0.82)",display:"flex",alignItems:"flex-end",justifyContent:"center"}} onClick={e=>{if(e.target===e.currentTarget)cancelarPanel();}}>
          <div style={{background:"#0f1420",border:"1px solid #252d40",borderRadius:"16px 16px 0 0",width:"100%",maxWidth:"560px",padding:"1.25rem 1.25rem 2.5rem",maxHeight:"90vh",overflowY:"auto"}}>

            {/* ─ MODO 1: Disambiguation ─ */}
            {matchesPendientes.length>0&&!scanPendiente&&(<>
              <div style={{marginBottom:"1rem"}}>
                <div style={{fontSize:"0.62rem",color:"#f59e0b",textTransform:"uppercase",fontWeight:700,marginBottom:"4px"}}>
                  {matchesPendientes.length} pedidos encontrados — elegí el correcto
                  <span style={{color:"#374151",fontWeight:400,textTransform:"none",marginLeft:"6px"}}>o presioná el número</span>
                </div>
              </div>
              <div style={{display:"grid",gap:"8px",marginBottom:"1rem"}}>
                {matchesPendientes.map((e,i)=>{
                  const scoreLabel=e._score===2?"≈ número similar":e._score===1?"≈ dirección":"";
                  return(
                    <button key={e.id} onClick={()=>abrirPanelArmador(e,!!e.preparado)}
                      style={{display:"flex",alignItems:"center",gap:"10px",padding:"12px 14px",borderRadius:"10px",
                        border:"2px solid "+(e.preparado?"#065f46":"#252d40"),
                        background:e.preparado?"#041f14":"#12172a",cursor:"pointer",textAlign:"left",width:"100%"}}>
                      <div style={{width:"28px",height:"28px",borderRadius:"8px",background:"#0f1420",border:"1px solid #374151",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0,fontSize:"0.95rem",fontWeight:900,color:"#6b7280"}}>{i+1}</div>
                      <div style={{flex:1,minWidth:0}}>
                        <div style={{display:"flex",gap:"6px",alignItems:"center",flexWrap:"wrap",marginBottom:"2px"}}>
                          {e._isColecta&&<span style={{background:"#1a0d2e",color:"#a78bfa",border:"1px solid #a78bfa",padding:"1px 6px",borderRadius:"4px",fontSize:"0.65rem",fontWeight:700}}>📋 Colecta</span>}
                          {e.nroOrdenTN&&<span style={{color:"#7dd3fc",fontWeight:700,fontSize:"0.82rem"}}>#{e.nroOrdenTN}</span>}
                          {e.nroSeguimiento&&!e.nroOrdenTN&&<span style={{color:"#7dd3fc",fontWeight:700,fontSize:"0.82rem"}}>{e.nroSeguimiento}</span>}
                          {e.trans&&<span style={{color:lc[e.trans]?.color||"#9ca3af",fontWeight:700,fontSize:"0.75rem"}}>{e.trans}</span>}
                          {e.preparado&&<span style={{background:"#041f14",color:"#10b981",border:"1px solid #065f46",padding:"1px 6px",borderRadius:"4px",fontSize:"0.65rem",fontWeight:700}}>✓ preparado{e.armadorNombre?" · "+e.armadorNombre:""}</span>}
                          {scoreLabel&&<span style={{color:"#4b5563",fontSize:"0.6rem"}}>{scoreLabel}</span>}
                        </div>
                        <div style={{color:"#e5e7eb",fontSize:"0.84rem",fontWeight:600,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{e.direccion}</div>
                        <div style={{color:"#6b7280",fontSize:"0.7rem"}}>{e.partido}{e.cobranza&&<span style={{color:"#fbbf24",fontWeight:700,marginLeft:"6px"}}>${Number(e.cobranza).toLocaleString("es-AR")}</span>}</div>
                      </div>
                      <div style={{color:"#374151",fontSize:"1rem",flexShrink:0}}>›</div>
                    </button>
                  );
                })}
              </div>
            </>)}

            {/* ─ MODO 2: Selección de armador ─ */}
            {scanPendiente&&(<>
              {/* Banner edición */}
              {modoEdicion&&(
                <div style={{marginBottom:"0.75rem",padding:"6px 12px",background:"#1c1500",border:"1px solid #92400e",borderRadius:"8px",color:"#f59e0b",fontSize:"0.73rem",fontWeight:700}}>
                  ✏️ Editando armado existente — el nuevo armador reemplazará al anterior
                </div>
              )}
              {/* Info del pedido */}
              <div style={{marginBottom:"1rem",padding:"0.75rem 1rem",background:"#12172a",borderRadius:"10px",border:"1px solid #1a1f2e"}}>
                <div style={{fontSize:"0.6rem",color:"#4b5563",textTransform:"uppercase",fontWeight:700,marginBottom:"3px"}}>
                  {modoEdicion?"Pedido a editar":"Pedido escaneado"}
                </div>
                <div style={{fontWeight:700,fontSize:"0.95rem",color:"#e5e7eb",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{scanPendiente.direccion}</div>
                <div style={{fontSize:"0.75rem",color:"#6b7280",marginTop:"3px",display:"flex",gap:"8px",flexWrap:"wrap"}}>
                  {scanPendiente._isColecta&&<span style={{background:"#1a0d2e",color:"#a78bfa",border:"1px solid #a78bfa",padding:"1px 6px",borderRadius:"4px",fontWeight:700}}>📋 Colecta</span>}
                  {scanPendiente._isOtro&&<span style={{background:"#0c1a10",color:"#1D9E75",border:"1px solid #1D9E75",padding:"1px 6px",borderRadius:"4px",fontWeight:700}}>🏪 Otro</span>}
                  {scanPendiente._isColecta&&scanPendiente.nroSeguimiento&&<span style={{color:"#7dd3fc",fontWeight:700}}>{scanPendiente.nroSeguimiento}</span>}
                  {scanPendiente.nroOrdenTN&&<span style={{color:"#7dd3fc",fontWeight:700}}>#{scanPendiente.nroOrdenTN}</span>}
                  {scanPendiente.trans&&<span style={{color:lc[scanPendiente.trans]?.color||"#9ca3af",fontWeight:700}}>{scanPendiente.trans}</span>}
                  {scanPendiente.partido&&<span>{scanPendiente.partido}</span>}
                  {scanPendiente.cobranza&&<span style={{color:"#fbbf24",fontWeight:700}}>${Number(scanPendiente.cobranza).toLocaleString("es-AR")}</span>}
                </div>
              </div>
              {/* Selector de bultos — no aplica a colectas */}
              {!scanPendiente._isColecta&&<div style={{display:"flex",alignItems:"center",gap:"12px",marginBottom:"1.1rem"}}>
                <span style={{fontSize:"0.7rem",color:"#6b7280",fontWeight:700,textTransform:"uppercase",minWidth:"50px"}}>Bultos</span>
                <button onClick={()=>setBultosSel(b=>Math.max(1,b-1))} style={{width:"38px",height:"38px",borderRadius:"8px",background:"#1a1f2e",border:"1px solid #374151",color:"#e5e7eb",fontSize:"1.3rem",cursor:"pointer"}}>−</button>
                <span style={{fontSize:"1.8rem",fontWeight:900,color:"#e5e7eb",minWidth:"32px",textAlign:"center"}}>{bultosSel}</span>
                <button onClick={()=>setBultosSel(b=>b+1)} style={{width:"38px",height:"38px",borderRadius:"8px",background:"#1a1f2e",border:"1px solid #374151",color:"#e5e7eb",fontSize:"1.3rem",cursor:"pointer"}}>+</button>
                {(()=>{const fx=scanPendiente.origen==="ML";const n=(fx&&bultosSel<=1)?0:bultosSel;return !scanPendiente._isColecta&&<span style={{fontSize:"0.68rem",color:impresionHabilitada&&n>0?"#f59e0b":"#374151",marginLeft:"4px"}}>{impresionHabilitada?(n>0?"🖨 "+n+" etiqueta"+(n>1?"s":"")+" a imprimir":"sin etiqueta (Flex de 1 bulto)"):"impresión deshabilitada"}</span>;})()}
              </div>}
              {/* Selector de controlador — permite cambiar el ya seleccionado en fila 1 */}
              {listaControladores.length>0&&(
                <div style={{marginBottom:"0.9rem"}}>
                  <div style={{fontSize:"0.6rem",color:"#6b7280",textTransform:"uppercase",fontWeight:700,marginBottom:"6px"}}>
                    🔍 Controlador <span style={{color:"#374151",fontWeight:400,textTransform:"none"}}>— queda fijo hasta que lo cambiés</span>
                    {controladorSel&&<button onClick={()=>setControladorSel(null)} style={{marginLeft:"8px",background:"none",border:"none",color:"#6366f1",cursor:"pointer",fontSize:"0.68rem",fontWeight:700}}>✕ quitar</button>}
                  </div>
                  <div style={{display:"flex",gap:"6px",flexWrap:"wrap"}}>
                    {listaControladores.map(ctrl=>(
                      <button key={ctrl.id} onClick={()=>setControladorSel(c=>c?.id===ctrl.id?null:ctrl)}
                        style={{padding:"5px 10px",borderRadius:"7px",fontWeight:700,fontSize:"0.75rem",cursor:"pointer",
                          background:controladorSel?.id===ctrl.id?"#064e3b":"#12172a",
                          border:"1px solid "+(controladorSel?.id===ctrl.id?"#10b981":"#252d40"),
                          color:controladorSel?.id===ctrl.id?(ctrl.color||"#34d399"):"#6b7280"}}>
                        {ctrl.nombre}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {/* Botonera armadores */}
              <div style={{marginBottom:"0.85rem"}}>
                <div style={{fontSize:"0.62rem",color:"#6b7280",textTransform:"uppercase",fontWeight:700,marginBottom:"8px"}}>¿Quién armó este pedido? <span style={{color:"#374151",fontWeight:400,textTransform:"none"}}>— o presioná el número</span></div>
                {armadoresActivos.length===0
                  ?<div style={{padding:"1rem",background:"#12172a",borderRadius:"8px",color:"#4b5563",fontSize:"0.8rem",textAlign:"center"}}>Sin armadores configurados. Configurá en Usuarios (admin).</div>
                  :<div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(120px,1fr))",gap:"8px"}}>
                    {armadoresActivos.map((arm,i)=>{
                      const esUlt=ultimoArmador?.id===arm.id;
                      const esActual=modoEdicion&&scanPendiente.armadorId===arm.id;
                      return(
                        <button key={arm.id} onClick={()=>confirmarArmado(arm)}
                          style={{padding:"12px 8px",borderRadius:"10px",border:"2px solid "+(esActual?"#f59e0b":esUlt?"#6366f1":"#252d40"),background:esActual?"#1c1500":esUlt?"#13102a":"#12172a",cursor:"pointer",textAlign:"left",position:"relative"}}>
                          <div style={{fontSize:"1rem",fontWeight:900,color:"#374151",lineHeight:1,marginBottom:"4px"}}>{i+1}</div>
                          <div style={{fontSize:"0.92rem",fontWeight:700,color:arm.color||"#e5e7eb"}}>{arm.nombre}</div>
                          {esActual&&<div style={{position:"absolute",top:"5px",right:"7px",fontSize:"0.55rem",color:"#f59e0b",fontWeight:700}}>actual</div>}
                          {!esActual&&esUlt&&<div style={{position:"absolute",top:"5px",right:"7px",fontSize:"0.55rem",color:"#6366f1",fontWeight:700}}>último</div>}
                        </button>
                      );
                    })}
                  </div>
                }
              </div>
            </>)}

            <button onClick={cancelarPanel}
              style={{width:"100%",padding:"10px",background:"transparent",border:"1px solid #252d40",borderRadius:"8px",color:"#4b5563",cursor:"pointer",fontSize:"0.8rem"}}>
              Cancelar (Esc)
            </button>
          </div>
        </div>
      )}

      {/* Header */}
      <div style={{position:"sticky",top:0,zIndex:100,background:"#0f1420",borderBottom:"1px solid #1a1f2e",padding:"0.7rem 1rem",display:"flex",alignItems:"center",gap:"0.75rem",flexWrap:"wrap"}}>
        <div style={{width:"26px",height:"26px",background:"linear-gradient(135deg,#6366f1,#8b5cf6)",borderRadius:"7px",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>🛵</div>
        <div>
          <div style={{fontWeight:800,fontSize:"0.92rem"}}>EnviosHub<VersionChip/></div>
          <BuildTime/>
          <div style={{color:"#f59e0b",fontSize:"0.65rem",fontWeight:700}}>Expedición</div>
        </div>
        <div style={{display:"flex",gap:"4px",marginLeft:"0.75rem"}}>
          <button onClick={()=>setSubTab("escaneo")} style={{...S.btnSm(subTab==="escaneo"),padding:"4px 12px",fontSize:"0.73rem"}}>📦 Escaneo</button>
        </div>
        <div style={{marginLeft:"auto",display:"flex",alignItems:"center",gap:"0.5rem"}}>
          <span style={{color:"#4b5563",fontSize:"0.72rem"}}>{sesion.usuario}</span>
          <button onClick={()=>{clearSession();window.location.reload();}} style={{...S.btnSm(false),color:"#f87171"}}>Salir</button>
        </div>
      </div>

      <div style={{padding:"0.85rem 1rem"}}>

        {/* ═══════════════ SUB-TAB ESCANEO ═══════════════ */}
        {subTab==="escaneo"&&(<>
          {/* Selector de fecha */}
          <div style={{...S.card,padding:"0.6rem 1rem",marginBottom:"0.75rem",display:"flex",gap:"6px",alignItems:"center",flexWrap:"wrap"}}>
            <span style={{color:"#4b5563",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase"}}>Fecha</span>
            {[{l:"Ayer",v:ayer()},{l:"Hoy",v:hoy},{l:"Mañana",v:manana()}].map(x=>(
              <button key={x.v} onClick={()=>setFecha(x.v)} style={S.btnSm(fecha===x.v)}>{x.l}</button>
            ))}
            <input type="date" value={fecha} onChange={e=>setFecha(e.target.value)} style={{...S.input,padding:"3px 8px",width:"138px",fontSize:"0.78rem"}}/>
            <span style={{color:"#4b5563",fontSize:"0.72rem",marginLeft:"4px"}}>{total} · {preparados} prep.</span>
          </div>

          {/* ── Barra de resumen (Opción B) ─────────────────────────────── */}
          {(()=>{
            // Colectas por fecha de despacho: las del día seleccionado y las de días posteriores
            const colDiaPend=colectasVig.filter(c=>cfDesp(c)===fecha).length;
            const colDiaArm=colectasArmadasAll.filter(c=>cfDesp(c)===fecha).length;
            const colDiaTot=colDiaPend+colDiaArm;
            const colProxPend=colectasVig.filter(c=>cfDesp(c)>fecha).length;
            const colProxArm=colectasArmadasAll.filter(c=>cfDesp(c)>fecha).length;
            const colProxTot=colProxPend+colProxArm;
            const flexPend=flexFecha.filter(e=>!e.preparado).length;
            const noflexPend=deFecha.filter(e=>!e.preparado).length;
            const pctFlex=flexFecha.length>0?Math.round(prepFlex/flexFecha.length*100):0;
            const pctNoFlex=deFecha.length>0?Math.round(prepNoflex/deFecha.length*100):0;
            const pctCol=colDiaTot>0?Math.round(colDiaArm/colDiaTot*100):0;
            const pctColProx=colProxTot>0?Math.round(colProxArm/colProxTot*100):0;
            const hoyStr=new Date().toISOString().split("T")[0];
            const otrPendStat=otrosPedidos.filter(p=>["en_expedicion","por_preparar"].includes(p.estado));
            const otrPrepStat=otrosPedidos.filter(p=>p.estado==="preparado"&&p.armadoTs&&p.armadoTs.startsWith(hoyStr));
            const otrTotal=otrPendStat.length+otrPrepStat.length;
            const pctOtr=otrTotal>0?Math.round(otrPrepStat.length/otrTotal*100):0;
            const cols=[
              {label:"Total general",big:true,pend:total-preparados+colDiaPend+otrPendStat.length,arm:preparados+colDiaArm+otrPrepStat.length,tot:total+colDiaTot+otrTotal,pct:(total+colDiaTot+otrTotal)>0?Math.round((preparados+colDiaArm+otrPrepStat.length)/(total+colDiaTot+otrTotal)*100):0,color:"#6366f1",bar:"#6366f1",onClick:()=>{setFilLog("TODOS");setFilTipo("TODOS");}},
              {label:"FLEX",pend:flexPend,arm:prepFlex,tot:flexFecha.length,pct:pctFlex,color:"#84cc16",bar:"#84cc16",onClick:()=>{setFilLog("TODOS");setFilTipo("FLEX");}},
              {label:"NO FLEX",pend:noflexPend,arm:prepNoflex,tot:deFecha.length,pct:pctNoFlex,color:"#38bdf8",bar:"#38bdf8",onClick:()=>{setFilLog("TODOS");setFilTipo("NOFLEX");}},
              {label:"📋 Colectas del día",pend:colDiaPend,arm:colDiaArm,tot:colDiaTot,pct:pctCol,color:"#a78bfa",bar:"#a78bfa",onClick:()=>{setFilLog("__COLECTAS__");setFilTipo("TODOS");}},
              {label:"📋 Colectas próx. días",pend:colProxPend,arm:colProxArm,tot:colProxTot,pct:pctColProx,color:"#c4b5fd",bar:"#c4b5fd",onClick:()=>{setFilLog("__COLECTAS__");setFilTipo("TODOS");}},
              {label:"🏪 Otros",pend:otrPendStat.length,arm:otrPrepStat.length,tot:otrTotal,pct:pctOtr,color:"#1D9E75",bar:"#1D9E75",onClick:()=>{setFilLog("__OTROS__");setFilTipo("TODOS");}},
            ];
            const activeBar=(filLog==="__OTROS__")?5:(filLog==="__COLECTAS__")?3:(filTipo==="FLEX")?1:(filTipo==="NOFLEX")?2:-1;
            const tile=(c,i)=>(
                    <div key={c.label} onClick={c.onClick} style={{padding:c.big?"0.8rem 0.9rem":"0.5rem 0.65rem",border:"1px solid "+(activeBar===i?c.color:"#252d40"),borderRadius:"10px",position:"relative",cursor:"pointer",background:progBg(c.pct,c.bar,activeBar===i?"#161c36":"#0f1420"),transition:"background .15s",display:"flex",flexDirection:"column",justifyContent:c.big?"center":"flex-start",minWidth:0}}>
                      <div style={{fontSize:c.big?"0.8rem":"0.58rem",color:"#e5e7eb",textTransform:"uppercase",fontWeight:800,letterSpacing:".05em",marginBottom:"2px",textShadow:"0 1px 2px rgba(0,0,0,.7)"}}>{c.label}{activeBar===i&&" ▾"}</div>
                      <div style={{display:"flex",alignItems:"baseline",gap:"4px"}}>
                        <span style={{fontSize:c.big?"3.4rem":"1.25rem",fontWeight:800,color:c.color,lineHeight:1,textShadow:"0 1px 3px rgba(0,0,0,.85)"}}>{c.pend}</span>
                        <span style={{fontSize:c.big?"0.8rem":"0.62rem",color:"#cbd5e1",textShadow:"0 1px 2px rgba(0,0,0,.7)"}}>{c.porArmadas?"armadas":"pend"}</span>
                      </div>
                      <div style={{fontSize:c.big?"1rem":"0.68rem",color:"#f3f4f6",fontWeight:600,marginTop:"1px",textShadow:"0 1px 2px rgba(0,0,0,.7)"}}>{c.arm}/{c.tot} arm.</div>
                    </div>
            );
            return(
              <div style={{marginBottom:"0.75rem",display:"grid",gridTemplateColumns:"minmax(200px,22%) minmax(0,1fr)",gap:"8px",alignItems:"stretch"}}>
                {/* Izquierda: total general, ocupa el alto de las dos filas */}
                {tile(cols[0],0)}
                {/* Derecha: fila 1 = tipos de pedido · fila 2 = logísticas */}
                <div style={{display:"grid",gap:"8px",alignContent:"start"}}>
                  <div style={{display:"grid",gridTemplateColumns:"repeat(5,minmax(0,1fr))",gap:"8px"}}>
                    {cols.slice(1).map((c,i)=>tile(c,i+1))}
                  </div>
          {Object.keys(statsPorLog).length>0&&(
                    <div style={{display:"grid",gridTemplateColumns:"repeat(5,minmax(0,1fr))",gap:"8px"}}>
                      {Object.entries(statsPorLog).sort(([a],[b])=>a.localeCompare(b)).map(([log,st])=>{
                        const lcD=lc[log]||{color:"#6b7280",bg:"#1a1f2e"};
                        const flexPendL=st.flex.total-st.flex.arm;
                        const noflexPendL=st.noflex.total-st.noflex.arm;
                        const totPendL=flexPendL+noflexPendL;
                        const esFiltroActivo=filLog===log;
                        const totL=st.flex.total+st.noflex.total;
                        const pctL=totL>0?Math.round((st.flex.arm+st.noflex.arm)/totL*100):0;
                        return(
                          <div key={log} onClick={()=>setFilLog(esFiltroActivo?"TODOS":log)}
                            style={{...S.card,padding:"0",overflow:"hidden",borderLeft:"3px solid "+(lcD.color||"#6b7280"),cursor:"pointer",background:progBg(pctL,lcD.color,esFiltroActivo?(lcD.bg||"#12172a"):"#0f1420"),transition:"background .15s"}}>
                            <div style={{padding:"0.5rem 0.7rem",display:"flex",justifyContent:"space-between",alignItems:"center",borderBottom:"1px solid #1a1f2e"}}>
                              <span style={{fontWeight:700,fontSize:"0.75rem",color:lcD.color||"#e5e7eb"}}>{log}{esFiltroActivo&&" ▾"}</span>
                              <span style={{fontSize:"0.68rem",color:"#f59e0b",fontWeight:700}}>{totPendL} pend</span>
                            </div>
                            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",borderTop:"none"}}>
                              {st.flex.total>0&&(
                                <div style={{padding:"0.4rem 0.6rem",borderRight:"1px solid #1a1f2e"}}>
                                  <div style={{fontSize:"0.52rem",color:"#84cc16",fontWeight:700,textTransform:"uppercase",marginBottom:"1px"}}>FLEX</div>
                                  <div style={{fontSize:"0.88rem",fontWeight:800,color:"#84cc16"}}>{flexPendL}</div>
                                  <div style={{fontSize:"0.64rem",color:"#e5e7eb",fontWeight:600}}>{st.flex.arm}/{st.flex.total} arm</div>
                                </div>
                              )}
                              {st.noflex.total>0&&(
                                <div style={{padding:"0.4rem 0.6rem",gridColumn:st.flex.total===0?"1/3":"auto"}}>
                                  <div style={{fontSize:"0.52rem",color:"#38bdf8",fontWeight:700,textTransform:"uppercase",marginBottom:"1px"}}>NO FX</div>
                                  <div style={{fontSize:"0.88rem",fontWeight:800,color:"#38bdf8"}}>{noflexPendL}</div>
                                  <div style={{fontSize:"0.64rem",color:"#e5e7eb",fontWeight:600}}>{st.noflex.arm}/{st.noflex.total} arm</div>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* ── BOX UNIFICADO: Registrar Armado ── */}
          <div style={{...S.card,padding:"0",marginBottom:"0.75rem",border:"2px solid #6366f133",overflow:"hidden"}}>

            {/* Header */}
            <div style={{padding:"0.55rem 1rem",background:"#12172a",borderBottom:"1px solid #1a1f2e",display:"flex",alignItems:"center",gap:"10px",flexWrap:"wrap"}}>
              <span style={{fontWeight:800,fontSize:"0.72rem",color:"#a78bfa",textTransform:"uppercase",letterSpacing:".08em"}}>📦 Registrar Armado</span>
              {armadorActivo&&(<>
                <span style={{color:"#4b5563",fontSize:"0.65rem"}}>·</span>
                <span style={{fontWeight:800,fontSize:"0.9rem",color:armadorActivo.color||"#10b981"}}>{armadorActivo.nombre}</span>
                {sesionContador>0&&<span style={{background:"#041f14",color:"#10b981",border:"1px solid #065f46",padding:"1px 8px",borderRadius:"20px",fontSize:"0.7rem",fontWeight:700}}>{sesionContador} arm.</span>}
                <button onClick={()=>{if(armadorTimerRef.current)clearTimeout(armadorTimerRef.current);setArmadorActivo(null);setSesionContador(0);if(inputRef.current)inputRef.current.focus();}}
                  style={{marginLeft:"auto",padding:"3px 10px",borderRadius:"6px",background:"#1c0404",border:"1px solid #7f1d1d",color:"#f87171",cursor:"pointer",fontWeight:700,fontSize:"0.7rem"}}>
                  Liberar
                </button>
              </>)}
            </div>

            {/* Sección armadores */}
            {armadoresActivos.length>0&&(
              <div style={{padding:"0.6rem 1rem",borderBottom:"1px solid #1a1f2e"}}>
                {armadorActivo?(
                  <div>
                    <div style={{fontSize:"0.58rem",color:"#4b5563",textTransform:"uppercase",fontWeight:700,marginBottom:"5px"}}>Cambiar armador:</div>
                    <div style={{display:"flex",gap:"6px",flexWrap:"wrap"}}>
                      {armadoresActivos.filter(a=>a.id!==armadorActivo.id).map(arm=>(
                        <button key={arm.id} onClick={()=>{setArmadorActivo(arm);setSesionContador(0);resetArmadorTimer();if(inputRef.current)inputRef.current.focus();}}
                          style={{padding:"5px 12px",borderRadius:"8px",background:"#12172a",border:"1px solid #252d40",color:arm.color||"#9ca3af",cursor:"pointer",fontSize:"0.78rem",fontWeight:600}}>
                          {arm.nombre}
                        </button>
                      ))}
                    </div>
                  </div>
                ):(
                  <div>
                    <div style={{fontSize:"0.58rem",color:"#6b7280",textTransform:"uppercase",fontWeight:700,marginBottom:"6px"}}>¿Quién va a escanear? — tocá tu nombre</div>
                    <div style={{display:"flex",gap:"6px",flexWrap:"wrap"}}>
                      {armadoresActivos.map((arm,i)=>(
                        <button key={arm.id}
                          onClick={()=>{setArmadorActivo(arm);setSesionContador(0);resetArmadorTimer();if(inputRef.current)inputRef.current.focus();}}
                          style={{padding:"8px 14px",borderRadius:"8px",background:"#12172a",border:"2px solid "+(ultimoArmador?.id===arm.id?"#6366f1":"#252d40"),
                            color:arm.color||"#e5e7eb",cursor:"pointer",fontWeight:700,fontSize:"0.85rem",position:"relative"}}>
                          <span style={{fontSize:"0.6rem",color:"#374151",marginRight:"5px"}}>{i+1}</span>
                          {arm.nombre}
                          {ultimoArmador?.id===arm.id&&<span style={{position:"absolute",top:"-6px",right:"6px",fontSize:"0.5rem",color:"#6366f1",fontWeight:700,background:"#0f1420",padding:"0 3px"}}>último</span>}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Sección controlador */}
            {listaControladores.length>0&&(
              <div style={{padding:"0.5rem 1rem",borderBottom:"1px solid #1a1f2e",display:"flex",alignItems:"center",gap:"6px",flexWrap:"wrap"}}>
                <span style={{fontSize:"0.6rem",fontWeight:700,textTransform:"uppercase",letterSpacing:".04em",color:controladorSel?"#10b981":"#f59e0b",whiteSpace:"nowrap"}}>
                  🔍 Ctrl:
                </span>
                {!controladorSel&&<span style={{background:"#7c2d12",color:"#fed7aa",fontSize:"0.55rem",fontWeight:700,padding:"1px 5px",borderRadius:"3px"}}>requerido</span>}
                {listaControladores.map(ctrl=>(
                  <button key={ctrl.id} onClick={()=>setControladorSel(c=>c?.id===ctrl.id?null:ctrl)}
                    style={{padding:"4px 10px",borderRadius:"6px",fontWeight:700,fontSize:"0.75rem",cursor:"pointer",
                      background:controladorSel?.id===ctrl.id?"#064e3b":"#12172a",
                      border:"1px solid "+(controladorSel?.id===ctrl.id?"#10b981":"#252d40"),
                      color:controladorSel?.id===ctrl.id?(ctrl.color||"#34d399"):"#9ca3af"}}>
                    {ctrl.nombre}
                  </button>
                ))}
                {controladorSel&&<>
                  <span style={{color:"#10b981",fontSize:"0.65rem",fontWeight:700}}>✓ {controladorSel.nombre}</span>
                  <button onClick={()=>setControladorSel(null)} style={{background:"none",border:"none",color:"#6b7280",cursor:"pointer",fontSize:"0.68rem",fontWeight:700,padding:"0 2px",lineHeight:1}}>✕</button>
                </>}
              </div>
            )}

            {/* Scan input */}
            <div style={{padding:"0.75rem 1rem"}}>
              <div style={{display:"flex",gap:"8px",marginBottom:(camara||resultado||!controladorSel)?"8px":"0"}}>
                <input ref={inputRef} value={qrInput} onChange={e=>setQrInput(e.target.value)}
                  onKeyDown={e=>{if(e.key==="Enter"&&controladorSel){procesarScan(qrInput);setQrInput("");}}}
                  placeholder={armadorActivo?"Escaneá el código de barras...":"Escaneá el código de barras o ingresá el nro..."}
                  style={{...S.input,flex:1,fontSize:"0.88rem",padding:"10px 12px"}} autoComplete="off"/>
                <button onClick={()=>{if(controladorSel){procesarScan(qrInput);setQrInput("");}}}
                  disabled={!controladorSel}
                  style={{...S.btn(true),background:controladorSel?"#12172a":"#0a0e1a",border:"1px solid "+(controladorSel?"#6366f1":"#252d40"),color:controladorSel?"#a78bfa":"#374151",padding:"8px 14px",fontWeight:700,fontSize:"0.8rem",cursor:controladorSel?"pointer":"not-allowed"}}>OK</button>
                {soportaCamera&&(
                  <button onClick={()=>controladorSel&&setCamara(p=>!p)}
                    title="Escanear con cámara"
                    style={{...S.btn(camara),background:camara?"#0d1c04":"#0f1420",border:"1px solid "+(camara?"#84cc16":"#252d40"),color:camara?"#84cc16":(controladorSel?"#6b7280":"#374151"),padding:"8px 12px",fontSize:"1.1rem",cursor:controladorSel?"pointer":"not-allowed"}}>📷</button>
                )}
              </div>
              {!controladorSel&&(
                <div style={{fontSize:"0.72rem",color:"#f97316",marginBottom:"4px",display:"flex",alignItems:"center",gap:"4px"}}>
                  ⚠ Seleccioná un controlador para habilitar el escaneo
                </div>
              )}
              {camara&&(
                <div style={{marginBottom:"8px",borderRadius:"10px",overflow:"hidden",background:"#000",position:"relative"}}>
                  <video ref={videoRef} style={{width:"100%",maxHeight:"220px",objectFit:"cover",display:"block"}} playsInline muted/>
                  <div style={{position:"absolute",inset:0,border:"2px solid #84cc16",borderRadius:"10px",pointerEvents:"none"}}/>
                  <div style={{position:"absolute",top:"50%",left:"50%",transform:"translate(-50%,-50%)",width:"150px",height:"150px",border:"2px solid #84cc16",borderRadius:"8px",boxShadow:"0 0 0 9999px rgba(0,0,0,0.45)"}}/>
                  <button onClick={()=>setCamara(false)} style={{position:"absolute",top:"8px",right:"8px",background:"rgba(0,0,0,0.75)",border:"1px solid #84cc16",color:"#84cc16",borderRadius:"6px",padding:"4px 10px",fontSize:"0.75rem",cursor:"pointer"}}>Cerrar</button>
                </div>
              )}
              {resultado&&(
                <div onClick={()=>resultado.ok!==true&&setResultado(null)} style={{padding:"8px 12px",borderRadius:"8px",cursor:resultado.ok===true?"default":"pointer",
                  background:resultado.ok===true?"#041f14":resultado.ok==="ya"?"#12172a":"#1c0404",
                  border:"1px solid "+(resultado.ok===true?"#065f46":resultado.ok==="ya"?"#252d40":"#7f1d1d"),
                  color:resultado.ok===true?"#34d399":resultado.ok==="ya"?"#6b7280":"#f87171",
                  fontSize:"0.82rem",fontWeight:700,display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:"8px"}}>
                  <div>{resultado.msg}{resultado.envio&&<div style={{fontWeight:400,color:"#9ca3af",marginTop:"2px",fontSize:"0.75rem"}}>{resultado.envio.direccion}{resultado.envio.trans&&<span style={{color:lc[resultado.envio.trans]?.color||"#6b7280",fontWeight:700}}> · {resultado.envio.trans}</span>}{resultado.bultos>1&&<span style={{color:"#f59e0b",fontWeight:700}}> · {resultado.bultos} bultos</span>}</div>}</div>
                  {resultado.ok!==true&&<span style={{opacity:0.5,fontSize:"0.75rem",flexShrink:0}}>✕</span>}
                </div>
              )}
            </div>
          </div>

          {/* Filtros */}
          <div style={{display:"flex",gap:"6px",flexWrap:"wrap",marginBottom:"0.5rem",alignItems:"center"}}>
            <button onClick={()=>{setFilLog("TODOS");setFilTipo("TODOS");}} style={S.btnSm(filLog==="TODOS"&&filTipo==="TODOS")}>Todos</button>
            {logActivas.map(l=><button key={l} onClick={()=>{setFilLog(filLog===l?"TODOS":l);}} style={S.btnSm(filLog===l,lc[l]?.color)}>{l}</button>)}
            <button onClick={()=>{setFilLog("__COLECTAS__");setFilTipo("TODOS");}} style={{...S.btnSm(filLog==="__COLECTAS__","#a78bfa")}}>📋 Colectas</button>
            <button onClick={()=>{setFilLog("__OTROS__");setFilTipo("TODOS");}} style={{...S.btnSm(filLog==="__OTROS__","#1D9E75")}}>🏪 Otros</button>
            <button onClick={()=>setSoloPendientes(!soloPendientes)} style={{...S.btnSm(soloPendientes,"#f59e0b"),marginLeft:"auto"}}>Solo pendientes</button>
          </div>
          <div style={{display:"flex",gap:"6px",marginBottom:"0.6rem",alignItems:"center"}}>
            <button onClick={()=>setFilTipo("TODOS")} style={S.btnSm(filTipo==="TODOS")} disabled={filLog==="__COLECTAS__"}>Todos</button>
            <button onClick={()=>{setFilTipo("FLEX");if(filLog==="__COLECTAS__")setFilLog("TODOS");}} style={{...S.btnSm(filTipo==="FLEX"),background:filTipo==="FLEX"?"#0d1c04":"#0f1420",color:filTipo==="FLEX"?"#84cc16":"#4b7a10",border:"1px solid "+(filTipo==="FLEX"?"#84cc16":"#1a3008")}}>FLEX</button>
            <button onClick={()=>{setFilTipo("NOFLEX");if(filLog==="__COLECTAS__")setFilLog("TODOS");}} style={S.btnSm(filTipo==="NOFLEX","#6366f1")}>NO FLEX</button>
            <span style={{color:"#4b5563",fontSize:"0.68rem",marginLeft:"4px"}}>
              {filLog==="__COLECTAS__"
                ?(colectasVig.length+colectasArmadasHoy.length)+" colectas"
                :filLog==="__OTROS__"
                  ?otrosPedidos.length+" otros"
                  :filtrados.length+" pedidos"}
            </span>
          </div>
          <div style={{display:"flex",gap:"6px",marginBottom:"0.6rem",alignItems:"center",flexWrap:"wrap"}}>
            <span style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase"}}>Turno:</span>
            <button onClick={()=>setFilTurno("TODOS")} style={S.btnSm(filTurno==="TODOS")}>Todos</button>
            {TURNOS.map(t=><button key={t} onClick={()=>setFilTurno(t)} style={S.btnSm(filTurno===t,TURNO_C[t]?.c||"#8b5cf6")}>{t}</button>)}
            <button onClick={()=>setFilTurno("SIN_TURNO")} style={{...S.btnSm(filTurno==="SIN_TURNO"),color:filTurno==="SIN_TURNO"?"#f59e0b":"#6b7280"}}>Sin turno</button>
            <input value={busqueda} onChange={e=>setBusqueda(e.target.value)} placeholder="🔍 Buscar..." style={{...S.input,marginLeft:"auto",width:"160px",fontSize:"0.78rem",padding:"4px 10px"}}/>
          </div>

          {/* Lista */}
          {filtrados.length===0&&filLog!=="__OTROS__"&&<div style={{textAlign:"center",padding:"3rem",color:"#4b5563"}}><div style={{fontSize:"2rem"}}>📦</div><p style={{marginTop:"8px"}}>Sin pedidos para esta fecha</p></div>}
          {Object.entries(grupos).map(([log,items])=>{
            const lcD=lc[log]||{color:"#6b7280",bg:"#1a1f2e"};
            const avG=avancePorLog[log]||{arm:items.filter(e=>e.preparado).length,tot:items.length};
            const prepG=avG.arm;
            const pctG=avG.tot>0?Math.round(avG.arm/avG.tot*100):0;
            return(
              <div key={log} style={{marginBottom:"16px"}}>
                <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:"8px",marginBottom:"6px",padding:"8px 14px",borderRadius:"10px",border:"1px solid "+(lcD.color||"#374151"),background:progBg(pctG,lcD.color,lcD.bg||"#12172a")}}>
                  <span style={{color:lcD.color,fontWeight:800,fontSize:"0.9rem",textTransform:"uppercase"}}>{log}</span>
                  <span style={{color:"#fff",fontWeight:800,fontSize:"0.85rem"}}>{prepG}/{avG.tot} armados</span>
                </div>
                <div style={{display:"grid",gap:"6px"}}>
                  {items.map(e=>{
                    const esTN=e.origen==="Tienda Nube";
                    const esFlex=e.origen==="ML";
                    const esManual=!esTN&&!esFlex;
                    return(
                      <div key={e.id} style={{...S.card,overflow:"hidden",opacity:e.preparado?0.6:1,borderColor:e.preparado?"#065f46":"#252d40"}}>
                        <div style={{padding:"10px 14px",display:"flex",alignItems:"flex-start",gap:"10px"}}>
                          <div style={{width:"26px",height:"26px",borderRadius:"7px",background:e.preparado?"#041f14":"#0f1420",border:"2px solid "+(e.preparado?"#10b981":"#374151"),display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0,marginTop:"2px"}}>
                            {e.preparado&&<span style={{color:"#10b981",fontSize:"15px",lineHeight:1}}>✓</span>}
                          </div>
                          <div style={{flex:1,minWidth:0}}>
                            <div style={{display:"flex",gap:"4px",flexWrap:"wrap",marginBottom:"3px",alignItems:"center"}}>
                              {/* Badge de tipo + referencia completa */}
                              {esFlex&&<>
                                <span style={{background:"#0d1c04",color:"#84cc16",border:"1px solid #2d5a0e",padding:"1px 5px",borderRadius:"4px",fontSize:"0.6rem",fontWeight:700,flexShrink:0}}>FLEX</span>
                                {/* PackID del PDF de colecta si existe, sino el id de venta (# de venta ML) si difiere del seguimiento */}
                                {(e.nroPackId||e.nroVenta)
                                  ?<span style={{color:"#84cc16",fontFamily:"monospace",fontSize:"0.7rem",fontWeight:600}}>{e.nroPackId||e.nroVenta}</span>
                                  :(e.id&&e.id!==e.nroSeguimiento)&&<span style={{color:"#84cc16",fontFamily:"monospace",fontSize:"0.7rem",fontWeight:600}}>{e.id}</span>
                                }
                                {(e.nroPackId||e.nroVenta||(e.id&&e.id!==e.nroSeguimiento))&&e.nroSeguimiento&&<span style={{color:"#374151",fontSize:"0.65rem"}}>·</span>}
                                {e.nroSeguimiento&&<span style={{color:"#84cc16",fontFamily:"monospace",fontSize:"0.7rem"}}>{e.nroSeguimiento}</span>}
                              </>}
                              {esTN&&<>
                                <span style={{background:"#0d1c2e",color:"#38bdf8",border:"1px solid #1e4060",padding:"1px 5px",borderRadius:"4px",fontSize:"0.6rem",fontWeight:700,flexShrink:0}}>TN</span>
                                {e.nroOrdenTN&&<span style={{color:"#7dd3fc",fontWeight:700,fontSize:"0.8rem"}}>#{e.nroOrdenTN}</span>}
                                {e.clienteNombre&&<span style={{color:"#9ca3af",fontSize:"0.72rem",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",maxWidth:"110px"}}>{e.clienteNombre}</span>}
                              </>}
                              {esManual&&<>
                                <span style={{background:"#1a0e2e",color:"#a78bfa",border:"1px solid #4b1d8e",padding:"1px 5px",borderRadius:"4px",fontSize:"0.6rem",fontWeight:700,flexShrink:0}}>MANUAL</span>
                                <span style={{color:"#f59e0b",fontWeight:700,fontSize:"0.72rem"}}>{e.nroOrdenTN?`#${e.nroOrdenTN}`:e.id}</span>
                              </>}
                              {e.turno&&<Bdg label={e.turno} bg={TURNO_C[e.turno]?.bg||"#130d2a"} t={TURNO_C[e.turno]?.c||"#a78bfa"}/>}
                              {e.preparado&&<Bdg label={"✓ "+(e.bultos||1)+"b"+(e.armadorNombre?" · "+e.armadorNombre:"")} bg="#041f14" t="#10b981"/>}
                              {e.cobranza&&<Bdg label={"$"+Number(e.cobranza).toLocaleString("es-AR")} bg="#1c1500" t="#fbbf24"/>}
                              {e.reprogramado&&<Bdg label="⟳ Reprog." bg="#1c1500" t="#fbbf24" style={{border:"1px solid #78350f"}}/>}
                            </div>
                            <div style={{color:"#e5e7eb",fontSize:"0.85rem",fontWeight:600,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{e.direccion}</div>
                            <div style={{color:"#6b7280",fontSize:"0.72rem",marginTop:"1px"}}>{e.localidad?e.localidad+" · ":""}{e.partido}{e.cp?" · CP "+e.cp:""}</div>
                          </div>
                          {/* Botón asignar / editar */}
                          <button
                            onClick={()=>abrirPanelArmador(e,e.preparado)}
                            title={e.preparado?"Editar armado":"Asignar armador"}
                            style={{flexShrink:0,width:"34px",height:"34px",borderRadius:"8px",display:"flex",alignItems:"center",justifyContent:"center",cursor:"pointer",fontSize:"0.95rem",
                              background:e.preparado?"#1c1500":"#0f1420",
                              border:"1px solid "+(e.preparado?"#92400e":"#374151"),
                              color:e.preparado?"#f59e0b":"#6b7280",
                              transition:"all .15s"}}>
                            {e.preparado?"✏️":"📦"}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {/* ── Grupo Otros Pedidos en el listado ────────────────────────── */}
          {(()=>{
            if(filTipo==="FLEX")return null;
            if(filLog!=="TODOS"&&filLog!=="__OTROS__")return null;
            const hoyStr2=new Date().toISOString().split("T")[0];
            const bqL2=busqueda?norm(busqueda):"";
            const otrMatch=p=>!bqL2||(norm(p.clienteNombre||"").includes(bqL2)||norm(p.direccion||"").includes(bqL2)||(p.nroOrdenTN||"").includes(bqL2)||norm((p.carrier&&p.carrier!=="Otro")?p.carrier:(p.metodEnvio||"")).includes(bqL2));
            const otrPend=otrosPedidos.filter(p=>["en_expedicion","por_preparar"].includes(p.estado)&&otrMatch(p));
            const otrPrep=otrosPedidos.filter(p=>p.estado==="preparado"&&p.armadoTs&&p.armadoTs.startsWith(hoyStr2)&&otrMatch(p));
            if(otrPend.length===0&&otrPrep.length===0)return null;
            const items=[...otrPend,...otrPrep];
            const TIPO_C={retiro_deposito:"#1D9E75",courier:"#378ADD",a_convenir:"#BA7517"};
            const TIPO_L={retiro_deposito:"Retiro",courier:"Courier",a_convenir:"A conv."};
            return(
              <div style={{marginBottom:"16px"}}>
                <div style={{display:"flex",alignItems:"center",gap:"8px",marginBottom:"6px"}}>
                  <div style={{flex:1,height:"1px",background:"#1a1f2e"}}/>
                  <div style={{background:"#0c1a10",color:"#1D9E75",padding:"2px 12px",borderRadius:"10px",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase"}}>🏪 Otros · {otrPrep.length}/{items.length}</div>
                  <div style={{flex:1,height:"1px",background:"#1a1f2e"}}/>
                </div>
                <div style={{display:"grid",gap:"6px"}}>
                  {items.map(p=>{
                    const esPrepared=p.estado==="preparado";
                    const tipoC=TIPO_C[p.tipoOtro]||"#6b7280";
                    return(
                      <div key={p.id} style={{...S.card,overflow:"hidden",opacity:esPrepared?0.6:1,borderColor:esPrepared?"#1D9E7544":"#252d40",borderLeft:`3px solid ${tipoC}`}}>
                        <div style={{padding:"10px 14px",display:"flex",alignItems:"flex-start",gap:"10px"}}>
                          <div style={{width:"26px",height:"26px",borderRadius:"7px",background:esPrepared?"#0c1a10":"#0f1420",border:"2px solid "+(esPrepared?"#1D9E75":"#374151"),display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0,marginTop:"2px"}}>
                            {esPrepared?<span style={{color:"#1D9E75",fontSize:"15px",lineHeight:1}}>✓</span>:<span style={{fontSize:"13px",lineHeight:1}}>🏪</span>}
                          </div>
                          <div style={{flex:1,minWidth:0}}>
                            <div style={{display:"flex",gap:"4px",flexWrap:"wrap",marginBottom:"3px",alignItems:"center"}}>
                              <span style={{background:`${tipoC}22`,color:tipoC,border:`1px solid ${tipoC}44`,padding:"1px 5px",borderRadius:"4px",fontSize:"0.6rem",fontWeight:700,flexShrink:0}}>{TIPO_L[p.tipoOtro]||p.tipoOtro||"Otro"}</span>
                              {p.nroOrdenTN&&<span style={{color:"#7dd3fc",fontWeight:700,fontSize:"0.8rem"}}>#{p.nroOrdenTN}</span>}
                              {p.tipoOtro==="courier"&&<span style={{color:"#9ca3af",fontSize:"0.68rem"}}>{(p.carrier&&p.carrier!=="Otro")?p.carrier:(p.metodEnvio||"Courier")}</span>}
                              {esPrepared&&<Bdg label={"✓ "+(p.armadorNombre||"")} bg="#0c1a10" t="#1D9E75"/>}
                            </div>
                            <div style={{color:"#e5e7eb",fontSize:"0.85rem",fontWeight:600,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{p.clienteNombre||p.direccion||"—"}</div>
                            <div style={{color:"#6b7280",fontSize:"0.72rem",marginTop:"1px"}}>{p.direccion}{p.partido?" · "+p.partido:""}</div>
                          </div>
                          <div style={{display:"flex",flexDirection:"column",gap:"4px",flexShrink:0}}>
                            <button
                              onClick={()=>!esPrepared&&abrirPanelArmador({...p,_isOtro:true})}
                              disabled={esPrepared}
                              title={esPrepared?"Ya preparado":"Asignar armador"}
                              style={{width:"34px",height:"34px",borderRadius:"8px",display:"flex",alignItems:"center",justifyContent:"center",cursor:esPrepared?"default":"pointer",fontSize:"0.95rem",
                                background:esPrepared?"#0c1a10":"#0f1420",
                                border:"1px solid "+(esPrepared?"#1D9E7544":"#252d40"),
                                color:esPrepared?"#1D9E75":"#6b7280",
                                transition:"all .15s",opacity:esPrepared?0.5:1}}>
                              {esPrepared?"✓":"📦"}
                            </button>
                            <button
                              onClick={async()=>{if(!confirm("¿Archivar este pedido? Desaparecerá del listado."))return;await updateDoc(doc(db,"otrosPedidos",p.id),{estado:"archivado",archivadoTs:new Date().toISOString()});}}
                              title="Archivar (desaparece del listado)"
                              style={{width:"34px",height:"26px",borderRadius:"6px",display:"flex",alignItems:"center",justifyContent:"center",cursor:"pointer",fontSize:"0.7rem",
                                background:"transparent",border:"1px solid #374151",color:"#6b7280",transition:"all .15s"}}>
                              ✕
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {/* ── Grupo Colectas en el listado ─────────────────────────────── */}
          {(()=>{
            // Visible cuando filLog es TODOS o __COLECTAS__, y no es filtro FLEX
            if((filLog!=="TODOS"&&filLog!=="__COLECTAS__")||filTipo==="FLEX")return null;
            const ahora=Date.now();
            const pendientes=colectasOrdenadas.filter(c=>{
              if(busqueda){const s=norm(busqueda);return norm(c.destinatario||"").includes(s)||(c.nroSeguimiento||"").includes(s);}
              return true;
            });
            const armadasHoy=colectasArmadasHoy.filter(c=>{
              if(soloPendientes)return false; // si filtra solo pendientes, no mostrar armadas
              if(busqueda){const s=norm(busqueda);return norm(c.destinatario||"").includes(s)||(c.nroSeguimiento||"").includes(s);}
              return true;
            });
            if(pendientes.length===0&&armadasHoy.length===0)return null;
            const items=[...pendientes,...armadasHoy];
            return(
              <div style={{marginBottom:"16px"}}>
                <div style={{display:"flex",alignItems:"center",gap:"8px",marginBottom:"6px"}}>
                  <div style={{flex:1,height:"1px",background:"#1a1f2e"}}/>
                  <div style={{background:"#1e1433",color:"#a78bfa",padding:"2px 12px",borderRadius:"10px",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase"}}>
                    📋 Colectas · {armadasHoy.length}/{items.length}
                  </div>
                  <div style={{flex:1,height:"1px",background:"#1a1f2e"}}/>
                </div>
                <div style={{display:"grid",gap:"6px"}}>
                  {items.map(c=>{
                    const esArmada=c.estado==="armada";
                    return(
                      <div key={c.id||c.nroSeguimiento} style={{...S.card,overflow:"hidden",opacity:esArmada?0.6:1,borderColor:esArmada?"#4c1d95":"#3b1d6e",borderLeft:"3px solid #a78bfa"}}>
                        <div style={{padding:"10px 14px",display:"flex",alignItems:"flex-start",gap:"10px"}}>
                          <div style={{width:"26px",height:"26px",borderRadius:"7px",background:esArmada?"#1e1433":"#0f1420",border:"2px solid "+(esArmada?"#7c3aed":"#4c1d95"),display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0,marginTop:"2px"}}>
                            <span style={{color:"#a78bfa",fontSize:"13px",lineHeight:1}}>{esArmada?"✓":"📋"}</span>
                          </div>
                          <div style={{flex:1,minWidth:0}}>
                            <div style={{display:"flex",gap:"4px",flexWrap:"wrap",marginBottom:"3px",alignItems:"center"}}>
                              <span style={{background:"#1e1433",color:"#a78bfa",border:"1px solid #4c1d95",padding:"1px 5px",borderRadius:"4px",fontSize:"0.6rem",fontWeight:700,flexShrink:0}}>COLECTA</span>
                              {(c.nroPackId||c.nroVenta)&&<span style={{color:"#a78bfa",fontFamily:"monospace",fontSize:"0.7rem",fontWeight:600}}>{c.nroPackId||c.nroVenta}</span>}
                              {(c.nroPackId||c.nroVenta)&&c.nroSeguimiento&&<span style={{color:"#374151",fontSize:"0.65rem"}}>·</span>}
                              {c.nroSeguimiento&&<span style={{color:"#c4b5fd",fontFamily:"monospace",fontSize:"0.7rem"}}>{c.nroSeguimiento}</span>}
                              {c.fecha&&c.fecha!==fecha&&<Bdg label={fmtCorta(c.fecha)} bg="#1a1f2e" t="#f59e0b"/>}
                              {esArmada&&<Bdg label={"✓ armada"+(c.armadorNombre?" · "+c.armadorNombre:"")} bg="#1e1433" t="#a78bfa"/>}
                            </div>
                            <div style={{color:"#e5e7eb",fontSize:"0.85rem",fontWeight:600,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{c.destinatario||c.direccion||"—"}</div>
                            <div style={{color:"#6b7280",fontSize:"0.72rem",marginTop:"1px",display:"flex",gap:"8px",flexWrap:"wrap"}}>
                              {c.usuario&&<span style={{color:"#a78bfa",fontFamily:"sans-serif"}}>@{c.usuario}</span>}
                              {c.partido&&<span>{c.partido}</span>}
                            </div>
                          </div>
                          <button
                            onClick={()=>!esArmada&&abrirPanelArmador({...c,_isColecta:true})}
                            disabled={esArmada}
                            title={esArmada?"Ya armada":"Asignar armador"}
                            style={{flexShrink:0,width:"34px",height:"34px",borderRadius:"8px",display:"flex",alignItems:"center",justifyContent:"center",cursor:esArmada?"default":"pointer",fontSize:"0.95rem",
                              background:esArmada?"#1e1433":"#0f1420",
                              border:"1px solid "+(esArmada?"#4c1d95":"#3b1d6e"),
                              color:esArmada?"#7c3aed":"#a78bfa",
                              transition:"all .15s",opacity:esArmada?0.5:1}}>
                            {esArmada?"✓":"📦"}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}
        </>)}

      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
// TAB CONSULTA ARMADO — búsqueda histórica de pedidos armados
// ════════════════════════════════════════════════════════════════════
function TabConsultaArmado({esAdmin=false}){
  const hoy=fechaHoy();
  const d3=new Date(hoy+"T00:00:00");d3.setDate(d3.getDate()-2);
  const defDesde=d3.toISOString().split("T")[0];
  const [desde,setDesde]=useState(defDesde);
  const [hasta,setHasta]=useState(hoy);
  const [armados,setArmados]=useState([]);
  const [loading,setLoading]=useState(false);
  const [busqueda,setBusqueda]=useState("");
  const [expandId,setExpandId]=useState(null);
  // Revisión de bultos: compara los bultos registrados al armar contra los del envío
  const [difBultos,setDifBultos]=useState(null); // null = sin revisar · [] = sin diferencias
  const [revisando,setRevisando]=useState(false);
  const [corrigiendo,setCorrigiendo]=useState(false);

  const cargar=useCallback(async()=>{
    if(!desde||!hasta)return;
    setLoading(true);
    try{
      const q=query(collection(db,"armados"),where("fecha",">=",desde),where("fecha","<=",hasta));
      const snap=await getDocs(q);
      const data=snap.docs.map(d=>({id:d.id,...d.data()}));
      data.sort((a,b)=>(b.ts||"").localeCompare(a.ts||""));
      setArmados(data);
    }catch(err){console.error("Error cargando armados:",err);}
    finally{setLoading(false);}
  },[desde,hasta]);

  useEffect(()=>{cargar();},[cargar]);

  const revisarBultos=async()=>{
    setRevisando(true);setDifBultos(null);
    try{
      // Último armado por envío (solo envíos: no colectas ni otros pedidos)
      const ultimo=new Map();
      armados.forEach(a=>{
        if(a.esColecta||a.esOtro||!a.envioId||!(a.bultos>0))return;
        const prev=ultimo.get(a.envioId);
        if(!prev||(a.ts||"")>(prev.ts||""))ultimo.set(a.envioId,a);
      });
      const ids=[...ultimo.keys()];
      const difs=[];
      for(let i=0;i<ids.length;i+=25){
        const lote=ids.slice(i,i+25);
        const docs=await Promise.all(lote.map(id=>getDoc(doc(db,"envios",id))));
        docs.forEach((d,j)=>{
          if(!d.exists())return;
          const e=d.data(),a=ultimo.get(lote[j]);
          if((e.bultos||0)!==a.bultos)difs.push({id:lote[j],nro:e.nroOrdenTN?("#"+e.nroOrdenTN):(e.nroSeguimiento||lote[j]),dir:e.direccion||"",fecha:e.fecha||"",armadoBultos:a.bultos,envioBultos:e.bultos||0,armador:a.armadorNombre||"",ts:a.ts||""});
        });
      }
      difs.sort((x,y)=>(y.ts||"").localeCompare(x.ts||""));
      setDifBultos(difs);
    }catch(err){alert("Error al revisar: "+err.message);}
    finally{setRevisando(false);}
  };
  const corregirBultos=async(lista)=>{
    setCorrigiendo(true);
    try{
      for(let i=0;i<lista.length;i+=400){
        const batch=writeBatch(db);
        lista.slice(i,i+400).forEach(d=>batch.update(doc(db,"envios",d.id),{bultos:d.armadoBultos,preparado:true}));
        await batch.commit();
      }
      const ids=new Set(lista.map(d=>d.id));
      setDifBultos(prev=>(prev||[]).filter(d=>!ids.has(d.id)));
    }catch(err){alert("Error al corregir: "+err.message);}
    finally{setCorrigiendo(false);}
  };

  const eliminarColecta=async(a)=>{
    if(!window.confirm("¿Eliminar esta colecta del registro? Borrará tanto el armado como la colecta de Firestore."))return;
    try{
      await Promise.all([
        deleteDoc(doc(db,"armados",a.id)),
        a.envioId?deleteDoc(doc(db,"colectas",a.envioId)):Promise.resolve(),
      ]);
      setArmados(prev=>prev.filter(x=>x.id!==a.id));
    }catch(err){alert("Error al eliminar: "+err.message);}
  };

  const presets=[
    {l:"Hoy",fn:()=>{setDesde(hoy);setHasta(hoy);}},
    {l:"Ayer",fn:()=>{const d=new Date(hoy+"T00:00:00");d.setDate(d.getDate()-1);const v=d.toISOString().split("T")[0];setDesde(v);setHasta(v);}},
    {l:"3 días",fn:()=>{const d=new Date(hoy+"T00:00:00");d.setDate(d.getDate()-2);setDesde(d.toISOString().split("T")[0]);setHasta(hoy);}},
    {l:"7 días",fn:()=>{const d=new Date(hoy+"T00:00:00");d.setDate(d.getDate()-6);setDesde(d.toISOString().split("T")[0]);setHasta(hoy);}},
  ];

  const filtrados=useMemo(()=>{
    const s=norm(busqueda.trim());
    if(!s)return armados;
    return armados.filter(a=>(
      (a.nroSeguimiento||"").includes(busqueda.trim())||
      (String(a.nroOrdenTN||"")).includes(busqueda.trim())||
      (a.nroVenta||"").includes(busqueda.trim())||
      (a.nroPackId||"").includes(busqueda.trim())||
      norm(a.direccion||"").includes(s)||
      norm(a.destinatario||"").includes(s)||
      norm(a.clienteNombre||"").includes(s)||
      norm(a.usuario||"").includes(s)||
      norm(a.armadorNombre||"").includes(s)||
      norm(a.controladorNombre||"").includes(s)||
      norm(a.partido||"").includes(s)
    ));
  },[armados,busqueda]);

  return(
    <div>
      {/* Controles */}
      <div style={{...S.card,padding:"0.75rem 1rem",marginBottom:"0.75rem"}}>
        <div style={{display:"flex",gap:"6px",alignItems:"center",flexWrap:"wrap",marginBottom:"0.55rem"}}>
          {presets.map(p=><button key={p.l} onClick={p.fn} style={S.btnSm(false)}>{p.l}</button>)}
          <span style={{color:"#374151",fontSize:"0.6rem"}}>·</span>
          <input type="date" value={desde} onChange={e=>setDesde(e.target.value)} style={{...S.input,padding:"3px 8px",width:"138px",fontSize:"0.78rem"}}/>
          <span style={{color:"#6b7280",fontSize:"0.65rem"}}>→</span>
          <input type="date" value={hasta} onChange={e=>setHasta(e.target.value)} style={{...S.input,padding:"3px 8px",width:"138px",fontSize:"0.78rem"}}/>
          <button onClick={cargar} style={{...S.btn(true),background:"#12172a",border:"1px solid #6366f1",color:"#a78bfa",padding:"5px 14px",fontSize:"0.8rem"}}>
            {loading?"Cargando...":"🔄"}
          </button>
          <span style={{color:"#4b5563",fontSize:"0.68rem",marginLeft:"4px"}}>{armados.length} registros · {filtrados.length} en vista</span>
        </div>
        <input value={busqueda} onChange={e=>setBusqueda(e.target.value)}
          placeholder="🔍  Buscar por nro envío · nro TN · nro venta · pack id · dirección · usuario · destinatario · armador..."
          style={{...S.input,width:"100%"}}/>
      </div>

      {/* Revisión de bultos (solo admin) */}
      {esAdmin&&<div style={{...S.card,padding:"0.7rem 1rem",marginBottom:"0.75rem"}}>
        <div style={{display:"flex",gap:"10px",alignItems:"center",flexWrap:"wrap"}}>
          <button onClick={revisarBultos} disabled={revisando||armados.length===0} style={{...S.btn(true),background:"#12172a",border:"1px solid #f59e0b",color:"#fbbf24",padding:"5px 14px",fontSize:"0.8rem"}}>
            {revisando?"Revisando…":"🔎 Revisar bultos del período"}
          </button>
          <span style={{color:"#6b7280",fontSize:"0.7rem"}}>Compara los bultos cargados al armar contra los del envío, en el rango de fechas elegido.</span>
        </div>
        {difBultos&&difBultos.length===0&&<div style={{marginTop:"8px",color:"#34d399",fontSize:"0.8rem",fontWeight:700}}>✓ Sin diferencias: los bultos coinciden en todos los envíos del período.</div>}
        {difBultos&&difBultos.length>0&&<div style={{marginTop:"8px"}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:"8px",marginBottom:"6px",flexWrap:"wrap"}}>
            <span style={{color:"#fbbf24",fontSize:"0.8rem",fontWeight:700}}>{difBultos.length} envío{difBultos.length!==1?"s":""} con diferencia</span>
            <button disabled={corrigiendo} onClick={()=>{if(window.confirm("Se van a poner en cada envío los bultos que se cargaron al armar ("+difBultos.length+" envíos). ¿Continuar?"))corregirBultos(difBultos);}} style={{...S.btn(true),background:"#064e3b",border:"1px solid #10b981",color:"#6ee7b7",padding:"4px 12px",fontSize:"0.75rem"}}>{corrigiendo?"Corrigiendo…":"Corregir todos con el dato del armado"}</button>
          </div>
          {difBultos.map(d=><div key={d.id} style={{display:"flex",gap:"10px",alignItems:"center",flexWrap:"wrap",padding:"5px 0",borderTop:"1px solid #1a1f2e",fontSize:"0.76rem"}}>
            <span style={{color:"#7dd3fc",fontWeight:700}}>{d.nro}</span>
            <span style={{color:"#e5e7eb"}}>{d.dir}</span>
            <span style={{color:"#6b7280"}}>{d.fecha}</span>
            <span style={{marginLeft:"auto",color:"#9ca3af"}}>armado: <b style={{color:"#34d399"}}>{d.armadoBultos}</b> · envío: <b style={{color:"#f87171"}}>{d.envioBultos}</b></span>
            <button disabled={corrigiendo} onClick={()=>corregirBultos([d])} style={{...S.btnSm(false,"#10b981"),fontSize:"0.7rem"}}>Corregir</button>
          </div>)}
        </div>}
      </div>}

      {/* Lista */}
      <div style={{...S.card,padding:0,overflow:"hidden"}}>
        {/* Header */}
        <div style={{display:"grid",gridTemplateColumns:"110px 1fr 90px 100px 80px",gap:"6px",padding:"0.45rem 0.9rem",background:"#12172a",borderBottom:"1px solid #252d40",fontSize:"0.58rem",color:"#6b7280",fontWeight:700,textTransform:"uppercase",letterSpacing:".04em"}}>
          <span>Fecha · Hora</span><span>Pedido</span><span>Logística</span><span>Armador</span><span>Ctrl.</span>
        </div>
        {loading&&<div style={{padding:"2.5rem",textAlign:"center",color:"#4b5563"}}>Cargando...</div>}
        {!loading&&filtrados.length===0&&<div style={{padding:"2.5rem",textAlign:"center",color:"#4b5563"}}>Sin resultados para este rango / búsqueda</div>}
        {filtrados.map(a=>{
          const fechaDDMM=(()=>{const f=a.fecha||"";const p=f.split("-");return p.length===3?p[2]+"/"+p[1]:(a.ts?new Date(a.ts).toLocaleDateString("es-AR",{day:"2-digit",month:"2-digit"}):"—");})();
          const horaHHMM=fmtHora(a.ts)||"—";
          const expandido=expandId===a.id;
          return(
            <div key={a.id} style={{borderBottom:"1px solid #1a1f2e"}}>
              <div onClick={()=>setExpandId(expandido?null:a.id)}
                style={{display:"grid",gridTemplateColumns:"110px 1fr 90px 100px 80px",gap:"6px",padding:"0.5rem 0.9rem",alignItems:"start",cursor:"pointer",background:expandido?"#12172a":"transparent",transition:"background .1s"}}>
                {/* Fecha + Hora */}
                <div>
                  <div style={{color:"#6b7280",fontSize:"0.7rem",marginBottom:"1px"}}>{fechaDDMM}</div>
                  <div style={{color:"#e5e7eb",fontSize:"1rem",fontWeight:800,letterSpacing:"0.03em",lineHeight:1}}>{horaHHMM}</div>
                  {a.esEdicion&&<div style={{color:"#f59e0b",fontSize:"0.58rem",fontWeight:700,marginTop:"3px"}}>✏️ edit</div>}
                </div>
                {/* Pedido */}
                <div>
                  <div style={{display:"flex",gap:"3px",flexWrap:"wrap",marginBottom:"2px"}}>
                    {a.esColecta&&<span style={{background:"#1a0d2e",color:"#a78bfa",border:"1px solid #a78bfa44",padding:"1px 5px",borderRadius:"3px",fontSize:"0.58rem",fontWeight:700}}>📋 Colecta</span>}
                    {a.esOtro&&<span style={{background:"#0c1a10",color:"#1D9E75",border:"1px solid #1D9E7544",padding:"1px 5px",borderRadius:"3px",fontSize:"0.58rem",fontWeight:700}}>🏪 Otro</span>}
                    {a.esFlex&&!a.esColecta&&!a.esOtro&&<span style={{background:"#0d1c04",color:"#84cc16",border:"1px solid #84cc1644",padding:"1px 5px",borderRadius:"3px",fontSize:"0.58rem",fontWeight:700}}>FLEX</span>}
                    {!a.esFlex&&!a.esColecta&&!a.esOtro&&<span style={{background:"#12172a",color:"#6366f1",border:"1px solid #6366f144",padding:"1px 5px",borderRadius:"3px",fontSize:"0.58rem",fontWeight:700}}>NO FX</span>}
                    {a.nroOrdenTN&&<span style={{color:"#7dd3fc",fontWeight:700,fontSize:"0.7rem"}}>#{a.nroOrdenTN}</span>}
                    {(a.bultos||1)>1&&<span style={{color:"#f59e0b",fontSize:"0.62rem",fontWeight:700}}>{a.bultos}b</span>}
                  </div>
                  <div style={{color:"#e5e7eb",fontWeight:600,fontSize:"0.8rem",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{a.esColecta?(a.destinatario||a.direccion||"—"):a.esOtro?(a.clienteNombre||a.direccion||"—"):a.direccion||"—"}</div>
                  <div style={{color:"#6b7280",fontSize:"0.62rem"}}>{a.partido}</div>
                </div>
                {/* Logística */}
                <div style={{color:"#9ca3af",fontSize:"0.72rem",paddingTop:"2px"}}>{a.logistica||"—"}</div>
                {/* Armador */}
                <div style={{color:"#e5e7eb",fontSize:"0.75rem",fontWeight:600,paddingTop:"2px"}}>{a.armadorNombre||"—"}</div>
                {/* Controlador */}
                <div style={{color:"#6366f1",fontSize:"0.7rem",paddingTop:"2px"}}>{a.controladorNombre||<span style={{color:"#374151"}}>—</span>}</div>
              </div>
              {/* Detalle expandido */}
              {expandido&&(
                <div style={{padding:"0.5rem 0.9rem 0.7rem",background:"#080c17",borderTop:"1px solid #1a1f2e"}}>
                  <div style={{display:"flex",gap:"1.5rem",flexWrap:"wrap",fontSize:"0.68rem",color:"#6b7280"}}>
                    {a.nroSeguimiento&&<div><div style={{color:"#374151",textTransform:"uppercase",fontSize:"0.56rem",fontWeight:700,marginBottom:"1px"}}>Nro seguimiento</div><div style={{color:"#a78bfa",fontFamily:"monospace"}}>{a.nroSeguimiento}</div></div>}
                    {a.nroOrdenTN&&<div><div style={{color:"#374151",textTransform:"uppercase",fontSize:"0.56rem",fontWeight:700,marginBottom:"1px"}}>Nro TN</div><div style={{color:"#7dd3fc"}}>#{a.nroOrdenTN}</div></div>}
                    {a.nroVenta&&<div><div style={{color:"#374151",textTransform:"uppercase",fontSize:"0.56rem",fontWeight:700,marginBottom:"1px"}}>Nro venta</div><div style={{color:"#e5e7eb"}}>{a.nroVenta}</div></div>}
                    {a.nroPackId&&<div><div style={{color:"#374151",textTransform:"uppercase",fontSize:"0.56rem",fontWeight:700,marginBottom:"1px"}}>Pack ID</div><div style={{color:"#e5e7eb"}}>{a.nroPackId}</div></div>}
                    {a.usuario&&<div><div style={{color:"#374151",textTransform:"uppercase",fontSize:"0.56rem",fontWeight:700,marginBottom:"1px"}}>Usuario ML</div><div style={{color:"#e5e7eb"}}>{a.usuario}</div></div>}
                    {a.destinatario&&<div><div style={{color:"#374151",textTransform:"uppercase",fontSize:"0.56rem",fontWeight:700,marginBottom:"1px"}}>Destinatario</div><div style={{color:"#e5e7eb"}}>{a.destinatario}</div></div>}
                    {a.direccion&&<div><div style={{color:"#374151",textTransform:"uppercase",fontSize:"0.56rem",fontWeight:700,marginBottom:"1px"}}>Dirección</div><div style={{color:"#e5e7eb"}}>{a.direccion}</div></div>}
                    <div><div style={{color:"#374151",textTransform:"uppercase",fontSize:"0.56rem",fontWeight:700,marginBottom:"1px"}}>Armador</div><div style={{color:"#e5e7eb"}}>{a.armadorNombre||"—"}</div></div>
                    {a.controladorNombre&&<div><div style={{color:"#374151",textTransform:"uppercase",fontSize:"0.56rem",fontWeight:700,marginBottom:"1px"}}>Controlador</div><div style={{color:"#6366f1"}}>{a.controladorNombre}</div></div>}
                    <div><div style={{color:"#374151",textTransform:"uppercase",fontSize:"0.56rem",fontWeight:700,marginBottom:"1px"}}>TS completo</div><div style={{color:"#374151",fontFamily:"monospace"}}>{a.ts?new Date(a.ts).toLocaleString("es-AR",{timeZone:"America/Argentina/Buenos_Aires",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit"}):"—"}</div></div>
                  </div>
                  {esAdmin&&a.esColecta&&(
                    <div style={{marginTop:"8px",borderTop:"1px solid #1a1f2e",paddingTop:"8px"}}>
                      <button onClick={()=>eliminarColecta(a)}
                        style={{padding:"4px 12px",borderRadius:"6px",background:"#1c0404",border:"1px solid #7f1d1d",color:"#f87171",cursor:"pointer",fontSize:"0.72rem",fontWeight:600}}>
                        🗑 Eliminar colecta
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TabStatsArmado({configExpedicion={},setConfigExpedicion=()=>{},esAdmin=false}){
  const hoy=fechaHoy();
  const gapUmbralMin=configExpedicion.gapUmbralMin||5;
  const [gapEditVal,setGapEditVal]=useState(String(gapUmbralMin));
  useEffect(()=>{setGapEditVal(String(gapUmbralMin));},[gapUmbralMin]);
  const [statsDesde,setStatsDesde]=useState(hoy);
  const [statsHasta,setStatsHasta]=useState(hoy);
  const [statsArmadosRaw,setStatsArmadosRaw]=useState([]);
  const [loadingStats,setLoadingStats]=useState(false);
  const [statsFilArm,setStatsFilArm]=useState("TODOS"); // filtro log por armador
  const [statsFilTipo,setStatsFilTipo]=useState("TODOS"); // TODOS | ENVIOS | COLECTAS

  // Cargar stats al cambiar el rango de fechas (vacío en ambos = todas las fechas)
  useEffect(()=>{
    setLoadingStats(true);
    let q;
    if(!statsDesde&&!statsHasta){
      q=query(collection(db,"armados"),limit(3000));
    }else if(statsDesde&&statsHasta&&statsDesde===statsHasta){
      q=query(collection(db,"armados"),where("fecha","==",statsDesde));
    }else{
      q=query(collection(db,"armados"),where("fecha",">=",statsDesde||"0000-00-00"),where("fecha","<=",statsHasta||"9999-99-99"));
    }
    getDocs(q)
      .then(snap=>{setStatsArmadosRaw(snap.docs.map(d=>({id:d.id,...d.data()})));setLoadingStats(false);})
      .catch(()=>setLoadingStats(false));
  },[statsDesde,statsHasta]);

  const statsArmados=useMemo(()=>{
    return statsArmadosRaw.filter(a=>statsFilTipo==="TODOS"||(statsFilTipo==="COLECTAS"?a.esColecta:!a.esColecta));
  },[statsArmadosRaw,statsFilTipo]);

  // Estadísticas por armador
  const statsPerArmador=useMemo(()=>{
    if(!statsArmados.length)return[];
    const map={};
    statsArmados.forEach(a=>{
      const k=a.armadorId||a.armadorNombre||"?";
      if(!map[k])map[k]={id:a.armadorId,nombre:a.armadorNombre||"?",count:0,bultos:0,times:[]};
      map[k].count++;map[k].bultos+=(a.bultos||1);
      if(a.ts)map[k].times.push(new Date(a.ts).getTime());
    });
    return Object.values(map).map(arm=>{
      arm.times.sort((a,b)=>a-b);
      const n=arm.times.length;
      if(n>1){
        const spanMs=arm.times[n-1]-arm.times[0];
        const spanMin=spanMs/60000;
        arm.spanMin=Math.round(spanMin);
        arm.pedXhora=spanMin>0?Math.round(arm.count/(spanMin/60)*10)/10:null;
        // avg gap entre scans consecutivos
        const diffs=[];for(let i=1;i<n;i++)diffs.push((arm.times[i]-arm.times[i-1])/60000);
        arm.avgGapMin=Math.round(diffs.reduce((s,d)=>s+d,0)/diffs.length*10)/10;
      }else{arm.spanMin=0;arm.pedXhora=null;arm.avgGapMin=null;}
      arm.inicioTs=n>0?arm.times[0]:null;
      arm.finTs=n>0?arm.times[n-1]:null;
      return arm;
    }).sort((a,b)=>(b.count||0)-(a.count||0)); // ranking principal: cantidad de pedidos armados
  },[statsArmados]);

  // Ranking secundario: por velocidad (ped/h) — solo armadores con velocidad calculable
  const statsPerArmadorVelocidad=useMemo(()=>{
    return statsPerArmador.filter(a=>a.pedXhora).slice().sort((a,b)=>(b.pedXhora||0)-(a.pedXhora||0));
  },[statsPerArmador]);

  // Controladores: tiempo activo estimado (mismo umbral 15 min)
  const statsControladores=useMemo(()=>{
    const map={};
    statsArmados.forEach(a=>{
      if(!a.controladorId&&!a.controladorNombre)return;
      const k=a.controladorId||a.controladorNombre;
      if(!map[k])map[k]={id:a.controladorId,nombre:a.controladorNombre||"?",count:0,times:[]};
      map[k].count++;
      if(a.ts)map[k].times.push(new Date(a.ts).getTime());
    });
    return Object.values(map).map(ctrl=>{
      ctrl.times.sort((a,b)=>a-b);
      ctrl.tiempoActivoMin=calcTiempoActivo(ctrl.times);
      return ctrl;
    }).sort((a,b)=>b.count-a.count);
  },[statsArmados]);

  // Sesiones por armador: bloques separados por gaps > gapUmbralMin
  const statsConSesiones=useMemo(()=>{
    const umbralMs=gapUmbralMin*60000;
    return statsPerArmador.map(arm=>{
      const times=arm.times||[];
      if(times.length===0)return{...arm,sesiones:[]};
      const sesiones=[];let grupo=[times[0]];
      for(let i=1;i<times.length;i++){
        if(times[i]-times[i-1]>umbralMs){sesiones.push(grupo);grupo=[times[i]];}
        else grupo.push(times[i]);
      }
      sesiones.push(grupo);
      const tiempoActivoMin=calcTiempoActivo(times);
      return{...arm,tiempoActivoMin,sesiones:sesiones.map(ts=>{
        const n=ts.length,spanMs=n>1?ts[n-1]-ts[0]:0,spanMin=spanMs/60000;
        const diffs=[];for(let i=1;i<n;i++)diffs.push((ts[i]-ts[i-1])/60000);
        const avgGapMin=diffs.length>0?Math.round(diffs.reduce((s,d)=>s+d,0)/diffs.length*10)/10:null;
        const pedXhora=spanMin>0?Math.round(n/(spanMin/60)*10)/10:null;
        return{inicioTs:ts[0],finTs:ts[n-1],count:n,spanMin:Math.round(spanMin),pedXhora,avgGapMin};
      })};
    });
  },[statsPerArmador,gapUmbralMin]);

  const actPorHora=useMemo(()=>{
    const hrs=Array.from({length:24},(_,i)=>({h:i,count:0}));
    statsArmados.forEach(a=>{if(a.ts)hrs[new Date(a.ts).getHours()].count++;});
    return hrs.filter(h=>h.count>0);
  },[statsArmados]);

  return(
    <div>
      <div style={{...S.card,padding:"0.6rem 1rem",marginBottom:"0.75rem",display:"flex",gap:"6px",alignItems:"center",flexWrap:"wrap"}}>
        <span style={{color:"#4b5563",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase"}}>Fecha</span>
        <button onClick={()=>{setStatsDesde(fechaAyer());setStatsHasta(fechaAyer());}} style={S.btnSm(statsDesde===fechaAyer()&&statsHasta===fechaAyer())}>Ayer</button>
        <button onClick={()=>{setStatsDesde(hoy);setStatsHasta(hoy);}} style={S.btnSm(statsDesde===hoy&&statsHasta===hoy)}>Hoy</button>
        <button onClick={()=>{const d=new Date();d.setDate(d.getDate()-6);const d7=new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().split("T")[0];setStatsDesde(d7);setStatsHasta(hoy);}} style={S.btnSm(statsDesde!==hoy&&statsDesde!==""&&statsHasta===hoy)}>Últimos 7 días</button>
        <button onClick={()=>{setStatsDesde("");setStatsHasta("");}} style={S.btnSm(!statsDesde&&!statsHasta)}>Todas</button>
        <span style={{color:"#4b5563",fontSize:"0.65rem"}}>Desde</span>
        <input type="date" value={statsDesde} onChange={e=>setStatsDesde(e.target.value)} style={{...S.input,padding:"3px 8px",width:"138px",fontSize:"0.78rem"}}/>
        <span style={{color:"#4b5563",fontSize:"0.65rem"}}>Hasta</span>
        <input type="date" value={statsHasta} onChange={e=>setStatsHasta(e.target.value)} style={{...S.input,padding:"3px 8px",width:"138px",fontSize:"0.78rem"}}/>
        <span style={{color:"#4b5563",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",marginLeft:"10px"}}>Tipo</span>
        {[{l:"Todos",v:"TODOS"},{l:"📦 Envíos",v:"ENVIOS"},{l:"📋 Colectas",v:"COLECTAS"}].map(x=>(
          <button key={x.v} onClick={()=>setStatsFilTipo(x.v)} style={S.btnSm(statsFilTipo===x.v)}>{x.l}</button>
        ))}
        <span style={{color:"#4b5563",fontSize:"0.72rem",marginLeft:"4px"}}>{statsArmados.length} armados</span>
        {esAdmin&&(
          <div style={{display:"flex",alignItems:"center",gap:"5px",marginLeft:"auto"}}>
            <span style={{color:"#4b5563",fontSize:"0.62rem",fontWeight:700}}>⚙ umbral sesión</span>
            <input type="number" min="1" max="120" value={gapEditVal} onChange={e=>setGapEditVal(e.target.value)}
              style={{...S.input,width:"50px",padding:"2px 6px",fontSize:"0.78rem",textAlign:"center"}}/>
            <span style={{color:"#4b5563",fontSize:"0.62rem"}}>min</span>
            <button onClick={()=>{const v=parseInt(gapEditVal);if(v>0)setConfigExpedicion(p=>({...p,gapUmbralMin:v}));}}
              style={{...S.btnSm(false),padding:"2px 10px",fontSize:"0.72rem",background:"#1a1f2e",border:"1px solid #6366f1",color:"#a78bfa"}}>✓</button>
          </div>
        )}
      </div>

      {loadingStats&&<div style={{textAlign:"center",padding:"2rem",color:"#4b5563",fontSize:"0.82rem"}}>Cargando...</div>}

      {!loadingStats&&statsArmados.length===0&&(
        <div style={{textAlign:"center",padding:"3rem",color:"#4b5563"}}><div style={{fontSize:"2rem"}}>📊</div><p style={{marginTop:"8px"}}>Sin registros para este rango/filtro</p></div>
      )}

      {!loadingStats&&statsArmados.length>0&&(()=>{
        const totalPed=statsArmados.length;
        const totalBultos=statsArmados.reduce((s,a)=>s+(a.bultos||1),0);
        const maxVel=statsPerArmadorVelocidad[0]?.pedXhora||0;
        const topCount=statsPerArmador[0]?.count||0;
        const logDetalle=statsArmados
          .filter(a=>statsFilArm==="TODOS"||a.armadorNombre===statsFilArm)
          .slice().sort((a,b)=>new Date(a.ts)-new Date(b.ts));
        return(<>
        {/* ── Tarjetas resumen ── */}
        <div style={{display:"flex",gap:"8px",marginBottom:"0.75rem",flexWrap:"wrap"}}>
          <div style={{...S.card,padding:"0.8rem",flex:1,textAlign:"center",minWidth:"70px"}}>
            <div style={{fontSize:"1.8rem",fontWeight:800,color:"#6366f1"}}>{totalPed}</div>
            <div style={{fontSize:"0.6rem",color:"#6b7280",textTransform:"uppercase",marginTop:"2px"}}>Pedidos</div>
          </div>
          <div style={{...S.card,padding:"0.8rem",flex:1,textAlign:"center",minWidth:"70px"}}>
            <div style={{fontSize:"1.8rem",fontWeight:800,color:"#10b981"}}>{totalBultos}</div>
            <div style={{fontSize:"0.6rem",color:"#6b7280",textTransform:"uppercase",marginTop:"2px"}}>Bultos</div>
          </div>
          <div style={{...S.card,padding:"0.8rem",flex:1,textAlign:"center",minWidth:"70px"}}>
            <div style={{fontSize:"1.8rem",fontWeight:800,color:"#f59e0b"}}>{statsPerArmador.length}</div>
            <div style={{fontSize:"0.6rem",color:"#6b7280",textTransform:"uppercase",marginTop:"2px"}}>Armadores</div>
          </div>
          {maxVel>0&&<div style={{...S.card,padding:"0.8rem",flex:1,textAlign:"center",minWidth:"80px"}}>
            <div style={{fontSize:"1.8rem",fontWeight:800,color:"#f87171"}}>{maxVel}</div>
            <div style={{fontSize:"0.6rem",color:"#6b7280",textTransform:"uppercase",marginTop:"2px"}}>Mejor ped/h</div>
          </div>}
        </div>

        {/* ── Ranking principal: cantidad de pedidos armados ── */}
        <div style={{...S.card,padding:"1rem",marginBottom:"0.75rem"}}>
          <div style={{color:"#f59e0b",fontSize:"0.7rem",fontWeight:700,textTransform:"uppercase",letterSpacing:".06em",marginBottom:"12px"}}>🏆 Ranking — cantidad armada</div>
          {statsConSesiones.map((arm,i)=>{
            const pctBar=topCount>0?Math.round(arm.count/topCount*100):0;
            const barColor=i===0?"#f59e0b":i===1?"#9ca3af":i===2?"#b45309":"#374151";
            const multiSesion=arm.sesiones.length>1;
            return(
              <div key={arm.id||arm.nombre} style={{marginBottom:"14px"}}>
                <div style={{display:"flex",alignItems:"flex-start",gap:"8px",marginBottom:"4px"}}>
                  <span style={{fontSize:"0.9rem",fontWeight:800,color:barColor,minWidth:"20px",marginTop:"1px"}}>{i+1}</span>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontWeight:700,fontSize:"0.9rem",color:"#e5e7eb"}}>{arm.nombre}</div>
                    {arm.sesiones.map((ses,si)=>{
                      const spanH=ses.spanMin?Math.floor(ses.spanMin/60)+"h "+String(ses.spanMin%60).padStart(2,"0")+"m":null;
                      const gapAlto=ses.avgGapMin!==null&&ses.avgGapMin>gapUmbralMin;
                      return(
                        <div key={si} style={{display:"flex",gap:"8px",flexWrap:"wrap",marginTop:"3px",alignItems:"center"}}>
                          {multiSesion&&<span style={{fontSize:"0.58rem",color:"#6b7280",background:"#1a1f2e",padding:"0 4px",borderRadius:"3px",fontWeight:700}}>sesión {si+1}</span>}
                          <span style={{fontSize:"0.67rem",color:"#4b5563"}}>{fmtHora(ses.inicioTs)} → {fmtHora(ses.finTs)}{spanH?" ("+spanH+")":""} · {ses.count}p</span>
                          {ses.avgGapMin!==null&&<span style={{fontSize:"0.67rem",color:gapAlto?"#f87171":"#4b5563",fontWeight:gapAlto?700:400}}>⌀ {ses.avgGapMin}m{gapAlto?" ⚠":""}</span>}
                          {ses.pedXhora&&<span style={{fontSize:"0.67rem",color:"#6366f1"}}>{ses.pedXhora}p/h</span>}
                        </div>
                      );
                    })}
                  </div>
                  <div style={{textAlign:"right",flexShrink:0}}>
                    <div style={{fontWeight:800,fontSize:"1rem",color:"#6366f1"}}>{arm.count} ped <span style={{fontSize:"0.72rem",color:"#4b5563",fontWeight:400}}>· {arm.bultos}b</span></div>
                    {arm.tiempoActivoMin>0&&<div style={{fontSize:"0.72rem",fontWeight:700,color:"#10b981"}}>⏱ {fmtMin(arm.tiempoActivoMin)} activo</div>}
                    {arm.pedXhora&&<div style={{fontSize:"0.72rem",fontWeight:700,color:"#f87171"}}>{arm.pedXhora} ped/h</div>}
                  </div>
                </div>
                <div style={{height:"6px",background:"#1a1f2e",borderRadius:"3px",overflow:"hidden"}}>
                  <div style={{width:pctBar+"%",height:"100%",background:barColor,borderRadius:"3px",transition:"width 0.4s"}}/>
                </div>
              </div>
            );
          })}
        </div>

        {/* ── Ranking secundario: velocidad (ped/h) ── */}
        {statsPerArmadorVelocidad.length>0&&(
          <div style={{...S.card,padding:"1rem",marginBottom:"0.75rem"}}>
            <div style={{color:"#f87171",fontSize:"0.7rem",fontWeight:700,textTransform:"uppercase",letterSpacing:".06em",marginBottom:"12px"}}>⚡ Ranking secundario — velocidad (ped/h)</div>
            {statsPerArmadorVelocidad.map((arm,i)=>{
              const pctBar=maxVel>0?Math.round(arm.pedXhora/maxVel*100):0;
              const barColor=i===0?"#f87171":i===1?"#9ca3af":i===2?"#b45309":"#374151";
              return(
                <div key={arm.id||arm.nombre} style={{marginBottom:"10px"}}>
                  <div style={{display:"flex",alignItems:"center",gap:"8px",marginBottom:"3px"}}>
                    <span style={{fontSize:"0.8rem",fontWeight:800,color:barColor,minWidth:"18px"}}>{i+1}</span>
                    <div style={{flex:1,fontWeight:600,fontSize:"0.82rem",color:"#e5e7eb"}}>{arm.nombre}</div>
                    <div style={{fontSize:"0.78rem",fontWeight:700,color:"#f87171"}}>{arm.pedXhora} ped/h</div>
                  </div>
                  <div style={{height:"4px",background:"#1a1f2e",borderRadius:"2px",overflow:"hidden"}}>
                    <div style={{width:pctBar+"%",height:"100%",background:barColor,borderRadius:"2px",transition:"width 0.4s"}}/>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* ── Controladores ── */}
        {statsControladores.length>0&&(
          <div style={{...S.card,padding:"1rem",marginBottom:"0.75rem"}}>
            <div style={{color:"#06b6d4",fontSize:"0.7rem",fontWeight:700,textTransform:"uppercase",letterSpacing:".06em",marginBottom:"12px"}}>🔍 Controladores — tiempo activo</div>
            {statsControladores.map((ctrl,i)=>(
              <div key={ctrl.id||ctrl.nombre} style={{display:"flex",alignItems:"center",gap:"8px",marginBottom:"10px"}}>
                <span style={{fontSize:"0.8rem",fontWeight:800,color:"#4b5563",minWidth:"18px"}}>{i+1}</span>
                <div style={{flex:1,fontWeight:600,fontSize:"0.85rem",color:"#e5e7eb"}}>{ctrl.nombre}</div>
                <div style={{textAlign:"right"}}>
                  <div style={{fontSize:"0.78rem",color:"#06b6d4",fontWeight:700}}>{ctrl.count} pedidos</div>
                  {ctrl.tiempoActivoMin>0&&<div style={{fontSize:"0.68rem",color:"#10b981",fontWeight:700}}>⏱ {fmtMin(ctrl.tiempoActivoMin)} activo</div>}
                </div>
              </div>
            ))}
            <div style={{fontSize:"0.58rem",color:"#374151",marginTop:"6px",borderTop:"1px solid #1a1f2e",paddingTop:"6px"}}>* Tiempo estimado: activo mientras había escaneos bajo control. Pausas ≥ {UMBRAL_ACTIVO_MIN} min excluidas.</div>
          </div>
        )}

        {/* ── Actividad por hora ── */}
        {actPorHora.length>0&&(
          <div style={{...S.card,padding:"1rem",marginBottom:"0.75rem"}}>
            <div style={{color:"#38bdf8",fontSize:"0.7rem",fontWeight:700,textTransform:"uppercase",letterSpacing:".06em",marginBottom:"10px"}}>⏱ Actividad por hora</div>
            <div style={{display:"flex",alignItems:"flex-end",gap:"3px",height:"64px"}}>
              {actPorHora.map(h=>{
                const maxH=Math.max(...actPorHora.map(x=>x.count));
                const pctH=maxH>0?Math.round(h.count/maxH*100):0;
                return(
                  <div key={h.h} style={{flex:1,display:"flex",flexDirection:"column",alignItems:"center",gap:"2px"}}>
                    <div style={{width:"100%",height:Math.max(3,pctH*0.58)+"px",background:"#38bdf8",borderRadius:"2px 2px 0 0"}}/>
                    <div style={{fontSize:"8px",color:"#4b5563"}}>{h.h}h</div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ── Log detallado — para cámaras ── */}
        <div style={{...S.card,padding:"1rem"}}>
          <div style={{display:"flex",alignItems:"center",gap:"8px",marginBottom:"10px",flexWrap:"wrap"}}>
            <div style={{color:"#a78bfa",fontSize:"0.7rem",fontWeight:700,textTransform:"uppercase",letterSpacing:".06em",flex:1}}>🎥 Log de armados</div>
            <div style={{display:"flex",gap:"4px",flexWrap:"wrap"}}>
              <button onClick={()=>setStatsFilArm("TODOS")} style={{...S.btnSm(statsFilArm==="TODOS"),padding:"2px 8px",fontSize:"0.68rem"}}>Todos</button>
              {statsPerArmador.map(a=><button key={a.nombre} onClick={()=>setStatsFilArm(a.nombre)} style={{...S.btnSm(statsFilArm===a.nombre),padding:"2px 8px",fontSize:"0.68rem"}}>{a.nombre}</button>)}
            </div>
          </div>
          <div style={{display:"flex",flexDirection:"column",gap:"4px",maxHeight:"400px",overflowY:"auto"}}>
            {logDetalle.map((a,i)=>(
              <div key={a.id||i} style={{display:"flex",gap:"8px",alignItems:"flex-start",padding:"5px 6px",borderRadius:"6px",background:i%2===0?"#0d1020":"transparent"}}>
                <div style={{flexShrink:0,minWidth:"42px"}}>
                  <div style={{fontFamily:"monospace",fontSize:"0.78rem",color:"#6366f1",fontWeight:700}}>{fmtHora(a.ts)}</div>
                  {statsDesde!==statsHasta&&<div style={{fontSize:"0.6rem",color:"#4b5563"}}>{a.fecha}</div>}
                </div>
                <div style={{flex:1,minWidth:0}}>
                  <div style={{fontSize:"0.78rem",color:"#e5e7eb",fontWeight:600,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{a.direccion||a.nroOrdenTN||a.envioId}</div>
                  <div style={{display:"flex",gap:"8px",marginTop:"1px",flexWrap:"wrap"}}>
                    {a.esColecta&&<span style={{fontSize:"0.65rem",color:"#a78bfa",fontWeight:700}}>📋 Colecta</span>}
                    {a.nroOrdenTN&&<span style={{fontSize:"0.65rem",color:"#7dd3fc"}}>#{a.nroOrdenTN}</span>}
                    {a.logistica&&<span style={{fontSize:"0.65rem",color:"#4b5563"}}>{a.logistica}</span>}
                    {a.bultos>1&&<span style={{fontSize:"0.65rem",color:"#f59e0b"}}>{a.bultos}b</span>}
                    {a.esEdicion&&<span style={{fontSize:"0.65rem",color:"#f59e0b",fontWeight:700}}>✏ edit</span>}
                  </div>
                </div>
                <div style={{fontSize:"0.72rem",color:"#a78bfa",fontWeight:600,flexShrink:0}}>{a.armadorNombre}</div>
              </div>
            ))}
            {logDetalle.length===0&&<div style={{color:"#4b5563",fontSize:"0.78rem",textAlign:"center",padding:"1rem"}}>Sin registros para este filtro</div>}
          </div>
        </div>
      </>);
      })()}
    </div>
  );
}

function imprimirEtiquetas(envio,lc){
  const bultos=envio.bultos||1;
  const esFlex=envio.origen==="ML";
  const notas=envio.notasOrden||envio.notasCliente||"";
  const css='@page{size:102mm 152mm;margin:4mm;}body{margin:0;padding:0;font-family:Arial,sans-serif;}@media print{button{display:none!important;}}.label{width:92mm;height:144mm;overflow:hidden;border:2.5px solid #333;border-radius:2px;padding:4mm 5mm;margin:0 auto;box-sizing:border-box;display:flex;flex-direction:column;page-break-after:always;}.header{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:3mm;}.log-name{font-size:15pt;font-weight:900;color:#111;line-height:1;}.bulto-right{text-align:right;}.bulto-num{font-size:28pt;font-weight:900;color:#333;line-height:1;}.bulto-sub{font-size:10pt;color:#666;}.sep{border-top:0.5px solid #ccc;margin-bottom:3mm;}.dir{font-size:13pt;font-weight:700;color:#111;margin-bottom:1.6mm;line-height:1.2;}.zona{font-size:11pt;color:#555;margin-bottom:1.6mm;}.cliente{font-size:12pt;font-weight:700;color:#222;margin-bottom:1mm;}.tel{font-size:11pt;color:#555;margin-bottom:1.6mm;}.notas{font-size:10pt;color:#666;font-style:italic;border-left:1.5px solid #ccc;padding-left:3mm;margin-bottom:2mm;line-height:1.3;}.qr-area{display:flex;flex-direction:column;align-items:center;margin:3mm 0 1mm;}.qr-area canvas,.qr-area img{width:44mm!important;height:44mm!important;}.qr-num{font-size:12pt;font-weight:700;color:#333;text-align:center;margin-top:1mm;}.seguimiento{font-family:monospace;font-size:10pt;color:#555;margin:2mm 0;word-break:break-all;}.footer{display:flex;justify-content:space-between;align-items:flex-end;margin-top:auto;padding-top:2mm;border-top:0.5px solid #eee;}.turno{display:inline-block;background:#f0f0f0;padding:1mm 4mm;border-radius:2mm;font-size:12pt;font-weight:700;color:#333;}.fecha{font-size:10pt;color:#666;margin-top:1mm;}.cobrar{font-size:13pt;font-weight:700;color:#b45309;text-align:right;}.label:last-child{page-break-after:auto;}';
  const etqs=Array.from({length:bultos},(_,i)=>`
    <div class="label" id="label${i}">
      <div class="header">
        <div class="log-name">${envio.trans||"Sin asignar"}</div>
        <div class="bulto-right">
          <div class="bulto-num">${i+1}/${bultos}</div>
          <div class="bulto-sub">bulto${bultos>1?"s":""}</div>
        </div>
      </div>
      <div class="sep"></div>
      <div class="dir">${envio.direccion||""}</div>
      <div class="zona">${[envio.localidad,envio.partido].filter(Boolean).join(" · ")}${envio.cp?" · CP "+envio.cp:""}</div>
      ${envio.clienteNombre?'<div class="cliente">'+envio.clienteNombre+'</div>':""}
      ${envio.telefono?'<div class="tel">📞 '+envio.telefono+'</div>':""}
      ${notas?'<div class="notas">'+notas+'</div>':""}
      ${!esFlex&&(envio.nroOrdenTN||envio.id)?'<div class="qr-area"><div id="qr'+i+'"></div><div class="qr-num">'+(envio.nroOrdenTN?"#"+envio.nroOrdenTN:envio.id)+'</div></div>':""}
      ${esFlex&&envio.nroSeguimiento?'<div class="seguimiento">'+envio.nroSeguimiento+'</div>':""}
      <div class="footer">
        <div>
          ${envio.turno?'<div class="turno">'+envio.turno+'</div>':""}
          ${envio.fecha?'<div class="fecha">'+envio.fecha+'</div>':""}
        </div>
        <div>
          ${envio.cobranza?'<div class="cobrar">Cobrar $'+Number(envio.cobranza).toLocaleString("es-AR")+'</div>':""}
        </div>
      </div>
    </div>`).join("");
  const qrInits=!esFlex&&(envio.nroOrdenTN||envio.id)
    ?Array.from({length:bultos},(_,i)=>'new QRCode(document.getElementById("qr'+i+'"),{text:"'+(envio.nroOrdenTN||envio.id)+'",width:180,height:180,colorDark:"#000",colorLight:"#fff"});').join("")
    :"";
  const html=`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Etiquetas</title>
<script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"><\/script>
<style>${css}</style>
</head><body>${etqs}
<script>window.onload=function(){${qrInits}setTimeout(function(){window.print();},400);};<\/script>
</body></html>`;
  const w=window.open("","_blank");
  if(!w){alert("Permite ventanas emergentes.");return;}
  w.document.write(html);w.document.close();
}

// Rótulo 102x152 mm para envíos por transporte: un rótulo por bulto. Destinatario = dirección del PEDIDO (cliente).
// A sucursal: no se muestra calle y número, solo localidad/ciudad/provincia/CP. A domicilio: se muestra la calle.
// opts: {bultos:N (cantidad total, por defecto la del envío), lista:[2] (solo esos bultos)}. Cada rótulo lleva un QR de bulto ("41514-B2-3") para escanear en Salida.
function imprimirRotulosTransporte(envio,opts={}){
  const t=envio.envioTransporte;
  if(!t){alert("Este envío no es de tipo transporte.");return;}
  const bultos=Math.max(1,opts.bultos||envio.bultos||1);
  const lista=(opts.lista&&opts.lista.length)?opts.lista:Array.from({length:bultos},(_,i)=>i+1);
  const qrBase=String(envio.nroOrdenTN||envio.nroSeguimiento||envio.id||"");
  const esc=x=>String(x??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  const U=x=>esc(String(x||"").toUpperCase());
  const d=t.destino||{};
  const aSucursal=t.entrega!=="domicilio";
  const lim=x=>String(x||"").replace(/\s+/g," ").trim();
  const grande=lim(d.localidad)||lim(d.ciudad);
  const sub=[(lim(d.ciudad)&&lim(d.ciudad).toLowerCase()!==grande.toLowerCase())?lim(d.ciudad):"",lim(d.provincia)].filter(Boolean).join(", ");
  const nro=envio.nroOrdenTN||envio.id;
  const css='@page{size:102mm 152mm;margin:0;}*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact;}body{margin:0;font-family:Arial,Helvetica,sans-serif;color:#000;}.r{width:102mm;height:152mm;border:2.5mm solid #000;display:flex;flex-direction:column;page-break-after:always;overflow:hidden;}.r:last-child{page-break-after:auto;}.top{background:#000;color:#fff;display:flex;justify-content:space-between;padding:2.2mm 4mm;font-size:9pt;letter-spacing:.3mm;font-weight:700;}.dest{padding:3mm 4mm 2mm;text-align:center;border-bottom:.8mm solid #000;}.lbl{font-size:8pt;letter-spacing:.6mm;font-weight:700;}.nom{font-size:21pt;font-weight:800;line-height:1.1;margin-top:1mm;word-break:break-word;}.tel{font-size:9pt;margin-top:1mm;}.mid{flex:1;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;padding:2mm 4mm;border-bottom:.8mm solid #000;}.chip{border:.8mm solid #000;padding:.6mm 4mm;font-size:12pt;font-weight:800;letter-spacing:.5mm;}.calle{font-size:17pt;font-weight:800;margin-top:2.5mm;line-height:1.1;word-break:break-word;}.loc{font-size:24pt;font-weight:800;line-height:1.1;margin-top:2.5mm;word-break:break-word;}.prov{font-size:15pt;font-weight:700;margin-top:1.5mm;}.tr{padding:2mm 4mm;border-bottom:.8mm solid #000;display:flex;align-items:center;justify-content:space-between;gap:3mm;}.tr .tx{flex:1;text-align:center;}.tr img{width:21mm;height:21mm;flex:none;image-rendering:pixelated;}.trn{font-size:20pt;font-weight:800;line-height:1.1;}.bul{background:#000;color:#fff;text-align:center;padding:2mm 0 3mm;}.bn{font-size:30pt;font-weight:800;line-height:1;}';
  const etqs=lista.map(nb=>{const i=nb-1;return`
    <div class="r">
      <div class="top"><span>UMPAPEL DISTRIBUIDORA</span><span>PEDIDO ${U(nro)}</span></div>
      <div class="dest"><div class="lbl">DESTINATARIO</div><div class="nom">${U(envio.clienteNombre)}</div>${envio.telefono?'<div class="tel">Tel: '+esc(envio.telefono)+'</div>':""}</div>
      <div class="mid">
        <div class="chip">${aSucursal?"A SUCURSAL":"A DOMICILIO"}</div>
        ${!aSucursal&&d.direccion?'<div class="calle">'+U(d.direccion)+'</div>':""}
        <div class="loc">${U(grande)}</div>
        <div class="prov">${U(sub)}${d.cp?" · ("+esc(d.cp)+")":""}</div>
      </div>
      <div class="tr"><div class="tx"><div class="lbl">TRANSPORTE</div><div class="trn">${U(t.nombre)}</div></div><img src="${qrDataURL(bultos>1?qrBase+"-B"+nb+"-"+bultos:qrBase,4)}" alt="QR"></div>
      <div class="bul"><div class="lbl">BULTO</div><div class="bn">${bultos>1?nb+" DE "+bultos:"1"}</div></div>
    </div>`;}).join("");
  const html=`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Rótulos transporte</title><style>${css}</style></head><body>${etqs}</body></html>`;
  imprimirHtmlOculto(html);
}

// Imprime sólo las etiquetas de los bultos adicionales (2..N) — se llama automáticamente en expedición
function imprimirEtiquetasExtra(envio,lc){
  const bultos=envio.bultos||1;
  if(bultos<=1)return;
  const esFlex=envio.origen==="ML";
  const notas=envio.notasOrden||envio.notasCliente||"";
  const css='@page{size:102mm 152mm;margin:4mm;}body{margin:0;padding:0;font-family:Arial,sans-serif;}@media print{button{display:none!important;}}.label{width:92mm;height:144mm;overflow:hidden;border:2.5px solid #333;border-radius:2px;padding:4mm 5mm;margin:0 auto;box-sizing:border-box;display:flex;flex-direction:column;page-break-after:always;}.header{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:3mm;}.log-name{font-size:15pt;font-weight:900;color:#111;line-height:1;}.bulto-right{text-align:right;}.bulto-num{font-size:28pt;font-weight:900;color:#333;line-height:1;}.bulto-sub{font-size:10pt;color:#666;}.sep{border-top:0.5px solid #ccc;margin-bottom:3mm;}.dir{font-size:13pt;font-weight:700;color:#111;margin-bottom:1.6mm;line-height:1.2;}.zona{font-size:11pt;color:#555;margin-bottom:1.6mm;}.cliente{font-size:12pt;font-weight:700;color:#222;margin-bottom:1mm;}.tel{font-size:11pt;color:#555;margin-bottom:1.6mm;}.notas{font-size:10pt;color:#666;font-style:italic;border-left:1.5px solid #ccc;padding-left:3mm;margin-bottom:2mm;line-height:1.3;}.qr-area{display:flex;flex-direction:column;align-items:center;margin:3mm 0 1mm;}.qr-area canvas,.qr-area img{width:44mm!important;height:44mm!important;}.qr-num{font-size:12pt;font-weight:700;color:#333;text-align:center;margin-top:1mm;}.seguimiento{font-family:monospace;font-size:10pt;color:#555;margin:2mm 0;word-break:break-all;}.footer{display:flex;justify-content:space-between;align-items:flex-end;margin-top:auto;padding-top:2mm;border-top:0.5px solid #eee;}.turno{display:inline-block;background:#f0f0f0;padding:1mm 4mm;border-radius:2mm;font-size:12pt;font-weight:700;color:#333;}.fecha{font-size:10pt;color:#666;margin-top:1mm;}.cobrar{font-size:13pt;font-weight:700;color:#b45309;text-align:right;}.label:last-child{page-break-after:auto;}';
  const etqs=Array.from({length:bultos-1},(_,i)=>{
    const nb=i+2;
    return`<div class="label" id="label${i}">
      <div class="header">
        <div class="log-name">${envio.trans||"Sin asignar"}</div>
        <div class="bulto-right">
          <div class="bulto-num">${nb}/${bultos}</div>
          <div class="bulto-sub">bultos</div>
        </div>
      </div>
      <div class="sep"></div>
      <div class="dir">${envio.direccion||""}</div>
      <div class="zona">${[envio.localidad,envio.partido].filter(Boolean).join(" · ")}${envio.cp?" · CP "+envio.cp:""}</div>
      ${envio.clienteNombre?'<div class="cliente">'+envio.clienteNombre+'</div>':""}
      ${envio.telefono?'<div class="tel">📞 '+envio.telefono+'</div>':""}
      ${notas?'<div class="notas">'+notas+'</div>':""}
      ${!esFlex&&(envio.nroOrdenTN||envio.id)?'<div class="qr-area"><div id="qr'+i+'"></div><div class="qr-num">'+(envio.nroOrdenTN?"#"+envio.nroOrdenTN:envio.id)+'</div></div>':""}
      ${esFlex&&envio.nroSeguimiento?'<div class="seguimiento">'+envio.nroSeguimiento+'</div>':""}
      <div class="footer">
        <div>
          ${envio.turno?'<div class="turno">'+envio.turno+'</div>':""}
          ${envio.fecha?'<div class="fecha">'+envio.fecha+'</div>':""}
        </div>
        <div>
          ${envio.cobranza?'<div class="cobrar">Cobrar $'+Number(envio.cobranza).toLocaleString("es-AR")+'</div>':""}
        </div>
      </div>
    </div>`;
  }).join("");
  const qrInits=!esFlex&&(envio.nroOrdenTN||envio.id)
    ?Array.from({length:bultos-1},(_,i)=>'new QRCode(document.getElementById("qr'+i+'"),{text:"'+(envio.nroOrdenTN||envio.id)+'",width:180,height:180,colorDark:"#000",colorLight:"#fff"});').join("")
    :"";
  const html=`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Etiquetas adicionales</title>
<script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"><\/script>
<style>${css}</style>
</head><body>${etqs}
<script>window.onload=function(){${qrInits}setTimeout(function(){window.print();},400);};<\/script>
</body></html>`;
  const w=window.open("","_blank");
  if(!w){alert("Permití ventanas emergentes para imprimir.");return;}
  w.document.write(html);w.document.close();
}

function ScrollTop(){
  const [vis,setVis]=useState(false);
  useEffect(()=>{
    const h=()=>setVis(window.scrollY>350);
    window.addEventListener("scroll",h,{passive:true});
    return()=>window.removeEventListener("scroll",h);
  },[]);
  if(!vis)return null;
  return(
    <button
      onClick={()=>window.scrollTo({top:0,behavior:"smooth"})}
      title="Volver arriba"
      style={{position:"fixed",bottom:"28px",right:"20px",zIndex:200,width:"40px",height:"40px",borderRadius:"50%",background:"#6366f1",border:"none",color:"white",fontSize:"18px",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",boxShadow:"0 4px 16px rgba(99,102,241,0.5)",opacity:0.9}}
    >↑</button>
  );
}



// ════════════════════════════════════════════════════════════════════
// TAB OTROS PEDIDOS — retiro_deposito / courier / a_convenir
// ════════════════════════════════════════════════════════════════════
// TAB PENDIENTES — alertas operativas para colaboradores
// ════════════════════════════════════════════════════════════════════
function TabPendientes({envios=[],otrosPedidos=[],esAdmin=false,configExpedicion={},setConfigExpedicion=()=>{},setEnvios=()=>{}}){
  const cfg=configExpedicion.pendientesDiasConfig||{};
  const diasRetiros    =cfg.retiros     ??7;
  const diasFechaPasada=cfg.fechaPasada ??7;
  const diasSinAsignar =cfg.sinAsignar  ??7;
  const diasSinempaquetar=cfg.sinempaquetar??7;

  const [expandidos,setExpandidos]=useState({});
  const [forzando,setForzando]=useState(null); // id del envio siendo forzado
  const toggle=(k)=>setExpandidos(p=>({...p,[k]:!p[k]}));

  const hoy=fechaHoy();
  const diasAtras=(n)=>{const d=new Date(hoy+"T00:00:00");d.setDate(d.getDate()-n);return d.toISOString().split("T")[0];};
  const diasDesde=(fv)=>{
    if(!fv)return 0;
    const d1=new Date(fv+"T00:00:00");const d2=new Date(hoy+"T00:00:00");
    return Math.floor((d2-d1)/(1000*60*60*24));
  };
  const setCfgKey=(key,val)=>setConfigExpedicion(p=>({
    ...p,pendientesDiasConfig:{...(p.pendientesDiasConfig||{}), [key]:Math.max(0,parseInt(val)||0)}
  }));

  // 1. Retiros vencidos en depósito
  const retirosVencidos=otrosPedidos.filter(p=>
    p.tipoOtro==="retiro_deposito"&&
    !["archivado","cancelado","convertido_a_ump","despachado"].includes(p.estado)&&
    (p.fechaVenta||"")<=diasAtras(diasRetiros)
  );

  // 2. Envíos con fecha pasada sin despachar (más de N días vencidos)
  const fechaPasada=envios.filter(e=>
    e.fecha&&e.trans&&!e.despachado&&e.estado!=="cancelado"&&
    e.fecha<=diasAtras(diasFechaPasada)
  );

  // 3. Sin asignar hace mucho
  const sinAsignarViejos=envios.filter(e=>
    !e.trans&&e.estado!=="cancelado"&&e.origen!=="ML"&&
    (e.fechaVenta||e.fecha||"")<=diasAtras(diasSinAsignar)
  );

  // 4. Otros pedidos sin empaquetar hace mucho (estado pendiente)
  const otrosSinEmpaquetar=otrosPedidos.filter(p=>
    p.estado==="pendiente"&&(p.fechaVenta||"")<=diasAtras(diasSinempaquetar)
  );

  // 5. Devoluciones pendientes
  const devoluciones=envios.filter(e=>e.devolucionPendiente===true);

  // 6. Sin pago (preparados/asignados)
  const sinPagoEnvios=envios.filter(e=>
    e.pagoEstado==="pendiente"&&e.trans&&!e.despachado&&e.estado!=="cancelado"
  );
  const sinPagoOtros=otrosPedidos.filter(p=>
    p.pagoEstado==="pendiente"&&["en_expedicion","por_preparar","preparado"].includes(p.estado)
  );
  const sinPago=[...sinPagoEnvios,...sinPagoOtros.map(p=>({...p,_isOtro:true}))];

  // 7. Enviados sin pago (otrosPedidos en estado enviado con deuda)
  const enviadosSinPago=otrosPedidos.filter(p=>
    p.estado==="enviado"&&p.pagoEstado==="pendiente"
  );

  const totalAlertas=retirosVencidos.length+fechaPasada.length+sinAsignarViejos.length+
    otrosSinEmpaquetar.length+devoluciones.length+sinPago.length+enviadosSinPago.length;

  const forzarDespacho=async(e)=>{
    if(forzando)return;
    if(!confirm(`¿Forzar despacho del envío #${e.nroOrdenTN||e.id.slice(-6)} (${e.clienteNombre||e.direccion})?\nSe marcará como despachado sin pasar por Tab Salida.`))return;
    setForzando(e.id);
    try{
      const ts=new Date().toISOString();
      await updateDoc(doc(db,"envios",e.id),{
        despachado:true,
        despachoTs:ts,
        despachado_forzado:true,
      });
      // Actualización optimista: refleja el cambio de inmediato sin esperar al onSnapshot
      setEnvios(p=>p.map(x=>x.id===e.id?{...x,despachado:true,despachoTs:ts,despachado_forzado:true}:x));
    }catch(err){console.error("forzarDespacho",err);alert("Error al forzar despacho");}
    setForzando(null);
  };

  const S2={
    card:{background:"#0f1420",border:"1px solid #1a1f2e",borderRadius:"12px",marginBottom:"10px",overflow:"hidden"},
    header:{display:"flex",alignItems:"center",gap:"10px",padding:"12px 16px",cursor:"pointer",userSelect:"none"},
    icon:{width:"32px",height:"32px",borderRadius:"8px",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0,fontSize:"15px"},
    body:{borderTop:"1px solid #1a1f2e"},
    row:{display:"flex",alignItems:"center",gap:"8px",padding:"9px 16px",borderBottom:"1px solid #0f1420",flexWrap:"wrap"},
    nro:{fontWeight:700,fontSize:"0.82rem",color:"#7dd3fc",whiteSpace:"nowrap"},
    nombre:{flex:1,fontSize:"0.8rem",color:"#e5e7eb",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",minWidth:0},
    meta:{fontSize:"0.72rem",color:"#6b7280",whiteSpace:"nowrap"},
    tag:(bg,c)=>({padding:"2px 7px",borderRadius:"4px",fontSize:"0.68rem",fontWeight:600,background:bg,color:c,whiteSpace:"nowrap"}),
    link:{fontSize:"0.7rem",color:"#6b7280",textDecoration:"none",whiteSpace:"nowrap",display:"flex",alignItems:"center",gap:"2px"},
    empty:{padding:"12px 16px",fontSize:"0.78rem",color:"#374151",fontStyle:"italic"},
  };

  const badgeRojo=(n)=>n>0?<span style={{background:"#450a0a",color:"#f87171",borderRadius:"10px",padding:"1px 8px",fontSize:"0.68rem",fontWeight:700}}>{n}</span>:<span style={{background:"#1a1f2e",color:"#4b5563",borderRadius:"10px",padding:"1px 8px",fontSize:"0.68rem",fontWeight:600}}>0</span>;
  const badgeAmbar=(n)=>n>0?<span style={{background:"#1c1500",color:"#fbbf24",borderRadius:"10px",padding:"1px 8px",fontSize:"0.68rem",fontWeight:700}}>{n}</span>:<span style={{background:"#1a1f2e",color:"#4b5563",borderRadius:"10px",padding:"1px 8px",fontSize:"0.68rem",fontWeight:600}}>0</span>;
  const chevron=(k)=><span style={{color:"#4b5563",fontSize:"11px",transition:"transform .15s",display:"inline-block",transform:expandidos[k]?"rotate(180deg)":"none"}}>▼</span>;

  // Input de umbral por categoría (solo admin)
  const UmbralInput=({cfgKey,valor})=>esAdmin?(
    <span onClick={ev=>ev.stopPropagation()} style={{display:"flex",alignItems:"center",gap:"4px",fontSize:"0.68rem",color:"#6b7280",flexShrink:0}}>
      <input type="number" min="0" max="90" value={valor}
        onChange={ev=>setCfgKey(cfgKey,ev.target.value)}
        style={{width:"38px",background:"#0a0e1a",border:"1px solid #374151",borderRadius:"4px",color:"#e5e7eb",fontSize:"0.68rem",padding:"1px 4px",textAlign:"center"}}/>
      d
    </span>
  ):null;

  const CardHeader=({id,icon,iconBg,title,subtitle,badge,cfgKey,diasVal})=>(
    <div style={S2.header} onClick={()=>toggle(id)}>
      <div style={{...S2.icon,background:iconBg}}>{icon}</div>
      <div style={{flex:1,minWidth:0}}>
        <div style={{fontSize:"0.88rem",fontWeight:700,color:"#e5e7eb"}}>{title}</div>
        <div style={{fontSize:"0.7rem",color:"#6b7280",marginTop:"1px"}}>{subtitle}</div>
      </div>
      {cfgKey&&<UmbralInput cfgKey={cfgKey} valor={diasVal}/>}
      {badge}
      {chevron(id)}
    </div>
  );

  const LinkTN=({url})=>url?<a href={url} target="_blank" rel="noreferrer" style={S2.link}>TN ↗</a>:null;

  return(
    <div style={{padding:"1rem",maxWidth:"860px",margin:"0 auto"}}>
      {/* Header */}
      <div style={{display:"flex",alignItems:"center",gap:"10px",marginBottom:"1rem",flexWrap:"wrap"}}>
        <span style={{fontWeight:800,fontSize:"1rem",color:"#e5e7eb"}}>⚠️ Pendientes</span>
        {totalAlertas>0
          ?<span style={{background:"#450a0a",color:"#f87171",borderRadius:"12px",padding:"2px 10px",fontSize:"0.75rem",fontWeight:700}}>{totalAlertas} alertas</span>
          :<span style={{background:"#041f14",color:"#34d399",borderRadius:"12px",padding:"2px 10px",fontSize:"0.75rem",fontWeight:700}}>✓ Sin alertas</span>
        }
        {esAdmin&&<span style={{marginLeft:"auto",fontSize:"0.68rem",color:"#4b5563"}}>Umbrales configurables por categoría ↓</span>}
      </div>

      {/* 1. Retiros vencidos */}
      <div style={S2.card}>
        <CardHeader id="retiros" icon="🏪" iconBg="#1c0a0a" title="Retiros vencidos en depósito"
          subtitle={`Sin retirar hace más de ${diasRetiros} días`} badge={badgeRojo(retirosVencidos.length)}
          cfgKey="retiros" diasVal={diasRetiros}/>
        {expandidos.retiros&&<div style={S2.body}>
          {retirosVencidos.length===0?<div style={S2.empty}>Sin retiros vencidos.</div>
            :retirosVencidos.map(p=>(
              <div key={p.id} style={S2.row}>
                <span style={S2.nro}>#{p.nroOrdenTN}</span>
                <span style={S2.nombre}>{p.clienteNombre}</span>
                <span style={S2.tag(p.pagoEstado==="pagado"?"#041f14":"#1c0505",p.pagoEstado==="pagado"?"#34d399":"#f87171")}>{p.pagoEstado==="pagado"?"Pagado":"Sin pago"}</span>
                <span style={S2.meta}>hace {diasDesde(p.fechaVenta)}d</span>
                <LinkTN url={p.linkTN}/>
              </div>
            ))}
        </div>}
      </div>

      {/* 2. Fecha pasada sin despachar */}
      <div style={S2.card}>
        <CardHeader id="fechapasada" icon="📅" iconBg="#1c0a0a" title="Fecha pasada sin despachar"
          subtitle={`Asignados con fecha vencida hace más de ${diasFechaPasada} días`} badge={badgeRojo(fechaPasada.length)}
          cfgKey="fechaPasada" diasVal={diasFechaPasada}/>
        {expandidos.fechapasada&&<div style={S2.body}>
          {fechaPasada.length===0?<div style={S2.empty}>Sin envíos con fecha vencida.</div>
            :fechaPasada.map(e=>(
              <div key={e.id} style={S2.row}>
                <span style={S2.nro}>#{e.nroOrdenTN||e.id.slice(-6)}</span>
                <span style={S2.nombre}>{e.clienteNombre||e.direccion}</span>
                <span style={S2.tag("#1a1f2e","#9ca3af")}>{e.trans}</span>
                <span style={S2.meta}>venc. {e.fecha} · hace {diasDesde(e.fecha)}d</span>
                {e.linkTN&&<LinkTN url={e.linkTN}/>}
                {esAdmin&&(
                  <button
                    onClick={()=>forzarDespacho(e)}
                    disabled={forzando===e.id}
                    style={{padding:"2px 8px",borderRadius:"5px",border:"none",background:"#1c0a0a",color:"#f87171",fontSize:"0.68rem",fontWeight:600,cursor:"pointer",whiteSpace:"nowrap"}}>
                    {forzando===e.id?"…":"Forzar despacho"}
                  </button>
                )}
              </div>
            ))}
        </div>}
      </div>

      {/* 3. Sin asignar hace mucho */}
      <div style={S2.card}>
        <CardHeader id="sinasignar" icon="⏳" iconBg="#1c1500" title="Sin asignar logística"
          subtitle={`Entraron hace más de ${diasSinAsignar} días sin logística`} badge={badgeAmbar(sinAsignarViejos.length)}
          cfgKey="sinAsignar" diasVal={diasSinAsignar}/>
        {expandidos.sinasignar&&<div style={S2.body}>
          {sinAsignarViejos.length===0?<div style={S2.empty}>Sin envíos sin asignar viejos.</div>
            :sinAsignarViejos.map(e=>(
              <div key={e.id} style={S2.row}>
                <span style={S2.nro}>#{e.nroOrdenTN||e.id.slice(-6)}</span>
                <span style={S2.nombre}>{e.clienteNombre||e.direccion}</span>
                <span style={S2.tag("#1a1f2e","#9ca3af")}>{e.origen}</span>
                <span style={S2.meta}>hace {diasDesde(e.fechaVenta||e.fecha)}d</span>
                {e.linkTN&&<LinkTN url={e.linkTN}/>}
              </div>
            ))}
        </div>}
      </div>

      {/* 4. Otros sin empaquetar */}
      <div style={S2.card}>
        <CardHeader id="sinempaquetar" icon="📦" iconBg="#1c1500" title="Otros pedidos sin empaquetar"
          subtitle={`TN no los empaquetó en más de ${diasSinempaquetar} días`} badge={badgeAmbar(otrosSinEmpaquetar.length)}
          cfgKey="sinempaquetar" diasVal={diasSinempaquetar}/>
        {expandidos.sinempaquetar&&<div style={S2.body}>
          {otrosSinEmpaquetar.length===0?<div style={S2.empty}>Sin pedidos en espera.</div>
            :otrosSinEmpaquetar.map(p=>(
              <div key={p.id} style={S2.row}>
                <span style={S2.nro}>#{p.nroOrdenTN}</span>
                <span style={S2.nombre}>{p.clienteNombre}</span>
                <span style={S2.tag("#1a1f2e","#9ca3af")}>{p.tipoOtro==="retiro_deposito"?"Retiro":p.tipoOtro==="a_convenir"?"A convenir":"Courier"}</span>
                <span style={S2.meta}>hace {diasDesde(p.fechaVenta)}d</span>
                <LinkTN url={p.linkTN}/>
              </div>
            ))}
        </div>}
      </div>

      {/* 5. Devoluciones pendientes */}
      <div style={S2.card}>
        <CardHeader id="devoluciones" icon="↩" iconBg="#1c0a0a" title="Devoluciones pendientes"
          subtitle="Cancelados post-despacho sin registrar devolución" badge={badgeRojo(devoluciones.length)}/>
        {expandidos.devoluciones&&<div style={S2.body}>
          {devoluciones.length===0?<div style={S2.empty}>Sin devoluciones pendientes.</div>
            :devoluciones.map(e=>(
              <div key={e.id} style={S2.row}>
                <span style={S2.nro}>#{e.nroOrdenTN||e.id.slice(-6)}</span>
                <span style={S2.nombre}>{e.clienteNombre||e.direccion}</span>
                <span style={S2.tag("#1a1f2e","#9ca3af")}>{e.trans}</span>
                <span style={S2.meta}>{e.despachoTs?e.despachoTs.slice(0,10):""}</span>
                {e.linkTN&&<LinkTN url={e.linkTN}/>}
              </div>
            ))}
        </div>}
      </div>

      {/* 6. Sin pago (preparados/asignados) */}
      <div style={S2.card}>
        <CardHeader id="sinpago" icon="💸" iconBg="#1c1500" title="Sin pago — preparados/asignados"
          subtitle="Listos para despachar pero sin pago confirmado" badge={badgeAmbar(sinPago.length)}/>
        {expandidos.sinpago&&<div style={S2.body}>
          {sinPago.length===0?<div style={S2.empty}>Sin pedidos con pago pendiente.</div>
            :sinPago.map(e=>(
              <div key={e.id} style={S2.row}>
                <span style={S2.nro}>#{e.nroOrdenTN||e.id.slice(-6)}</span>
                <span style={S2.nombre}>{e.clienteNombre||e.direccion}</span>
                {e._isOtro
                  ?<span style={S2.tag("#0c1a40","#7dd3fc")}>Otro</span>
                  :<span style={S2.tag("#1a1f2e","#9ca3af")}>{e.trans}</span>
                }
                {e.importeOrden>0&&<span style={S2.meta}>${Number(e.importeOrden||getTarifaLog(e)).toLocaleString("es-AR")}</span>}
                {e.linkTN&&<LinkTN url={e.linkTN}/>}
              </div>
            ))}
        </div>}
      </div>

      {/* 7. Enviados sin pago */}
      <div style={S2.card}>
        <CardHeader id="enviadossinpago" icon="🚚" iconBg="#0c1a40" title="Enviados sin pago"
          subtitle="Ya despachados por TN pero falta cobrar" badge={badgeAmbar(enviadosSinPago.length)}/>
        {expandidos.enviadossinpago&&<div style={S2.body}>
          {enviadosSinPago.length===0?<div style={S2.empty}>Sin enviados con pago pendiente.</div>
            :enviadosSinPago.map(p=>(
              <div key={p.id} style={S2.row}>
                <span style={S2.nro}>#{p.nroOrdenTN}</span>
                <span style={S2.nombre}>{p.clienteNombre}</span>
                <span style={S2.tag("#1a1f2e","#9ca3af")}>{(p.carrier&&p.carrier!=="Otro")?p.carrier:(p.metodEnvio||"Courier")}</span>
                {p.importeOrden>0&&<span style={S2.meta}>${Number(p.importeOrden).toLocaleString("es-AR")}</span>}
                <LinkTN url={p.linkTN}/>
              </div>
            ))}
        </div>}
      </div>

    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
function TabOtrosPedidos({otrosPedidos=[],sesion,esAdmin=false,configExpedicion={},lc={}}){
  const [filterTipo,setFilterTipo]=useState("all");
  const [filterEstado,setFilterEstado]=useState("all");
  const [buscar,setBuscar]=useState("");
  const [working,setWorking]=useState(null);
  const [converting,setConverting]=useState(null); // id del pedido a convertir
  const [convFecha,setConvFecha]=useState("");
  const [convTurno,setConvTurno]=useState("AM");
  const [convArmadorId,setConvArmadorId]=useState("");
  const [convCtrlId,setConvCtrlId]=useState("");
  const [convBultos,setConvBultos]=useState(1);
  const [convDireccion,setConvDireccion]=useState("");
  const [convPartido,setConvPartido]=useState("");
  const [convCp,setConvCp]=useState("");
  // Envío por transporte: la dirección del envío es la de despacho del transporte; la del cliente va al rótulo
  const [convTrans,setConvTrans]=useState(""); // logística a asignar al convertir (opcional)
  const logActivasConv=Object.entries(lc).filter(([,v])=>v.activa).map(([k])=>k);
  const [convTipo,setConvTipo]=useState("estandar"); // "estandar" | "transporte"
  const [convTrNombre,setConvTrNombre]=useState("");
  const [convTrEntrega,setConvTrEntrega]=useState("sucursal");
  const [convTrDir,setConvTrDir]=useState("");
  const [convTrPartido,setConvTrPartido]=useState("");
  const [convTrCp,setConvTrCp]=useState("");
  const [baseTransportes,setBaseTransportes]=useState({lista:{},clientes:{}});
  useEffect(()=>onSnapshot(doc(db,"config","transportes"),snap=>{if(snap.exists())setBaseTransportes({lista:snap.data().lista||{},clientes:snap.data().clientes||{}});},()=>{}),[]);
  const trKey=n=>String(n||"").trim().toUpperCase().replace(/[^A-Z0-9ÑÁÉÍÓÚ]+/g,"_");
  const elegirTransporte=(nombre)=>{
    setConvTrNombre(nombre);
    const t=baseTransportes.lista[trKey(nombre)];
    if(t){setConvTrDir(t.dirDespacho||"");setConvTrPartido(t.partido||"");setConvTrCp(t.cp||"");}
  };
  const armadoresConfig=configExpedicion.armadores||[];

  const TIPO_LABEL={retiro_deposito:"Retiro depósito",courier:"Courier",a_convenir:"A convenir"};
  const TIPO_COLOR={retiro_deposito:"#1D9E75",courier:"#378ADD",a_convenir:"#BA7517"};
  const TIPO_BG={retiro_deposito:"#0c2a10",courier:"#0c1a40",a_convenir:"#1a1506"};
  const ESTADO_LABEL={pendiente:"Por empaquetar",por_preparar:"En expedición",en_expedicion:"En expedición",preparado:"Preparado",enviado:"Enviado",archivado:"Archivado",despachado:"Archivado",cancelado:"Cancelado",convertido_a_ump:"Convertido UMP"};
  const ESTADO_COLOR={pendiente:"#6b7280",por_preparar:"#d97706",en_expedicion:"#d97706",preparado:"#7c3aed",enviado:"#0ea5e9",archivado:"#059669",despachado:"#059669",cancelado:"#dc2626",convertido_a_ump:"#db2777"};
  const PAGO_COLOR={pagado:"#059669",pendiente:"#dc2626",cuenta_corriente:"#7c3aed"};
  const PAGO_LABEL={pagado:"Pagado",pendiente:"Sin pago",cuenta_corriente:"Cta. Cte."};

  const activos=otrosPedidos.filter(p=>!["archivado","despachado","cancelado","convertido_a_ump"].includes(p.estado));
  const srchL=buscar.trim().toLowerCase();
  const visible=activos.filter(p=>{
    if(filterTipo!=="all"&&p.tipoOtro!==filterTipo)return false;
    if(filterEstado!=="all"){
      // backward compat: por_preparar y en_expedicion son el mismo filtro
      if(filterEstado==="en_expedicion"&&!["en_expedicion","por_preparar"].includes(p.estado))return false;
      else if(filterEstado!=="en_expedicion"&&p.estado!==filterEstado)return false;
    }
    const carrierDisplay=(p.carrier&&p.carrier!=="Otro")?p.carrier:(p.metodEnvio||"");
    if(srchL&&![p.nroOrdenTN,p.clienteNombre,p.empresa,carrierDisplay,p.direccion].some(v=>String(v||"").toLowerCase().includes(srchL)))return false;
    return true;
  });

  // Batch por carrier (solo preparados)
  const carrierGroups={};
  activos.filter(p=>p.tipoOtro==="courier"&&p.estado==="preparado").forEach(p=>{
    const c=(p.carrier&&p.carrier!=="Otro")?p.carrier:(p.metodEnvio||"Courier");
    if(!carrierGroups[c])carrierGroups[c]=[];
    carrierGroups[c].push(p);
  });
  const carriersConPreparados=Object.entries(carrierGroups);

  const avanzar=async(p)=>{
    if(working)return;
    // Manual advance solo para en_expedicion/por_preparar → preparado
    const next=(p.estado==="en_expedicion"||p.estado==="por_preparar")?"preparado":null;
    if(!next)return;
    setWorking(p.id);
    try{
      await updateDoc(doc(db,"otrosPedidos",p.id),{estado:next});
    }catch(e){console.error(e);}
    setWorking(null);
  };

  const archivar=async(p)=>{
    if(working)return;
    if(!confirm(`¿Archivar pedido #${p.nroOrdenTN}? Desaparecerá de la lista.`))return;
    setWorking(p.id);
    try{
      await updateDoc(doc(db,"otrosPedidos",p.id),{estado:"archivado",archivadoTs:new Date().toISOString()});
    }catch(e){console.error(e);}
    setWorking(null);
  };

  const cancelar=async(p)=>{
    if(!confirm(`¿Cancelar pedido #${p.nroOrdenTN}?`))return;
    await updateDoc(doc(db,"otrosPedidos",p.id),{estado:"cancelado"});
  };

  const despacharCarrier=async(carrier,peds)=>{
    if(!confirm(`¿Archivar ${peds.length} pedido${peds.length>1?"s":""} de ${carrier}? Se marcarán como archivados.`))return;
    const ts=new Date().toISOString();
    const batch=writeBatch(db);
    peds.forEach(p=>batch.update(doc(db,"otrosPedidos",p.id),{estado:"archivado",archivadoTs:ts}));
    await batch.commit();
  };

  const iniciarConversion=(p)=>{
    setConvFecha("");setConvTurno("AM");
    setConvArmadorId(p.armadorId||"");
    setConvCtrlId(p.controladorId||"");
    setConvBultos(p.bultos||1);
    setConvDireccion(p.direccion||"");
    setConvPartido(p.partido||"");
    setConvCp(p.cp||"");
    setConvTrans("");setConvTipo("estandar");setConvTrNombre("");setConvTrEntrega("sucursal");setConvTrDir("");setConvTrPartido("");setConvTrCp("");
    setConverting(p.id);
  };

  const confirmarConversion=async(p)=>{
    if(!convFecha){alert("Ingresá la fecha de entrega.");return;}
    setWorking(p.id);
    try{
      const batch=writeBatch(db);
      const armador=armadoresConfig.find(a=>a.id===convArmadorId)||null;
      const ctrl=armadoresConfig.find(a=>a.id===convCtrlId)||null;
      const nowTs=new Date().toISOString();
      // Armado: si se eligió uno nuevo usarlo; si no, preservar el existente del pedido
      const armadorFinal=armador
        ?{id:armador.id,nombre:armador.nombre}
        :p.armadorId?{id:p.armadorId,nombre:p.armadorNombre||p.armadorId}:null;
      const ctrlFinal=ctrl
        ?{id:ctrl.id,nombre:ctrl.nombre}
        :p.controladorId?{id:p.controladorId,nombre:p.controladorNombre||p.controladorId}:null;
      const armadoTsFinal=armadorFinal?(p.armadoTs||nowTs):null;
      // Dirección: usar la editada en el panel
      const dirFinal=convDireccion.trim()||p.direccion;
      const partidoFinal=convPartido.trim()||p.partido;
      const cpFinal=convCp.trim()||p.cp;
      const esTransporte=convTipo==="transporte";
      if(convTrans&&!puedeAsignar({pagoEstado:p.pagoEstado})){alert("El pedido tiene el pago pendiente: no se le puede asignar logística. Convertilo sin logística o registrá el pago antes.");setWorking(null);return;}
      if(esTransporte&&(!convTrNombre.trim()||!convTrDir.trim()||!convTrCp.trim())){alert("Completá transporte, dirección de despacho y CP del transporte.");setWorking(null);return;}
      const envioTransporte=esTransporte?{
        nombre:convTrNombre.trim().toUpperCase(),entrega:convTrEntrega,
        dirDespacho:convTrDir.trim(),partido:convTrPartido.trim(),cp:convTrCp.trim(),
        destino:{direccion:dirFinal,localidad:p.localidad||"",ciudad:p.ciudad||"",partido:partidoFinal||"",cp:cpFinal||"",provincia:p.provincia||""}
      }:null;
      const envioData={
        id:p.id,origen:"Tienda Nube",idTN:p.idTN,nroOrdenTN:p.nroOrdenTN,
        nroSeguimiento:"",linkTN:p.linkTN,linkML:"",
        clienteNombre:p.clienteNombre,telefono:p.telefono,
        direccion:esTransporte?(convTrNombre.trim().toUpperCase()+" - "+convTrDir.trim()):dirFinal,ciudad:esTransporte?"":p.ciudad,localidad:esTransporte?convTrPartido.trim():p.localidad,
        cp:esTransporte?convTrCp.trim():cpFinal,partido:esTransporte?convTrPartido.trim():partidoFinal,provincia:esTransporte?"":p.provincia,alertaDireccion:esTransporte?false:(!dirFinal||!cpFinal),
        ...(esTransporte?{envioTransporte}:{}),
        formaPago:p.formaPago,importeOrden:p.importeOrden,cobranza:null,
        notasOrden:p.notasOrden,notasCliente:p.notasCliente,datepickerRaw:"",
        fechaVenta:p.fechaVenta,fecha:convFecha,turno:convTurno,
        trans:convTrans||"",pagoEstado:p.pagoEstado,
        ...(convTrans?{asignadoPor:mkAudit(sesion)}:{}),
        // Estado de empaquetado en TN: "por_preparar" = todavía sin empaquetar; cualquier otro estado ya lo está
        tnEmpaquetado:p.estado!=="por_preparar",
        estado:convTrans?"asignado":(armadorFinal?"preparado":"sin_asignar"),
        preparado:!!armadorFinal, // boolean que usa TabSalida para marcar preparado
        tarifaLog:0,bultos:convBultos||1,cambio:null,retiro:null,
        observaciones:`Convertido de ${TIPO_LABEL[p.tipoOtro]||p.tipoOtro} #${p.nroOrdenTN}`+(esTransporte?` · Transporte ${convTrNombre.trim().toUpperCase()} (${convTrEntrega==="domicilio"?"a domicilio":"a sucursal"})`:""),
        metodEnvio:p.metodEnvio,fulfillmentId:p.fulfillmentId||null,
        convertidoDesde:p.tipoOtro,
        armadorId:armadorFinal?.id||null,
        armadorNombre:armadorFinal?.nombre||null,
        controladorId:ctrlFinal?.id||null,
        controladorNombre:ctrlFinal?.nombre||null,
        armadoTs:armadoTsFinal,
        fechaArmado:armadoTsFinal?armadoTsFinal.slice(0,10):null,
        horaArmado:armadoTsFinal?armadoTsFinal.slice(11,16):null,
      };
      batch.set(doc(db,"envios",p.id),envioData);
      batch.update(doc(db,"otrosPedidos",p.id),{estado:"convertido_a_ump"});
      await batch.commit();
      // La base de transportes se alimenta sola: transporte (con su última dirección de despacho) y el último transporte usado por cliente
      if(esTransporte){
        try{
          const k=trKey(convTrNombre),ck=mkClienteKey(p.clienteNombre);
          await setDoc(doc(db,"config","transportes"),{
            lista:{[k]:{nombre:convTrNombre.trim().toUpperCase(),dirDespacho:convTrDir.trim(),partido:convTrPartido.trim(),cp:convTrCp.trim(),ultimoUso:new Date().toISOString()}},
            ...(ck?{clientes:{[ck]:{transporte:k,entrega:convTrEntrega,ts:new Date().toISOString()}}}:{})
          },{merge:true});
        }catch(err){console.error("No se pudo guardar la base de transportes",err);}
      }
      setConverting(null);
    }catch(e){console.error(e);alert("Error: "+e.message);}
    setWorking(null);
  };

  const btnFiltro=(label,active,onClick,color="#6b7280")=>(
    <button onClick={onClick} style={{padding:"4px 12px",borderRadius:"20px",border:`1px solid ${active?color:"#374151"}`,background:active?"#1a1f2e":"transparent",color:active?color:"#6b7280",fontSize:"0.75rem",fontWeight:600,cursor:"pointer"}}>{label}</button>
  );

  const badgeEstado=(estado)=>(
    <span style={{padding:"2px 8px",borderRadius:"12px",fontSize:"0.7rem",fontWeight:600,background:ESTADO_COLOR[estado]+"22",color:ESTADO_COLOR[estado],border:`1px solid ${ESTADO_COLOR[estado]}44`}}>{ESTADO_LABEL[estado]||estado}</span>
  );
  const badgeTipo=(tipo)=>(
    <span style={{padding:"2px 8px",borderRadius:"12px",fontSize:"0.7rem",fontWeight:600,background:TIPO_COLOR[tipo]+"22",color:TIPO_COLOR[tipo],border:`1px solid ${TIPO_COLOR[tipo]}44`}}>{TIPO_LABEL[tipo]||tipo}</span>
  );
  const badgePago=(pago)=>(
    <span style={{padding:"2px 7px",borderRadius:"10px",fontSize:"0.68rem",fontWeight:600,background:PAGO_COLOR[pago]+"22",color:PAGO_COLOR[pago]}}>{PAGO_LABEL[pago]||pago}</span>
  );

  const nextLabel=(p)=>{
    // en_expedicion/por_preparar → preparado (avance manual si Tab Expedición no lo hizo)
    if(p.estado==="en_expedicion"||p.estado==="por_preparar")return"Marcar preparado";
    return null;
  };
  const nextIsPrimary=()=>false;

  return(
    <div style={{padding:"1rem",maxWidth:"860px",margin:"0 auto"}}>
      {/* Buscador */}
      <input value={buscar} onChange={e=>setBuscar(e.target.value)} placeholder="🔍 Buscar por nro, cliente, empresa..."
        style={{width:"100%",boxSizing:"border-box",padding:"7px 12px",borderRadius:"8px",background:"#0f1420",border:"1px solid #252d40",color:"#e5e7eb",fontSize:"0.82rem",marginBottom:"10px",outline:"none"}}/>
      {/* Stats */}
      <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:"8px",marginBottom:"1rem"}}>
        {[
          {label:"Activos",val:activos.length,color:"#6b7280"},
          {label:"En expedición",val:activos.filter(p=>p.estado==="en_expedicion"||p.estado==="por_preparar").length,color:"#d97706"},
          {label:"Preparados",val:activos.filter(p=>p.estado==="preparado").length,color:"#7c3aed"},
          {label:"Sin pago",val:activos.filter(p=>p.pagoEstado==="pendiente").length,color:"#dc2626"},
        ].map(s=>(
          <div key={s.label} style={{background:"#0f1420",borderRadius:"10px",padding:"10px 14px",textAlign:"center"}}>
            <div style={{fontSize:"1.5rem",fontWeight:700,color:s.color}}>{s.val}</div>
            <div style={{fontSize:"0.7rem",color:"#6b7280",marginTop:"2px"}}>{s.label}</div>
          </div>
        ))}
      </div>

      {/* Filtros tipo */}
      <div style={{display:"flex",gap:"6px",flexWrap:"wrap",marginBottom:"8px",alignItems:"center"}}>
        <span style={{fontSize:"0.7rem",color:"#6b7280",fontWeight:600,textTransform:"uppercase",letterSpacing:".05em"}}>Tipo</span>
        {btnFiltro("Todos",filterTipo==="all",()=>setFilterTipo("all"),"#9ca3af")}
        {btnFiltro("Retiro depósito",filterTipo==="retiro_deposito",()=>setFilterTipo("retiro_deposito"),"#1D9E75")}
        {btnFiltro("Courier",filterTipo==="courier",()=>setFilterTipo("courier"),"#378ADD")}
        {btnFiltro("A convenir",filterTipo==="a_convenir",()=>setFilterTipo("a_convenir"),"#BA7517")}
      </div>

      {/* Filtros estado */}
      <div style={{display:"flex",gap:"6px",flexWrap:"wrap",marginBottom:"1rem",alignItems:"center"}}>
        <span style={{fontSize:"0.7rem",color:"#6b7280",fontWeight:600,textTransform:"uppercase",letterSpacing:".05em"}}>Estado</span>
        {btnFiltro("Todos",filterEstado==="all",()=>setFilterEstado("all"),"#9ca3af")}
        {btnFiltro("Por empaquetar",filterEstado==="pendiente",()=>setFilterEstado("pendiente"),"#6b7280")}
        {btnFiltro("En expedición",filterEstado==="en_expedicion",()=>setFilterEstado("en_expedicion"),"#d97706")}
        {btnFiltro("Preparado",filterEstado==="preparado",()=>setFilterEstado("preparado"),"#7c3aed")}
        {btnFiltro("Enviado",filterEstado==="enviado",()=>setFilterEstado("enviado"),"#0ea5e9")}
      </div>

      {/* Batch bar couriers preparados */}
      {carriersConPreparados.length>0&&(
        <div style={{background:"#0f1420",border:"1px solid #1a1f2e",borderRadius:"10px",padding:"10px 14px",marginBottom:"1rem",display:"flex",alignItems:"center",gap:"10px",flexWrap:"wrap"}}>
          <span style={{fontSize:"0.78rem",color:"#9ca3af",fontWeight:600}}>Preparados para despachar:</span>
          {carriersConPreparados.map(([carrier,peds])=>(
            <button key={carrier} onClick={()=>despacharCarrier(carrier,peds)}
              style={{padding:"5px 12px",borderRadius:"8px",background:"#1e3a5f",border:"1px solid #378ADD",color:"#93c5fd",fontSize:"0.75rem",fontWeight:700,cursor:"pointer"}}>
              🚚 Despachar {carrier} ({peds.length})
            </button>
          ))}
        </div>
      )}

      {/* Cards */}
      <div style={{display:"flex",flexDirection:"column",gap:"8px"}}>
        {visible.length===0&&<div style={{textAlign:"center",padding:"2rem",color:"#374151",fontSize:"0.85rem"}}>Sin pedidos para estos filtros</div>}
        {visible.map(p=>(
          <div key={p.id} style={{background:"#0f1420",border:"1px solid #1a1f2e",borderRadius:"12px",padding:"12px 14px",borderLeft:`3px solid ${TIPO_COLOR[p.tipoOtro]||"#374151"}`}}>
            {/* Línea 1: número, tipo, carrier, estado, pago */}
            <div style={{display:"flex",alignItems:"center",gap:"6px",flexWrap:"wrap",marginBottom:"6px"}}>
              <span style={{fontWeight:700,fontSize:"0.9rem"}}>#{p.nroOrdenTN}</span>
              <span style={{fontWeight:600,fontSize:"0.88rem",color:"#e5e7eb"}}>{p.clienteNombre}</span>
              {badgeTipo(p.tipoOtro)}
              {p.tipoOtro==="courier"&&<span style={{padding:"2px 7px",borderRadius:"8px",fontSize:"0.68rem",background:"#1a1f2e",color:"#9ca3af",border:"1px solid #374151"}}>{(p.carrier&&p.carrier!=="Otro")?p.carrier:(p.metodEnvio||"Courier")}</span>}
              {p.empresa&&<span style={{padding:"2px 7px",borderRadius:"8px",fontSize:"0.68rem",background:"#1a1f2e",color:"#9ca3af",border:"1px solid #374151"}}>{p.empresa}</span>}
              {badgeEstado(p.estado)}
              {badgePago(p.pagoEstado)}
            </div>
            {/* Línea 2: dirección, fecha, teléfono */}
            <div style={{display:"flex",gap:"12px",flexWrap:"wrap",marginBottom:"8px"}}>
              <span style={{fontSize:"0.78rem",color:"#6b7280"}}>📍 {p.direccion}{p.partido?` · ${p.partido}`:""}</span>
              <span style={{fontSize:"0.78rem",color:"#6b7280"}}>📅 {p.fechaVenta}</span>
              {p.telefono&&<span style={{fontSize:"0.78rem",color:"#6b7280"}}>📞 {p.telefono}</span>}
            </div>
            {/* Info armado (si está preparado) */}
            {p.estado==="preparado"&&p.armadoTs&&(
              <div style={{fontSize:"0.7rem",color:"#6b7280",marginBottom:"6px",display:"flex",gap:"8px",flexWrap:"wrap"}}>
                <span>✅ Preparado {fmtHora(p.armadoTs)}</span>
                {p.armadorNombre&&<span>· {p.armadorNombre}</span>}
                {p.controladorNombre&&<span>· ctrl: {p.controladorNombre}</span>}
              </div>
            )}
            {/* Acciones */}
            <div style={{display:"flex",gap:"6px",flexWrap:"wrap",alignItems:"center"}}>
              {nextLabel(p)&&(
                <button onClick={()=>avanzar(p)} disabled={!!working}
                  style={{padding:"4px 12px",borderRadius:"8px",fontSize:"0.75rem",fontWeight:700,cursor:"pointer",
                    background:nextIsPrimary(p)?"#1e3a5f":"transparent",
                    border:`1px solid ${nextIsPrimary(p)?"#378ADD":"#4b5563"}`,
                    color:nextIsPrimary(p)?"#93c5fd":"#9ca3af",
                    opacity:working?0.5:1}}>
                  {nextLabel(p)}
                </button>
              )}
              {(p.tipoOtro==="retiro_deposito"||p.tipoOtro==="a_convenir"||p.tipoOtro==="courier")&&!["archivado","cancelado","convertido_a_ump"].includes(p.estado)&&p.estado!=="enviado"&&converting!==p.id&&(
                <button onClick={()=>iniciarConversion(p)} disabled={!!working}
                  style={{padding:"4px 12px",borderRadius:"8px",fontSize:"0.72rem",fontWeight:700,cursor:"pointer",background:"#2e1065",border:"1px solid #7c3aed",color:"#c4b5fd",opacity:working?0.5:1}}>
                  → Convertir a UMP
                </button>
              )}
              {!["archivado","cancelado","convertido_a_ump"].includes(p.estado)&&(
                <button onClick={()=>archivar(p)} disabled={!!working}
                  style={{padding:"4px 10px",borderRadius:"8px",fontSize:"0.72rem",fontWeight:600,cursor:"pointer",background:"transparent",border:"1px solid #374151",color:"#6b7280",opacity:working?0.5:1}}>
                  Archivar
                </button>
              )}
              {p.estado==="pendiente"&&(
                <button onClick={()=>cancelar(p)} disabled={!!working}
                  style={{padding:"4px 10px",borderRadius:"8px",fontSize:"0.72rem",fontWeight:600,cursor:"pointer",background:"transparent",border:"1px solid #7f1d1d",color:"#f87171",opacity:working?0.5:1}}>
                  Cancelar
                </button>
              )}
              {p.pagoEstado==="pendiente"&&p.estado==="preparado"&&(
                <span style={{fontSize:"0.72rem",color:"#f87171"}}>🔒 Pago pendiente en TN</span>
              )}
              <a href={p.linkTN} target="_blank" rel="noreferrer" style={{fontSize:"0.72rem",color:"#6b7280",marginLeft:"auto"}}>Ver en TN ↗</a>
            </div>
            {/* Panel convertir a UMP */}
            {converting===p.id&&(
              <div style={{marginTop:"10px",padding:"12px 14px",background:"#12102a",border:"1px solid #4c1d95",borderRadius:"10px",display:"flex",flexDirection:"column",gap:"10px"}}>
                <span style={{fontSize:"0.82rem",color:"#c4b5fd",fontWeight:700}}>→ Convertir a Logística UMP</span>

                {/* Fila 1: Fecha + Turno + Bultos */}
                <div style={{display:"flex",gap:"8px",flexWrap:"wrap",alignItems:"center"}}>
                  <label style={{fontSize:"0.72rem",color:"#9ca3af"}}>Fecha entrega</label>
                  <input type="date" value={convFecha} onChange={e=>setConvFecha(e.target.value)}
                    style={{padding:"4px 8px",borderRadius:"6px",background:"#1a1f2e",border:"1px solid #4c1d95",color:"#e5e7eb",fontSize:"0.78rem"}}/>
                  <select value={convTurno} onChange={e=>setConvTurno(e.target.value)}
                    style={{padding:"4px 8px",borderRadius:"6px",background:"#1a1f2e",border:"1px solid #4c1d95",color:"#e5e7eb",fontSize:"0.78rem"}}>
                    <option value="AM">AM</option>
                    <option value="PM">PM</option>
                  </select>
                </div>

                {/* Logística (opcional) */}
                {logActivasConv.length>0&&(
                  <div style={{display:"flex",gap:"6px",flexWrap:"wrap",alignItems:"center"}}>
                    <label style={{fontSize:"0.72rem",color:"#9ca3af"}}>Logística</label>
                    {logActivasConv.map(l=><button key={l} onClick={()=>setConvTrans(convTrans===l?"":l)} style={S.chip(convTrans===l,lc[l].color,lc[l].bg)}>{l}</button>)}
                    {!convTrans&&<span style={{fontSize:"0.68rem",color:"#6b7280"}}>Sin asignar: queda para asignar después</span>}
                  </div>
                )}

                {/* Tipo de envío: estándar o por transporte */}
                <div style={{display:"flex",gap:"8px",flexWrap:"wrap",alignItems:"center"}}>
                  <button onClick={()=>setConvTipo("estandar")} style={S.btnSm(convTipo==="estandar","#7c3aed")}>Envío estándar</button>
                  <button onClick={()=>setConvTipo("transporte")} style={S.btnSm(convTipo==="transporte","#38bdf8")}>Por transporte</button>
                </div>
                {convTipo==="transporte"&&(()=>{
                  const ck=mkClienteKey(p.clienteNombre);
                  const ult=ck?baseTransportes.clientes[ck]:null;
                  const tUlt=ult?baseTransportes.lista[ult.transporte]:null;
                  const inpS={padding:"4px 8px",borderRadius:"6px",background:"#1a1f2e",border:"1px solid #0c4a6e",color:"#e5e7eb",fontSize:"0.78rem"};
                  return(
                    <div style={{display:"flex",flexDirection:"column",gap:"8px",background:"#0a1a2a",border:"1px solid #0c4a6e",borderRadius:"8px",padding:"8px 10px"}}>
                      {tUlt&&convTrNombre!==tUlt.nombre&&(
                        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:"8px",background:"#0c1a40",color:"#93c5fd",borderRadius:"6px",padding:"5px 10px",fontSize:"0.74rem"}}>
                          <span>La última vez a {p.clienteNombre} se le envió por {tUlt.nombre}, {ult.entrega==="domicilio"?"a domicilio":"a sucursal"}</span>
                          <button onClick={()=>{elegirTransporte(tUlt.nombre);setConvTrEntrega(ult.entrega||"sucursal");}} style={{...S.btnSm(false,"#38bdf8"),padding:"2px 10px"}}>Usar</button>
                        </div>
                      )}
                      <div style={{display:"flex",gap:"8px",flexWrap:"wrap",alignItems:"center"}}>
                        <label style={{fontSize:"0.72rem",color:"#9ca3af"}}>Transporte</label>
                        <input list="lista-transportes" value={convTrNombre} onChange={e=>elegirTransporte(e.target.value)} placeholder="Ej: VIA CARGO" style={{...inpS,minWidth:"150px"}}/>
                        <datalist id="lista-transportes">{Object.values(baseTransportes.lista).map(t=><option key={t.nombre} value={t.nombre}/>)}</datalist>
                        <button onClick={()=>setConvTrEntrega("sucursal")} style={S.btnSm(convTrEntrega==="sucursal","#38bdf8")}>A sucursal</button>
                        <button onClick={()=>setConvTrEntrega("domicilio")} style={S.btnSm(convTrEntrega==="domicilio","#38bdf8")}>A domicilio</button>
                      </div>
                      <div style={{display:"flex",gap:"8px",flexWrap:"wrap",alignItems:"center"}}>
                        <label style={{fontSize:"0.72rem",color:"#9ca3af",whiteSpace:"nowrap"}}>Dirección de despacho</label>
                        <input value={convTrDir} onChange={e=>setConvTrDir(e.target.value)} placeholder="Donde la logística deja el pedido" style={{...inpS,flex:2,minWidth:"180px"}}/>
                        <label style={{fontSize:"0.72rem",color:"#9ca3af"}}>Partido</label>
                        <input value={convTrPartido} onChange={e=>setConvTrPartido(e.target.value)} placeholder="Partido/Zona" style={{...inpS,flex:1,minWidth:"100px"}}/>
                        <label style={{fontSize:"0.72rem",color:"#9ca3af"}}>CP</label>
                        <input value={convTrCp} onChange={e=>setConvTrCp(e.target.value)} placeholder="CP" style={{...inpS,width:"64px"}}/>
                      </div>
                      <div style={{fontSize:"0.68rem",color:"#6b7280"}}>Se completa con la última dirección usada para este transporte; si la cambiás, queda guardada. La dirección de abajo es la del cliente (va al rótulo).</div>
                    </div>
                  );
                })()}

                {/* Fila 2: Dirección editable */}
                <div style={{display:"flex",gap:"8px",flexWrap:"wrap",alignItems:"center"}}>
                  <label style={{fontSize:"0.72rem",color:"#9ca3af",whiteSpace:"nowrap"}}>{convTipo==="transporte"?"Dirección del cliente":"Dirección"}</label>
                  <input value={convDireccion} onChange={e=>setConvDireccion(e.target.value)}
                    placeholder="Calle y número"
                    style={{flex:2,minWidth:"160px",padding:"4px 8px",borderRadius:"6px",background:"#1a1f2e",border:"1px solid #4c1d95",color:"#e5e7eb",fontSize:"0.78rem"}}/>
                  <label style={{fontSize:"0.72rem",color:"#9ca3af"}}>Partido</label>
                  <input value={convPartido} onChange={e=>setConvPartido(e.target.value)}
                    placeholder="Partido/Zona"
                    style={{flex:1,minWidth:"100px",padding:"4px 8px",borderRadius:"6px",background:"#1a1f2e",border:"1px solid #4c1d95",color:"#e5e7eb",fontSize:"0.78rem"}}/>
                  <label style={{fontSize:"0.72rem",color:"#9ca3af"}}>CP</label>
                  <input value={convCp} onChange={e=>setConvCp(e.target.value)}
                    placeholder="CP"
                    style={{width:"64px",padding:"4px 8px",borderRadius:"6px",background:"#1a1f2e",border:"1px solid #4c1d95",color:"#e5e7eb",fontSize:"0.78rem"}}/>
                </div>

                {/* Fila 3: Armado */}
                <div style={{display:"flex",gap:"8px",flexWrap:"wrap",alignItems:"center"}}>
                  {p.armadoTs&&<span style={{fontSize:"0.7rem",background:"#052e16",color:"#86efac",borderRadius:"6px",padding:"2px 8px",border:"1px solid #166534"}}>✅ Armado {fmtHora(p.armadoTs)}</span>}
                  {armadoresConfig.length>0&&(<>
                    <label style={{fontSize:"0.72rem",color:"#9ca3af"}}>{p.armadorId?"Cambiar armador":"Armador"}</label>
                    <select value={convArmadorId} onChange={e=>setConvArmadorId(e.target.value)}
                      style={{padding:"4px 8px",borderRadius:"6px",background:"#1a1f2e",border:"1px solid #4c1d95",color:"#e5e7eb",fontSize:"0.78rem"}}>
                      <option value="">{p.armadorNombre?"— mantener actual —":"— sin armador —"}</option>
                      {armadoresConfig.map(a=><option key={a.id} value={a.id}>{a.nombre}</option>)}
                    </select>
                    <label style={{fontSize:"0.72rem",color:"#9ca3af"}}>{p.controladorId?"Cambiar ctrl":"Controlador"}</label>
                    <select value={convCtrlId} onChange={e=>setConvCtrlId(e.target.value)}
                      style={{padding:"4px 8px",borderRadius:"6px",background:"#1a1f2e",border:"1px solid #4c1d95",color:"#e5e7eb",fontSize:"0.78rem"}}>
                      <option value="">{p.controladorNombre?"— mantener actual —":"— sin controlador —"}</option>
                      {armadoresConfig.filter(a=>a.id!==convArmadorId).map(a=><option key={a.id} value={a.id}>{a.nombre}</option>)}
                    </select>
                  </>)}
                  {/* Mostrar quién armó si no hay selector */}
                  {armadoresConfig.length===0&&p.armadorNombre&&(
                    <span style={{fontSize:"0.72rem",color:"#9ca3af"}}>Armador: <strong style={{color:"#e5e7eb"}}>{p.armadorNombre}</strong>{p.controladorNombre&&<> · Ctrl: <strong style={{color:"#e5e7eb"}}>{p.controladorNombre}</strong></>}</span>
                  )}
                </div>

                {/* Acciones */}
                <div style={{display:"flex",gap:"8px"}}>
                  <button onClick={()=>confirmarConversion(p)} disabled={!!working}
                    style={{padding:"5px 16px",borderRadius:"8px",fontSize:"0.78rem",fontWeight:700,cursor:"pointer",background:"#4c1d95",border:"none",color:"#fff"}}>
                    {working===p.id?"…":"Confirmar conversión"}
                  </button>
                  <button onClick={()=>setConverting(null)}
                    style={{padding:"5px 12px",borderRadius:"8px",fontSize:"0.75rem",cursor:"pointer",background:"transparent",border:"1px solid #374151",color:"#6b7280"}}>
                    Cancelar
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════
// TAB SALIDA — Despacho con escaneo por logística
// ════════════════════════════════════════════════════════════════════
function TabSalida({envios,setEnvios,lc,sesion}){
  const hoy=fechaHoy();
  const logActivas=Object.entries(lc).filter(([,v])=>v.activa).map(([k])=>k);

  // ── Estado ────────────────────────────────────────────────────────
  const [fecha,setFecha]=useState(hoy);
  const [logSel,setLogSel]=useState(null);          // logística "bloqueada" para la sesión
  const [turnoSel,setTurnoSel]=useState([]);          // turnos "bloqueados" para la sesión (array, multi-turno)
  const [qrInput,setQrInput]=useState("");
  const [resultado,setResultado]=useState(null);    // {ok,msg,envio}
  const [overlayError,setOverlayError]=useState(null); // {msg} → overlay rojo de pantalla completa
  const [bultosEsc,setBultosEsc]=useState({}); // {envioId:[bultos ya escaneados]} para pedidos multi-bulto con QR por bulto
  const [confirmBultos,setConfirmBultos]=useState(null); // envio con >1 bulto pendiente de confirmación
  const [sesionIds,setSesionIds]=useState([]);       // IDs despachados en esta sesión (en orden)
  const [camara,setCamara]=useState(false);
  const soportaCamera=typeof window!=="undefined"&&"mediaDevices" in navigator&&!!navigator.mediaDevices?.getUserMedia;
  const inputRef=useRef(null);
  const videoRef=useRef(null);
  const canvasRef=useRef(null);
  const scanLockRef=useRef(0); // ms del último scan exitoso — bloquea re-escaneos accidentales por 1500ms

  // Backup de sesión activa en Firestore (debounced 3s) para resiliencia ante crash de localStorage
  useEffect(()=>{
    if(!logSel||!turnoSel.length||!sesionIds.length)return;
    const t=setTimeout(()=>{
      const docId="activa_"+(sesion?.id||"anon");
      setDoc(doc(db,"sesionesSalidaActiva",docId),{
        logSel,turnoSel,fecha,sesionIds,updatedAt:new Date().toISOString(),operador:sesion?.nombre||sesion?.email||""
      }).catch(()=>{});
    },3000);
    return()=>clearTimeout(t);
  },[sesionIds,logSel,turnoSel,fecha,sesion]);

  // Cargar firmante por logística cuando se selecciona una
  useEffect(()=>{
    if(!logSel)return;
    const f=localStorage.getItem(`salida_firmante_${logSel}`)||localStorage.getItem("salida_firmante_ultimo");
    if(f)setFirmante(f);
  },[logSel]);

  // Cargar sesión guardada desde localStorage; si no hay, intentar Firestore como fallback
  useEffect(()=>{
    const s=localStorage.getItem("salida_sesion_activa");
    if(s){
      try{setSesionGuardadaOffer(JSON.parse(s));}catch(e){}
    } else {
      // Fallback: buscar sesión activa en Firestore
      const docId="activa_"+(sesion?.id||"anon");
      getDoc(doc(db,"sesionesSalidaActiva",docId)).then(snap=>{
        if(snap.exists()){
          const d=snap.data();
          // Solo ofrecer recuperar si tiene datos recientes (menos de 24hs)
          const age=Date.now()-new Date(d.updatedAt||0).getTime();
          if(age<86400000&&d.sesionIds?.length>0){
            setSesionGuardadaOffer(d);
          }
        }
      }).catch(()=>{});
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);

  // Persistir sesión activa en localStorage cada vez que cambian los IDs escaneados
  useEffect(()=>{
    if(logSel&&turnoSel.length>0&&sesionIds.length>0){
      localStorage.setItem("salida_sesion_activa",JSON.stringify({logSel,turnoSel,fecha,sesionIds}));
    }
  },[logSel,turnoSel,fecha,sesionIds]);

  // Back button trap: evita que el botón "atrás" salga de la app mientras hay sesión activa
  useEffect(()=>{
    if(!logSel)return;
    window.history.pushState({salida:true},"","");
    const handler=()=>{
      window.history.pushState({salida:true},"","");
      if(sesionIds.length>0){
        setResultado({ok:false,msg:"⚠ Sesión activa — usá Liberar para salir"});
        setTimeout(()=>setResultado(null),3500);
      }
    };
    window.addEventListener("popstate",handler);
    return()=>window.removeEventListener("popstate",handler);
  },[logSel,sesionIds.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const esAdmin=sesion?.rol==="admin";
  const [selSalida,setSelSalida]=useState(new Set());
  const [subTab,setSubTab]=useState("despacho"); // "despacho" | "historial"
  const [histFecha,setHistFecha]=useState(hoy);
  const [histFilLog,setHistFilLog]=useState("TODOS");
  const [logPreSel,setLogPreSel]=useState(null);       // logística elegida antes del turno
  const [modalCierre,setModalCierre]=useState(false);  // modal de cierre de sesión
  const [firmaData,setFirmaData]=useState(null);        // dataURL de la firma digital
  const [guardandoCierre,setGuardandoCierre]=useState(false);
  const firmaRef=useRef(null);                           // canvas de firma
  const [sesiones,setSesiones]=useState([]);             // historial de cierres
  const [sesionesLoading,setSesionesLoading]=useState(false);
  const [sesionExpandida,setSesionExpandida]=useState(null); // id expandido en historial
  const [firmante,setFirmante]=useState("");                 // nombre/apellido del firmante
  const [notasPendientes,setNotasPendientes]=useState({});  // {[envioId]: nota} para los no despachados
  const [sesionGuardadaOffer,setSesionGuardadaOffer]=useState(null); // sesión persistida en localStorage

  // La sesión solo se cierra manualmente (sin timer de inactividad)
  const liberarLogistica=useCallback(()=>{
    localStorage.removeItem("salida_sesion_activa");
    setLogSel(null);setTurnoSel([]);setLogPreSel(null);setSesionIds([]);setBultosEsc({});setResultado(null);setQrInput("");setSelSalida(new Set());setModalCierre(false);setFirmaData(null);setNotasPendientes({});
  },[]);

  // Agregar envíos seleccionados a la sesión manualmente (sin escanear) — cualquier usuario, solo NO Flex (los Flex se escanean sí o sí); el admin puede incluir también Flex
  const despacharSeleccionados=useCallback(()=>{
    const idsSel=[...selSalida].filter(id=>{const x=envios.find(v=>v.id===id);return x&&(esAdmin||x.origen!=="ML");});
    const bloq=idsSel.map(id=>envios.find(v=>v.id===id)).filter(x=>etiqCambios(x).length);
    if(bloq.length){
      beepError();
      alert("⚠ No se despacharon "+bloq.length+" pedido"+(bloq.length>1?"s":"")+" porque se modificó algo después de imprimir la etiqueta:\n\n"+bloq.map(x=>"• "+(x.nroOrdenTN?"#"+x.nroOrdenTN+" ":"")+dirCorta(x.direccion)+" → "+etiqCambios(x).join(", ")).join("\n")+"\n\nReimprimí la etiqueta desde Envíos (admin o colaborador).");
    }
    const idsOk=idsSel.filter(id=>!bloq.some(x=>x.id===id));
    if(!idsOk.length)return;
    setSesionIds(prev=>[...idsOk.filter(id=>!prev.includes(id)),...prev]);
    setSelSalida(new Set());
    beepOK();
  },[selSalida,envios,esAdmin]);

  // ── Pedidos del día para la logística + turno seleccionados ───────
  // Los envíos sin turno asignado (legacy) no se excluyen para no trabar pedidos viejos.
  const pedidosLog=useMemo(()=>{
    if(!logSel||!turnoSel.length)return[];
    return envios.filter(e=>{
      const f=e.fecha||e.fechaVenta||"";
      return f===fecha&&e.trans===logSel&&getEstado(e)==="asignado"&&e.estado!=="cancelado"&&(!e.turno||turnoSel.includes(e.turno));
    });
  },[envios,logSel,turnoSel,fecha]);

  // totalLog = pendientes actuales + despachados en esta sesión (no cuenta sesiones anteriores)
  // Se calcula más abajo tras definir lotePend y despachados
  // enviosMap debe estar aquí (antes de despachados) — usarlo antes de la definición
  // causa ReferenceError cuando sesionIds no está vacío (temporal dead zone de const).
  const enviosMap=new Map(envios.map(e=>[e.id,e]));
  // Usar sesionIds como fuente autoritativa — no depende del flag e.despachado
  // que puede perderse si el browser cierra antes de que React persista el estado.
  const sesionSet=new Set(sesionIds);
  const despachados=sesionIds.map(id=>enviosMap.get(id)).filter(Boolean);
  // Excluir los ya despachados en Firestore (de sesiones anteriores) a menos que estén en la sesión actual
  const lotePend=pedidosLog.filter(e=>!sesionSet.has(e.id)&&!e.despachado);
  // Total = pendientes actuales + lo que se despachó en esta sesión (ignora sesiones anteriores)
  const totalLog=lotePend.length+despachados.length;
  const pct=totalLog>0?Math.round(despachados.length/totalLog*100):0;

  // ── Procesar scan ─────────────────────────────────────────────────
  const procesarScan=useCallback((raw)=>{
    const pq=parseQrBulto(raw);
    const srch=pq.base;
    if(!srch)return;
    setQrInput("");
    if(!logSel||!turnoSel.length){beepError();return;}
    // Bloqueo anti-re-escaneo: ignorar nuevos scans 1500ms después del último exitoso
    if(Date.now()-scanLockRef.current<1500)return;

    const nums=srch.replace(/\D/g,"");
    // Buscar en TODOS los envíos del día no cancelados (incluye sin_asignar) para dar errores específicos
    const candidatos=envios.filter(e=>{
      const f=e.fecha||e.fechaVenta||"";
      return f===fecha&&e.estado!=="cancelado"&&getEstado(e)!=="cancelado";
    });

    let best=null,bestScore=0;
    candidatos.forEach(e=>{
      const sc=scoreBusqueda(e,srch,nums);
      if(sc>bestScore){bestScore=sc;best=e;}
    });

    if(!best||bestScore===0){
      beepError();
      setResultado({ok:false,msg:"Pedido no encontrado: "+srch});
      setTimeout(()=>setResultado(null),4000);
      if(inputRef.current)inputRef.current.blur();
      return;
    }

    // Sin asignar → overlay rojo bloqueante específico
    if(!best.trans){
      beepError();
      setOverlayError({
        titulo:"SIN ASIGNAR",
        detalle:"Este pedido no tiene logística asignada. Asignalo primero en el panel de despacho.",
        envio:best,
        trans:"",
        color:"#f59e0b",
      });
      if(inputRef.current)inputRef.current.blur();
      return;
    }

    // Logística incorrecta → overlay rojo bloqueante
    if(best.trans!==logSel){
      beepError();
      const lcData=lc[best.trans]||{};
      setOverlayError({
        titulo:"LOGÍSTICA INCORRECTA",
        detalle:`Este pedido pertenece a ${best.trans||"otra logística"}, no a ${logSel}.`,
        envio:best,
        trans:best.trans,
        color:lcData.color||"#ef4444",
      });
      if(inputRef.current)inputRef.current.blur();
      return;
    }

    // Turno incorrecto (logística correcta, pero otro turno) → overlay rojo bloqueante.
    // Los pedidos sin turno asignado (legacy) no se bloquean.
    if(best.turno&&!turnoSel.includes(best.turno)){
      beepError();
      const turnoC=TURNO_C[best.turno]||{};
      setOverlayError({
        titulo:"TURNO INCORRECTO",
        detalle:`Este pedido es de turno ${best.turno}, no de ${turnoSel.join("/")}.`,
        envio:best,
        trans:best.trans,
        turno:best.turno,
        color:turnoC.c||"#ef4444",
      });
      if(inputRef.current)inputRef.current.blur();
      return;
    }

    // Pedido no preparado → bloqueo
    if(!best.preparado){
      beepNoPrepared();
      setResultado({ok:false,msg:"⚠ Sin preparar: "+( best.nroOrdenTN?"#"+best.nroOrdenTN:best.direccion)});
      setTimeout(()=>setResultado(null),5000);
      if(inputRef.current)inputRef.current.blur();
      return;
    }

    // Etiqueta impresa y luego modificada → bloqueo (hay que reimprimir desde Envíos)
    const camb=etiqCambios(best);
    if(camb.length){
      beepError();
      setOverlayError({
        titulo:"ETIQUETA DESACTUALIZADA",
        detalle:`Después de imprimir la etiqueta se modificó: ${camb.join(", ")}. No puede salir a recorrido. Pedí a un administrador o colaborador que reimprima la etiqueta desde Envíos.`,
        envio:best,
        trans:best.trans,
        color:"#ef4444",
      });
      if(inputRef.current)inputRef.current.blur();
      return;
    }

    // Ya despachado en esta sesión
    if(sesionIds.includes(best.id)){
      beepYaDespachado();
      setResultado({ok:false,msg:"Ya despachado en esta sesión: "+(best.nroOrdenTN?"#"+best.nroOrdenTN:best.direccion)});
      setTimeout(()=>setResultado(null),4000);
      if(inputRef.current)inputRef.current.blur();
      return;
    }

    // Multi-bulto con QR de bulto: se escanea cada bulto; el pedido sale cuando están todos
    if((best.bultos||1)>1&&pq.bulto>0){
      const tot=best.bultos||1;
      if(pq.total!==tot){
        beepError();
        setOverlayError({titulo:"BULTOS NO COINCIDEN",detalle:`Esta etiqueta es de un pedido de ${pq.total} bultos, pero el pedido tiene ${tot} cargados. Revisalo en Expedición.`,envio:best,trans:best.trans,color:"#ef4444"});
        if(inputRef.current)inputRef.current.blur();
        return;
      }
      const ya=bultosEsc[best.id]||[];
      if(ya.includes(pq.bulto)){
        beepYaDespachado();
        setResultado({ok:false,msg:`Bulto ${pq.bulto}/${tot} ya escaneado — faltan ${tot-ya.length}`});
        setTimeout(()=>setResultado(null),4000);
        return;
      }
      const nuevos=[...ya,pq.bulto];
      if(nuevos.length<tot){
        setBultosEsc(p=>({...p,[best.id]:nuevos}));
        scanLockRef.current=Date.now()-900; // permite escanear el siguiente bulto enseguida
        beepOK();
        setResultado({ok:true,envio:best,msg:`📦 Bulto ${pq.bulto}/${tot} escaneado · faltan ${tot-nuevos.length}`});
        setTimeout(()=>setResultado(null),5000);
        return;
      }
      setBultosEsc(p=>{const n={...p};delete n[best.id];return n;}); // completo: sigue al despacho
    }else
    // Multi-bulto sin QR de bulto (etiqueta vieja o carga manual): pedir confirmación antes de despachar
    if((best.bultos||1)>1){
      beepOK();
      setConfirmBultos(best);
      setQrInput("");
      return;
    }

    // ✅ Agregar a la sesión (el despacho se confirma al cerrar)
    scanLockRef.current=Date.now(); // lock anti-re-escaneo por 1500ms
    setSesionIds(prev=>[best.id,...prev]);
    beepOK();
    setQrInput("");
    setResultado({ok:true,envio:best,msg:"✓ Despachado: "+(best.nroOrdenTN?"#"+best.nroOrdenTN+" — ":"")+best.direccion});
    setTimeout(()=>setResultado(null),5000);
  },[envios,logSel,turnoSel,fecha,sesionIds,sesion,lc,setEnvios,bultosEsc]);

  // Escaneo QR via cámara — modo continuo: la cámara queda abierta entre scans.
  // Cooldown de 2s para evitar re-procesar el mismo código seguido.
  // Usa BarcodeDetector nativo si está disponible (Chrome/Android);
  // si no existe (Safari/iPhone) decodifica con jsQR leyendo los frames del video por canvas.
  useEffect(()=>{
    if(!camara)return;
    let stream=null;let rafId=null;let activo=true;
    const startCam=async()=>{
      try{
        stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:"environment",width:{ideal:1280},height:{ideal:720}}});
        if(!videoRef.current||!activo)return;
        videoRef.current.srcObject=stream;
        await videoRef.current.play();
        const nativo=typeof window.BarcodeDetector!=="undefined";
        const detector=nativo?new window.BarcodeDetector({formats:["qr_code","code_128","code_39","ean_13"]}):null;
        if(!canvasRef.current)canvasRef.current=document.createElement("canvas");
        const canvas=canvasRef.current;
        const ctx=canvas.getContext("2d",{willReadFrequently:true});
        let lastVal=null;let lastValTs=0;
        const scan=async()=>{
          if(!activo||!videoRef.current||videoRef.current.readyState<2){rafId=requestAnimationFrame(scan);return;}
          try{
            let val=null;
            if(nativo){
              const barcodes=await detector.detect(videoRef.current);
              if(barcodes.length>0)val=barcodes[0].rawValue;
            }else{
              const w=videoRef.current.videoWidth,h=videoRef.current.videoHeight;
              if(w&&h){
                canvas.width=w;canvas.height=h;
                ctx.drawImage(videoRef.current,0,0,w,h);
                const imgData=ctx.getImageData(0,0,w,h);
                const code=jsQR(imgData.data,w,h);
                if(code)val=code.data;
              }
            }
            if(val){
              const now=Date.now();
              if(lastVal===val&&(now-lastValTs)<2000){rafId=requestAnimationFrame(scan);return;}
              lastVal=val;lastValTs=now;
              setResultado({ok:"scanning",msg:"Escaneando..."});
              await new Promise(r=>setTimeout(r,800));
              if(!activo)return;
              procesarScan(val);
              // Cámara continua — pausa antes del próximo scan para evitar re-escanear el mismo QR
              await new Promise(r=>setTimeout(r,1500));
              lastValTs=Date.now(); // resetear cooldown al retomar para que el mismo QR necesite 2s más
              if(activo)rafId=requestAnimationFrame(scan);
              return;
            }
          }catch(e){}
          if(activo)rafId=requestAnimationFrame(scan);
        };
        rafId=requestAnimationFrame(scan);
      }catch(err){
        setResultado({ok:false,msg:"No se pudo acceder a la cámara. Verificá los permisos."});
        setCamara(false);
      }
    };
    startCam();
    return()=>{
      activo=false;
      if(rafId)cancelAnimationFrame(rafId);
      if(stream)stream.getTracks().forEach(t=>t.stop());
    };
  },[camara,procesarScan]);

  // Canvas de firma digital — registra eventos cuando el modal de cierre está abierto
  useEffect(()=>{
    if(!modalCierre||!firmaRef.current)return;
    const canvas=firmaRef.current;
    const ctx=canvas.getContext("2d");
    ctx.fillStyle="#0f1420";
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.strokeStyle="#ffffff";
    ctx.lineWidth=2.5;
    ctx.lineCap="round";
    ctx.lineJoin="round";
    let drawing=false;
    const getPos=(e)=>{
      const rect=canvas.getBoundingClientRect();
      const sx=canvas.width/rect.width,sy=canvas.height/rect.height;
      const cx=e.touches?e.touches[0].clientX:e.clientX;
      const cy=e.touches?e.touches[0].clientY:e.clientY;
      return[(cx-rect.left)*sx,(cy-rect.top)*sy];
    };
    const start=(e)=>{e.preventDefault();drawing=true;const[x,y]=getPos(e);ctx.beginPath();ctx.moveTo(x,y);};
    const move=(e)=>{
      if(!drawing)return;e.preventDefault();
      const[x,y]=getPos(e);ctx.lineTo(x,y);ctx.stroke();ctx.beginPath();ctx.moveTo(x,y);
      setFirmaData(canvas.toDataURL("image/png"));
    };
    const end=()=>{drawing=false;};
    canvas.addEventListener("mousedown",start);canvas.addEventListener("mousemove",move);
    canvas.addEventListener("mouseup",end);canvas.addEventListener("mouseleave",end);
    canvas.addEventListener("touchstart",start,{passive:false});canvas.addEventListener("touchmove",move,{passive:false});
    canvas.addEventListener("touchend",end);
    return()=>{
      canvas.removeEventListener("mousedown",start);canvas.removeEventListener("mousemove",move);
      canvas.removeEventListener("mouseup",end);canvas.removeEventListener("mouseleave",end);
      canvas.removeEventListener("touchstart",start);canvas.removeEventListener("touchmove",move);
      canvas.removeEventListener("touchend",end);
    };
  },[modalCierre]);

  const handleKey=e=>{if(e.key==="Enter"){procesarScan(qrInput);}};

  // ── Liberar un envío de la sesión (undo scan) ────────────────────
  const desDespachar=useCallback((envioId)=>{
    setSesionIds(prev=>prev.filter(id=>id!==envioId));
  },[]);

  // ── Colores UI ────────────────────────────────────────────────────
  const bg="#0a0e1a",card="#0f1420",brd="#1a1f2e",muted="#6b7280",ok="#10b981",err="#ef4444";

  // Cargar historial de cierres de sesión desde Firestore
  // IMPORTANTE: este useEffect debe estar ANTES de cualquier return condicional
  // para respetar el orden de hooks (Rules of Hooks).
  useEffect(()=>{
    if(subTab!=="sesiones")return;
    setSesionesLoading(true);
    getDocs(query(collection(db,"sesionesSalida"),orderBy("creadoEn","desc"),limit(60)))
      .then(snap=>setSesiones(snap.docs.map(d=>({id:d.id,...d.data()}))))
      .catch(err=>console.error("Error cargando sesiones:",err))
      .finally(()=>setSesionesLoading(false));
  },[subTab]);

  // ── Overlay de error logística ────────────────────────────────────
  if(overlayError){
    const lci=lc[overlayError.trans]||{};
    return(
      <div onClick={()=>setOverlayError(null)}
        style={{position:"fixed",inset:0,zIndex:9999,background:"#200000",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",cursor:"pointer",padding:"2rem"}}>
        <div style={{fontSize:"5rem",marginBottom:"1rem"}}>⛔</div>
        <div style={{fontSize:"2rem",fontWeight:900,color:"#ff4444",textAlign:"center",marginBottom:"0.5rem",letterSpacing:"0.05em"}}>{overlayError.titulo||"ERROR"}</div>
        <div style={{fontSize:"1.1rem",color:"#fca5a5",textAlign:"center",marginBottom:"2rem",maxWidth:"500px"}}>{overlayError.detalle}</div>
        <div style={{background:"#1c0000",border:"2px solid #7f1d1d",borderRadius:"14px",padding:"1.2rem 2rem",textAlign:"center",marginBottom:"2rem",minWidth:"300px"}}>
          <div style={{color:"#9ca3af",fontSize:"0.75rem",marginBottom:"0.3rem"}}>Pedido escaneado</div>
          <div style={{fontWeight:800,fontSize:"1.1rem",color:"#fff",marginBottom:"0.3rem"}}>{overlayError.envio?.nroOrdenTN?"#"+overlayError.envio.nroOrdenTN:overlayError.envio?.direccion}</div>
          {overlayError.envio?.direccion&&overlayError.envio?.nroOrdenTN&&<div style={{color:"#9ca3af",fontSize:"0.8rem"}}>{overlayError.envio.direccion}</div>}
          <div style={{marginTop:"0.6rem",display:"flex",gap:"8px",justifyContent:"center",alignItems:"center"}}>
            <span style={{background:lci.bg||"#1a1f2e",color:lci.color||"#9ca3af",padding:"4px 12px",borderRadius:"6px",fontWeight:700,fontSize:"0.85rem"}}>{overlayError.trans||"Desconocida"}</span>
            {overlayError.turno&&<span style={{background:TURNO_C[overlayError.turno]?.bg||"#1a1f2e",color:TURNO_C[overlayError.turno]?.c||"#9ca3af",padding:"4px 12px",borderRadius:"6px",fontWeight:700,fontSize:"0.85rem",border:"1px solid "+(TURNO_C[overlayError.turno]?.c||"#9ca3af")}}>{overlayError.turno}</span>}
          </div>
        </div>
        <div style={{color:"#9ca3af",fontSize:"0.85rem"}}>Tocá en cualquier lugar para cerrar</div>
        {/* Input oculto para lectores de código de barras físicos */}
        <input ref={inputRef} value={qrInput} onChange={e=>setQrInput(e.target.value)} onKeyDown={handleKey}
          style={{position:"absolute",opacity:0,pointerEvents:"none",width:1,height:1}}
          readOnly={false}/>
      </div>
    );
  }

  // ── Historial de despacho ─────────────────────────────────────────
  const puedeHistorial=puedeVer(sesion,"accion_verhistorialdespacho");

  if(puedeHistorial&&subTab==="historial"){
    const despachados=envios.filter(e=>e.despachado&&(histFecha==="todos"||(e.despachoTs||"").startsWith(histFecha)));
    const filtrados=histFilLog==="TODOS"?despachados:despachados.filter(e=>e.despachoLogistica===histFilLog);
    const ordenados=[...filtrados].sort((a,b)=>(b.despachoTs||"").localeCompare(a.despachoTs||""));
    // Agrupar por logística+turno
    const grupos={};
    ordenados.forEach(e=>{
      const k=(e.despachoLogistica||"Sin logística")+"|"+(e.turno||"Sin turno");
      if(!grupos[k])grupos[k]={log:e.despachoLogistica||"Sin logística",turno:e.turno||"",envios:[]};
      grupos[k].envios.push(e);
    });
    const gruposArr=Object.values(grupos);
    return(
      <div style={{maxWidth:"600px",margin:"0 auto",padding:"1rem 0"}}>
        {/* Tab bar */}
        <div style={{display:"flex",gap:"6px",marginBottom:"1rem"}}>
          <button onClick={()=>setSubTab("despacho")} style={{...S.btnSm(false),padding:"6px 16px",fontSize:"0.82rem"}}>← Despacho</button>
        </div>
        {/* Filtros */}
        <div style={{background:"#0f1420",border:"1px solid #1a1f2e",borderRadius:"12px",padding:"0.75rem 1rem",marginBottom:"0.75rem",display:"flex",gap:"8px",flexWrap:"wrap",alignItems:"center"}}>
          <input type="date" value={histFecha} onChange={e=>setHistFecha(e.target.value)}
            style={{background:"#12172a",border:"1px solid #1a1f2e",borderRadius:"7px",color:"#fff",padding:"4px 8px",fontSize:"0.8rem"}}/>
          <button onClick={()=>setHistFecha(hoy)} style={S.btnSm(histFecha===hoy)}>Hoy</button>
          <button onClick={()=>setHistFecha("todos")} style={S.btnSm(histFecha==="todos")}>Todos</button>
          <span style={{color:"#252d40",fontSize:"0.7rem"}}>|</span>
          {["TODOS",...logActivas].map(l=><button key={l} onClick={()=>setHistFilLog(l)} style={S.btnSm(histFilLog===l,l==="TODOS"?undefined:lc[l]?.color)}>{l}</button>)}
          <span style={{color:"#6b7280",fontSize:"0.75rem",marginLeft:"auto"}}>{filtrados.length} envíos</span>
        </div>
        {/* Grupos */}
        {gruposArr.length===0&&<div style={{color:"#4b5563",fontSize:"0.85rem",textAlign:"center",padding:"2rem"}}>Sin despachos para este filtro</div>}
        {gruposArr.map((g,gi)=>{
          const lci=lc[g.log]||{};
          const totalBultos=g.envios.reduce((s,e)=>s+(e.bultos||1),0);
          return(
            <div key={gi} style={{background:"#0f1420",border:"1px solid #1a1f2e",borderRadius:"12px",marginBottom:"0.6rem",overflow:"hidden"}}>
              {/* Header grupo */}
              <div style={{padding:"0.5rem 0.9rem",background:"#080c14",borderBottom:"1px solid #1a1f2e",display:"flex",alignItems:"center",gap:"8px"}}>
                <span style={{background:lci.bg||"#1a1f2e",color:lci.color||"#9ca3af",padding:"2px 8px",borderRadius:"5px",fontWeight:700,fontSize:"0.75rem"}}>{g.log}</span>
                {g.turno&&<span style={{background:TURNO_C[g.turno]?.bg||"#130d2a",color:TURNO_C[g.turno]?.c||"#a78bfa",padding:"2px 8px",borderRadius:"5px",fontWeight:700,fontSize:"0.75rem",border:"1px solid "+(TURNO_C[g.turno]?.c||"#a78bfa")}}>{g.turno}</span>}
                <span style={{color:"#6b7280",fontSize:"0.72rem",marginLeft:"auto"}}>{g.envios.length} env · {totalBultos} bulto{totalBultos===1?"":"s"}</span>
              </div>
              {/* Filas */}
              {g.envios.map((e,ei)=>(
                <div key={e.id} style={{padding:"0.55rem 0.9rem",borderBottom:ei<g.envios.length-1?"1px solid #12172a":"none",display:"flex",alignItems:"flex-start",gap:"8px"}}>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{display:"flex",gap:"5px",alignItems:"center",marginBottom:"2px",flexWrap:"wrap"}}>
                      {e.nroOrdenTN&&<span style={{color:"#7dd3fc",fontWeight:700,fontSize:"0.75rem"}}>#{e.nroOrdenTN}</span>}
                      {e.nroSeguimiento&&<span style={{color:"#84cc16",fontFamily:"monospace",fontSize:"0.68rem"}}>{e.nroSeguimiento.slice(-8)}</span>}
                      {e.reprogramado&&<span style={{background:"#1c1500",color:"#fbbf24",border:"1px solid #78350f",padding:"0 5px",borderRadius:"4px",fontSize:"0.6rem",fontWeight:700}}>⟳ Reprog.</span>}
                    </div>
                    <div style={{color:"#e5e7eb",fontSize:"0.8rem",fontWeight:600,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{e.direccion}</div>
                    <div style={{color:"#6b7280",fontSize:"0.7rem",marginTop:"2px",display:"flex",gap:"6px",flexWrap:"wrap"}}>
                      {(e.localidad||e.partido)&&<span>{e.localidad||e.partido}</span>}
                      <span>{e.bultos||1} bulto{(e.bultos||1)===1?"":"s"}</span>
                      {e.armadorNombre&&<span>📦 {e.armadorNombre}</span>}
                    </div>
                  </div>
                  <div style={{textAlign:"right",flexShrink:0}}>
                    {e.despachoTs&&<div style={{color:"#10b981",fontSize:"0.72rem",fontWeight:700}}>{fmtHora(e.despachoTs)}</div>}
                    {e.despachoPor&&<div style={{color:"#4b5563",fontSize:"0.65rem"}}>{e.despachoPor}</div>}
                  </div>
                </div>
              ))}
            </div>
          );
        })}
      </div>
    );
  }

  // ── Vista historial de cierres ───────────────────────────────────
  const generarPDFSesion=(s,lciS)=>{
    const doc=new jsPDF();
    const W=doc.internal.pageSize.getWidth();
    const logNombre=lciS.nombreFormal?`${lciS.nombreFormal} (${s.logistica})`:s.logistica;
    // Título
    doc.setFillColor(15,20,32);doc.rect(0,0,W,24,"F");
    doc.setTextColor(255,255,255);doc.setFontSize(16);doc.setFont("helvetica","bold");
    doc.text("CONSTANCIA DE SALIDA",W/2,15,{align:"center"});
    doc.setTextColor(0,0,0);
    // Info
    let y=32;
    doc.setFontSize(10);doc.setFont("helvetica","normal");
    doc.text(`Logística: ${logNombre}`,20,y);doc.text(`Fecha: ${s.fecha||""}`,110,y);y+=6;
    doc.text(`Turno: ${Array.isArray(s.turno)?s.turno.join(" + "):(s.turno||"")}`,20,y);doc.text(`Operador: ${s.operador||""}`,110,y);y+=6;
    const fechaGen=s.creadoEn?new Date(s.creadoEn).toLocaleString("es-AR"):"";
    doc.text(`Generado: ${fechaGen}`,20,y);y+=8;
    // Resumen
    doc.setFillColor(240,244,255);doc.roundedRect(18,y,W-36,18,3,3,"F");
    doc.setFont("helvetica","bold");doc.setFontSize(9);
    const resItems=[
      {label:"Total pedidos",val:s.totalPedidos||0},
      {label:"FLEX",val:s.totalFlex||0},
      {label:"NO FLEX",val:s.totalNoFlex||0},
      {label:"Total bultos",val:s.totalBultos||0},
    ];
    const colW=(W-36)/4;
    resItems.forEach((item,i)=>{
      const cx=20+i*colW+colW/2;
      doc.setFontSize(16);doc.setTextColor(30,80,200);doc.text(String(item.val),cx,y+10,{align:"center"});
      doc.setFontSize(7);doc.setTextColor(100,100,100);doc.text(item.label,cx,y+15.5,{align:"center"});
    });
    y+=24;doc.setTextColor(0,0,0);
    // Tabla envíos
    const det=s.enviosDetalle||[];
    if(det.length>0){
      doc.setFont("helvetica","bold");doc.setFontSize(9.5);doc.text("DETALLE DE ENVÍOS",20,y);y+=5;
      doc.setFillColor(30,40,70);doc.rect(20,y,W-40,6.5,"F");
      doc.setTextColor(255,255,255);doc.setFontSize(7);
      doc.text("#",22,y+4.5);doc.text("Dirección / Ciudad",30,y+4.5);
      doc.text("N° Envío/Orden",128,y+4.5);doc.text("Blt",168,y+4.5);doc.text("Tipo",178,y+4.5);y+=6.5;
      doc.setTextColor(0,0,0);doc.setFont("helvetica","normal");
      det.forEach((e,i)=>{
        if(y>272){doc.addPage();y=20;}
        if(i%2===0){doc.setFillColor(248,249,252);doc.rect(20,y,W-40,5.5,"F");}
        doc.setFontSize(7);
        doc.text(String(i+1),22,y+3.8);
        const dc=(e.direccion||"").split(/\s*\/\s*/)[0].trim();
        const ciudad=e.ciudad||"";
        const dp=ciudad?dc+" · "+ciudad:dc;
        doc.text(dp.length>44?dp.slice(0,41)+"…":dp,30,y+3.8);
        const nroPDF=e.nroSeguimiento||(e.nroOrdenTN?"#"+e.nroOrdenTN:"");
        const nroPDFTxt=nroPDF.length>20?nroPDF.slice(-20):nroPDF;
        doc.text(nroPDFTxt||"-",128,y+3.8);
        doc.text(String(e.bultos||1),170,y+3.8);
        const tipo=(e.origen||"")==="ML"?"FLEX":"NO FL.";
        doc.text(tipo,178,y+3.8);
        y+=5.5;
      });
    }
    // Firma — intentar que quede en la misma hoja
    y+=4;if(y>252){doc.addPage();y=20;}
    doc.setFont("helvetica","bold");doc.setFontSize(10);doc.text("FIRMA DEL TRANSPORTISTA",20,y);y+=8;
    if(s.firmaDataUrl){
      doc.addImage(s.firmaDataUrl,"PNG",20,y,80,36);y+=40;
    }else{
      doc.setDrawColor(180,180,180);doc.rect(20,y,80,36);y+=40;
    }
    doc.setDrawColor(0,0,0);doc.line(20,y+4,100,y+4);
    doc.setFont("helvetica","normal");doc.setFontSize(8);doc.setTextColor(100,100,100);
    doc.text(s.firmante||"Firma y aclaración",60,y+9,{align:"center"});
    doc.save(`salida_${s.logistica}_${s.turno||""}_${s.fecha||""}.pdf`);
  };

  if(subTab==="sesiones"){
    return(
      <div style={{maxWidth:"600px",margin:"0 auto",padding:"1rem 0"}}>
        <div style={{display:"flex",gap:"6px",marginBottom:"1rem",alignItems:"center"}}>
          <button onClick={()=>setSubTab("despacho")} style={{...S.btnSm(false),padding:"6px 16px",fontSize:"0.82rem"}}>← Salida</button>
          <div style={{flex:1,fontWeight:700,fontSize:"0.95rem"}}>Cierres de sesión</div>
          <button onClick={()=>{setSesionesLoading(true);getDocs(query(collection(db,"sesionesSalida"),orderBy("creadoEn","desc"),limit(60))).then(snap=>setSesiones(snap.docs.map(d=>({id:d.id,...d.data()})))).catch(err=>console.error("Error al actualizar sesiones:",err)).finally(()=>setSesionesLoading(false));}}
            style={{...S.btnSm(false),padding:"4px 10px",fontSize:"0.75rem"}}>↺ Actualizar</button>
        </div>
        {sesionesLoading&&<div style={{color:"#6b7280",textAlign:"center",padding:"2rem",fontSize:"0.85rem"}}>Cargando…</div>}
        {!sesionesLoading&&sesiones.length===0&&<div style={{color:"#4b5563",textAlign:"center",padding:"2rem",fontSize:"0.85rem"}}>No hay cierres registrados</div>}
        <div style={{display:"flex",flexDirection:"column",gap:"8px"}}>
          {sesiones.map(s=>{
            const lciS=lc[s.logistica]||{};
            const expanded=sesionExpandida===s.id;
            const fechaHora=s.creadoEn?new Date(s.creadoEn).toLocaleString("es-AR",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"}):"";
            return(
              <div key={s.id} style={{background:"#0f1420",border:"1px solid #1a1f2e",borderRadius:"12px",overflow:"hidden"}}>
                {/* Cabecera de sesión */}
                <div onClick={()=>setSesionExpandida(expanded?null:s.id)}
                  style={{padding:"0.75rem 1rem",cursor:"pointer",display:"flex",alignItems:"center",gap:"10px",flexWrap:"wrap"}}>
                  <div style={{width:"9px",height:"9px",borderRadius:"50%",background:lciS.color||"#6b7280",flexShrink:0}}/>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{display:"flex",gap:"6px",alignItems:"center",flexWrap:"wrap"}}>
                      <span style={{fontWeight:700,color:lciS.color||"#fff",fontSize:"0.88rem"}}>{lciS.nombreFormal||s.logistica}</span>
                      {(Array.isArray(s.turno)?s.turno:[s.turno]).filter(Boolean).map(t=>{const tc=TURNO_C[t]||{c:"#8b5cf6",bg:"#1a1f2e"};return(<span key={t} style={{background:tc.bg,color:tc.c,padding:"1px 7px",borderRadius:"5px",fontWeight:700,fontSize:"0.65rem",border:`1px solid ${tc.c}`,marginRight:"3px"}}>{t}</span>);})}
                      {s.firmaDataUrl&&<span style={{background:"#041f14",color:"#34d399",padding:"1px 7px",borderRadius:"5px",fontSize:"0.62rem",fontWeight:700,border:"1px solid #065f46"}}>✓ Firmado</span>}
                    </div>
                    <div style={{color:"#6b7280",fontSize:"0.7rem",marginTop:"2px"}}>{fechaHora}{s.operador&&" · "+s.operador}</div>
                  </div>
                  <div style={{display:"flex",gap:"10px",alignItems:"center",flexShrink:0}}>
                    <div style={{textAlign:"center"}}>
                      <div style={{fontWeight:800,fontSize:"1rem",color:"#fff"}}>{s.totalPedidos}</div>
                      <div style={{color:"#6b7280",fontSize:"0.6rem"}}>pedidos</div>
                    </div>
                    <div style={{textAlign:"center"}}>
                      <div style={{fontWeight:700,fontSize:"0.85rem",color:"#34d399"}}>{s.totalFlex}</div>
                      <div style={{color:"#6b7280",fontSize:"0.6rem"}}>FLEX</div>
                    </div>
                    <div style={{textAlign:"center"}}>
                      <div style={{fontWeight:700,fontSize:"0.85rem",color:"#f59e0b"}}>{s.totalNoFlex}</div>
                      <div style={{color:"#6b7280",fontSize:"0.6rem"}}>NO FL.</div>
                    </div>
                    <div style={{textAlign:"center"}}>
                      <div style={{fontWeight:700,fontSize:"0.85rem",color:"#a78bfa"}}>{s.totalBultos}</div>
                      <div style={{color:"#6b7280",fontSize:"0.6rem"}}>bultos</div>
                    </div>
                    <div style={{color:"#6b7280",fontSize:"0.85rem"}}>{expanded?"▲":"▼"}</div>
                  </div>
                </div>
                {/* Detalle expandido */}
                {expanded&&(
                  <div style={{borderTop:"1px solid #1a1f2e",padding:"0.8rem 1rem"}}>
                    {/* Botón descargar PDF */}
                    <button onClick={()=>generarPDFSesion(s,lciS)}
                      style={{width:"100%",padding:"0.6rem",borderRadius:"8px",background:"#12172a",border:"1px solid "+(lciS.color||"#1a1f2e"),color:lciS.color||"#9ca3af",fontWeight:700,fontSize:"0.8rem",cursor:"pointer",marginBottom:"0.8rem"}}>
                      ⬇ Descargar PDF
                    </button>
                    {/* Firma */}
                    {s.firmaDataUrl&&(
                      <div style={{marginBottom:"0.8rem"}}>
                        <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"5px"}}>Firma</div>
                        <img src={s.firmaDataUrl} alt="Firma" style={{maxWidth:"180px",borderRadius:"6px",border:"1px solid #1a1f2e",background:"#0f1420"}}/>
                      </div>
                    )}
                    {/* Envíos */}
                    {s.enviosDetalle&&s.enviosDetalle.length>0&&(
                      <div>
                        <div style={{color:"#6b7280",fontSize:"0.62rem",fontWeight:700,textTransform:"uppercase",marginBottom:"5px"}}>Envíos despachados</div>
                        <div style={{display:"flex",flexDirection:"column",gap:"3px"}}>
                          {s.enviosDetalle.map((e,i)=>(
                            <div key={i} style={{display:"flex",gap:"8px",alignItems:"center",padding:"0.3rem 0.5rem",borderRadius:"6px",background:"#080c14"}}>
                              <div style={{color:"#4b5563",fontSize:"0.65rem",width:"16px",textAlign:"right",flexShrink:0}}>{i+1}</div>
                              <div style={{flex:1,minWidth:0}}>
                                <span style={{color:"#e5e7eb",fontSize:"0.75rem",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",display:"block"}}>{e.direccion}</span>
                                {e.nroOrdenTN&&<span style={{color:"#6b7280",fontSize:"0.65rem"}}>#{e.nroOrdenTN}</span>}
                              </div>
                              <div style={{display:"flex",gap:"5px",flexShrink:0,alignItems:"center"}}>
                                {e.reprogramado&&<span style={{background:"#1c1500",color:"#fbbf24",border:"1px solid #78350f",padding:"0 4px",borderRadius:"3px",fontSize:"0.55rem",fontWeight:700}}>⟳R</span>}
                                <span style={{color:(e.origen||"")==="ML"?"#34d399":"#f59e0b",fontSize:"0.62rem",fontWeight:700}}>{(e.origen||"")==="ML"?"FLEX":"NO FL."}</span>
                                <span style={{color:"#6b7280",fontSize:"0.62rem"}}>{e.bultos||1}b</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // ── Vista selector de logística (Paso 1) ────────────────────────
  if(!logSel&&!logPreSel){
    // Lock: si hay una sesión guardada, mostrar solo la oferta de continuar/descartar
    if(sesionGuardadaOffer){
      return(
        <div style={{maxWidth:"600px",margin:"0 auto",padding:"1rem 0"}}>
          <div style={{background:card,border:"1px solid #065f46",borderRadius:"14px",padding:"1.5rem"}}>
            <div style={{fontWeight:800,fontSize:"1.1rem",marginBottom:"0.5rem"}}>🚚 Salida</div>
            <div style={{padding:"1rem",background:"#041f14",border:"1px solid #065f46",borderRadius:"12px"}}>
              <div style={{color:"#34d399",fontWeight:700,fontSize:"0.95rem",marginBottom:"4px"}}>
                📱 Sesión en curso — {sesionGuardadaOffer.sesionIds?.length??0} en sesión
              </div>
              <div style={{color:"#6b7280",fontSize:"0.78rem",marginBottom:"12px"}}>
                {sesionGuardadaOffer.logSel} · Turno {Array.isArray(sesionGuardadaOffer.turnoSel)?sesionGuardadaOffer.turnoSel.join(" · "):sesionGuardadaOffer.turnoSel} · {sesionGuardadaOffer.fecha}
              </div>
              <div style={{color:"#fbbf24",fontSize:"0.75rem",marginBottom:"12px"}}>
                ⚠ Hay una sesión activa. Para iniciar una nueva, primero cerrá o descartá esta.
              </div>
              <button onClick={()=>{
                const ids=sesionGuardadaOffer.sesionIds||[];
                const t=sesionGuardadaOffer.turnoSel;
                setLogSel(sesionGuardadaOffer.logSel);
                setTurnoSel(Array.isArray(t)?t:t?[t]:[]);
                setSesionIds(ids);
                setFecha(sesionGuardadaOffer.fecha);
                setSesionGuardadaOffer(null);
              }} style={{width:"100%",padding:"0.65rem",borderRadius:"8px",background:"#166534",border:"none",color:"#fff",fontWeight:700,fontSize:"0.85rem",cursor:"pointer",marginBottom:"6px"}}>
                ▶ Continuar sesión
              </button>
              <button onClick={()=>{localStorage.removeItem("salida_sesion_activa");setSesionGuardadaOffer(null);}}
                style={{width:"100%",padding:"0.35rem",background:"transparent",border:"none",color:"#6b7280",fontSize:"0.72rem",cursor:"pointer"}}>
                Descartar y empezar nueva
              </button>
            </div>
          </div>
        </div>
      );
    }
    return(
      <div style={{maxWidth:"600px",margin:"0 auto",padding:"1rem 0"}}>
        <div style={{background:card,border:`1px solid ${brd}`,borderRadius:"14px",padding:"1.5rem"}}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:"0.3rem"}}>
            <div style={{fontWeight:800,fontSize:"1.1rem"}}>🚚 Salida</div>
            <div style={{display:"flex",gap:"6px"}}>
              {puedeHistorial&&<button onClick={()=>setSubTab("historial")} style={{...S.btnSm(false),padding:"4px 10px",fontSize:"0.75rem",color:"#6b7280"}}>📋 Historial</button>}
              {esAdmin&&<button onClick={()=>setSubTab("sesiones")} style={{...S.btnSm(false),padding:"4px 10px",fontSize:"0.75rem",color:"#6b7280"}}>📄 Cierres</button>}
            </div>
          </div>
          <div style={{color:muted,fontSize:"0.8rem",marginBottom:"1.5rem"}}>Seleccioná la logística para iniciar la sesión de despacho</div>
          {/* Selector de fecha */}
          <div style={{marginBottom:"1.2rem"}}>
            <label style={{display:"block",color:muted,fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",marginBottom:"4px"}}>Fecha</label>
            <input type="date" value={fecha} onChange={e=>setFecha(e.target.value)}
              style={{background:"#12172a",border:`1px solid ${brd}`,borderRadius:"8px",color:"#fff",padding:"0.45rem 0.7rem",fontSize:"0.85rem",width:"auto"}}/>
          </div>
          {/* Logísticas — paso 1 */}
          <label style={{display:"block",color:muted,fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",marginBottom:"8px"}}>Logística</label>
          <div style={{display:"flex",flexDirection:"column",gap:"10px"}}>
            {logActivas.map(l=>{
              const lci=lc[l]||{};
              const pedL=envios.filter(e=>{const f=e.fecha||e.fechaVenta||"";return f===fecha&&e.trans===l&&getEstado(e)==="asignado"&&e.estado!=="cancelado";});
              const prepL=pedL.filter(e=>e.preparado).length;
              const despL=pedL.filter(e=>e.despachado).length;
              // Pendientes sin despachar: hoy y días anteriores
              const pendHoy=pedL.filter(e=>!e.despachado).length;
              const pendAnt=envios.filter(e=>{const f=e.fecha||e.fechaVenta||"";return f<fecha&&e.trans===l&&getEstado(e)==="asignado"&&e.estado!=="cancelado"&&!e.despachado;}).length;
              const hasPend=pendHoy>0||pendAnt>0;
              return(
                <button key={l} onClick={()=>setLogPreSel(l)}
                  style={{display:"flex",alignItems:"center",gap:"14px",padding:"1rem 1.2rem",borderRadius:"12px",
                    background:"#12172a",border:`2px solid ${hasPend?"#7f1d1d":(lci.color||brd)+"22"}`,cursor:"pointer",textAlign:"left",transition:"border-color 0.15s"}}>
                  <div style={{width:"12px",height:"12px",borderRadius:"50%",background:lci.color||"#6b7280",flexShrink:0}}/>
                  <div style={{flex:1}}>
                    <div style={{fontWeight:800,fontSize:"1rem",color:lci.color||"#fff"}}>{l}</div>
                    {lci.nombreFormal&&<div style={{color:muted,fontSize:"0.72rem"}}>{lci.nombreFormal}</div>}
                  </div>
                  <div style={{textAlign:"right",fontSize:"0.72rem",color:muted}}>
                    <div style={{fontWeight:700,color:"#fff",fontSize:"0.85rem"}}>{pedL.length} pedidos</div>
                    <div>{prepL} prep · {despL} desp</div>
                    {hasPend&&(
                      <div style={{display:"flex",gap:"4px",justifyContent:"flex-end",marginTop:"3px"}}>
                        {pendHoy>0&&<span style={{background:"#450a0a",color:"#fca5a5",border:"1px solid #7f1d1d",borderRadius:"20px",padding:"1px 7px",fontSize:"0.68rem",fontWeight:700}}>{pendHoy} hoy</span>}
                        {pendAnt>0&&<span style={{background:"#2a0f0f",color:"#f87171",border:"1px solid #4b1c1c",borderRadius:"20px",padding:"1px 7px",fontSize:"0.68rem",fontWeight:700}}>{pendAnt} ant.</span>}
                      </div>
                    )}
                  </div>
                  <div style={{color:muted,fontSize:"1rem"}}>›</div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  // ── Vista selector de turno (Paso 2) ────────────────────────────
  if(!logSel&&logPreSel){
    const lciPre=lc[logPreSel]||{};
    const pedPre=envios.filter(e=>{const f=e.fecha||e.fechaVenta||"";return f===fecha&&e.trans===logPreSel&&getEstado(e)==="asignado"&&e.estado!=="cancelado";});
    const pedPendientes=envios.filter(e=>{const f=e.fecha||e.fechaVenta||"";return f!==fecha&&e.trans===logPreSel&&getEstado(e)==="asignado"&&e.estado!=="cancelado"&&!e.despachado;});
    const toggleTurno=(t)=>setTurnoSel(prev=>prev.includes(t)?prev.filter(x=>x!==t):[...prev,t]);
    return(
      <div style={{maxWidth:"600px",margin:"0 auto",padding:"1rem 0"}}>
        <div style={{background:card,border:`1px solid ${brd}`,borderRadius:"14px",padding:"1.5rem"}}>
          <button onClick={()=>{setLogPreSel(null);setTurnoSel([]);}} style={{...S.btnSm(false),padding:"4px 12px",fontSize:"0.75rem",marginBottom:"1.2rem"}}>← Volver</button>
          {/* Logística elegida */}
          <div style={{display:"flex",alignItems:"center",gap:"10px",marginBottom:"1.5rem",padding:"0.75rem 1rem",background:"#12172a",borderRadius:"10px",border:`1px solid ${lciPre.color||brd}44`}}>
            <div style={{width:"10px",height:"10px",borderRadius:"50%",background:lciPre.color||"#6b7280",flexShrink:0}}/>
            <div style={{fontWeight:700,color:lciPre.color||"#fff",flex:1}}>{logPreSel}</div>
            {lciPre.nombreFormal&&<div style={{color:muted,fontSize:"0.75rem"}}>{lciPre.nombreFormal}</div>}
            <div style={{color:muted,fontSize:"0.78rem"}}>{pedPre.length} pedidos</div>
          </div>
          {/* Selector multi-turno: toggle buttons */}
          <label style={{display:"block",color:muted,fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",marginBottom:"10px"}}>
            Turno/s — seleccioná todos los que aplican
          </label>
          <div style={{display:"flex",gap:"10px",flexWrap:"wrap",marginBottom:"1.2rem"}}>
            {TURNOS.map(t=>{
              const tc=TURNO_C[t]||{c:"#8b5cf6",bg:"#1a1f2e"};
              const sel=turnoSel.includes(t);
              const pedT=pedPre.filter(e=>!e.turno||e.turno===t);
              const pendT=pedT.filter(e=>!e.despachado).length;
              const despT=pedT.length-pendT;
              return(
                <button key={t} onClick={()=>toggleTurno(t)}
                  style={{flex:"1 1 120px",display:"flex",flexDirection:"column",alignItems:"center",gap:"6px",padding:"1.2rem 1rem",borderRadius:"12px",
                    background:sel?tc.bg+"88":tc.bg+"22",color:tc.c,
                    border:`2px solid ${sel?tc.c:tc.c+"44"}`,cursor:"pointer",fontWeight:800,fontSize:"1.1rem",
                    boxShadow:sel?`0 0 0 2px ${tc.c}44`:"none",transition:"all 0.15s"}}>
                  {sel?"✓ ":""}{t}
                  <span style={{color:muted,fontSize:"0.7rem",fontWeight:400}}>{pedT.length} pedidos</span>
                  {pedT.length>0&&(
                    <span style={{fontSize:"0.65rem",fontWeight:600,color:pendT===0?"#10b981":"#f59e0b"}}>
                      {pendT===0?"✓ todos despachados":`${pendT} sin despachar`}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <button
            disabled={turnoSel.length===0}
            onClick={()=>{setLogSel(logPreSel);setSesionIds([]);setResultado(null);}}
            style={{width:"100%",padding:"0.75rem",borderRadius:"10px",
              background:turnoSel.length>0?"linear-gradient(135deg,#6366f1,#4f46e5)":"#1a1f2e",
              border:"none",color:turnoSel.length>0?"#fff":"#374151",
              fontWeight:700,fontSize:"0.95rem",cursor:turnoSel.length>0?"pointer":"not-allowed",transition:"all 0.15s"}}>
            {turnoSel.length===0?"Seleccioná al menos un turno":`Iniciar sesión · ${turnoSel.join(" + ")}`}
          </button>
          {/* Pedidos pendientes de otras fechas */}
          {pedPendientes.length>0&&(
            <div style={{marginTop:"1rem",background:"#1c0a00",border:"1px solid #7f1d1d",borderRadius:"10px",padding:"0.75rem 1rem"}}>
              <div style={{color:"#fca5a5",fontWeight:700,fontSize:"0.8rem",marginBottom:"0.5rem"}}>
                ⚠ {pedPendientes.length} pedido{pedPendientes.length!==1?"s":""} pendiente{pedPendientes.length!==1?"s":""} de otras fechas
              </div>
              <div style={{display:"flex",flexDirection:"column",gap:"4px"}}>
                {pedPendientes.slice(0,8).map(e=>{
                  const f=e.fecha||e.fechaVenta||"";
                  const fechaStr=f?fmtCorta(f):"sin fecha";
                  return(
                    <div key={e.id} style={{display:"flex",gap:"8px",alignItems:"center",fontSize:"0.72rem",color:"#9ca3af"}}>
                      <span style={{background:"#450a0a",color:"#f87171",borderRadius:"4px",padding:"0px 6px",fontWeight:700,flexShrink:0}}>{fechaStr}</span>
                      <span style={{color:"#7dd3fc",fontWeight:600}}>{e.nroOrdenTN?"#"+e.nroOrdenTN:""}</span>
                      <span style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{e.clienteNombre||e.direccion||""}</span>
                    </div>
                  );
                })}
                {pedPendientes.length>8&&<div style={{color:"#6b7280",fontSize:"0.68rem"}}>...y {pedPendientes.length-8} más</div>}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ── Vista de sesión activa ────────────────────────────────────────
  const lci=lc[logSel]||{};
  const logColor=lci.color||"#6366f1";
  const logBg=lci.bg||"#12172a";

  // Helpers para PDF y UI: dirección sin referencia, nro de envío unificado
  const dirCorta=(dir)=>(dir||"").split(/\s*\/\s*/)[0].trim();
  // Los envíos de Post Venta no tienen seguimiento ni nro TN: se referencian por su ID (PV0175E)
  const nroRef=(e)=>e.nroSeguimiento||  (e.nroOrdenTN?"#"+e.nroOrdenTN:(e.pvCasoId?e.id:(e.origen==="Manual"?String(e.id).slice(-8):"")));
  const nroRefPDF=(e)=>e.nroSeguimiento||(e.nroOrdenTN?"#"+e.nroOrdenTN:(e.pvCasoId?e.id:""));

  // Generar PDF con jsPDF y guardar sesión en Firestore.
  // sesionIds es la fuente autoritativa: no depende del flag e.despachado
  // que puede perderse si el browser cierra antes de persistir el estado.
  const generarYCerrar=async(conPDF)=>{
    if(guardandoCierre)return;
    setGuardandoCierre(true);
    try{
      // Marcar como despachados al cierre (no al escanear)
      const ts=new Date().toISOString();
      const despachoPor=sesion?.nombre||sesion?.email||"";
      const sesionSet=new Set(sesionIds);
      setEnvios(pv=>pv.map(e=>sesionSet.has(e.id)?{...e,despachado:true,despachoTs:ts,despachoLogistica:logSel,despachoPor}:e));
      const despachados_cierre=sesionIds.map(id=>enviosMap.get(id)).filter(Boolean);
      const totalFlex=despachados_cierre.filter(e=>(e.origen||"")==="ML").length;
      const totalNoFlex=despachados_cierre.length-totalFlex;
      const totalBultos=despachados_cierre.reduce((s,e)=>s+(e.bultos||1),0);
      const operador=sesion?.nombre||sesion?.usuario||sesion?.email||"";
      const firmanteNombre=firmante.trim();
      // Guardar firmante por logística para autocompletar en próximas sesiones
      if(firmanteNombre)localStorage.setItem(`salida_firmante_${logSel}`,firmanteNombre);
      // ── Paso 1: persistir despachado en Firestore ANTES de generar el PDF.
      // Si se hace después, el usuario puede cerrar la pestaña al ver la descarga
      // y los updateDoc quedan incompletos (race condition que deja envíos "pendientes").
      await Promise.all(despachados_cierre.map(e=>
        updateDoc(doc(db,"envios",e.id),{
          despachado:true,
          despachoTs:ts,
          despachoLogistica:logSel,
          despachoPor,
        }).catch(err=>console.error("Error persistiendo despachado:",e.id,err))
      ));
      console.log("despacho persistido:",despachados_cierre.length,"envíos");
      // ── Paso 2: notificar TN ANTES del PDF — igual que Firestore, si el usuario cierra
      // la tab al ver la descarga las llamadas a TN quedarían sin ejecutar.
      const conTN=despachados_cierre.filter(e=>e.origen==="Tienda Nube"&&(e.idTN||e.id));
      if(conTN.length>0){
        await Promise.all(conTN.map(e=>{
          const orderTNId=e.idTN||e.id;
          return apiFetch("/api/marcar-enviado-tn",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({orderTNId})})
            .then(r=>r.json().catch(()=>({})))
            .then(d=>console.log("TN dispatch result",orderTNId,d))
            .catch(err=>console.warn("TN dispatch warn",orderTNId,err));
        }));
        console.log("TN dispatch completado:",conTN.length,"pedidos");
      }
      // ── Paso 3: generar PDF (ya con Firestore y TN actualizados — el usuario puede cerrar después)
      if(conPDF){
        const doc=new jsPDF();
        const W=doc.internal.pageSize.getWidth();
        // Título
        doc.setFillColor(15,20,32);doc.rect(0,0,W,24,"F");
        doc.setTextColor(255,255,255);doc.setFontSize(16);doc.setFont("helvetica","bold");
        doc.text("CONSTANCIA DE SALIDA",W/2,15,{align:"center"});
        doc.setTextColor(0,0,0);
        // Info
        let y=32;
        doc.setFontSize(10);doc.setFont("helvetica","normal");
        const logNombre=lci.nombreFormal?`${lci.nombreFormal} (${logSel})`:logSel;
        doc.text(`Logística: ${logNombre}`,20,y);doc.text(`Fecha: ${fecha}`,110,y);y+=6;
        doc.text(`Turno: ${Array.isArray(turnoSel)?turnoSel.join(" + "):turnoSel}`,20,y);doc.text(`Operador: ${operador}`,110,y);y+=6;
        doc.text(`Generado: ${new Date().toLocaleString("es-AR")}`,20,y);y+=8;
        // Resumen
        doc.setFillColor(240,244,255);doc.roundedRect(18,y,W-36,18,3,3,"F");
        doc.setFont("helvetica","bold");doc.setFontSize(9);
        const resItems=[
          {label:"Despachados",val:despachados_cierre.length},
          {label:"FLEX",val:totalFlex},
          {label:"NO FLEX",val:totalNoFlex},
          {label:"Total bultos",val:totalBultos},
        ];
        const colW=(W-36)/4;
        resItems.forEach((item,i)=>{
          const cx=20+i*colW+colW/2;
          doc.setFontSize(16);doc.setTextColor(30,80,200);doc.text(String(item.val),cx,y+10,{align:"center"});
          doc.setFontSize(7);doc.setTextColor(100,100,100);doc.text(item.label,cx,y+15.5,{align:"center"});
        });
        y+=24;doc.setTextColor(0,0,0);
        // Tabla envíos despachados
        if(despachados_cierre.length>0){
          doc.setFont("helvetica","bold");doc.setFontSize(9.5);doc.text("DETALLE DE ENVÍOS",20,y);y+=5;
          doc.setFillColor(30,40,70);doc.rect(20,y,W-40,6.5,"F");
          doc.setTextColor(255,255,255);doc.setFontSize(7);
          doc.text("#",22,y+4.5);doc.text("Dirección / Ciudad",30,y+4.5);
          doc.text("N° Envío/Orden",128,y+4.5);doc.text("Blt",168,y+4.5);doc.text("Tipo",178,y+4.5);y+=6.5;
          doc.setTextColor(0,0,0);doc.setFont("helvetica","normal");
          despachados_cierre.forEach((e,i)=>{
            if(y>272){doc.addPage();y=20;}
            if(i%2===0){doc.setFillColor(248,249,252);doc.rect(20,y,W-40,5.5,"F");}
            doc.setFontSize(7);
            doc.text(String(i+1),22,y+3.8);
            const dc=dirCorta(e.direccion);
            const ciudad=e.ciudad||e.localidad||"";
            const dp=ciudad?dc+" · "+ciudad:dc;
            doc.text(dp.length>44?dp.slice(0,41)+"…":dp,30,y+3.8);
            const nroPDF=nroRefPDF(e);
            const nroPDFTxt=nroPDF.length>20?nroPDF.slice(-20):nroPDF;
            doc.text(nroPDFTxt||"-",128,y+3.8);
            doc.text(String(e.bultos||1),170,y+3.8);
            const tipo=(e.origen||"")==="ML"?"FLEX":"NO FL.";
            doc.text(tipo,178,y+3.8);
            y+=5.5;
          });
        }
        // Tabla pendientes (no despachados)
        if(lotePend.length>0){
          y+=5;if(y>262){doc.addPage();y=20;}
          doc.setFont("helvetica","bold");doc.setFontSize(9.5);doc.setTextColor(180,80,0);doc.text("ENVÍOS NO DESPACHADOS",20,y);y+=5;
          doc.setFillColor(120,53,15);doc.rect(20,y,W-40,6.5,"F");
          doc.setTextColor(255,255,255);doc.setFontSize(7);
          doc.text("#",22,y+4.5);doc.text("Dirección / Ciudad",30,y+4.5);doc.text("N° Envío/Orden",128,y+4.5);doc.text("Motivo",162,y+4.5);y+=6.5;
          doc.setTextColor(0,0,0);doc.setFont("helvetica","normal");
          lotePend.forEach((e,i)=>{
            if(y>272){doc.addPage();y=20;}
            if(i%2===0){doc.setFillColor(255,248,240);doc.rect(20,y,W-40,5.5,"F");}
            doc.setFontSize(7);
            doc.text(String(i+1),22,y+3.8);
            const dc=dirCorta(e.direccion);
            const ciudad=e.ciudad||e.localidad||"";
            const dp=ciudad?dc+" · "+ciudad:dc;
            doc.text(dp.length>38?dp.slice(0,35)+"…":dp,30,y+3.8);
            const nroPDF=nroRefPDF(e);
            doc.text((nroPDF.length>15?nroPDF.slice(-15):nroPDF)||"-",128,y+3.8);
            const nota=(notasPendientes[e.id]||"").slice(0,28);
            if(nota){doc.setTextColor(120,60,0);doc.text(nota,162,y+3.8);doc.setTextColor(0,0,0);}
            y+=5.5;
          });
        }
        // Firma — intentar que quede en la misma hoja
        y+=4;if(y>252){doc.addPage();y=20;}
        doc.setFont("helvetica","bold");doc.setFontSize(10);doc.setTextColor(0,0,0);doc.text("FIRMA DEL TRANSPORTISTA",20,y);y+=8;
        if(firmaData){
          doc.addImage(firmaData,"PNG",20,y,80,36);y+=40;
        }else{
          doc.setDrawColor(180,180,180);doc.rect(20,y,80,36);y+=40;
        }
        doc.setDrawColor(0,0,0);doc.line(20,y+4,100,y+4);
        doc.setFont("helvetica","normal");doc.setFontSize(8);doc.setTextColor(100,100,100);
        const lineaFirma=firmanteNombre||"Firma y aclaración";
        doc.text(lineaFirma,60,y+9,{align:"center"});
        doc.save(`salida_${logSel}_${Array.isArray(turnoSel)?turnoSel.join("-"):turnoSel}_${fecha}.pdf`);
      }
      // Limpiar sesión activa del localStorage y Firestore
      localStorage.removeItem("salida_sesion_activa");
      deleteDoc(doc(db,"sesionesSalidaActiva","activa_"+(sesion?.id||"anon"))).catch(()=>{});
      // ── Paso 4: guardar sesión en Firestore (best effort — no bloquea; firma puede ser grande)
      // La firma puede exceder el límite de 1MB de Firestore → guardamos sin firma si falla
      const sesionData={
        fecha,logistica:logSel,turno:turnoSel,operador,firmante:firmanteNombre||null,
        creadoEn:new Date().toISOString(),
        totalPedidos:despachados_cierre.length,totalFlex,totalNoFlex,totalBultos,
        totalPendientes:lotePend.length,
        enviosIds:despachados_cierre.map(e=>e.id),
        enviosDetalle:despachados_cierre.map(e=>({
          id:e.id,direccion:e.direccion,ciudad:e.ciudad||e.localidad||"",bultos:e.bultos||1,
          origen:e.origen||"",nroOrdenTN:e.nroOrdenTN||null,
          nroSeguimiento:e.nroSeguimiento||null,despachoTs:e.despachoTs||null,
          reprogramado:e.reprogramado||false,
        })),
        pendientesDetalle:lotePend.map(e=>({
          id:e.id,direccion:e.direccion,bultos:e.bultos||1,
          nroOrdenTN:e.nroOrdenTN||null,
          nota:notasPendientes[e.id]||null,
        })),
      };
      addDoc(collection(db,"sesionesSalida"),{
        ...sesionData,
        firmaDataUrl:conPDF&&firmaData?firmaData:null,
      }).catch(err=>{
        console.warn("Error guardando sesión (posiblemente firma muy grande), reintentando sin firma:",err.message);
        // Si falló (ej. firma supera 1MB de Firestore), guardar sin firma
        addDoc(collection(db,"sesionesSalida"),{...sesionData,firmaDataUrl:null})
          .catch(err2=>console.error("Error guardando sesión sin firma:",err2));
      });
    }catch(err){console.error("Error cierre sesión:",err);}
    finally{setGuardandoCierre(false);}
    liberarLogistica();
  };

  // ── Modal de cierre de sesión ─────────────────────────────────────
  if(modalCierre){
    const totalFlex=despachados.filter(e=>(e.origen||"")==="ML").length;
    const totalNoFlex=despachados.length-totalFlex;
    const totalBultos=despachados.reduce((s,e)=>s+(e.bultos||1),0);
    return(
      <div style={{position:"fixed",inset:0,zIndex:500,background:"rgba(0,0,0,0.85)",display:"flex",alignItems:"center",justifyContent:"center",padding:"1rem",overflowY:"auto"}}>
        <div style={{background:"#0f1420",border:"1px solid #1a1f2e",borderRadius:"18px",padding:"1.5rem",width:"100%",maxWidth:"480px",maxHeight:"90vh",overflowY:"auto"}}>
          {/* Header */}
          <div style={{fontWeight:900,fontSize:"1.1rem",marginBottom:"0.3rem"}}>Cerrar sesión de despacho</div>
          <div style={{color:"#6b7280",fontSize:"0.8rem",marginBottom:"1.2rem"}}>{lci.nombreFormal||logSel}{lci.nombreFormal?` (${logSel})`:""} · Turno {Array.isArray(turnoSel)?turnoSel.join(" + "):turnoSel} · {fecha}</div>
          {/* Resumen — lote completo del día */}
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr 1fr",gap:"8px",marginBottom:"1.2rem"}}>
            {[
              {label:"Despachados",val:despachados.length,color:logColor},
              {label:"FLEX",val:totalFlex,color:"#34d399"},
              {label:"NO FLEX",val:totalNoFlex,color:"#f59e0b"},
              {label:"Bultos",val:totalBultos,color:"#a78bfa"},
            ].map(({label,val,color})=>(
              <div key={label} style={{background:"#12172a",border:"1px solid #1a1f2e",borderRadius:"10px",padding:"0.7rem 0.5rem",textAlign:"center"}}>
                <div style={{fontSize:"1.6rem",fontWeight:900,color}}>{val}</div>
                <div style={{fontSize:"0.65rem",color:"#6b7280",marginTop:"2px"}}>{label}</div>
              </div>
            ))}
          </div>
          {/* Pendientes (no despachados) con campo de nota */}
          {lotePend.length>0&&(
            <div style={{marginBottom:"1.2rem",padding:"0.9rem",background:"#1c0f04",border:"1px solid #78350f",borderRadius:"10px"}}>
              <div style={{color:"#f59e0b",fontWeight:700,fontSize:"0.78rem",marginBottom:"8px",textTransform:"uppercase",letterSpacing:"0.04em"}}>
                ⚠ {lotePend.length} sin despachar — justificación
              </div>
              <div style={{display:"flex",flexDirection:"column",gap:"6px"}}>
                {lotePend.map(e=>(
                  <div key={e.id} style={{background:"#120a02",borderRadius:"8px",padding:"0.5rem 0.7rem"}}>
                    <div style={{fontSize:"0.75rem",color:"#fbbf24",fontWeight:600,marginBottom:"4px",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                      {e.nroOrdenTN?"#"+e.nroOrdenTN+" — ":""}{e.direccion}
                    </div>
                    <input
                      value={notasPendientes[e.id]||""}
                      onChange={ev=>setNotasPendientes(prev=>({...prev,[e.id]:ev.target.value}))}
                      placeholder="Motivo (ej: ausente, dirección incorrecta…)"
                      style={{width:"100%",background:"#0a0602",border:"1px solid #78350f",borderRadius:"6px",color:"#fff",padding:"0.35rem 0.55rem",fontSize:"0.75rem",outline:"none",boxSizing:"border-box"}}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
          {/* Firma */}
          <div style={{marginBottom:"0.8rem"}}>
            <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",marginBottom:"6px"}}>
              <label style={{color:"#6b7280",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase"}}>Firma del transportista</label>
              <button onClick={()=>{
                if(firmaRef.current){
                  const ctx=firmaRef.current.getContext("2d");
                  ctx.fillStyle="#0f1420";ctx.fillRect(0,0,firmaRef.current.width,firmaRef.current.height);
                }
                setFirmaData(null);
              }} style={{fontSize:"0.7rem",color:"#6b7280",background:"transparent",border:"1px solid #1a1f2e",borderRadius:"6px",padding:"2px 8px",cursor:"pointer"}}>
                Limpiar
              </button>
            </div>
            <canvas ref={firmaRef} width={440} height={180}
              style={{width:"100%",height:"180px",borderRadius:"10px",border:"1px solid #1a1f2e",cursor:"crosshair",touchAction:"none",display:"block"}}/>
            {!firmaData&&<div style={{color:"#4b5563",fontSize:"0.72rem",marginTop:"4px",textAlign:"center"}}>Firmá arriba con el dedo o el mouse</div>}
          </div>
          {/* Firmante (nombre y apellido) */}
          <div style={{marginBottom:"1.2rem"}}>
            <label style={{display:"block",color:"#6b7280",fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",marginBottom:"5px"}}>Nombre y apellido del firmante</label>
            <input
              value={firmante}
              onChange={e=>setFirmante(e.target.value)}
              placeholder="Ej: Juan García"
              list="firmante-sugerencias"
              style={{width:"100%",background:"#12172a",border:"1px solid #1a1f2e",borderRadius:"8px",color:"#fff",padding:"0.5rem 0.75rem",fontSize:"0.85rem",outline:"none",boxSizing:"border-box"}}
            />
            <datalist id="firmante-sugerencias">
              {firmante&&<option value={firmante}/>}
            </datalist>
          </div>
          {/* Acciones */}
          <div style={{display:"flex",flexDirection:"column",gap:"8px"}}>
            <button onClick={()=>generarYCerrar(true)} disabled={guardandoCierre}
              style={{padding:"0.8rem",borderRadius:"10px",background:`linear-gradient(135deg,${logColor},${logColor}cc)`,border:"none",color:"#fff",fontWeight:700,fontSize:"0.9rem",cursor:"pointer",opacity:guardandoCierre?0.6:1}}>
              {guardandoCierre?"Guardando…":"⬇ Descargar PDF y cerrar"}
            </button>
            <button onClick={()=>generarYCerrar(false)} disabled={guardandoCierre}
              style={{padding:"0.65rem",borderRadius:"10px",background:"transparent",border:"1px solid #374151",color:"#9ca3af",fontWeight:600,fontSize:"0.82rem",cursor:"pointer",opacity:guardandoCierre?0.6:1}}>
              Cerrar sin PDF
            </button>
            <button onClick={()=>setModalCierre(false)} disabled={guardandoCierre}
              style={{padding:"0.5rem",borderRadius:"10px",background:"transparent",border:"none",color:"#4b5563",fontSize:"0.78rem",cursor:"pointer"}}>
              Cancelar
            </button>
          </div>
        </div>
      </div>
    );
  }

  return(
    <div style={{maxWidth:"700px",margin:"0 auto",padding:"1rem 0"}}>
      {/* Header logística */}
      <div style={{background:logBg,border:`2px solid ${logColor}`,borderRadius:"14px",padding:"1rem 1.2rem",marginBottom:"1rem",display:"flex",alignItems:"center",gap:"12px"}}>
        <div style={{width:"14px",height:"14px",borderRadius:"50%",background:logColor,flexShrink:0}}/>
        <div style={{flex:1}}>
          <div style={{display:"flex",alignItems:"center",gap:"8px"}}>
            <div style={{fontWeight:900,fontSize:"1.05rem",color:logColor}}>{logSel}</div>
            {Array.isArray(turnoSel)&&turnoSel.length>0
              ? turnoSel.map(t=>{const tc=TURNO_C[t]||{c:"#8b5cf6",bg:"#1a1f2e"};return(<span key={t} style={{background:tc.bg,color:tc.c,padding:"2px 9px",borderRadius:"6px",fontWeight:700,fontSize:"0.7rem",border:`1px solid ${tc.c}`,marginRight:"4px"}}>{t}</span>);})
              : turnoSel&&<span style={{background:TURNO_C[turnoSel]?.bg||"#1a1f2e",color:TURNO_C[turnoSel]?.c||"#8b5cf6",padding:"2px 9px",borderRadius:"6px",fontWeight:700,fontSize:"0.7rem",border:"1px solid "+(TURNO_C[turnoSel]?.c||"#8b5cf6")}}>{turnoSel}</span>
            }
          </div>
          {lci.nombreFormal&&<div style={{color:muted,fontSize:"0.72rem"}}>{lci.nombreFormal}</div>}
        </div>
        <div style={{textAlign:"right",marginRight:"0.5rem"}}>
          <div style={{fontWeight:800,fontSize:"1.2rem",color:logColor}}>{despachados.length}<span style={{color:muted,fontWeight:400,fontSize:"0.8rem"}}> / {totalLog}</span></div>
          <div style={{color:muted,fontSize:"0.68rem"}}>despachados · {pct}%</div>
        </div>
        <div style={{display:"flex",gap:"6px",flexShrink:0}}>
          {sesionIds.length>0&&(
            <button onClick={()=>setModalCierre(true)}
              style={{padding:"0.4rem 0.8rem",borderRadius:"8px",background:`linear-gradient(135deg,${logColor},${logColor}cc)`,border:"none",color:"#fff",cursor:"pointer",fontSize:"0.72rem",fontWeight:700}}>
              Cerrar sesión
            </button>
          )}
          <button onClick={liberarLogistica}
            style={{padding:"0.4rem 0.8rem",borderRadius:"8px",background:"transparent",border:`1px solid ${muted}`,color:muted,cursor:"pointer",fontSize:"0.72rem",fontWeight:600}}>
            Liberar
          </button>
        </div>
      </div>

      {/* Barra de progreso */}
      {totalLog>0&&(
        <div style={{background:"#12172a",borderRadius:"6px",height:"6px",marginBottom:"1rem",overflow:"hidden"}}>
          <div style={{width:pct+"%",height:"100%",background:logColor,borderRadius:"6px",transition:"width 0.3s"}}/>
        </div>
      )}

      {/* Input de escaneo */}
      <div style={{background:card,border:`1px solid ${brd}`,borderRadius:"14px",padding:"1.2rem",marginBottom:"1rem"}}>
        <div style={{display:"flex",alignItems:"center",gap:"8px",marginBottom:"6px"}}>
          <label style={{color:muted,fontSize:"0.65rem",fontWeight:700,textTransform:"uppercase",flex:1}}>Escanear código</label>
          <button onClick={()=>{inputRef.current?.focus();}}
            title="Escribir código manualmente"
            style={{padding:"3px 10px",borderRadius:"6px",background:"#12172a",border:`1px solid ${brd}`,color:muted,fontSize:"0.72rem",cursor:"pointer"}}>
            ✏️ Escribir
          </button>
        </div>
        <div style={{display:"flex",gap:"8px"}}>
          <input ref={inputRef} value={qrInput} onChange={e=>setQrInput(e.target.value)} onKeyDown={handleKey}
            placeholder="Código de barras, nro de orden TN o seguimiento…"
            style={{flex:1,background:"#12172a",border:`1px solid ${logColor}66`,borderRadius:"10px",color:"#fff",padding:"0.7rem 0.9rem",fontSize:"0.9rem",outline:"none"}}/>
          <button onClick={()=>procesarScan(qrInput)}
            style={{padding:"0.7rem 1.2rem",borderRadius:"10px",background:`linear-gradient(135deg,${logColor},${logColor}cc)`,border:"none",color:"#fff",fontWeight:700,cursor:"pointer",fontSize:"0.85rem",flexShrink:0}}>
            OK
          </button>
          {soportaCamera&&(
            <button onClick={()=>setCamara(p=>!p)}
              title="Escanear con cámara"
              style={{padding:"0.7rem 0.9rem",borderRadius:"10px",background:camara?"#0d1c04":"#12172a",border:"1px solid "+(camara?"#84cc16":brd),color:camara?"#84cc16":muted,fontSize:"1.1rem",cursor:"pointer",flexShrink:0}}>
              📷
            </button>
          )}
        </div>
        {camara&&(
          <div style={{marginTop:"0.8rem",borderRadius:"10px",overflow:"hidden",background:"#000",position:"relative"}}>
            <video ref={videoRef} style={{width:"100%",maxHeight:"260px",objectFit:"cover",display:"block"}} playsInline muted/>
            <div style={{position:"absolute",inset:0,border:"2px solid #84cc16",borderRadius:"10px",pointerEvents:"none"}}/>
            <div style={{position:"absolute",top:"50%",left:"50%",transform:"translate(-50%,-50%)",width:"170px",height:"170px",border:"2px solid #84cc16",borderRadius:"8px",boxShadow:"0 0 0 9999px rgba(0,0,0,0.45)"}}/>
            <button onClick={()=>setCamara(false)} style={{position:"absolute",top:"8px",right:"8px",background:"rgba(0,0,0,0.75)",border:"1px solid #84cc16",color:"#84cc16",borderRadius:"6px",padding:"4px 10px",fontSize:"0.75rem",cursor:"pointer"}}>Cerrar</button>
          </div>
        )}
        {/* Resultado del último scan */}
        {resultado&&(
          <div style={{marginTop:"0.75rem",padding:"0.65rem 0.9rem",borderRadius:"8px",fontWeight:600,fontSize:"0.85rem",
            background:resultado.ok?"#041f14":"#1c0505",border:`1px solid ${resultado.ok?ok:err}`,color:resultado.ok?"#34d399":"#fca5a5"}}>
            {resultado.msg}
            {resultado.ok===true&&(resultado.envio?.localidad||resultado.envio?.ciudad||resultado.envio?.partido)&&(
              <div style={{fontSize:"0.75rem",fontWeight:400,marginTop:"2px",opacity:0.8}}>
                {resultado.envio.localidad||resultado.envio.ciudad||resultado.envio.partido}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Overlay de confirmación multi-bulto */}
      {confirmBultos&&(
        <div style={{position:"fixed",inset:0,zIndex:9998,background:"rgba(0,0,0,0.85)",display:"flex",alignItems:"center",justifyContent:"center",padding:"1.5rem"}}>
          <div style={{background:"#0f1420",border:"2px solid #f59e0b",borderRadius:"18px",padding:"1.8rem",width:"100%",maxWidth:"400px",textAlign:"center"}}>
            <div style={{fontSize:"2.5rem",marginBottom:"0.5rem"}}>📦</div>
            <div style={{fontWeight:900,fontSize:"1.3rem",color:"#f59e0b",marginBottom:"0.4rem"}}>
              {confirmBultos.bultos} bultos
            </div>
            <div style={{fontWeight:700,fontSize:"0.95rem",color:"#fff",marginBottom:"0.25rem"}}>
              {confirmBultos.nroOrdenTN?"#"+confirmBultos.nroOrdenTN+" — ":""}{confirmBultos.direccion}
            </div>
            {(confirmBultos.localidad||confirmBultos.ciudad)&&(
              <div style={{color:"#6b7280",fontSize:"0.8rem",marginBottom:"1.2rem"}}>{confirmBultos.localidad||confirmBultos.ciudad}</div>
            )}
            <div style={{color:"#fbbf24",fontSize:"1rem",fontWeight:600,marginBottom:"1.5rem"}}>
              ¿Están los {confirmBultos.bultos} bultos?
            </div>
            <div style={{display:"flex",gap:"10px"}}>
              <button onClick={()=>{
                setSesionIds(prev=>[confirmBultos.id,...prev]);
                beepOK();
                setResultado({ok:true,envio:confirmBultos,msg:`✓ ${confirmBultos.bultos} bultos despachados: ${confirmBultos.nroOrdenTN?"#"+confirmBultos.nroOrdenTN+" — ":""}${confirmBultos.direccion}`});
                setTimeout(()=>setResultado(null),5000);
                setConfirmBultos(null);
              }} style={{flex:1,padding:"0.9rem",borderRadius:"10px",background:"linear-gradient(135deg,#16a34a,#15803d)",border:"none",color:"#fff",fontWeight:800,fontSize:"1rem",cursor:"pointer"}}>
                ✓ Sí, están todos
              </button>
              <button onClick={()=>{beepError();setConfirmBultos(null);}}
                style={{flex:1,padding:"0.9rem",borderRadius:"10px",background:"#1c0505",border:"1px solid #7f1d1d",color:"#fca5a5",fontWeight:700,fontSize:"0.9rem",cursor:"pointer"}}>
                ✗ Faltan bultos
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PENDIENTES DE ESCANEAR */}
      <div style={{background:card,border:`1px solid ${brd}`,borderRadius:"14px",padding:"1.2rem",marginBottom:"0.75rem"}}>
        <div style={{display:"flex",alignItems:"center",gap:"10px",marginBottom:"0.8rem",flexWrap:"wrap"}}>
          <div style={{fontWeight:700,fontSize:"0.82rem",color:muted,textTransform:"uppercase",letterSpacing:"0.05em",flex:1}}>
            Pendientes · {lotePend.length}
          </div>
          {(()=>{const sel=lotePend.filter(x=>esAdmin||x.origen!=="ML");if(sel.length<2)return null;const todos=sel.every(x=>selSalida.has(x.id));return(
            <button onClick={()=>setSelSalida(todos?new Set():new Set(sel.map(x=>x.id)))}
              style={{padding:"0.3rem 0.8rem",borderRadius:"8px",background:"transparent",border:`1px solid ${brd}`,color:muted,fontWeight:600,fontSize:"0.75rem",cursor:"pointer"}}>
              {todos?"Ninguno":"Seleccionar todos"}
            </button>);})()}
          {selSalida.size>0&&(
            <button onClick={despacharSeleccionados}
              style={{padding:"0.3rem 0.8rem",borderRadius:"8px",background:`linear-gradient(135deg,${logColor},${logColor}cc)`,border:"none",color:"#fff",fontWeight:700,fontSize:"0.75rem",cursor:"pointer"}}>
              Despachar {selSalida.size} seleccionado{selSalida.size!==1?"s":""}
            </button>
          )}
        </div>
        {lotePend.length===0
          ? <div style={{textAlign:"center",color:ok,fontSize:"0.82rem",padding:"0.5rem"}}>✓ Todos despachados</div>
          : <div style={{display:"flex",flexDirection:"column",gap:"5px"}}>
              {lotePend.map(e=>{
                const prep=e.preparado;
                const selAdmin=selSalida.has(e.id);
                return(
                  <div key={e.id} style={{display:"flex",alignItems:"flex-start",gap:"8px",padding:"0.45rem 0.6rem",borderRadius:"7px",
                    background:selAdmin?"#0d0f2a":prep?"#0d0f1a":"transparent",
                    border:`1px solid ${selAdmin?"#6366f1":prep?"#1e293b":"transparent"}`,
                    opacity:prep?1:0.5}}>
                    {(esAdmin||e.origen!=="ML")&&(
                      <div style={{paddingTop:"2px",flexShrink:0}}>
                        <input type="checkbox" checked={selAdmin} onChange={()=>setSelSalida(prev=>{const n=new Set(prev);n.has(e.id)?n.delete(e.id):n.add(e.id);return n;})}
                          style={{width:"15px",height:"15px",cursor:"pointer",accentColor:logColor}}/>
                      </div>
                    )}
                    <div style={{width:"8px",height:"8px",borderRadius:"50%",background:prep?"#f59e0b":muted,flexShrink:0,marginTop:"4px"}}/>
                    <div style={{flex:1,minWidth:0}}>
                      <div style={{display:"flex",alignItems:"center",gap:"5px",flexWrap:"wrap"}}>
                        {e.reprogramado&&<span style={{background:"#1c1500",color:"#fbbf24",border:"1px solid #78350f",padding:"1px 5px",borderRadius:"4px",fontSize:"0.6rem",fontWeight:700,flexShrink:0}}>⟳ Reprog.</span>}
                        {(bultosEsc[e.id]||[]).length>0&&<span style={{background:"#0c1a2e",color:"#38bdf8",border:"1px solid #0c4a6e",padding:"1px 6px",borderRadius:"4px",fontSize:"0.62rem",fontWeight:700,flexShrink:0}}>📦 {(bultosEsc[e.id]||[]).length}/{e.bultos||1} bultos</span>}
                        {etiqCambios(e).length>0&&<span title={"Cambió: "+etiqCambios(e).join(", ")} style={{background:"#2a0a0a",color:"#f87171",border:"1px solid #7f1d1d",padding:"1px 5px",borderRadius:"4px",fontSize:"0.6rem",fontWeight:700,flexShrink:0}}>⚠ Etiqueta desactualizada</span>}
                        {(()=>{
                          const t=e.pvCasoId?{l:"Post venta",bg:"#1e1b4b",c:"#a5b4fc",b:"#4338ca"}
                            :e.origen==="ML"?{l:"Flex",bg:"#0d1c04",c:"#84cc16",b:"#3f6212"}
                            :e.origen==="Tienda Nube"?{l:"Tienda Nube",bg:"#0c1a2e",c:"#38bdf8",b:"#0c4a6e"}
                            :e.origen==="Manual"?{l:"Manual",bg:"#1a1f2e",c:"#9ca3af",b:"#374151"}
                            :null;
                          return t?<span style={{background:t.bg,color:t.c,border:`1px solid ${t.b}`,padding:"1px 6px",borderRadius:"4px",fontSize:"0.62rem",fontWeight:700,flexShrink:0}}>{t.l}</span>:null;
                        })()}
                        <span style={{fontWeight:600,fontSize:"0.78rem",color:"#fff",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{dirCorta(e.direccion)}</span>
                      </div>
                      <div style={{display:"flex",gap:"8px",flexWrap:"wrap",marginTop:"1px"}}>
                        {(e.localidad||e.ciudad||e.partido)&&<span style={{color:muted,fontSize:"0.67rem"}}>{e.localidad||e.ciudad||e.partido}</span>}
                        {nroRef(e)&&<span style={{color:muted,fontSize:"0.67rem",fontFamily:"monospace"}}>{nroRef(e)}</span>}
                        {prep
                          ?<span style={{color:muted,fontSize:"0.67rem"}}>📦 {e.bultos||1} blt</span>
                          :<span style={{color:"#f59e0b",fontSize:"0.67rem",fontWeight:700}}>⚠ NO PREPARADO</span>
                        }
                        {e.armadorNombre&&<span style={{color:"#a78bfa",fontSize:"0.67rem",fontWeight:600}}>👤 {e.armadorNombre}</span>}
                      </div>
                    </div>
                    <div style={{fontSize:"0.68rem",fontWeight:700,color:prep?"#f59e0b":muted,flexShrink:0}}>
                      {prep?"Preparado":"Sin preparar"}
                    </div>
                  </div>
                );
              })}
            </div>
        }
      </div>

      {/* ESCANEADOS EN ESTA SESIÓN */}
      {despachados.length>0&&(
        <div style={{background:card,border:`1px solid #065f46`,borderRadius:"14px",padding:"1.2rem"}}>
          <div style={{fontWeight:700,fontSize:"0.82rem",color:ok,textTransform:"uppercase",letterSpacing:"0.05em",marginBottom:"0.8rem"}}>
            ✓ Escaneados · {despachados.length}
          </div>
          <div style={{display:"flex",flexDirection:"column",gap:"6px"}}>
            {despachados.map((e,i)=>(
              <div key={e.id} style={{display:"flex",alignItems:"center",gap:"10px",padding:"0.55rem 0.7rem",borderRadius:"8px",background:"#041f14",border:"1px solid #065f46"}}>
                <div style={{width:"20px",height:"20px",borderRadius:"50%",background:ok,display:"flex",alignItems:"center",justifyContent:"center",fontSize:"0.7rem",fontWeight:900,color:"#fff",flexShrink:0}}>
                  {despachados.length-i}
                </div>
                <div style={{flex:1,minWidth:0}}>
                  <div style={{display:"flex",alignItems:"center",gap:"5px",flexWrap:"wrap",marginBottom:"1px"}}>
                    {e.reprogramado&&<span style={{background:"#1c1500",color:"#fbbf24",border:"1px solid #78350f",padding:"1px 5px",borderRadius:"4px",fontSize:"0.6rem",fontWeight:700,flexShrink:0}}>⟳ Reprog.</span>}
                    <span style={{fontWeight:700,fontSize:"0.82rem",color:"#fff",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{dirCorta(e.direccion)}</span>
                  </div>
                  <div style={{color:muted,fontSize:"0.7rem",display:"flex",gap:"6px",flexWrap:"wrap",alignItems:"center"}}>
                    {(e.localidad||e.ciudad||e.partido)&&<span>{e.localidad||e.ciudad||e.partido}</span>}
                    {nroRef(e)&&<span style={{fontFamily:"monospace"}}>{nroRef(e)}</span>}
                    <span>{e.bultos||1} bulto{(e.bultos||1)===1?"":"s"}</span>
                  </div>
                </div>
                <button onClick={()=>desDespachar(e.id)}
                  style={{padding:"0.25rem 0.55rem",borderRadius:"6px",background:"transparent",border:"1px solid #374151",color:muted,cursor:"pointer",fontSize:"0.68rem",fontWeight:600,flexShrink:0}}>
                  ✕ Liberar
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default function App(){
  const [sesion,setSesion]=useState(()=>getSession());
  // Firebase Auth restaura la sesión de forma asíncrona: no abrir listeners de Firestore antes de saberlo
  // (con las reglas activas, un listener sin credenciales falla y no se reintenta).
  const [authListo,setAuthListo]=useState(false);
  useEffect(()=>{const unsub=onAuthStateChanged(auth,()=>setAuthListo(true));return()=>unsub();},[]);
  // Solo suscribirse a Firestore cuando hay un usuario logueado Y Firebase Auth ya lo restauró
  const puedeSuscribir=authListo&&!!sesion&&!!auth.currentUser;
  const [pantalla,setPantalla]=useState("dashboard");
  const [ahora,setAhora]=useState(()=>new Date());
  useEffect(()=>{const t=setInterval(()=>setAhora(new Date()),1000);return()=>clearInterval(t);},[]);

  // Si hay sesión guardada pero Firebase Auth no tiene usuario (sesión anterior al login seguro) → pedir login de nuevo
  useEffect(()=>{
    if(!sesion?.id)return;
    const unsub=onAuthStateChanged(auth,u=>{unsub();if(!u){clearSession();setSesion(null);}});
    return()=>unsub();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  // Validar sesión contra Firebase al arrancar — si el usuario fue desactivado, forzar logout
  // También sincroniza los permisos más recientes para que puedeVer() tenga datos frescos
  useEffect(()=>{
    if(!sesion?.id) return;
    getDoc(doc(db,"usuarios",sesion.id)).then(snap=>{
      if(!snap.exists()||snap.data().activo===false){
        clearSession();
        setSesion(null);
      } else {
        // Actualizar sesion con permisos frescos de Firestore
        const data=snap.data();
        const sesionActualizada={...sesion,permisos:data.permisos||{}};
        setSession(sesionActualizada);
        setSesion(sesionActualizada);
      }
    }).catch(()=>{}); // si no hay internet, dejar pasar (no bloquear)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  const [borrador,setBorrador]=useState([]);
  const [pendingMLFile,setPendingMLFile]=useState(null); // PDF flex guardado para enviar a ML Armado tras confirmar asignación
  const [modalPDF,setModalPDF]=useState(null); // archivo pendiente mientras modal abierto
  const [modalPDFColecta,setModalPDFColecta]=useState(null); // archivo Colecta pendiente mientras modal abierto
  const [modalDuplicadosFlex,setModalDuplicadosFlex]=useState(null); // {duplicados:[{et,existe}], nuevos:[], file, procesarArmado, etiquetas, loteTs}
  const [modalSinMatch,setModalSinMatch]=useState(null); // {sinMatch:[et,...], nuevosAprobados:[], file, procesarArmado, loteTs, hoy}
  const [colectaProgMsg,setColectaProgMsg]=useState(""); // texto de progreso a mostrar en el botón "Colecta" mientras se espera ML Armado
  const [envios,setEnviosLocal]=useState([]);
  const [colectas,setColectas]=useState([]); // colectas ML pendientes de armado (estado=pendiente)
  const [otrosPedidos,setOtrosPedidos]=useState([]);
  useEffect(()=>{
    if(!puedeSuscribir||sesion?.rol==="logistica")return; // la logística solo usa VistaLogisticaLote (consulta propia)
    // Traer todos salvo convertido_a_ump/despachado (incluye archivado/cancelado para que el filtro local los excluya en tiempo real)
    const q=query(collection(db,"otrosPedidos"),where("estado","not-in",["convertido_a_ump","despachado"]));
    const unsub=onSnapshot(q,snap=>{
      const docs=snap.docs.map(d=>({...d.data(),id:d.id}));
      docs.sort((a,b)=>(b.fechaVenta||"").localeCompare(a.fechaVenta||""));
      setOtrosPedidos(docs);
    },err=>console.error("otrosPedidos:",err));
    // Sincronizaciones con TN (cada una es una Vercel Function que consume CPU).
    // Throttle compartido entre pestañas (localStorage): como máximo 1 vez cada 30 min por sync,
    // y solo para admin/colaborador (armadores/expedición recargan seguido y no las necesitan).
    // recover-cobranzas-efectivo era una recuperación única: ya no se llama automáticamente.
    const correrSync=(nombre,minutos=30)=>{
      if(document.visibilityState!=="visible")return;
      const key="envhub_sync_"+nombre;
      try{
        const last=Number(localStorage.getItem(key)||0);
        if(Date.now()-last<minutos*60*1000)return;
        localStorage.setItem(key,String(Date.now()));
      }catch(e){}
      apiFetch("/api/"+nombre,{method:"POST"})
        .then(r=>r.json())
        .then(d=>{if(d?.actualizados>0||d?.archivados>0)console.log(nombre+":",d);})
        .catch(err=>console.warn(nombre+" error:",err));
    };
    // Red de seguridad del estado "empaquetado en TN": cada 5 min, solo en horario de trabajo (7 a 21 h)
    const syncEmpaquetado=()=>{
      if(sesion?.rol!=="admin"&&sesion?.rol!=="colaborador")return;
      if(document.visibilityState!=="visible")return;
      const h=new Date().getHours();if(h<7||h>=21)return;
      const key="envhub_sync_empaquetado";
      try{
        const last=Number(localStorage.getItem(key)||0);
        if(Date.now()-last<5*60*1000-5000)return;
        localStorage.setItem(key,String(Date.now()));
      }catch(e){}
      apiFetch("/api/sync-pagos-pendientes",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({modo:"empaquetado"})})
        .then(r=>r.json()).then(d=>{if(d?.actualizados>0)console.log("sync-empaquetado:",d);}).catch(()=>{});
    };
    syncEmpaquetado();
    const empInterval=setInterval(syncEmpaquetado,5*60*1000);
    const syncAll=()=>{
      if(sesion?.rol!=="admin"&&sesion?.rol!=="colaborador")return;
      correrSync("sync-otros-archivados");
      correrSync("sync-pagos-pendientes");
      correrSync("sync-turnos-pendientes");
    };
    syncAll();
    const syncInterval=setInterval(syncAll,30*60*1000);
    return()=>{unsub();clearInterval(syncInterval);clearInterval(empInterval);};
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[sesion?.rol,puedeSuscribir]);
  useEffect(()=>{
    if(!puedeSuscribir||sesion?.rol==="logistica")return; // la logística solo usa VistaLogisticaLote (consulta propia)
    const unsub=onSnapshot(
      query(collection(db,"colectas"),where("estado","==","pendiente")),
      snap=>{setColectas(snap.docs.map(d=>({...d.data(),id:d.id})));},
      err=>console.error("colectas listener error:",err)
    );
    return()=>unsub();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[sesion?.rol,puedeSuscribir]);
  const [zc,setZc]=useState(ZONAS_INIT);
  const [zonasVer,setZonasVer]=useState(0); // se incrementa cuando cambia la tabla de zonas (config/zonasApp)
  const [lc,setLc]=useState(LOGISTICAS_INIT);
  const [mlTarifas,setMlTarifas]=useState(ML_TARIFAS_INIT);
  const [cpExtra,setCpExtra]=useState({});

  // Cargar lc, zc y cpExtra desde Firebase al iniciar
  useEffect(()=>{
    if(!puedeSuscribir||sesion?.rol==="logistica")return; // la logística solo usa VistaLogisticaLote (consulta propia)
    const unsubLc=onSnapshot(doc(db,"config","logisticas"),snap=>{
      if(snap.exists()){setLc(snap.data());}
    });
    const unsubZc=onSnapshot(doc(db,"config","zonas"),snap=>{
      if(snap.exists()){setZc(snap.data());}
    });
    import("./cpAR.json").then(m=>{CP_AR=m.default||m;CP_AR_KEYS=Object.keys(CP_AR).map(Number).sort((x,y)=>x-y);}).catch(()=>{});
    const unsubCpv=onSnapshot(doc(db,"config","cp_provincias"),snap=>{CP_PROV=snap.exists()?snap.data():{};},()=>{});
    const unsubZa=onSnapshot(doc(db,"config","zonasApp"),snap=>{
      aplicarZonasApp(snap.exists()?snap.data().zonas:null);
      setZonasVer(v=>v+1); // fuerza el redibujado de los listados con la zona actualizada
    },()=>{});
    const unsubMl=onSnapshot(doc(db,"config","mlTarifas"),snap=>{
      if(snap.exists()){setMlTarifas(snap.data());}
    });
    const unsubCp=onSnapshot(doc(db,"config","cp_extra"),snap=>{
      let data={};
      if(snap.exists()){data=snap.data();}
      else{
        try{
          const local=JSON.parse(localStorage.getItem("envhub_cp_extra")||"{}");
          if(Object.keys(local).length>0){
            setDoc(doc(db,"config","cp_extra"),local).then(()=>{
              localStorage.removeItem("envhub_cp_extra");
              console.log("Localidades migradas de localStorage a Firebase");
            }).catch(console.error);
            data=local;
          }
        }catch(e){}
      }
      Object.entries(data).forEach(([k,v])=>{CP_P[k]=v;});
      setCpExtra(data);
    });
    return()=>{unsubLc();unsubZc();unsubCp();unsubCpv();unsubMl();unsubZa();};
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[sesion?.rol,puedeSuscribir]);

  const setLcPersist=useCallback((updater)=>{
    setLc(prev=>{
      const next=typeof updater==="function"?updater(prev):updater;
      setDoc(doc(db,"config","logisticas"),next).catch(console.error);
      return next;
    });
  },[]);

  const setMlTarifasPersist=useCallback((updater)=>{
    setMlTarifas(prev=>{
      const next=typeof updater==="function"?updater(prev):updater;
      setDoc(doc(db,"config","mlTarifas"),next).catch(console.error);
      return next;
    });
  },[]);

  const setZcPersist=useCallback((updater)=>{
    setZc(prev=>{
      const next=typeof updater==="function"?updater(prev):updater;
      setDoc(doc(db,"config","zonas"),next).catch(console.error);
      return next;
    });
  },[]);
  const [tab,setTab]=useState("tablero");
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(false);
  const [syncLoading,setSyncLoading]=useState(true);
  const [fileName,setFileName]=useState("");
  const [fechaImport,setFechaImport]=useState(fechaHoy());
  const [pagosCC,setPagosCC]=useState([]);
  useEffect(()=>{if(!puedeSuscribir||(sesion?.rol!=="admin"&&sesion?.rol!=="colaborador"))return;const unsub=onSnapshot(collection(db,"pagosCC"),snap=>{setPagosCC(snap.docs.map(d=>({...d.data(),_id:d.id})));});return()=>unsub();},[sesion?.rol,puedeSuscribir]); // eslint-disable-line react-hooks/exhaustive-deps

  // facturaClientes: {clienteKey: true} — guardado en config/clientesMeta
  const [facturaClientes,setFacturaClientesLocal]=useState({});
  useEffect(()=>{
    if(!puedeSuscribir||sesion?.rol==="logistica")return; // la logística solo usa VistaLogisticaLote (consulta propia)
    const unsub=onSnapshot(doc(db,"config","clientesMeta"),snap=>{
      if(snap.exists())setFacturaClientesLocal(snap.data().facturaImpresa||{});
    });
    return()=>unsub();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[sesion?.rol,puedeSuscribir]);
  const setFacturaCliente=(key,val)=>{
    const next=val?{...facturaClientes,[key]:true}:{...facturaClientes};
    if(!val)delete next[key];
    setFacturaClientesLocal(next);
    setDoc(doc(db,"config","clientesMeta"),{facturaImpresa:next},{merge:true}).catch(console.error);
  };

  // configExpedicion: {impresionHabilitada: bool, armadores: [{id,nombre,color}]}
  const [configExpedicion,setConfigExpedicionLocal]=useState({impresionHabilitada:false,armadores:[]});
  const [cfgExpCargada,setCfgExpCargada]=useState(false); // evita mostrar "sin armador vinculado" mientras carga
  const [cfgExpError,setCfgExpError]=useState("");
  useEffect(()=>{
    if(!puedeSuscribir||sesion?.rol==="logistica")return; // la logística solo usa VistaLogisticaLote (consulta propia)
    setCfgExpError("");
    const unsub=onSnapshot(doc(db,"config","expedicion"),snap=>{
      if(snap.exists())setConfigExpedicionLocal(snap.data());
      setCfgExpCargada(true);
    },err=>{console.error("config/expedicion:",err);setCfgExpError(err?.code||err?.message||"error");setCfgExpCargada(true);});
    return()=>unsub();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[sesion?.rol,puedeSuscribir]);
  const cfgSaveTimerRef=useRef(null);
  const cfgPendingRef=useRef(null);
  const setConfigExpedicion=useCallback((updater)=>{
    setConfigExpedicionLocal(prev=>{
      const next=typeof updater==="function"?updater(prev):updater;
      // Debounce: actualiza React state inmediatamente, escribe a Firestore después de 600ms de inactividad
      cfgPendingRef.current=next;
      if(cfgSaveTimerRef.current)clearTimeout(cfgSaveTimerRef.current);
      cfgSaveTimerRef.current=setTimeout(()=>{
        if(cfgPendingRef.current)setDoc(doc(db,"config","expedicion"),cfgPendingRef.current).catch(console.error);
      },600);
      return next;
    });
  },[]);

  const [toast,setToast]=useState("");
  const mostrarToast=msg=>{setToast(msg);setTimeout(()=>setToast(""),2500);};
  const [alertas,setAlertas]=useState([]);
  const prevEnviosRef=useRef(null); // para detectar cambios en onSnapshot
  const agregarAlerta=(tipo,msg,persistente=false)=>{
    const id=Date.now()+Math.random();
    setAlertas(prev=>[...prev,{id,tipo,msg,persistente}]);
    if(!persistente)setTimeout(()=>setAlertas(prev=>prev.filter(a=>a.id!==id)),5000);
  };

  useEffect(()=>{
    prevEnviosRef.current=null; // reset para no disparar alertas falsas al montar
    if(!puedeSuscribir){return;}
    if(sesion?.rol==="logistica"){setSyncLoading(false);return;} // la logística hace su propia consulta (VistaLogisticaLote)
    setSyncLoading(true);
    // Filtro 60 días: sólo carga los últimos 60 días en tiempo real (~10k docs vs 27k)
    const cutoff60=new Date();
    cutoff60.setDate(cutoff60.getDate()-60);
    const desde60=cutoff60.toISOString().split("T")[0];
    const unsub=onSnapshot(query(collection(db,"envios"),where("fechaVenta",">=",desde60)),(snap)=>{
      const docs=snap.docs.map(d=>({...d.data(),id:d.id}));
      docs.sort((a,b)=>(b.fechaVenta||b.fecha||"").localeCompare(a.fechaVenta||a.fecha||""));

      // Detectar cambios relevantes (saltar carga inicial)
      if(prevEnviosRef.current!==null){
        const prev=prevEnviosRef.current;
        const prevMap=new Map(prev.map(e=>[e.id,e]));
        docs.forEach(nuevo=>{
          const viejo=prevMap.get(nuevo.id);
          // Orden cancelada que tenia logistica asignada → alerta roja persistente
          if(viejo&&viejo.estado!=="cancelado"&&nuevo.estado==="cancelado"&&viejo.trans){
            agregarAlerta("error",`❌ Orden TN #${nuevo.nroOrdenTN||nuevo.id} cancelada — estaba asignada a ${viejo.trans}`,true);
          }
          // Orden cancelada sin asignar → alerta azul que se cierra sola
          if(viejo&&viejo.estado!=="cancelado"&&nuevo.estado==="cancelado"&&!viejo.trans){
            agregarAlerta("info",`🔔 Orden TN #${nuevo.nroOrdenTN||nuevo.id} cancelada`,false);
          }
          // Orden nueva de TN → alerta azul
          if(!viejo&&nuevo.origen==="Tienda Nube"){
            agregarAlerta("info",`🛍 Nuevo pedido TN #${nuevo.nroOrdenTN||nuevo.id} — ${nuevo.clienteNombre||""}`,false);
          }
        });
      }
      prevEnviosRef.current=docs;
      setEnviosLocal(docs);setSyncLoading(false);
    },(err)=>{console.error(err);setSyncLoading(false);});
    return()=>unsub();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[sesion?.rol,puedeSuscribir]);

  const [pendingSaves,setPendingSaves]=useState(0);

  // Cola de escrituras pendientes: Map<id, envio> — evita duplicados por id
  const saveQueue=useRef(new Map());
  const deleteQueue=useRef(new Set());
  const saveTimerRef=useRef(null);

  // Flushea la cola: escribe todo lo acumulado en un solo ciclo
  const flushSaves=useCallback(async()=>{
    const toSave=[...saveQueue.current.values()];
    const toDel=[...deleteQueue.current];
    if(!toSave.length&&!toDel.length)return;
    try{
      const batch=writeBatch(db);
      toSave.forEach(e=>batch.set(doc(db,"envios",e.id),e,{merge:true}));
      toDel.forEach(id=>batch.delete(doc(db,"envios",id)));
      await batch.commit();
      // Limpiar DESPUÉS del commit: si falla, el próximo flush reintentará
      saveQueue.current.clear();
      deleteQueue.current.clear();
    }catch(err){console.error("Error guardando envios:",err);}
    finally{setPendingSaves(p=>Math.max(0,p-1));}
  },[]);

  // Encola un envío; sube el contador solo cuando la cola estaba vacía
  const guardarEnvio=(e,old)=>{
    const eraVacia=saveQueue.current.size===0&&deleteQueue.current.size===0;
    // Documento existente: se escriben solo los campos que cambiaron respecto de la versión viva.
    // Escribir el documento entero desde una copia vieja pisaba cambios hechos desde otro equipo/pantalla.
    let payload=e;
    if(old){
      const diff={id:e.id};let n=0;
      Object.keys(e).forEach(k=>{
        if(k==="id"||e[k]===undefined)return;
        if(old[k]!==e[k]&&JSON.stringify(old[k])!==JSON.stringify(e[k])){diff[k]=e[k];n++;}
      });
      if(n===0)return;
      payload=diff;
    }
    const pend=saveQueue.current.get(e.id);
    saveQueue.current.set(e.id,pend?{...pend,...payload}:payload);
    if(saveTimerRef.current)clearTimeout(saveTimerRef.current);
    saveTimerRef.current=setTimeout(flushSaves,600);
    if(eraVacia)setPendingSaves(p=>p+1); // un solo incremento por batch
  };

  const eliminarEnvio=(id)=>{
    const eraVacia=saveQueue.current.size===0&&deleteQueue.current.size===0;
    saveQueue.current.delete(id);
    deleteQueue.current.add(id);
    if(saveTimerRef.current)clearTimeout(saveTimerRef.current);
    saveTimerRef.current=setTimeout(flushSaves,600);
    if(eraVacia)setPendingSaves(p=>p+1);
  };

  // Flush inmediato al cerrar la pestaña (no perder cambios)
  useEffect(()=>{
    const handler=()=>flushSaves();
    window.addEventListener("beforeunload",handler);
    return()=>window.removeEventListener("beforeunload",handler);
  },[flushSaves]);

  const setEnvios=useCallback((updater)=>{
    setEnviosLocal(prev=>{
      const next=typeof updater==="function"?updater(prev):updater;
      // O(n) con Map en lugar de O(n²) con find+JSON.stringify
      const prevMap=new Map(prev.map(e=>[e.id,e]));
      const nextSet=new Set(next.map(e=>e.id));
      next.forEach(e=>{const old=prevMap.get(e.id);if(!old||old!==e)guardarEnvio(e,old);});
      prev.forEach(e=>{if(!nextSet.has(e.id))eliminarEnvio(e.id);});
      return next;
    });
  },[]);

  const cargarArchivo=useCallback(async(file,fechaEntrega)=>{
    if(!file)return;setLoading(true);setError("");
    try{
      const parsed=await parsearExcel(file);
      // Aplicar fecha de entrega seleccionada a todos los envios del lote
      if(fechaEntrega){parsed.forEach(e=>{e.fecha=fechaEntrega;});}
      const dups=parsed.filter(e=>e.nroSeguimiento&&envios.some(ex=>ex.nroSeguimiento===e.nroSeguimiento)).map(e=>e.nroSeguimiento);
      if(dups.length>0){const ok=window.confirm(`Se detectaron ${dups.length} envio(s) duplicado(s) por numero de seguimiento. Continuar de todas formas?`);if(!ok){setLoading(false);return;}}
      setBorrador(parsed);setFileName(file.name);setPantalla("asignacion");
    }catch(e){setError(e.message);}
    setLoading(false);
  },[envios]);

  const confirmarAsignacion=async(asignados)=>{
    const ts=new Date().toISOString();
    const asignadosConLote=asignados.map(e=>e.loteImportacion?e:{...e,loteImportacion:ts});
    // Escritura DIRECTA a Firestore (sin pasar por la cola de debounce)
    // para garantizar que los datos lleguen antes de navegar al dashboard
    console.log("[AsigTN] guardando",asignadosConLote.length,"envíos →",asignadosConLote.map(e=>({id:e.id,fecha:e.fecha,turno:e.turno,trans:e.trans,estado:e.estado})));
    try{
      const batch=writeBatch(db);
      // Pedidos que ya existen: se escriben SOLO los campos de asignación, con merge. Escribir el documento entero desde la copia
      // que se cargó al abrir la pantalla pisaba cambios hechos mientras tanto (pago acreditado, empaquetado en TN, cobranza, etc.).
      // Pedidos nuevos (importación): documento completo.
      const CAMPOS_ASIG=["trans","fecha","turno","notaPendiente","estado","asignadoPor","sinFechaManual","loteImportacion"];
      const vivos=new Set((envios||[]).map(x=>x.id));
      asignadosConLote.forEach(e=>{
        if(vivos.has(e.id)){
          const parcial={};
          CAMPOS_ASIG.forEach(k=>{if(e[k]!==undefined)parcial[k]=e[k];});
          batch.set(doc(db,"envios",e.id),parcial,{merge:true});
        }else batch.set(doc(db,"envios",e.id),e);
      });
      await batch.commit();
      console.log("[AsigTN] batch.commit() OK");
    }catch(err){
      console.error("[AsigTN] Error en batch.commit():",err);
      mostrarToast("⚠ Error al guardar: "+err.message);
      return; // No navegar si el save falló
    }
    // Sincronizar la cola local con lo que acabamos de guardar
    if(saveTimerRef.current){clearTimeout(saveTimerRef.current);saveTimerRef.current=null;}
    // Actualizar estado local
    const asigMap=new Map(asignadosConLote.map(e=>[e.id,e]));
    setEnviosLocal(prev=>prev.map(e=>{const n=asigMap.get(e.id);if(!n)return e;const parcial={};["trans","fecha","turno","notaPendiente","estado","asignadoPor","sinFechaManual","loteImportacion"].forEach(k=>{if(n[k]!==undefined)parcial[k]=n[k];});return {...e,...parcial};}));
    setPantalla("dashboard");setTab("envios");mostrarToast(asignadosConLote.length+" envios guardados");
    // Enviar a ML Armado ahora que los envíos están guardados con logística completa
    if(pendingMLFile){
      const f=pendingMLFile;
      setPendingMLFile(null);
      try{
        mostrarToast("Enviando a ML Armado...");
        // logMap: combinar envíos ya en sistema + los recién asignados
        const logMap={};
        envios.forEach(e=>{if(e.nroSeguimiento&&e.trans)logMap[e.nroSeguimiento]=e.trans;});
        asignados.forEach(e=>{if(e.nroSeguimiento&&e.trans)logMap[e.nroSeguimiento]=e.trans;});
        await procesarConMLArmado(f,"Flex",null,logMap);
        mostrarToast("PDF procesado por ML Armado");
      }catch(mlErr){
        mostrarToast("ML Armado no disponible — intentá de nuevo desde el botón");
      }
    }
  };
  const reasignarSel=items=>{setBorrador(items);setPantalla("asignacion");};

  // Auth gates
  if(!sesion)return<PantallaLogin onLogin={s=>{setSession(s);setSesion(s);}}/>;
  if(sesion.rol==="logistica"){
    return<VistaLogisticaLote sesion={sesion}/>;
  }
  if(sesion.rol==="expedicion")return<VistaExpedicion envios={envios} setEnvios={setEnvios} colectas={colectas} setColectas={setColectas} sesion={sesion} lc={lc} configExpedicion={configExpedicion} otrosPedidos={otrosPedidos}/>;
  if(sesion.rol==="armador"){
    if(!cfgExpCargada)return<div style={{minHeight:"100vh",background:"#0a0e1a",display:"flex",alignItems:"center",justifyContent:"center",color:"#6b7280",fontFamily:"sans-serif"}}>Cargando…</div>;
    if(cfgExpError&&!(configExpedicion.armadores||[]).length)return<div style={{minHeight:"100vh",background:"#0a0e1a",display:"flex",alignItems:"center",justifyContent:"center",color:"#fca5a5",fontFamily:"sans-serif",padding:"1rem",textAlign:"center"}}>No se pudo cargar la configuración ({cfgExpError}). Cerrá sesión y volvé a entrar.</div>;
    const arm=(configExpedicion.armadores||[]).find(a=>a.id===sesion.armadorId);
    return<VistaArmador envios={envios} setEnvios={setEnvios} colectas={colectas} setColectas={setColectas} sesion={sesion} lc={lc} armador={arm} armadores={(configExpedicion.armadores||[]).filter(a=>a.activo!==false)} gapUmbralMin={configExpedicion.gapUmbralMin||5} otrosPedidos={otrosPedidos}/>;
  }

  if(pantalla==="asignacion"){return<PantallaAsignacion borrador={borrador} fileName={fileName} onConfirmar={confirmarAsignacion} onCancelar={()=>setPantalla("dashboard")} lc={lc} envios={envios} sesion={sesion}/>;}
  if(pantalla==="asignacion-tn"){return<PantallaAsignacionTN borrador={borrador} envios={envios} onConfirmar={confirmarAsignacion} onCancelar={()=>setPantalla("dashboard")} lc={lc} sesion={sesion}/>;}

  const esAdmin=sesion?.rol==="admin";
  const esColaborador=sesion?.rol==="colaborador";
  // Mapa tab id → feature key para filtrado de permisos
  const TAB_FEATURE_MAP={
    tablero:"tab_tablero",envios:"tab_noflex",flex:"tab_flex",
    imprimir:"tab_despacho",manual:"tab_manual",tarifas:"tab_tarifas",
    informe:"tab_informe",liquidacion:"tab_cobranzaslog",
    ctasctes:"tab_ctasctes",postventa:"tab_postventa",clientes:"tab_clientes",otros:"tab_otros",
    localidades:"tab_localidades",expedicion:"tab_expedicion",statsarmado:"tab_statsarmado",consultaarmado:"tab_consultaarmado",salida:"tab_salida",usuarios:"tab_usuarios",pendientes:"tab_pendientes",
  };
  const TABS=[
    {id:"tablero",l:"📊 Tablero"},
    {id:"envios",l:"NO FLEX"},
    {id:"flex",l:"FLEX"},
    {id:"imprimir",l:"Despacho"},
    {id:"manual",l:"+ Manual"},
    {id:"postventa",l:"Post Venta"},
    {id:"tarifas",l:"Tarifas / Log."},
    {id:"informe",l:"Informe"},
    {id:"liquidacion",l:"Cobranzas Log."},
    {id:"ctasctes",l:"Ctas. Ctes."},
    {id:"clientes",l:"Clientes"},
    {id:"localidades",l:"Localidades"},
    {id:"expedicion",l:"Expedicion"},
    {id:"statsarmado",l:"📊 Stats Armado"},
    {id:"consultaarmado",l:"🔍 Consulta Armado"},
    {id:"salida",l:"🚚 Salida"},
    {id:"pendientes",l:"⚠️ Pendientes"},
    {id:"otros",l:"🏪 Otros Pedidos"},
    {id:"usuarios",l:"Usuarios"},
  ].filter(t=>{
    const fk=TAB_FEATURE_MAP[t.id];
    return fk?puedeVer(sesion,fk):true;
  });

  return(
    <div style={{minHeight:"100vh",background:"#0a0e1a",color:"#fff",fontFamily:"sans-serif"}}>
      <style>{`*{box-sizing:border-box;}::-webkit-scrollbar{width:6px;height:10px;}::-webkit-scrollbar-track{background:#0f1420;border-radius:4px;}::-webkit-scrollbar-thumb{background:#4b5563;border-radius:4px;border:1px solid #0f1420;}::-webkit-scrollbar-thumb:hover{background:#9ca3af;}::-webkit-scrollbar-corner{background:#0f1420;}html{scrollbar-width:thin;scrollbar-color:#4b5563 #0f1420;}select option{background:#1a1f2e;color:#e5e7eb;}button:hover{opacity:0.85;}`}</style>
      {toast&&<div style={{position:"fixed",top:"16px",right:"16px",zIndex:999,background:"#041f14",border:"1px solid #10b981",borderRadius:"10px",padding:"0.6rem 1.1rem",color:"#34d399",fontWeight:700,fontSize:"0.82rem"}}>{toast}</div>}
      {pendingSaves>0&&<div style={{position:"fixed",bottom:"20px",left:"50%",transform:"translateX(-50%)",zIndex:9999,background:"#12172a",border:"1px solid #4338ca",borderRadius:"20px",padding:"6px 16px",display:"flex",alignItems:"center",gap:"8px",fontSize:"0.75rem",fontWeight:700,color:"#a5b4fc",pointerEvents:"none"}}>
        <span style={{width:"11px",height:"11px",border:"2px solid #6366f1",borderTopColor:"transparent",borderRadius:"50%",display:"inline-block",animation:"spin 0.7s linear infinite",flexShrink:0}}/>
        Guardando...
      </div>}
      {/* Alertas flotantes TN — abajo a la derecha */}
      {alertas.length>0&&(
        <div style={{position:"fixed",bottom:"20px",right:"16px",zIndex:1000,display:"flex",flexDirection:"column",gap:"8px",maxWidth:"320px"}}>
          {alertas.map(a=>(
            <div key={a.id} style={{
              background:a.tipo==="error"?"#1c0505":"#0d1c2e",
              border:`1px solid ${a.tipo==="error"?"#f87171":"#38bdf8"}`,
              borderRadius:"10px",padding:"0.65rem 1rem",
              color:a.tipo==="error"?"#fca5a5":"#7dd3fc",
              fontSize:"0.82rem",fontWeight:600,
              display:"flex",alignItems:"flex-start",justifyContent:"space-between",gap:"10px",
              boxShadow:"0 4px 16px rgba(0,0,0,0.5)",
            }}>
              <span>{a.msg}</span>
              <button onClick={()=>setAlertas(prev=>prev.filter(x=>x.id!==a.id))} style={{background:"none",border:"none",color:"inherit",cursor:"pointer",fontSize:"1rem",padding:0,flexShrink:0,opacity:0.7}}>✕</button>
            </div>
          ))}
        </div>
      )}
      <div style={{position:"sticky",top:0,zIndex:100,background:"#0f1420",borderBottom:"1px solid #1a1f2e",padding:"0.7rem 1rem",display:"flex",alignItems:"center",gap:"0.55rem",flexWrap:"wrap"}}>
        <div style={{width:"26px",height:"26px",background:"linear-gradient(135deg,#6366f1,#8b5cf6)",borderRadius:"7px",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>🛵</div>
        <div style={{marginRight:"0.2rem"}}>
          <div style={{fontWeight:800,fontSize:"0.92rem"}}>EnviosHub<VersionChip/></div>
          <BuildTime/>
          <div style={{color:"#374151",fontSize:"0.58rem"}}>{syncLoading?"Conectando...":(envios.length>0?envios.length+" envios":"Sin envios")}</div>
        </div>
        <div style={{display:"flex",alignItems:"center",gap:"8px",padding:"4px 12px",borderRadius:"7px",background:"#12172a",border:"1px solid #1e2535",flexShrink:0,marginRight:"0.2rem"}}>
          <span style={{fontWeight:800,fontSize:"0.82rem",color:"#e5e7eb",fontVariantNumeric:"tabular-nums",letterSpacing:"0.5px"}}>
            {ahora.toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false})}
          </span>
          <span style={{fontSize:"0.82rem",color:"#9ca3af",textTransform:"capitalize"}}>
            {ahora.toLocaleDateString("es-AR",{weekday:"long",day:"numeric",month:"long"})}
          </span>
        </div>
        <div style={{display:"flex",gap:"3px",flexWrap:"wrap"}}>{TABS.map(t =>{
          const isFlex=t.id==="flex";
          const isActive=tab===t.id;
          const style=isFlex
            ?{...S.btn(isActive,"#84cc16"),padding:"0.32rem 0.65rem",fontSize:"0.73rem",
               background:isActive?"#0d1c04":"#0f1420",
               color:isActive?"#84cc16":"#4b7a10",
               border:isActive?"1px solid #84cc16":"1px solid #1a3008"}
            :{...S.btn(isActive),padding:"0.32rem 0.65rem",fontSize:"0.73rem"};
          return <button key={t.id} onClick={()=>setTab(t.id)} style={style}>{t.l}</button>;
        })}</div>
        <div style={{marginLeft:"auto",display:"flex",gap:"0.35rem",flexWrap:"wrap"}}>
          {puedeVer(sesion,"accion_asignartN")&&<button onClick={()=>{const cutoff=new Date(Date.now()-45*24*60*60*1000).toISOString().split("T")[0];const tnSinAsignar=envios.filter(e=>e.origen==="Tienda Nube"&&getEstado(e)==="sin_asignar"&&!e.despachado&&(e.fechaVenta||e.creadoTs?.split("T")[0]||"9999")>=cutoff);if(!tnSinAsignar.length){mostrarToast("No hay pedidos TN sin asignar");return;}setBorrador(tnSinAsignar);setFileName("Pedidos TN sin asignar");setPantalla("asignacion-tn");}} style={{padding:"0.33rem 0.75rem",borderRadius:"7px",background:"#0d1c2e",border:"1px solid #38bdf8",color:"#38bdf8",fontWeight:700,fontSize:"0.72rem",cursor:"pointer"}}>Asignar TN</button>}
          <button onClick={descargarTemplate} style={{padding:"0.33rem 0.75rem",borderRadius:"7px",background:"#0f1420",border:"1px solid #252d40",color:"#9ca3af",fontWeight:700,fontSize:"0.72rem",cursor:"pointer"}} title="Descargar plantilla Excel">⬇ Plantilla</button>
          <label style={{cursor:"pointer"}}>
            <input type="file" accept=".pdf" style={{display:"none"}} onChange={async ev=>{
              const f=ev.target.files[0];if(!f){return;}ev.target.value="";
              // Auto-detectar Flex vs Colecta buscando la palabra FLEX en las primeras páginas
              try{
                const lib=await cargarPDFLib();
                const buf=await f.arrayBuffer();
                const pdf=await lib.getDocument({data:buf}).promise;
                let esFlex=false;
                const limite=Math.min(pdf.numPages,15);
                for(let i=1;i<=limite;i++){
                  const page=await pdf.getPage(i);
                  const tc=await page.getTextContent();
                  const txt=tc.items.map(x=>x.str).join(" ");
                  if(/\bFLEX\b/.test(txt)){esFlex=true;break;}
                }
                if(esFlex)setModalPDF(f);
                else setModalPDFColecta(f);
              }catch(e){
                // Si falla la detección, abrir modal Colecta por defecto
                setModalPDFColecta(f);
              }
            }}/>
            <span style={{display:"inline-block",padding:"0.33rem 0.75rem",borderRadius:"7px",background:"#0d1117",border:"1px solid #f59e0b",color:"#f59e0b",fontWeight:700,fontSize:"0.72rem",cursor:"pointer"}}>{loading?(colectaProgMsg||"..."):"📄 Procesar PDF"}</span>
          </label>
          {/* Modal opciones PDF FLEX */}
          {modalPDF&&<ModalOpcionesPDF
            onCancel={()=>setModalPDF(null)}
            onConfirm={async({cargarEnvios,procesarArmado})=>{
              const f=modalPDF;setModalPDF(null);
              setLoading(true);
              try{
                const etiquetas=cargarEnvios?await parsearEtiquetasPDF(f):[];
                const hoy=fechaHoy();
                const loteTs=new Date().toISOString();
                const nuevos=[];
                const duplicados=[];
                const sinMatch=[];
                if(cargarEnvios&&etiquetas.length){
                  for(const et of etiquetas){
                    // Dedup: comparar por nroSeguimiento, ventaId o alphaId (id 26-char extraído de armado).
                    // m3 (ventaId→id directo) tiene PRIORIDAD: si la etiqueta tiene ventaId que coincide exactamente
                    // con el id de un envío, ese es el match correcto aunque otro doc ya tenga el mismo nroSeguimiento.
                    const existeM3=et.ventaId?envios.find(e=>e.id===et.ventaId):null;
                    const existe=existeM3||envios.find(e=>{
                      // m1: solo confirmar si el envío YA tiene este nroSeguimiento asignado (no reasignar a otro)
                      const m1=e.nroSeguimiento===et.nroSeguimiento;
                      const m2=e.id===et.nroSeguimiento;
                      const m4=et.ventaId&&e.nroSeguimiento===et.ventaId;
                      const m5=et.alphaId&&e.id===et.alphaId;
                      const m6=et.alphaId&&e.nroSeguimiento===et.alphaId;
                      // m7: fallback para sub-artículos que no están en Firestore individualmente → match por pack padre
                      const m7=et.parentPackId&&e.id===et.parentPackId;
                      // m8/m9: pedidos PACK donde la etiqueta tiene packId pero el envío fue guardado con el nroVenta
                      // packToVenta resuelve packId → ventaNumber del armado (ej: 2000015XXX → 2000019090623248)
                      const m8=et.ventaIdFromPack&&e.nroSeguimiento===et.ventaIdFromPack;
                      const m9=et.ventaIdFromPack&&e.id===et.ventaIdFromPack;
                      return m1||m2||m4||m5||m6||m7||m8||m9;
                    });
                    if(!existe)console.warn("[dedup-nomatch]",et.nroSeguimiento,"|venta:",et.ventaId,"|ventaFromPack:",et.ventaIdFromPack,"|parent:",et.parentPackId,"|alpha:",et.alphaId);
                    if(existe){
                      // Actualizar campos siempre (silencioso)
                      const ref=doc(db,"envios",existe.id);
                      const upd={};
                      if(et.destinatario)upd.destinatario=et.destinatario;
                      if(et.referencia)upd.referencia=et.referencia;
                      if(et.tipoEntrega)upd.tipoEntrega=et.tipoEntrega;
                      // Campos de ubicación: solo si el envío no los tiene (son datos del destinatario, no cambian)
                      if(et.direccion&&!existe.direccion)upd.direccion=et.direccion;
                      if(et.localidad&&!existe.localidad)upd.localidad=et.localidad;
                      if(et.cp&&!existe.cp)upd.cp=et.cp;
                      if(et.fecha&&!existe.fecha)upd.fecha=et.fecha;
                      // nroSeguimiento: solo si aún no tiene uno válido (nunca se repite, no sobreescribir)
                      // Además: si el match fue solo por m1 (el envío ya tenía este nro), no hace falta reasignar.
                      // Si el match fue por m3/m2/m4+ (match por id de venta), sí asignar aunque el envío no lo tenga.
                      const matchFuePorId=!!existeM3||(existe.id===et.nroSeguimiento)||(et.ventaId&&existe.nroSeguimiento===et.ventaId)||(et.alphaId&&(existe.id===et.alphaId||existe.nroSeguimiento===et.alphaId))||(et.ventaIdFromPack&&(existe.nroSeguimiento===et.ventaIdFromPack||existe.id===et.ventaIdFromPack));
                      if(et.nroSeguimiento&&/^\d{10,15}$/.test(et.nroSeguimiento)&&!existe.nroSeguimiento&&matchFuePorId)upd.nroSeguimiento=et.nroSeguimiento;
                      else if(et.nroSeguimiento&&!/^\d{10,15}$/.test(et.nroSeguimiento))console.warn("[dedup-nro-skip]",existe.id,"nroSeguimiento extraído:",et.nroSeguimiento,"(no pasa filtro 10-15 dígitos)");
                      if(Object.keys(upd).length){
                        await setDoc(ref,upd,{merge:true}).catch(err=>console.error("[dedup-setDoc-error]",existe.id,err.message));
                        setEnvios(prev=>prev.map(e=>e.id===existe.id?{...e,...upd}:e));
                      } else {
                        console.log("[dedup-noupd]",existe.id,"ya tiene seg:",existe.nroSeguimiento);
                      }
                      // Si el match fue via pack padre (m7) y hay ventaId propio distinto, actualizar también el sub-doc
                      // SOLO tipoEntrega — nunca nroSeguimiento, para evitar que dos labels del mismo pack
                      // sobreescriban el tracking del otro sub-item (nroSeguimiento es único por envío)
                      if(et.ventaId&&et.ventaId!==existe.id&&et.tipoEntrega){
                        const subRef=doc(db,"envios",et.ventaId);
                        await updateDoc(subRef,{tipoEntrega:et.tipoEntrega}).catch(()=>{/* sub-doc no existe en Firestore, ignorar */});
                      }
                      // Match encontrado: actualización silenciosa, no mostrar modal
                    } else {
                      // Sin match → acumular para revisión manual (no agregar automáticamente)
                      sinMatch.push(et);
                    }
                  }
                }
                // Si hay duplicados, mostrar modal para que el usuario decida
                if(duplicados.length>0){
                  setLoading(false);
                  setModalDuplicadosFlex({duplicados,nuevos,sinMatch,file:f,procesarArmado,etiquetas,loteTs,hoy});
                  return;
                }
                // Si hay etiquetas sin match, mostrar modal de revisión antes de continuar
                if(sinMatch.length>0){
                  setLoading(false);
                  setModalSinMatch({sinMatch,nuevosAprobados:nuevos,file:f,procesarArmado,loteTs,hoy});
                  return;
                }
                // Toast resumen
                const partes=[];
                if(cargarEnvios){
                  if(nuevos.length)partes.push(nuevos.length+" envio(s) nuevo(s)");
                  else if(etiquetas.length)partes.push("Envios existentes actualizados");
                  else partes.push("Sin etiquetas FLEX detectadas");
                }
                if(partes.length)mostrarToast(partes.join(" · "));
                // Abrir pantalla de asignación si hay nuevos; guardamos el PDF para enviarlo a ML Armado después
                if(nuevos.length){
                  setBorrador(nuevos);
                  setFileName(f.name);
                  if(procesarArmado)setPendingMLFile(f); // se enviará tras confirmar asignación
                  setPantalla("asignacion");
                } else if(procesarArmado){
                  // Sin nuevos — enviar a ML Armado ya (logística ya asignada en sistema)
                  try{
                    mostrarToast("Enviando a ML Armado...");
                    const logMap={};
                    envios.forEach(e=>{if(e.nroSeguimiento&&e.trans)logMap[e.nroSeguimiento]=e.trans;});
                    // También indexar por alphaId (26-char) y por barcode real de etiquetas procesadas
                    // para que el script Python encuentre la logística aunque el nroSeguimiento aún no se actualizó
                    for(const et of etiquetas){
                      const existeEt=envios.find(e=>{
                        const m1=e.nroSeguimiento===et.nroSeguimiento;
                        const m2=e.id===et.nroSeguimiento;
                        const m3=et.ventaId&&e.id===et.ventaId;
                        const m4=et.ventaId&&e.nroSeguimiento===et.ventaId;
                        const m5=et.alphaId&&e.id===et.alphaId;
                        const m6=et.alphaId&&e.nroSeguimiento===et.alphaId;
                        return m1||m2||m3||m4||m5||m6;
                      });
                      if(existeEt&&existeEt.trans){
                        if(et.nroSeguimiento)logMap[et.nroSeguimiento]=existeEt.trans;
                        if(et.alphaId)logMap[et.alphaId]=existeEt.trans;
                        if(et.ventaId)logMap[et.ventaId]=existeEt.trans;
                      }
                    }
                    await procesarConMLArmado(f,"Flex",null,logMap);
                    mostrarToast("PDF procesado por ML Armado");
                  }catch(mlErr){
                    mostrarToast("ML Armado no disponible — intentá de nuevo en unos segundos");
                  }
                }
              }catch(err){mostrarToast("Error: "+err.message);}
              setLoading(false);
            }}
          />}
          {/* Modal duplicados Flex */}
          {modalDuplicadosFlex&&<ModalDuplicadosFlex
            duplicados={modalDuplicadosFlex.duplicados}
            onCancel={()=>setModalDuplicadosFlex(null)}
            onConfirm={async(seleccionados)=>{
              const {nuevos,sinMatch:smDup=[],file:f,procesarArmado,etiquetas,loteTs,hoy}=modalDuplicadosFlex;
              setModalDuplicadosFlex(null);
              setLoading(true);
              try{
                // Construir objetos envío para los duplicados seleccionados
                // Si hay etiquetas sin match pendientes de revisión, mostrar ese modal después
                if(smDup.length>0){
                  setModalSinMatch({sinMatch:smDup,nuevosAprobados:nuevos,file:f,procesarArmado,loteTs,hoy});
                  setLoading(false);return;
                }
                const todosNuevos=[...nuevos];
                for(const {et} of seleccionados){
                  todosNuevos.push({
                    id:et.nroSeguimiento,
                    nroSeguimiento:et.nroSeguimiento,
                    linkML:"https://www.mercadolibre.com.ar/ventas/"+et.nroSeguimiento+"/detalle",
                    origen:"ML",
                    direccion:et.direccion||"",
                    localidad:et.localidad||"",
                    partido:cpAPartido(et.cp)||"",
                    cp:et.cp||"",
                    ciudad:"",
                    fecha:et.fecha||hoy,
                    fechaVenta:hoy,
                    turno:"",
                    trans:"",
                    bultos:0,
                    cobranza:null,
                    cambio:null,
                    retiro:null,
                    observaciones:"",
                    tarifaLog:0,
                    destinatario:et.destinatario||"",
                    referencia:et.referencia||"",
                    tipoEntrega:et.tipoEntrega||"",
                    preparado:false,
                    loteImportacion:loteTs,
                  });
                }
                const partes=[];
                if(todosNuevos.length)partes.push(todosNuevos.length+" envio(s) a asignar");
                else partes.push("Ningún envío nuevo seleccionado");
                if(partes.length)mostrarToast(partes.join(" · "));
                if(todosNuevos.length){
                  setBorrador(todosNuevos);
                  setFileName(f.name);
                  if(procesarArmado)setPendingMLFile(f);
                  setPantalla("asignacion");
                } else if(procesarArmado){
                  try{
                    mostrarToast("Enviando a ML Armado...");
                    const logMap={};
                    envios.forEach(e=>{if(e.nroSeguimiento&&e.trans)logMap[e.nroSeguimiento]=e.trans;});
                    for(const et of etiquetas){
                      const existeEt=envios.find(e=>{
                        const m1=e.nroSeguimiento===et.nroSeguimiento;
                        const m2=e.id===et.nroSeguimiento;
                        const m3=et.ventaId&&e.id===et.ventaId;
                        const m4=et.ventaId&&e.nroSeguimiento===et.ventaId;
                        const m5=et.alphaId&&e.id===et.alphaId;
                        const m6=et.alphaId&&e.nroSeguimiento===et.alphaId;
                        return m1||m2||m3||m4||m5||m6;
                      });
                      if(existeEt&&existeEt.trans){
                        if(et.nroSeguimiento)logMap[et.nroSeguimiento]=existeEt.trans;
                        if(et.alphaId)logMap[et.alphaId]=existeEt.trans;
                        if(et.ventaId)logMap[et.ventaId]=existeEt.trans;
                      }
                    }
                    await procesarConMLArmado(f,"Flex",null,logMap);
                    mostrarToast("PDF procesado por ML Armado");
                  }catch(mlErr){
                    mostrarToast("ML Armado no disponible — intentá de nuevo en unos segundos");
                  }
                }
              }catch(err){mostrarToast("Error: "+err.message);}
              setLoading(false);
            }}
          />}
          {modalSinMatch&&<ModalEtiquetasSinMatch
            sinMatch={modalSinMatch.sinMatch}
            onCancel={()=>setModalSinMatch(null)}
            onConfirm={(seleccionados)=>{
              const {nuevosAprobados,file:f,procesarArmado,loteTs,hoy}=modalSinMatch;
              setModalSinMatch(null);
              const etToEnvio=(et)=>({
                id:et.nroSeguimiento,nroSeguimiento:et.nroSeguimiento,
                linkML:"https://www.mercadolibre.com.ar/ventas/"+et.nroSeguimiento+"/detalle",
                origen:"ML",direccion:et.direccion||"",localidad:et.localidad||"",
                partido:cpAPartido(et.cp)||"",cp:et.cp||"",ciudad:"",
                fecha:et.fecha||hoy,fechaVenta:hoy,turno:"",trans:"",bultos:0,
                cobranza:null,cambio:null,retiro:null,observaciones:"",tarifaLog:0,
                destinatario:et.destinatario||"",referencia:et.referencia||"",
                tipoEntrega:et.tipoEntrega||"",preparado:false,loteImportacion:loteTs,
              });
              const todosNuevos=[...nuevosAprobados,...seleccionados.map(etToEnvio)];
              if(todosNuevos.length){
                mostrarToast(todosNuevos.length+" envio(s) a asignar");
                setBorrador(todosNuevos);setFileName(f.name);
                if(procesarArmado)setPendingMLFile(f);
                setPantalla("asignacion");
              } else {
                mostrarToast("Ningún envío nuevo seleccionado");
                if(procesarArmado)setPendingMLFile(f);
              }
            }}
          />}
          {/* Modal opciones PDF Colecta */}
          {modalPDFColecta&&<ModalOpcionesColecta
            onCancel={()=>setModalPDFColecta(null)}
            onConfirm={async({cargarColectas,procesarArmado})=>{
              const f=modalPDFColecta;setModalPDFColecta(null);
              setLoading(true);
              setColectaProgMsg("");
              try{
                let nuevas=0;
                let noProcesadas=[];
                if(cargarColectas){
                  setColectaProgMsg("Leyendo etiquetas...");
                  const res=await parsearEtiquetasColectaPDF(f);
                  const etiquetas=res.etiquetas;
                  noProcesadas=res.noProcesadas||[];
                  const loteTs=new Date().toISOString();
                  const vistasEnEstePDF=new Set();
                  for(const et of etiquetas){
                    if(!et.nroSeguimiento)continue;
                    const yaPendiente=colectas.some(c=>c.nroSeguimiento===et.nroSeguimiento)||vistasEnEstePDF.has(et.nroSeguimiento);
                    if(yaPendiente)continue; // ya está cargada y pendiente, o repetida en este mismo PDF: no duplicar
                    vistasEnEstePDF.add(et.nroSeguimiento);
                    // setDoc con id propio (en vez de addDoc): si la red se corta y Firestore reintenta, no da "Document already exists"
                    await setDoc(doc(collection(db,"colectas")),{
                      nroSeguimiento:et.nroSeguimiento,
                      nroVenta:et.nroVenta||"",
                      nroPackId:et.nroPackId||"",
                      destinatario:et.destinatario||"",
                      usuario:et.usuario||"",
                      direccion:et.direccion||"",
                      cp:et.cp||"",
                      localidad:et.localidad||"",
                      partido:cpAPartido(et.cp)||"",
                      referencia:et.referencia||"",
                      fecha:et.fecha||fechaHoy(),
                      estado:"pendiente",
                      armadorId:null,armadorNombre:null,fechaArmado:null,horaArmado:null,
                      loteImportacion:loteTs,
                    });
                    nuevas++;
                  }
                }
                if(procesarArmado){
                  try{
                    await procesarConMLArmado(f,"Colecta",setColectaProgMsg);
                  }catch(mlErr){
                    agregarAlerta("error","ML Armado no disponible — intentá de nuevo en unos segundos",true);
                  }
                }
                const partes=[];
                if(cargarColectas)partes.push(nuevas+" colecta(s) nueva(s) pendiente(s)");
                if(procesarArmado)partes.push("PDF procesado");
                // Confirmación persistente (no un toast de 2.5s que se pierde detrás del diálogo
                // nativo de "guardar archivo" que dispara la descarga del PDF anotado)
                if(partes.length)agregarAlerta("info","✅ "+partes.join(" · "),true);
                if(noProcesadas.length){
                  const detalle=noProcesadas.map(n=>"pág. "+n.pagina+(n.packId?" (Pack ID "+n.packId+")":"")).join(", ");
                  agregarAlerta("error",`⚠️ ${noProcesadas.length} colecta(s) NO se pudieron cargar del PDF — ${detalle}. Revisar manualmente.`,true);
                }
              }catch(err){agregarAlerta("error","Error: "+err.message,true);}
              setColectaProgMsg("");
              setLoading(false);
            }}
          />}
          {puedeVer(sesion,"accion_cargaexcel")&&<div style={{display:"flex",alignItems:"center",gap:"3px",background:"#12172a",border:"1px solid #6366f1",borderRadius:"7px",overflow:"hidden"}}>
            <input type="date" value={fechaImport} onChange={e=>setFechaImport(e.target.value)} style={{...S.input,border:"none",borderRadius:0,padding:"0.28rem 0.5rem",fontSize:"0.72rem",width:"130px",color:"#a5b4fc"}} title="Fecha de entrega para los envios del Excel"/>
            <label style={{cursor:"pointer",margin:0}}>
              <input type="file" accept=".xlsx,.xls" style={{display:"none"}} onChange={e=>{if(e.target.files[0]){cargarArchivo(e.target.files[0],fechaImport);e.target.value="";}}}/>
              <span style={{display:"inline-block",padding:"0.33rem 0.75rem",background:"linear-gradient(135deg,#6366f1,#8b5cf6)",color:"#fff",fontWeight:700,fontSize:"0.72rem",cursor:"pointer"}}>{loading?"...":"Cargar Excel"}</span>
            </label>
          </div>}
          <span style={{color:"#4b5563",fontSize:"0.7rem",borderLeft:"1px solid #1a1f2e",paddingLeft:"0.5rem"}}>{sesion?.usuario}</span>
          <button onClick={()=>{clearSession();setSesion(null);}} style={{...S.btnSm(false),color:"#f87171",fontSize:"0.7rem"}}>Salir</button>
        </div>
        {syncLoading&&<div style={{width:"100%",paddingTop:"3px"}}><span style={{fontSize:"0.62rem",color:"#6366f1"}}>cargando...</span></div>}
      </div>
      <ScrollTop/>
      <div style={{padding:"0.85rem 1rem",maxWidth:"1400px",margin:"0 auto"}}>
        {error&&<div style={{...S.card,padding:"0.65rem 1rem",marginBottom:"0.8rem",background:"#1c0a0a",border:"1px solid #7f1d1d",color:"#fca5a5",fontSize:"0.8rem"}}>{error}</div>}
        {tab==="tablero" &&<TabTablero envios={envios} lc={lc} zc={zc} pagosCC={pagosCC}/>}
        {tab==="envios"  &&<TabEnvios   envios={envios.filter(e=>e.origen!=="ML")} setEnvios={setEnvios} zc={zc} lc={lc} onReasignar={reasignarSel} esAdmin={esAdmin} sesion={sesion} facturaClientes={facturaClientes} mlTarifas={mlTarifas}/>}
        {tab==="flex"    &&<TabEnvios   envios={envios.filter(e=>e.origen==="ML")}  setEnvios={setEnvios} zc={zc} lc={lc} onReasignar={reasignarSel} esAdmin={esAdmin} sesion={sesion} mostrarResumenFlex={true} facturaClientes={facturaClientes} mlTarifas={mlTarifas}/>}
        {tab==="imprimir"&&<TabImprimir envios={envios} setEnvios={setEnvios} zc={zc} lc={lc}/>}
        {tab==="manual"  &&<TabManual   setEnvios={setEnvios} onSuccess={()=>{mostrarToast("Envio agregado");}} lc={lc} enviosExistentes={envios} sesion={sesion}/>}
        {tab==="postventa"&&<TabPostVenta envios={envios} setEnvios={setEnvios} sesion={sesion} lc={lc} zc={zc} configExpedicion={configExpedicion} setConfigExpedicion={setConfigExpedicion} esAdmin={esAdmin}/>}
        {tab==="tarifas" &&<TabTarifas  zc={zc} setZc={setZcPersist} lc={lc} setLc={setLcPersist} mlTarifas={mlTarifas} setMlTarifas={setMlTarifasPersist} sesion={sesion}/>}
        {tab==="informe"     &&<TabInforme     envios={envios} zc={zc} lc={lc} mlTarifas={mlTarifas}/>}
        {tab==="liquidacion"    &&<TabLiquidacion    envios={envios} setEnvios={setEnvios} lc={lc} sesion={sesion}/>}
        {tab==="ctasctes"       &&<TabCtasCtes       envios={envios} lc={lc} sesion={sesion} pagosInicial={pagosCC} facturaClientes={facturaClientes} setFacturaCliente={setFacturaCliente}/>}
        {tab==="clientes"       &&<TabClientes       envios={envios} lc={lc} pagosCC={pagosCC} facturaClientes={facturaClientes} setFacturaCliente={setFacturaCliente} sesion={sesion}/>}
        {tab==="localidades" &&<TabLocalidades cpExtra={cpExtra} setCpExtra={setCpExtra}/>}
        {tab==="usuarios"   &&<TabUsuarios lc={lc} setLc={setLcPersist} configExpedicion={configExpedicion} setConfigExpedicion={setConfigExpedicion} esAdmin={esAdmin}/>}
        {tab==="expedicion" &&<VistaExpedicion envios={envios} setEnvios={setEnvios} colectas={colectas} setColectas={setColectas} sesion={sesion} lc={lc} configExpedicion={configExpedicion} esAdmin={esAdmin} otrosPedidos={otrosPedidos}/>}
        {tab==="statsarmado"   &&<TabStatsArmado configExpedicion={configExpedicion} setConfigExpedicion={setConfigExpedicion} esAdmin={esAdmin}/>}
        {tab==="consultaarmado"&&<TabConsultaArmado esAdmin={esAdmin}/>}
        {tab==="salida"        &&<TabSalida envios={envios} setEnvios={setEnvios} lc={lc} sesion={sesion}/>}
        {tab==="pendientes"    &&<TabPendientes envios={envios} otrosPedidos={otrosPedidos} esAdmin={esAdmin} configExpedicion={configExpedicion} setConfigExpedicion={setConfigExpedicion} setEnvios={setEnvios}/>}
        {tab==="otros"         &&<TabOtrosPedidos otrosPedidos={otrosPedidos} sesion={sesion} esAdmin={esAdmin} configExpedicion={configExpedicion} lc={lc}/>}
      </div>
    </div>
  );
}
