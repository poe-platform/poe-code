import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  ["segment", `let log='';const s=new Intl.Segmenter('en');await 0;const parts=s.segment({toString(){log+='s';return 'abc'}});return [typeof parts.containing,log]`, ['function','s']],
  ["containing", `let log='';const parts=new Intl.Segmenter('en').segment('abc');await 0;const part=parts.containing({valueOf(){log+='n';return 1}});return [part.segment,part.index,log]`, ['b',1,'n']],
  ["iterator", `const parts=new Intl.Segmenter('en').segment('abc');await 0;return typeof parts[Symbol.iterator]().next`, 'function'],
  ["next", `const it=new Intl.Segmenter('en').segment('abc')[Symbol.iterator]();await 0;const a=it.next(),b=it.next();return [a.value.segment,b.value.segment]`, ['a','b']],
  ["unicode boundaries", `const s=new Intl.Segmenter('en');await 0;const parts=s.segment('A😀é');return [parts.containing(2).segment,parts.containing(4).index,Array.from(parts,p=>p.segment)]`, ['😀',3,['A','😀','é']]],
  ["word data", `const s=new Intl.Segmenter('en',{granularity:'word'});await 0;const parts=s.segment('hi !');return [parts.containing(0).isWordLike,parts.containing(2).isWordLike,parts.containing(3).segment]`, [true,false,'!']],
  ["empty iterator", `const parts=new Intl.Segmenter('en').segment('');await 0;const it=parts[Symbol.iterator]();return [it.next().done,it.next().done,parts.containing(0)]`, [true,true,undefined]],
  ["offset conversion", `const parts=new Intl.Segmenter('en').segment('abc');await 0;return [parts.containing(NaN).index,parts.containing(-0).index,parts.containing(1.9).index,parts.containing(Infinity),parts.containing(-Infinity),parts.containing(-1)]`, [0,0,1,undefined,undefined,undefined]],
  ["string conversion failure", `let log='';const s=new Intl.Segmenter('en'),e={};await 0;try{s.segment({toString(){log+='s';throw e}})}catch(x){log+=x===e?'e':'wrong'}await 0;return log`, 'se'],
  ["numeric conversion failure", `let log='';const parts=new Intl.Segmenter('en').segment('abc'),e={};await 0;try{parts.containing({valueOf(){log+='n';throw e}})}catch(x){log+=x===e?'e':'wrong'}await 0;return log`, 'ne'],
  ["receiver validation", `let calls=0;const s=new Intl.Segmenter('en'),parts=s.segment('a'),x={toString(){calls++;return 'a'},valueOf(){calls++;return 0}};await 0;let errors=0;try{s.segment.call({},x)}catch(e){errors+=e instanceof TypeError}try{parts.containing.call({},x)}catch(e){errors+=e instanceof TypeError}return [errors,calls]`, [2,0]],
  ["reentrant conversion", `let log='';const parts=new Intl.Segmenter('en').segment('abc'),it=parts[Symbol.iterator]();await 0;const p=parts.containing({valueOf(){log+=it.next().value.segment;return 1}});return [p.segment,log,it.next().value.segment]`, ['b','a','b']]
] as const)("retains Segmenter %s across one-step checkpoints", async (_name, source, returnValue) => {
  const initial = run(source), expected = {ok: true, returnValue};
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject(expected);
  for (let slice = 0; slice < 180; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 1})});
    try {result = await task; break;} catch (error) {expect(error).toMatchObject({budget: 'steps'});}
    snapshot = JSON.parse(await dump(task, {onFailure: 'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each([
  ['Intl.Segmenter.segment','conversion'], ['Intl.Segmenter.segment','cost'],
  ['Segments.containing','conversion'], ['Segments.containing','cost'],
  ['Segments.iterator','cost'], ['SegmentIterator.next','cost']
] as const)('independently restores %s during %s', async (operation, phase) => {
  const source=`let log='';const s=new Intl.Segmenter('en');await 0;const parts=s.segment({toString(){log+='s';return 'abc'}}),p=parts.containing({valueOf(){log+='n';return 1}}),it=parts[Symbol.iterator]();return [p.segment,it.next().value.segment,it.next().value.segment,log]`;
  const initial=run(source),expected={ok:true,returnValue:['b','a','b','sn']};
  let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<160;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot.heap as Record<string,any>;
    const found=Object.values(heap).some(node=>node.kind==='reflection-frame'&&node.operation===operation&&
      (phase==='conversion'?node.conversion!==undefined:node.conversion===undefined&&heap[node.state.id].entries.index>0));
    if(!found)continue;
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
    return;
  }
  throw new Error('No matching Segmenter checkpoint');
});
