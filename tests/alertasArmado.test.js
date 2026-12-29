import test from "node:test";
import assert from "node:assert/strict";
import {evaluarArmado,esfuerzo,relojAR} from "../src/alertasArmado.js";
const now = new Date("2026-12-28T15:30:00Z"); // 12:30 AR, lunes
const base={fecha:"2026-12-28",trans:"CARLOS",turno:"PM",origen:"ML"};
const pedidos=(n,p={})=>Array.from({length:n},(_,i)=>({...base,id:String(i),...p}));
const logs=(n)=>Array.from({length:n},(_,i)=>({envioId:"a"+i,ts:new Date(now.getTime()-i*1000).toISOString(),esFlex:true}));
test("hora Argentina y esfuerzo ponderado",()=>{assert.equal(relojAR(now).minuto,750);assert.equal(esfuerzo({origen:"ML"}),2.6);assert.equal(esfuerzo({bultos:3}),9.9)});
test("riesgo preventivo por carga No Flex",()=>{const r=evaluarArmado({envios:pedidos(25,{origen:"Tienda Nube",bultos:3}),armados:logs(20),now});assert.ok(r.alertas.some(x=>x.id==="lote:CARLOS|PM"));assert.ok(r.alertas.some(x=>x.id==="no-flex"));assert.ok(r.grupos[0].eta>840)});
test("omite cancelados, fechas futuras y despachados",()=>{const r=evaluarArmado({envios:[...pedidos(2,{estado:"cancelado"}),...pedidos(2,{fecha:"2026-12-29"}),...pedidos(2,{despachado:true})],now});assert.equal(r.pendientes,0);assert.equal(r.alertas.length,0)});
test("vencido distingue armado y despacho",()=>{const r=evaluarArmado({envios:[...pedidos(1,{trans:"GUS",turno:"AM"}),...pedidos(1,{trans:"EXPRESS_FLEX",turno:"AM",preparado:true})],now});assert.equal(r.grupos[0].estado,"Armado atrasado");assert.equal(r.grupos[1].estado,"Despacho demorado")});
test("sin datos no inventa ETA y sin turno no inventa horario",()=>{const r=evaluarArmado({envios:[...pedidos(10,{turno:""}),...pedidos(3,{trans:"EXPRESS_FLEX",turno:"PM"})],now});assert.equal(r.sinObjetivo,10);assert.equal(r.grupos[0].eta,null);assert.equal(r.grupos[0].nivel,"riesgo")});
test("acumula cargas simultaneas y descarta escaneos duplicados/ediciones",()=>{const a=logs(20);const r=evaluarArmado({envios:[...pedidos(8,{trans:"PROCOURRIER",turno:"PM"}),...pedidos(8,{trans:"EXPRESS_FLEX",turno:"AM"})],armados:[...a,...a,{envioId:"edit",ts:now.toISOString(),esEdicion:true}],now});assert.equal(r.escaneos,20);assert.equal(r.grupos[0].eta,r.grupos[1].eta)});
test("fuera de horario o domingo no notifica",()=>{for (const date of ["2026-12-28T23:00:00Z","2026-12-27T15:30:00Z"]){const r=evaluarArmado({envios:pedidos(20),now:new Date(date)});assert.equal(r.alertas.length,0);assert.equal(r.activo,false);}});
test("control sin registrar sólo tras 30 min",()=>{const r=evaluarArmado({envios:pedidos(5,{preparado:true,armadoTs:new Date(now.getTime()-31*60000).toISOString()}),now});assert.ok(r.alertas.some(x=>x.id==="control"))});
