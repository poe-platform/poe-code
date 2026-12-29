import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from '../index.js';
import {restore} from '../restore.js';
import {SnapshotValidationError} from './validation.js';

it.each(['property','string-property','cycle','missing outcome','frame cycle','missing child','wrong phase'])('rejects malformed detached matcher %s before execution',async kind=>{
 const pattern=kind==='cycle'?'(a)+':['missing outcome','frame cycle','missing child'].includes(kind)?'ab':kind==='wrong phase'?'a':kind==='property'?'[\\p{ASCII}]':'[\\p{RGI_Emoji}]';
 const flags=kind==='property'?'u':kind==='string-property'?'v':'';
 const source=`const r=new RegExp(${JSON.stringify(pattern)},${JSON.stringify(flags)});await 0;return r.exec('a')`;
 const initial=run(source);
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));await initial;
 for(let slice=0;slice<30;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>;
  const execution=Object.values(heap).find(n=>n.kind==='reflection-frame'&&n.operation==='RegExp.exec');
  if(!execution)continue;
  const state=heap[execution.state.id]?.entries;
  if(state?.phase!=='match')continue;
  const matcher=heap[state.matcher.id].entries,active=heap[matcher.active.id].items;
  if(!active?.length)continue;
  const frame=heap[active.at(-1).id].entries;
  const ast=heap[frame.node.id].entries;
  if(kind==='wrong phase'){
   frame.phase=4;
  }else if(kind==='missing child'){
   if(ast.type!=='sequence')continue;
   frame.phase=2;delete frame.child;
  }else if(kind==='frame cycle'){
   if(ast.type!=='sequence')continue;
   frame.phase=2;frame.child=active.at(-1);
  }else if(kind==='missing outcome'){
   if(ast.type!=='sequence')continue;
   const child=Math.max(...Object.keys(heap).map(Number))+1;
   heap[child]={kind:'object',entries:{...frame,phase:0}};frame.child={kind:'ref',id:child};
   frame.phase=3;delete matcher.outcome;
  }else{
   let next=Math.max(...Object.keys(heap).map(Number))+1;
   const root=next++;heap[root]={kind:'object',entries:structuredClone(ast)};frame.node={kind:'ref',id:root};
   if(kind==='cycle')heap[root].entries.body={kind:'ref',id:root};
   else{
    const property=next++,items=next++;
    heap[property]={kind:'object',entries:{type:'property',value:'ASCII}|a|\\p{ASCII',negated:false,...(kind==='string-property'?{strings:true}:{})}};
    heap[items]={kind:'array',items:[{kind:'ref',id:property}]};
    heap[root].entries.items={kind:'ref',id:items};
   }
  }
  expect(()=>restore(snapshot,{source})).toThrow(SnapshotValidationError);
  return;
 }
 throw new Error('Missing matcher snapshot');
});

it.each(['repetition outcome','class lengths','set value','property longest'])('rejects missing %s before execution',async kind=>{
 const pattern=kind==='repetition outcome'?'a+':kind==='property longest'?'[\\p{RGI_Emoji}]':'[a]';
 const source=`const r=new RegExp(${JSON.stringify(pattern)},'v');await 0;return r.exec('a')`;
 const initial=run(source);let snapshot:RunSnapshot=JSON.parse(await dump(initial));await initial;
 for(let slice=0;slice<35;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=snapshot.heap as Record<string,any>,execution=Object.values(heap).find(n=>n.kind==='reflection-frame'&&n.operation==='RegExp.exec');
  const state=execution&&heap[execution.state.id]?.entries;if(state?.phase!=='match')continue;
  const matcher=heap[state.matcher.id].entries,active=heap[matcher.active.id].items;if(!active?.length)continue;
  const frame=heap[active.at(-1).id].entries;
  if(kind==='repetition outcome'){
   let next=Math.max(...Object.keys(heap).map(Number))+1;const child=next++,pending=next++,entry=next++;
   heap[child]={kind:'object',entries:{...frame,node:heap[frame.node.id].entries.body,phase:0}};
   heap[entry]={kind:'object',entries:{state:frame.state,count:0,phase:4,child:{kind:'ref',id:child}}};
   heap[pending]={kind:'array',items:[{kind:'ref',id:entry}]};
   frame.phase=1;frame.pending={kind:'ref',id:pending};delete matcher.outcome;
  }else if(kind==='class lengths'){
   frame.phase=2;delete frame.lengths;
  }else{
   if(frame.unicodeSet===undefined)continue;
   const set=heap[frame.unicodeSet.id].entries,entries=heap[set.frames.id].items;
   const entry=heap[entries.at(-1).id].entries;
   if(kind==='set value'){if(entry.kind!=='set')continue;entry.phase=2;delete set.value;}
   else{if(entry.kind!=='item')continue;entry.phase=5;delete entry.longest;}
  }
  expect(()=>restore(snapshot,{source})).toThrow(SnapshotValidationError);return;
 }
 throw new Error('Missing phase checkpoint');
});


it.each(['match', 'replace'])('validates the matcher inside String.%s collection', async method => {
  const source = `const r=/a/g;await 0;return "aa".${method}(r,"x")`;
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial));
  await initial;
  for (let slice = 0; slice < 20; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 1})});
    await expect(task).rejects.toMatchObject({budget: 'steps'});
    snapshot = JSON.parse(await dump(task, {onFailure: 'checkpoint'}));
    const heap = snapshot.heap as Record<string, any>;
    const frame = Object.values(heap).find(n => n.kind === 'reflection-frame' && n.operation === `RegExp.${method}`);
    if (frame === undefined) continue;
    let state = heap[frame.state.id].entries;
    if (method === 'replace') state = state.fast && heap[state.fast.id].entries;
    const collection = state?.collection && heap[state.collection.id].entries;
    const matcher = collection?.matcher && heap[collection.matcher.id].entries;
    if (matcher?.pattern === undefined) continue;
    matcher.attempt = -1;
    expect(() => restore(snapshot, {source})).toThrow(SnapshotValidationError);
    return;
  }
  throw new Error('Missing collection matcher');
});
