import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
 ['sync stack',`let log='';const s=new DisposableStack(),r=Object.create({get [Symbol.dispose](){log+='s';return ()=>{}}});await 0;return [s.use(r)===r,log]`,[true,'s']],
 ['async stack fallback',`let log='';const s=new AsyncDisposableStack(),r={get [Symbol.dispose](){log+='s';return ()=>{}}};await 0;return [s.use(r)===r,log]`,[true,'s']],
 ['scope fallback',`let log='';async function* g(){await using r={get [Symbol.dispose](){log+='s';return ()=>{}}};yield log}await 0;const it=g();return (await it.next()).value`,'s'],
 ['scope lookup order',`let log='';const r={get [Symbol.asyncDispose](){log+='a';return null},get [Symbol.dispose](){log+='s';return ()=>{log+='d'}}};await 0;{await using x=r;log+='b'}return log`,'asbd'],
 ['sync function',`let log='';function f(){using x=Object.create({get [Symbol.dispose](){log+='s';return ()=>{log+='d'}}});log+='b'}await 0;f();return log`,'sbd'],
 ['sync generator',`let log='';function* f(){using x=Object.create({get [Symbol.dispose](){log+='s';return ()=>{log+='d'}}});yield 1}await 0;const g=f();g.next();g.return();return log`,'sd'],
 ['for-of fallback',`let log='';const r={get [Symbol.asyncDispose](){log+='a'},get [Symbol.dispose](){log+='s';return ()=>{log+='d'}}};await 0;for(await using x of [r,r]){log+='b'}return log`,'asbdasbd'],
 ['for-await fallback',`let log='';const r={get [Symbol.dispose](){log+='s';return ()=>{log+='d'}}};await 0;for await(await using x of [r]){log+='b'}return log`,'sbd'],
 ['abrupt fallback getter',`let log='';const e={},r={get [Symbol.asyncDispose](){log+='a'},get [Symbol.dispose](){log+='s';throw e}};await 0;try{await using x=r}catch(x){log+=x===e?'e':'wrong'}await 0;return log`,'ase'],
 ['invalid async method',`let log='';const r={get [Symbol.asyncDispose](){log+='a';return 1},get [Symbol.dispose](){log+='s'}};await 0;try{await using x=r}catch(e){return [e instanceof TypeError,log]}`,[true,'a']],
 ['stack proxy fallback',`let log='';const s=new AsyncDisposableStack(),r=new Proxy({[Symbol.dispose](){}},{get(t,k){log+=k===Symbol.asyncDispose?'a':'s';return t[k]}});await 0;return [s.use(r)===r,log]`,[true,'as']],
 ['stack disposed during getter',`let log='';const s=new DisposableStack(),r={get [Symbol.dispose](){log+='s';s.dispose();return ()=>{log+='d'}}};await 0;return [s.use(r)===r,s.disposed,log]`,[true,true,'s']],
 ['nullish scope resources',`let log='';await 0;{using x=null;await using y=undefined;log+='b'}return log`,'b']
] as const)('retains %s registration across one-step checkpoints',async(_name,source,returnValue)=>{
 const initial=run(source),expected={ok:true,returnValue};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result;expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<140;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));expect(snapshot.execution).toBeDefined();
 }
 expect(result).toMatchObject(expected);
});

it.each(['scope', 'stack'] as const)('independently restores %s fallback lookup', async kind => {
 const source=`let log='';const r=Object.create({get [Symbol.asyncDispose](){log+='a';return null},get [Symbol.dispose](){log+='s';return ()=>{log+='d'}}}),stack=new AsyncDisposableStack();await 0;${kind==='scope'?'{await using x=r;log+="b"}':'stack.use(r);log+="b";await stack.disposeAsync()'};return log`;
 const initial=run(source),expected={ok:true,returnValue:'asbd'};
 let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject(expected);
 for(let slice=0;slice<100;slice++){
  const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
  await expect(task).rejects.toMatchObject({budget:'steps'});
  snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
  const heap=Object.values(snapshot.heap as Record<string,any>);
  const found=kind==='scope'
   ?heap.some(node=>Object.values(node.expressionStates??{}).some((state:any)=>state.kind==='declaration'&&state.phase==='sync'&&state.property!==undefined&&state.call===undefined))
   :heap.some(node=>node.kind==='reflection-frame'&&node.operation==='AsyncDisposableStack.use'&&node.property!==undefined&&node.call===undefined);
  if(!found)continue;
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject(expected);
  return;
 }
 throw new Error('No resource lookup checkpoint');
});
