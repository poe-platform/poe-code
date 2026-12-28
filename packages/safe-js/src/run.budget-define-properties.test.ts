import {expect,it} from 'vitest';
import {Budget,dump,run,type RunSnapshot} from './index.js';

it.each([
  ['invalid descriptor before any definition',`const o={};try{Object.defineProperties(o,{a:{value:1},b:{value:2,get(){return 3}}})}catch(e){return [e.name,Object.hasOwn(o,'a')]}` ,['TypeError',false]],
  ['descriptor mutation of later keys',`const d={get a(){delete d.b;d.c={value:3};return {value:1}},b:{value:2}};const o={};Object.defineProperties(o,d);return [o.a,Object.hasOwn(o,'b'),Object.hasOwn(o,'c')];`,[1,false,false]],
  ['Proxy descriptors and target',`let log='';const d=new Proxy({a:{value:1},b:{value:2}}, {ownKeys(t){log+='keys;';return Reflect.ownKeys(t)},getOwnPropertyDescriptor(t,k){log+='desc:'+k+';';return Reflect.getOwnPropertyDescriptor(t,k)},get(t,k){log+='get:'+k+';';return t[k]}});const o=new Proxy({}, {defineProperty(t,k,d){log+='define:'+k+';';return Reflect.defineProperty(t,k,d)}});Object.defineProperties(o,d);return [log,o.a,o.b];`,['keys;desc:a;get:a;desc:b;get:b;define:a;define:b;',1,2]],
  ['symbol accessors',`let value=0;const s=Symbol(),o={};function get(){return value}function set(x){value=x}Object.defineProperties(o,{[s]:{get,set,enumerable:true}});o[s]=7;return [o[s],Object.getOwnPropertyDescriptor(o,s).get===get];`,[7,true]],
  ['typed-array conversion',`let calls=0;const a=new BigInt64Array(1);Object.defineProperties(a,{0:{value:{valueOf(){calls++;return '7'}},enumerable:true,writable:true,configurable:true}});return [calls,a[0]===7n];`,[1,true]],
  ['abrupt definition keeps earlier properties',`let log='',target={},reason={};const o=new Proxy(target,{defineProperty(t,k,d){log+='d'+k;if(k==='b')throw reason;return Reflect.defineProperty(t,k,d)}});try{Object.defineProperties(o,{get a(){log+='a';return {value:1}},get b(){log+='b';return {value:2}}})}catch(e){return [log,target.a,Object.hasOwn(target,'b'),e===reason]}`,['abdadb',1,false,true]],
  ['undefined accessor',`const o=Object.create(null,{x:{get:undefined}});return [Object.hasOwn(o,'x'),o.x===undefined,Object.getPrototypeOf(o)===null];`,[true,true,true]],
  ['empty descriptors',`const p={},o=Object.create(p);return [Object.defineProperties(o,{})===o,Object.getPrototypeOf(o)===p];`,[true,true]],
  ['Object.create descriptors',`return Object.create(null,{a:{value:7,enumerable:true}});`,{a:7}],
  ['Object.defineProperties descriptors',`const o={};Object.defineProperties(o,{a:{value:7,enumerable:true}});return o;`,{a:7}],
  ['descriptor getters before definitions',`let log='';const o=new Proxy({}, {defineProperty(t,k,d){log+='d'+k;return Reflect.defineProperty(t,k,d)}});Object.defineProperties(o,{get a(){log+='a';return {value:1}},get b(){log+='b';return {value:2}}});return [log,o.a,o.b];`,['abdadb',1,2]],
  ['created prototype identity',`let calls=0;const p={};const o=Object.create(p,{get a(){calls++;return {get(){return 7}}}});return [calls,Object.getPrototypeOf(o)===p,o.a];`,[1,true,7]]
] as const)('retains %s across checkpoints',async(_name,source,returnValue)=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<250;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break}catch(error){expect(error).toMatchObject({budget:'steps'})}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue});
});

it('restores after one property definition without repeating completed getters or writes',async()=>{
  const source=`let log='';const o=new Proxy({}, {defineProperty(t,k,d){log+='d'+k;return Reflect.defineProperty(t,k,d)}});Object.defineProperties(o,{get a(){log+='a';return {value:1}},get b(){log+='b';return {value:2}}});return [log,o.a,o.b];`;
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<250;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({budget:'steps'});
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    const heap=snapshot!.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==='reflection-frame'&&node.operation==='Object.defineProperties'&&heap[node.state?.id]?.entries.phase==='define'&&heap[node.state.id].entries.index===1);
    if(frame===undefined)continue;
    for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot})).toMatchObject({ok:true,returnValue:['abdadb',1,2]});
    return;
  }
  throw new Error('No second property definition checkpoint');
});
