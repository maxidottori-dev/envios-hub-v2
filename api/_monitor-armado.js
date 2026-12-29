import {createHash} from "node:crypto";
import {safeEqual} from "./_auth.js";
import {initDb} from "./_firebase.js";
import {evaluarArmado,relojAR,HORIZONTE} from "../src/alertasArmado.js";

async function leerArmado(now=new Date()) {
  const fecha=relojAR(now).fecha;
  const feriados=(process.env.HUB_ALERTAS_FERIADOS||"").split(",").map(s=>s.trim());
  const vacio=evaluarArmado({now,feriados});
  if(!vacio.activo)return {db:null,r:vacio};
  const db=initDb();
  const [a,b,c]=await Promise.all([
    db.collection("envios").where("fecha","==",fecha).get(),
    db.collection("envios").where("fechaVenta","==",fecha).get(),
    db.collection("armados").where("ts",">=",new Date(now.getTime()-HORIZONTE*60000).toISOString()).where("ts","<=",now.toISOString()).get()
  ]);
  const envios=[...new Map([...a.docs,...b.docs].map(d=>[d.id,{...d.data(),id:d.id}])).values()];
  return {db,r:evaluarArmado({envios,armados:c.docs.map(d=>d.data()),now,feriados})};
}

// Canal independiente, sólo lectura, sin correo ni escrituras en Firebase.
// Tiene su propio secreto y debe habilitarse explícitamente en producción.
export async function snapshotArmado(req,res) {
  res.setHeader("Cache-Control","private, no-store, max-age=0");
  const token=process.env.HUB_ALERTAS_DOT_TOKEN;
  if(!token || !safeEqual(req.headers.authorization,"Bearer "+token))return res.status(401).json({error:"No autorizado"});
  if(process.env.HUB_ALERTAS_DOT_ACTIVAS!=="true")return res.status(503).json({error:"Monitor desactivado"});
  try {
    const now=new Date();
    const {r}=await leerArmado(now);
    return res.status(200).json({
      ok:true,version:1,consultadoEn:now.toISOString(),fecha:r.fecha,activo:r.activo,
      pendientes:r.pendientes,noFlex:r.noFlex,proporcionEsfuerzoNoFlex:r.share,
      escaneos:r.escaneos,ritmo:r.ritmo,sinObjetivo:r.sinObjetivo,sinControl:r.sinControl,
      grupos:r.grupos.map(({logistica,objetivo,pendientes,noFlex,total,despachados,eta,nivel,estado})=>({logistica,objetivo,pendientes,noFlex,total,despachados,eta,nivel,estado})),
      alertas:r.alertas.map(({id,nivel,titulo,detalle,accion})=>({id,nivel,titulo,detalle,accion})),
    });
  }catch {
    return res.status(500).json({error:"No se pudo consultar el monitoreo"});
  }
}

const cooldownMs=60*60000;
const leaseMs=5*60000;
// No se usa el token de Firebase en este modo: sólo un secreto específico del monitor,
// y únicamente para leer agregados y notificar. No realiza sincronizaciones de TN.
export async function monitorArmado(req,res) {
  const token=process.env.HUB_ALERTAS_TOKEN;
  if(!token || !safeEqual(req.headers.authorization,"Bearer "+token)) return res.status(401).json({error:"No autorizado"});
  if(process.env.HUB_ALERTAS_ACTIVAS!=="true")return res.status(200).json({ok:true,estado:"desactivado"});
  const apiKey=process.env.HUB_ALERTAS_RESEND_KEY;
  const from=process.env.HUB_ALERTAS_REMITENTE;
  const to=process.env.HUB_ALERTAS_DESTINO;
  if(!apiKey||!from||!to)return res.status(503).json({error:"Falta configuración de correo"});
  try{
    const now=new Date();
    const {db,r}=await leerArmado(now);
    if(!r.activo)return res.status(200).json({ok:true,estado:"fuera de horario"});
    const fecha=r.fecha;
    const stateRef=db.collection("monitorAlertasArmado").doc(fecha);
    const stamp=now.getTime();
    // Sólo datos agregados, nunca direcciones, pedidos individuales ni nombres de clientes.
    const reserved=await db.runTransaction(async tx=>{
      const snap=await tx.get(stateRef), prev=snap.data()||{};
      if(prev.leaseUntil>stamp)return null;
      const last=prev.last||{};
      const active=new Set(r.alertas.map(x=>x.id));
      for(const id of Object.keys(last)) if(!active.has(id))delete last[id];
      const fresh=r.alertas.filter(x=>!last[x.id]||stamp-last[x.id].at>=cooldownMs||(x.nivel==="critico"&&last[x.id].nivel!=="critico"));
      if(!fresh.length){tx.set(stateRef,{last,leaseUntil:0});return null;}
      const key=createHash("sha256").update(fecha+"|"+fresh.map(x=>x.id+":"+x.nivel).sort().join("|")+"|"+Math.floor(stamp/leaseMs)).digest("hex");
      tx.set(stateRef,{last,leaseUntil:stamp+leaseMs,leaseKey:key});
      return {last,fresh,key};
    });
    if(!reserved)return res.status(200).json({ok:true,estado:"sin nuevos avisos"});
    const {last,fresh,key}=reserved;
    let sent=false;
    try{
      const textBody=["Alertas preventivas de EnviosHub — "+fecha,...fresh.map(x=>x.titulo+"\n"+x.detalle+"\nAcción: "+x.accion),"Consultar tablero: https://envios-hub-v2.vercel.app/"].join("\n\n");
      const mail=await fetch("https://api.resend.com/emails",{method:"POST",headers:{"Authorization":"Bearer "+apiKey,"Content-Type":"application/json","Idempotency-Key":key},body:JSON.stringify({from,to:[to],subject:"[Hub] Alerta de armado · "+fecha,text:textBody}),signal:AbortSignal.timeout(15000)});
      if(!mail.ok)throw new Error("Proveedor de correo rechazó el aviso");
      sent=true;
      for(const x of fresh)last[x.id]={at:stamp,nivel:x.nivel};
    }finally{
      // Si falla el envío, no contar el aviso como enviado.
      await db.runTransaction(async tx=>{
        const snap=await tx.get(stateRef);
        if(snap.data()?.leaseKey===key)tx.set(stateRef,{last:sent?last:snap.data().last||{},leaseUntil:0});
      });
    }
    return res.status(200).json({ok:true,estado:"avisos enviados",cantidad:fresh.length});
  }catch{
    // No devolver ni loguear datos de clientes o secretos.
    return res.status(500).json({error:"No se pudo completar el monitoreo"});
  }
}
