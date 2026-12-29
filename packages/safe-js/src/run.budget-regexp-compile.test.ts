import {expect, it} from 'vitest';
import {Budget, dump, run, type RunSnapshot} from './index.js';

it.each([1, 2])('retains RegExp.compile across %s-step checkpoints', async maxSteps => {
  const source = `let log='';const r=/old/g;r.lastIndex=5;const p={toString(){log+='p';return 'a+'}},f={toString(){log+='f';return 'i'}};await 0;const result=r.compile(p,f);return [result===r,r.source,r.lastIndex,log]`;
  const initial = run(source), expected = {ok:true,returnValue:[true,'a+',0,'pf']};
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject(expected);
  for (let slice=0;slice<180;slice++) {
    const task=run(source,{snapshot,budget:new Budget({maxSteps})});
    try {result=await task;break;} catch(error) {expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(expected);
});

it.each([
  {name:'RegExp internal slots', setup:`const p=/new/iy;Object.defineProperty(p,'source',{get(){throw 1}});Object.defineProperty(p,'flags',{get(){throw 2}})`, call:'r.compile(p)', expected:['old','new','iy',0,'']},
  {name:'invalid grammar', setup:'', call:`r.compile('[')`, expected:['SyntaxError','old','g',5,'']},
  {name:'invalid flags', setup:`const p={toString(){log+='p';return 'new'}},f={toString(){log+='f';return 'gg'}}`, call:'r.compile(p,f)', expected:['SyntaxError','old','g',5,'pf']},
  {name:'source throws', setup:`const p={toString(){log+='p';throw new RangeError('bad')}}`, call:'r.compile(p)', expected:['RangeError','old','g',5,'p']},
  {name:'nonwritable lastIndex', setup:`Object.defineProperty(r,'lastIndex',{writable:false})`, call:`r.compile('new','i')`, expected:['TypeError','new','i',5,'']},
  {name:'reentrant flags conversion', setup:`const f={toString(){log+='f';r.compile('inner','m');return 'i'}}`, call:`r.compile('new',f)`, expected:['old','new','i',0,'f']},
  {name:'regex with explicit flags', setup:`const p=/new/;const f={toString(){log+='f';return 'i'}}`, call:'r.compile(p,f)', expected:['TypeError','old','g',5,'']},
  {name:'omitted arguments', setup:'', call:'r.compile()', expected:['old','(?:)','',0,'']},
])('preserves $name through repeated compile checkpoints', async ({setup,call,expected}) => {
  const source=`let log='';const r=/old/g;r.lastIndex=5;${setup};await 0;let outcome='old';try{${call}}catch(e){outcome=e.name}return [outcome,r.source,r.flags,r.lastIndex,log]`;
  const initial=run(source), outcome={ok:true,returnValue:expected};
  let snapshot: RunSnapshot=JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject(outcome);
  for(let slice=0;slice<160;slice++) {
    const task=run(source,{snapshot,budget:new Budget({maxSteps:3})});
    try {result=await task;break;} catch(error) {expect(error).toMatchObject({budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(outcome);
});

it('restores the same incomplete recompile independently without changing the old matcher early', async () => {
  const source=`let calls=0;const r=/old/g;r.lastIndex=5;const p={toString(){calls++;return '(?<x>a|b)+\\\\k<x>'}};await 0;r.compile(p,'u');return [r.source,r.flags,r.lastIndex,calls]`;
  const task=run(source);
  let snapshot: RunSnapshot=JSON.parse(await dump(task));
  const initial=await task;
  expect(initial.ok).toBe(true);
  const expected={ok:true,returnValue:initial.ok ? initial.returnValue : undefined};
  for(let slice=0;slice<100;slice++) {
    const next=run(source,{snapshot,budget:new Budget({maxSteps:2})});
    await expect(next).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(next,{onFailure:'checkpoint'}));
    const heap=snapshot.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='RegExp.compile'&&heap[node.state.id]?.entries?.phase==='compile');
    if(frame===undefined) continue;
    const receiver=Object.values(heap).find(node=>node.kind==='guest-regex'&&node.source==='old');
    expect(receiver).toBeDefined();
    const saved=JSON.stringify(snapshot);
    for(let cycle=0;cycle<2;cycle++) expect(await run(source,{snapshot})).toMatchObject(expected);
    expect(JSON.stringify(snapshot)).toBe(saved);
    return;
  }
  throw new Error('Missing compiler continuation');
});
