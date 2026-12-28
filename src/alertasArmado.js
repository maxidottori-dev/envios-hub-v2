// Motor compartido: sólo calcula indicadores, no modifica pedidos.
export const OBJETIVOS = Object.freeze({
  "GUS|AM": "09:00", "EXPRESS_FLEX|AM": "12:00",
  "PROCOURRIER|PM": "12:00", "EXPRESS_FLEX|PM": "13:00",
  "CARLOS|PM": "14:00", "GUS|PM": "15:00",
});
export const HORIZONTE = 60; // minutos de ritmo observado
const fmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Argentina/Buenos_Aires", year:"numeric", month:"2-digit",
  day:"2-digit", hour:"2-digit", minute:"2-digit", hourCycle:"h23", weekday:"short",
});
export function relojAR(now = new Date()) {
  const p = Object.fromEntries(fmt.formatToParts(now).map(x => [x.type,x.value]));
  return {fecha: p.year+"-"+p.month+"-"+p.day, minuto: +p.hour*60 + +p.minute, dia:p.weekday};
}
export function hora(min) {
  if (!Number.isFinite(min)) return "sin estimación";
  const m = Math.max(0, Math.ceil(min));
  return String(Math.floor(m/60)).padStart(2,"0")+":"+String(m%60).padStart(2,"0");
}
const minutoDe = h => { const [a,b]=h.split(":").map(Number); return a*60+b; };
const norm = v => String(v||"").trim().toUpperCase().replace(/[ -]+/g,"_");
const tipo = e => e.origen === "ML" || e.esFlex === true;
export function esfuerzo(e) {
  if (tipo(e)) return 2.6;
  const n = Number(e.bultos);
  // 5 min es un supuesto inicial para No Flex de 1 bulto o no informado.
  return n>=3 ? 9.9 : n===2 ? 7.2 : 5;
}
export function objetivo(e) {
  const key = norm(e.trans)+"|"+norm(e.turno);
  return OBJETIVOS[key] || null;
}
export function evaluarArmado({envios=[], armados=[], now=new Date(), feriados=[]}={}) {
  const r = relojAR(now);
  const activo = r.dia!=="Sun" && !feriados.includes(r.fecha) && r.minuto>=450 && r.minuto<(r.dia==="Sat"?900:1050);
  const pedidos = envios.filter(e => (e.fecha||e.fechaVenta)===r.fecha && e.estado!=="cancelado");
  const pendientes = pedidos.filter(e => !e.preparado && !e.despachado);
  const noFlex = pendientes.filter(e=>!tipo(e));
  const sinObjetivo = pendientes.filter(e=>!objetivo(e)).length;
  const inicio = now.getTime()-HORIZONTE*60000;
  const escaneos = new Map();
  for (const a of armados) {
    const ts=Date.parse(a.ts);
    if (!a.envioId || a.esEdicion || a.esColecta || a.esOtro || !Number.isFinite(ts) || ts<inicio || ts>now.getTime()) continue;
    if (!escaneos.has(a.envioId) || ts>Date.parse(escaneos.get(a.envioId).ts)) escaneos.set(a.envioId,a);
  }
  const ritmo = escaneos.size>=5 ? [...escaneos.values()].reduce((sum,a)=>sum+esfuerzo(a),0)/HORIZONTE : null;
  const lotes = new Map();
  for (const e of pedidos) {
    const vencimiento=objetivo(e);
    if (!vencimiento) continue;
    const key=norm(e.trans)+"|"+norm(e.turno);
    if (!lotes.has(key)) lotes.set(key,{key,logistica:key.replace("|"," "),objetivo:vencimiento,limite:minutoDe(vencimiento),total:0,pendientes:0,noFlex:0,despachados:0,trabajo:0});
    const l=lotes.get(key);
    l.total++;
    if(e.despachado) l.despachados++;
    else if (!e.preparado) {l.pendientes++; l.noFlex+=!tipo(e)?1:0; l.trabajo+=esfuerzo(e);}
  }
  const grupos=[...lotes.values()].sort((a,b)=>a.limite-b.limite || a.key.localeCompare(b.key));
  const alertas=[];
  for (const l of grupos) {
    // Capacidad común: TODOS los pendientes con igual o anterior vencimiento.
    const carga = grupos.filter(g=>g.limite<=l.limite).reduce((sum,g)=>sum+g.trabajo,0);
    const margen=l.limite-r.minuto;
    l.eta=l.pendientes && ritmo ? Math.ceil(r.minuto+carga/ritmo) : null;
    l.nivel="ok";
    if(l.despachados===l.total) l.estado="Despachado";
    else if(margen<0 && l.pendientes>0) {l.nivel="critico";l.estado="Armado atrasado";}
    else if(margen<=-15) {l.nivel="critico";l.estado="Despacho demorado";}
    else if(l.pendientes===0) l.estado="Listo para despachar";
    else if(ritmo && l.eta>l.limite && margen<=120) {l.nivel="riesgo";l.estado="Riesgo de atraso";}
    else if(margen<=30 && (!ritmo || l.eta>l.limite-10)) {l.nivel="riesgo";l.estado=ritmo?"Margen insuficiente":"Ritmo no verificable";}
    else l.estado=ritmo?"En horario estimado":"Sin ritmo suficiente";
    if(activo && l.nivel!=="ok") alertas.push({
      id:"lote:"+l.key,nivel:l.nivel,titulo:l.logistica+" — "+l.estado,
      detalle:l.pendientes+" sin armar ("+l.noFlex+" No Flex), "+(l.total-l.despachados)+" sin despachar. Objetivo "+l.objetivo+". "+(l.eta!==null?"Fin estimado "+hora(l.eta)+".":"Sin estimación fiable de fin."),
      accion:l.pendientes?"Priorizar este lote y revisar capacidad disponible.":"Verificar despacho y salida efectiva.",
    });
  }
  const trabajoNoFlex=noFlex.reduce((s,e)=>s+esfuerzo(e),0);
  const trabajoTotal=pendientes.reduce((s,e)=>s+esfuerzo(e),0);
  const share=trabajoTotal?trabajoNoFlex/trabajoTotal:0;
  // Umbral inicial: al menos 15 No Flex y la mitad del esfuerzo restante.
  if(activo && noFlex.length>=15 && share>=0.5) alertas.push({
    id:"no-flex",nivel:"riesgo",titulo:"Carga alta de No Flex",
    detalle:noFlex.length+" No Flex de "+pendientes.length+" pendientes: "+Math.round(share*100)+"% del esfuerzo estimado.",
    accion:"Separar los pedidos grandes y proteger los horarios de las próximas salidas.",
  });
  // La ausencia de controlador registrado no demuestra que no haya existido un control físico.
  const sinControl=pedidos.filter(e=>e.preparado&&!e.despachado&&!e.controladorId&&!e.controladorNombre
    && Number.isFinite(Date.parse(e.armadoTs)) && now.getTime()-Date.parse(e.armadoTs)>=30*60000).length;
  if(activo && sinControl>=5) alertas.push({id:"control",nivel:"riesgo",titulo:"Controles sin registrar",detalle:sinControl+" preparados hace al menos 30 min sin controlador registrado.",accion:"Verificar si falta control o solamente registrarlo."});
  return {fecha:r.fecha,minuto:r.minuto,activo,ritmo,escaneos:escaneos.size,grupos,alertas,pendientes:pendientes.length,noFlex:noFlex.length,share,sinObjetivo,sinControl};
}
