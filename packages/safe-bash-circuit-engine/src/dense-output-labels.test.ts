import { expect, test } from "vitest";
import { parseXml } from "@poe-code/xml-ast";
import { CircuitSimulation, parseCircuit, renderCircuit } from "./index.js";

// Exact output bank extracted from the public TD4 example, preserving its coordinates.
const source = "<cir><r x=\"720 1056 816 1056\" f=\"0\" r=\"1000\" />\n  <r x=\"720 1088 816 1088\" f=\"0\" r=\"1000\" />\n  <r x=\"720 1120 816 1120\" f=\"0\" r=\"1000\" />\n  <r x=\"720 1152 816 1152\" f=\"0\" r=\"1000\" />\n  <LED x=\"816 1152 816 1216\" f=\"0\" mo=\"default-led\" cr=\"1\" cg=\"0\" cb=\"0\" mbc=\"0.01\" />\n  <g x=\"816 1216 816 1232\" f=\"0\" sy=\"2\" />\n  <g x=\"848 1216 848 1232\" f=\"0\" sy=\"2\" />\n  <LED x=\"848 1152 848 1216\" f=\"0\" mo=\"default-led\" cr=\"1\" cg=\"0\" cb=\"0\" mbc=\"0.01\" />\n  <g x=\"880 1216 880 1232\" f=\"0\" sy=\"2\" />\n  <LED x=\"880 1152 880 1216\" f=\"0\" mo=\"default-led\" cr=\"1\" cg=\"0\" cb=\"0\" mbc=\"0.01\" />\n  <g x=\"912 1216 912 1232\" f=\"0\" sy=\"2\" />\n  <LED x=\"912 1152 912 1216\" f=\"0\" mo=\"default-led\" cr=\"1\" cg=\"0\" cb=\"0\" mbc=\"0.01\" />\n  </cir>";
test.each([0,90,180,270])("dense TD4 output captions clear component bodies at rotation %s", angle => {
 const original=parseCircuit(source), a=angle*Math.PI/180;
 const circuit={...original,elements:original.elements.map(e=>({...e,start:[Math.round(e.start[0]*Math.cos(a)-e.start[1]*Math.sin(a)),Math.round(e.start[0]*Math.sin(a)+e.start[1]*Math.cos(a))] as const,end:[Math.round(e.end[0]*Math.cos(a)-e.end[1]*Math.sin(a)),Math.round(e.end[0]*Math.sin(a)+e.end[1]*Math.cos(a))] as const}))};
 const drawing=parseXml(renderCircuit(circuit,new CircuitSimulation(circuit).snapshot())).children.find(e=>e.name==="g")!;
 const captions=drawing.children.flatMap(e=>e.children).filter(e=>e.name==="text").map(e=>{
  const attr=(key:string)=>Number(e.attributes.find(a=>a.name===key)!.value);
  const x=attr("x"),y=attr("y"),width=e.text.length*attr("font-size")*.6;
  return {left:x-width/2,right:x+width/2,top:y-attr("font-size"),bottom:y+3,text:e.text};
 });
 expect(captions).toHaveLength(8);
 for(const e of circuit.elements.filter(e=>e.kind==="led"||e.kind==="resistor")){
  const cx=(e.start[0]+e.end[0])/2,cy=(e.start[1]+e.end[1])/2;
  // The actual diode triangle/bar extends 12px across the lead and 10px along it.
  const horizontal=e.start[1]===e.end[1],along=e.kind==="resistor"?18:10,across=e.kind==="resistor"?6:12,hx=horizontal?along:across,hy=horizontal?across:along;
  for(const label of captions)expect(label.right<=cx-hx-2||label.left>=cx+hx+2||label.bottom<=cy-hy-2||label.top>=cy+hy+2,`caption ${label.text} intersects ${e.kind} at ${cx},${cy}`).toBe(true);
  for(const label of captions)expect(label.right<=Math.min(...[e.start[0],e.end[0]])-2||label.left>=Math.max(...[e.start[0],e.end[0]])+2||label.bottom<=Math.min(...[e.start[1],e.end[1]])-2||label.top>=Math.max(...[e.start[1],e.end[1]])+2,`caption ${label.text} intersects a component lead`).toBe(true);
 }
 for(const [i,label]of captions.entries())for(const next of captions.slice(i+1))expect(label.right<=next.left||label.left>=next.right||label.bottom<=next.top||label.top>=next.bottom).toBe(true);
});
