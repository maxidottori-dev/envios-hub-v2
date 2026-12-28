import {useEffect,useMemo,useState} from "react";
import {collection,getDocs,query,where} from "firebase/firestore";
import {db} from "./firebase.js";
import {evaluarArmado,hora,HORIZONTE} from "./alertasArmado.js";

const panel={background:"#1a1f2e",border:"1px solid #252d40",borderRadius:12,padding:"14px 16px",fontSize:".76rem"};
const color={critico:"#f87171",riesgo:"#f59e0b",ok:"#34d399"};
export default function AlertasArmado({envios,cargando=false}){
  const [now,setNow]=useState(()=>new Date());
  const [scan,setScan]=useState({datos:[],at:null,error:false});
  useEffect(()=>{
    let mounted=true;
    let pendiente=false;
    async function cargar(){
      if(pendiente)return; pendiente=true;
      const t=new Date(); setNow(t);
      try {
        const snap=await getDocs(query(collection(db,"armados"),where("ts",">=",new Date(t.getTime()-HORIZONTE*60000).toISOString()),where("ts","<=",t.toISOString())));
        if(mounted)setScan({datos:snap.docs.map(d=>d.data()),at:t,error:false});
      }catch{if(mounted)setScan({datos:[],at:null,error:true});}
      finally{pendiente=false;}
    }
    cargar();
    const datosTimer=setInterval(cargar,5*60000);
    const relojTimer=setInterval(()=>setNow(new Date()),60000);
    return()=>{mounted=false;clearInterval(datosTimer);clearInterval(relojTimer);};
  },[]);
  const vigentes=scan.at&&now-scan.at<10*60000;
  const r=useMemo(()=>evaluarArmado({envios,armados:vigentes?scan.datos:[],now}),[envios,scan,now,vigentes]);
  return <section style={panel} aria-label="Alertas preventivas de armado">
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap"}}>
      <strong style={{fontSize:".9rem",color:"#e5e7eb"}}>Alertas preventivas de armado</strong>
      <span style={{color:"#94a3b8"}}>{r.fecha} · {hora(r.minuto)} (Argentina)</span>
    </div>
    {cargando?<p style={{color:"#94a3b8"}}>Cargando pedidos…</p>:<>
      <div style={{display:"flex",gap:18,flexWrap:"wrap",margin:"10px 0",color:"#cbd5e1"}}>
        <span><b>{r.pendientes}</b> pendientes de envío</span>
        <span><b>{r.noFlex}</b> No Flex ({Math.round(r.share*100)}% del esfuerzo)</span>
        <span><b>{r.escaneos}</b> escaneos válidos en 60 min</span>
        <span><b>{r.sinObjetivo}</b> sin horario configurado</span>
      </div>
      {(!vigentes||scan.error)&&<p style={{color:"#f59e0b"}}>No se pudo verificar el ritmo reciente. No se muestran estimaciones de fin.</p>}
      {!r.activo&&<p style={{color:"#94a3b8"}}>Fuera de la ventana de alertas automáticas.</p>}
      {r.activo&&r.alertas.length===0&&<p style={{color:"#94a3b8"}}>Sin alertas detectadas con los datos disponibles.</p>}
      {r.alertas.map(a=><div key={a.id} style={{borderLeft:"4px solid "+color[a.nivel],background:"#111827",padding:9,margin:"6px 0",borderRadius:6}}>
        <strong style={{color:color[a.nivel]}}>{a.titulo}</strong>
        <div style={{color:"#cbd5e1",marginTop:3}}>{a.detalle}</div>
        <div style={{color:"#94a3b8",marginTop:3}}>{a.accion}</div>
      </div>)}
      {r.grupos.length>0&&<div style={{overflowX:"auto"}}>
        <table style={{width:"100%",borderCollapse:"collapse",textAlign:"left",color:"#cbd5e1",marginTop:10}}>
          <thead><tr>{["Logística","Salida","Pend.","No Flex","Sin despachar","Fin estimado","Estado"].map(h=><th key={h} style={{padding:"6px",color:"#94a3b8"}}>{h}</th>)}</tr></thead>
          <tbody>{r.grupos.map(g=><tr key={g.key} style={{borderTop:"1px solid #334155"}}>
            {[g.logistica,g.objetivo,g.pendientes,g.noFlex,g.total-g.despachados,g.eta===null?"—":hora(g.eta)].map((v,i)=><td key={i} style={{padding:"6px"}}>{v}</td>)}
            <td style={{padding:"6px",color:color[g.nivel]}}>{g.estado}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      <p style={{color:"#94a3b8",fontSize:".68rem",lineHeight:1.4,marginBottom:0}}>Estimación por carga acumulada de envíos con horario y ritmo de los últimos 60 min. No mide asistencia ni garantiza salida; colectas y pedidos sin horario no se incluyen en el pronóstico. Los controles sin registro requieren verificación.</p>
    </>}
  </section>;
}
