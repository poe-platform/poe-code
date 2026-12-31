import{expect,test}from"vitest";
import{parseXml}from"@poe-code/xml-ast";
import{CircuitSimulation,parseCircuit,renderCircuit}from"./index.js";
const source='<cir ts=".003"><LEDArray x="320 240 384 240" sx="1" sy="1"/><r x="320 240 240 240" r="1000"/><R x="240 240 176 240" wf="2" fr="1" dutyCycle=".001" maxv="2.5" bias="2.5"/><r x="352 272 352 352" r="1000"/><g x="352 352 352 384"/></cir>';
test.each(['light','dark'] as const)('faded LED remains visible like an unpowered pixel in %s',theme=>{
 const sim=new CircuitSimulation(parseCircuit(source));
 const pixel=()=>{const svg=parseXml(renderCircuit(sim.circuit,sim.snapshot(),{theme}));const g=svg.children.find(e=>e.name==='g')!.children.find(e=>e.attributes.some(a=>a.name==='data-element'&&a.value==='0'))!;return g.children.find(e=>e.attributes.some(a=>a.name==='data-led-pixel'))!;};
 const initial=pixel();for(let i=0;i<150;i++)sim.step();
 const faded=pixel();const attr=(e:typeof faded,name:string)=>e.attributes.find(a=>a.name===name)?.value;
 expect(attr(faded,'fill')).toBe(attr(initial,'fill'));
 expect(attr(faded,'fill-opacity')??'1').toBe('1');
});
