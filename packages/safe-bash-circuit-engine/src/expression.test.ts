import { parseXml } from "@poe-code/xml-ast";
import { expect, test } from "vitest";
import { evaluateExpression, parseExpression } from "./expression.js";
import { parseCircuit, CircuitSimulation, renderCircuit } from "./index.js";

test.each(["a;globalThis.x=1", "globalThis.x", "constructor(a)", "eval(a)", "a[0]", "1e", "sin()", "clamp(a,1)", "v(a+b)", "a+", "(a", "a)", "unknown", "pwl(a,0,0)"])("rejects unsupported expression %s", source => {
  expect(() => parseExpression(source)).toThrow();
});

test('bounds expression size and depth before evaluation', () => {
  expect(() => parseExpression('1'.repeat(4097))).toThrow('length limit');
  expect(() => parseExpression('('.repeat(65)+'1'+')'.repeat(65))).toThrow('depth limit');
  expect(() => parseExpression('a+'.repeat(1025)+'a')).toThrow('size limit');
});

test('analytic derivatives follow compound arithmetic and named inputs', () => {
  const value = evaluateExpression(parseExpression('(a*2-d)*b+(e*2-d)*c'), name => {
    const index = name.charCodeAt(0)-97;
    return { value: [1,2,3,4,5][index]!, gradient:new Map([[index,1]]) };
  });
  expect(value.value).toBe(14);
  expect([...value.gradient].sort((a,b)=>a[0]-b[0])).toEqual([[0,4],[1,-2],[2,6],[3,-5],[4,6]]);
});

test('division by zero fails with a bounded numerical error', () => {
  expect(() => evaluateExpression(parseExpression('1/0'), () => {throw Error('unexpected variable');})).toThrow('numerical overflow');
});

test.each(['v(missing)','i(missing)'])('unavailable reference %s is reported', expression => {
  const sim = new CircuitSimulation(parseCircuit(`<cir><cv x="0 0 0 96" ex="${expression}"/><g x="0 0 32 0"/><r x="0 96 0 0" r="1000"/></cir>`));
  expect(() => sim.step()).toThrow("unknown controlled reference 'missing'");
});

test('legacy plus escapes preserve expression semantics', () => {
  const circuit=parseCircuit('$ 1 .000005\n212 0 0 96 0 0 2 a/2\\pb/2\\pb/32\nR 0 0 -32 0 0 0 40 2\nR 0 32 -32 32 0 0 40 4\nr 96 0 96 32 0 1000\ng 96 32 128 32 0');
  const s=new CircuitSimulation(circuit).step();
  expect(s.elements[0]!.voltages.slice(2)).toEqual([3.125,0]);
});

test.each(['VCVS','VCCS'])('loaded %s preserves physical terminal currents', type => {
  const circuit = parseCircuit(`<cir><${type} x="0 0 96 0" ic="1" ex="${type==='VCVS'?'a':'a*.001'}"/><R x="0 0 -32 0" maxv="2"/><r x="96 0 96 32" r="1000"/><g x="96 32 128 32"/></cir>`);
  const sim=new CircuitSimulation(circuit),s=sim.step();
  expect(s.elements[0]!.current).toBe(0);
  expect(s.elements[0]!.currents).toEqual([0,-.002,.002]);
  expect(renderCircuit(circuit,s)).toContain('data-controlled-pin="1"');
});

test('expression history advances once, uses the actual interval and resets', () => {
  const circuit=parseCircuit('<cir ts=".002"><cv x="0 0 0 96" ex="lastoutput+timestep"/><g x="0 0 32 0"/><r x="0 96 0 0" r="1000"/></cir>');
  const sim=new CircuitSimulation(circuit);
  expect(sim.step(.001).elements[0]!.voltages[1]).toBeCloseTo(.001,14);
  expect(sim.step(.002).elements[0]!.voltages[1]).toBeCloseTo(.003,14);
  sim.reset();expect(sim.step(.001).elements[0]!.voltages[1]).toBeCloseTo(.001,14);
});

test('expression work participates in the cumulative simulation budget', () => {
  const circuit=parseCircuit(`<cir><cv x="0 0 0 96" ex="${'1+'.repeat(40)}1"/><g x="0 0 32 0"/><r x="0 96 0 0" r="1000"/></cir>`);
  expect(()=>new CircuitSimulation(circuit,{maxWork:200}).step()).toThrow('work limit');
});

test('compact current loops keep meter labels clear of the meter body', () => {
  const circuit=parseCircuit('<cir><i x="224 192 304 192" cu=".015"/><w x="224 192 224 240"/><Ammeter x="304 240 224 240" f="3" lb="a"/><w x="304 192 304 240"/><i x="224 288 304 288" cu=".005"/><w x="224 288 224 336"/><Ammeter x="304 336 224 336" f="3" lb="b"/><w x="304 288 304 336"/></cir>');
  const svg=parseXml(renderCircuit(circuit,new CircuitSimulation(circuit).step()));
  const label=svg.children.find(e=>e.name==='g')!.children.flatMap(e=>e.children).find(e=>e.name==='text' && e.text==='a 15 mA')!;
  const x=Number(label.attributes.find(a=>a.name==='x')!.value), y=Number(label.attributes.find(a=>a.name==='y')!.value);
  const halfWidth=label.text.length*3.5+3;
  expect(x+halfWidth<=248 || x-halfWidth>=280 || y+3<=224 || y-12>=256).toBe(true);
});
