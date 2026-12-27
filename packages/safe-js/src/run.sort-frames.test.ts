import {expect,it} from "vitest";
import {Budget,declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

it.each([
  {name:"coercion getter and call",source:`const a=[{value:'b',get [Symbol.toPrimitive](){mark(1);return ()=>{mark(2);return 'b'}}},{value:'a',get toString(){mark(3);return ()=>{mark(4);return 'a'}}}];return a.sort().map(x=>x.value)`,expected:['a','b'],steps:4},
  {name:"comparator coercion getter",source:`return [2,1].sort(()=>({get valueOf(){mark(1);return ()=>{mark(2);return 1}}}))`,expected:[1,2],steps:2},
  {name:"nested sorting",source:`return [2,1].sort((a,b)=>{mark(1);const inner=[2,1].toSorted((x,y)=>{mark(2);return x-y});mark(3);return a-b})`,expected:[1,2],steps:3},
  {name:"async comparator prefix",source:`return [2,1].sort(async()=>{mark(1);await Promise.resolve();return 1})`,expected:[2,1],steps:1},
  {name:"setter",source:`const a=[2,1];let stored=2;Object.defineProperty(a,0,{get(){return stored},set(v){mark(2);stored=v}});a.sort((x,y)=>{mark(1);return x-y});return [a[0],a[1]]`,expected:[1,2],steps:2},
  {name:"set trap getter",source:`let reads=0;const a=new Proxy([2,1],{get set(){const first=reads++===0;if(first)mark(2);return (t,k,v)=>{if(first)mark(3);return Reflect.set(t,k,v)}}});Object.defineProperty(a,1,{writable:false});try{a.sort((x,y)=>{mark(1);return x-y})}catch(e){return [e instanceof TypeError,a[0],a[1]]}`,expected:[true,1,1],steps:3},

  {name:"sort comparator",source:`let visits=0;return [3,1,2].sort((a,b)=>{mark(++visits);return a-b})`,expected:[1,2,3],steps:3},
  {name:"toSorted comparator",source:`let visits=0;return [3,1,2].toSorted((a,b)=>{mark(++visits);return a-b})`,expected:[1,2,3],steps:3},
  {name:"default string conversion",source:`const a=[{value:'b',toString(){mark(1);return this.value}},{value:'a',toString(){mark(2);return this.value}}];return a.sort().map(v=>v.value)`,expected:['a','b'],steps:2},
  {name:"comparator number conversion",source:`return [2,1].sort((a,b)=>{mark(1);return {valueOf(){mark(2);return a-b}}})`,expected:[1,2],steps:2},
  {name:"receiver length conversion",source:`const a={0:3,get length(){mark(1);return {valueOf(){mark(2);return 1}}}};Array.prototype.sort.call(a);return a[0]`,expected:3,steps:2},
  {name:"property reads and writes",source:`let visits=0;const a=new Proxy({0:2,1:1,length:2},{has(t,k){mark(++visits);return Reflect.has(t,k)},get(t,k,r){if(k!=='length')mark(++visits);return Reflect.get(t,k,r)},set(t,k,v,r){mark(++visits);return Reflect.set(t,k,v,r)}});Array.prototype.sort.call(a,(x,y)=>{mark(++visits);return x-y});return [Reflect.getOwnPropertyDescriptor(a,'0').value,Reflect.getOwnPropertyDescriptor(a,'1').value]`,expected:[1,2],steps:7},
  {name:"holes and undefined",source:`const a=new Proxy({0:3,2:undefined,length:4},{has(t,k){mark(Number(k)+1);return Reflect.has(t,k)},set(t,k,v){mark(Number(k)+5);return Reflect.set(t,k,v)},deleteProperty(t,k){mark(Number(k)+5);return Reflect.deleteProperty(t,k)}});Array.prototype.sort.call(a);return [Object.keys(a),a[0],a[1]]`,expected:[['0','1','length'],3,undefined],steps:8},
  {name:"copy reads through holes",source:`const a=new Proxy({0:3,length:2},{get(t,k,r){if(k!=='length')mark(Number(k)+1);return Reflect.get(t,k,r)}});return Array.prototype.toSorted.call(a)`,expected:[3,undefined],steps:2},
  {name:"changed receiver",source:`const a=[2,1];a.sort((x,y)=>{a[0]=9;a[2]=7;mark(1);return x-y});return a`,expected:[1,2,7],steps:1},
  {name:"throwing comparator",source:`try{[2,1].sort(()=>{mark(1);throw undefined})}catch(e){return e===undefined}`,expected:true,steps:1},
  {name:"bound sort",source:`return Array.prototype.sort.bind([2,1])((a,b)=>{mark(1);return a-b})`,expected:[1,2],steps:1},
  {name:"generator comparator",source:`function* gen(){mark(1);yield {valueOf(){mark(2);return 1}}}const g=gen();return [2,1].sort(()=>g.next().value)`,expected:[1,2],steps:2}
])("retains array sorting progress: $name", async ({name, source, expected, steps}) => {
  let snapshot: RunSnapshot | undefined;
  for (let step = 1; step <= steps; step++) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((index: number) => {
      if (index < step) throw new Error("Repeated sort prefix");
      if (index === step) entered.resolve();
    }, "re-issue")}});
    await Promise.race([entered.promise, execution.then(result => {
      throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`);
    })]);
    try {
      await execution.pause();
      snapshot = JSON.parse(await dump(execution).catch(error => {
        throw new Error(`Cannot checkpoint ${name} at step ${step}`, {cause: error});
      }));
    } finally {
      execution.resume();
      expect(await execution).toMatchObject({ok: true, returnValue: expected});
    }
    expect(await run(source, {snapshot, bindings: {mark: (index: number) => {
      if (index <= step) throw new Error("Repeated sort prefix");
    }}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("keeps collected sort values charged when callbacks remove them from the receiver", async () => {
  const source=`const a=[{rank:2,payload:'x'.repeat(8000)},{rank:1}];a.sort((x,y)=>{a[0]=a[1]=null;mark();return x.rank-y.rank});return a.map(x=>x.rank)`;
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot:RunSnapshot;
  try{await execution.pause();snapshot=JSON.parse(await dump(execution));}
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:[1,2]});}
  const bindings={mark:()=>{throw new Error("Repeated comparator");}};
  expect(await run(source,{snapshot,bindings})).toMatchObject({ok:true,returnValue:[1,2]});
  await expect(run(source,{snapshot,bindings,budget:new Budget({dataSize:7000})}))
    .rejects.toMatchObject({code:"budgetExceeded",budget:"dataSize"});
});
