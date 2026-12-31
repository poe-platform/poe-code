import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { parseCircuit, CircuitSimulation, renderCircuit } from "./index.js";

// Exact neighboring symbols in the public universal shift-register example.
const layouts = [
 { name: "small three-input gates", source: "150 392 472 432 472 1 3 0 5\n150 392 504 432 504 1 3 0 5\n150 392 536 432 536 1 3 0 5\n150 392 568 432 568 1 3 0 5" },
 { name: "staggered inverters", source: "I 248 24 296 24 0 0.5 5\nI 272 48 320 48 0 0.5 5" }
];
test.each(layouts.flatMap(layout=>[0,90,180,270].map(angle=>({...layout,angle}))))("$name retain separate bodies at rotation $angle",({source,angle})=>{
 const original=parseCircuit(source),a=angle*Math.PI/180;
 const point=([x,y]:readonly number[])=>[Math.round(x!*Math.cos(a)-y!*Math.sin(a)),Math.round(x!*Math.sin(a)+y!*Math.cos(a))] as const;
 const circuit={...original,elements:original.elements.map(e=>({...e,start:point(e.start),end:point(e.end)}))};
 const drawing=parseXml(renderCircuit(circuit,new CircuitSimulation(circuit).snapshot())).children.find(e=>e.name==="g")!;
 const bodies=circuit.elements.map((element,index)=>{
  const group=drawing.children.find(e=>e.attributes.some(a=>a.name==="data-element"&&a.value===String(index)))!;
  const rect=group.children.find(e=>e.name==="g")!.children.find(e=>e.name==="rect")!;
  const attr=(key:string)=>Number(rect.attributes.find(a=>a.name===key)!.value);
  const x=attr("x"),y=attr("y"),width=attr("width"),height=attr("height"),dx=element.end[0]-element.start[0],dy=element.end[1]-element.start[1],length=Math.hypot(dx,dy);
  const corners=[[x,y],[x+width,y],[x,y+height],[x+width,y+height]].map(([px,py])=>[element.start[0]+(px!*dx-py!*dy)/length,element.start[1]+(px!*dy+py!*dx)/length]);
  return {left:Math.min(...corners.map(p=>p[0]!)),right:Math.max(...corners.map(p=>p[0]!)),top:Math.min(...corners.map(p=>p[1]!)),bottom:Math.max(...corners.map(p=>p[1]!))};
 });
 for(const [i,body]of bodies.entries())for(const other of bodies.slice(i+1))expect(body.right+2<=other.left||other.right+2<=body.left||body.bottom+2<=other.top||other.bottom+2<=body.top).toBe(true);
});
