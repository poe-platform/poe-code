import {expect,it} from "vitest";
import {declareHostOperation,dump,run,type RunSnapshot} from "./index.js";

async function checkpoint(source:string,expected:unknown,step:number,snapshot?:RunSnapshot):Promise<RunSnapshot>{
  const entered=Promise.withResolvers<void>();
  const execution=run(source,{snapshot,bindings:{mark:declareHostOperation((index:number)=>{
    if(index<step)throw new Error("Repeated completed helper work");
    if(index===step)entered.resolve();
  },"re-issue")}});
  await Promise.race([entered.promise,execution.then(result=>{throw new Error(`Finished before checkpoint: ${JSON.stringify(result)}`)})]);
  try{
    await execution.pause();
    const saved=JSON.parse(await dump(execution));
    expect(await run(source,{snapshot:saved,bindings:{mark:declareHostOperation((index:number)=>{
      if(index<=step)throw new Error("Repeated completed helper work");
    },"re-issue")}})).toMatchObject({ok:true,returnValue:expected});
    return saved;
  }
  finally{execution.resume();expect(await execution).toMatchObject({ok:true,returnValue:expected});}
}

it.each(['zip','zipKeyed'])("retains %s mode and padding getters during construction",async method=>{
  const source=`const options={get mode(){delete this.mode;mark(1);return "longest"},get padding(){delete this.padding;mark(2);return ${method==='zip'?'[0]':'{a:0}'}}};
    return Iterator.${method}(${method==='zip'?'[[7]]':'{a:[7]}'},options).toArray()`;
  const expected=method==='zip'?[[7]]:[{a:7}];
  let snapshot=await checkpoint(source,expected,1);
  snapshot=await checkpoint(source,expected,2,snapshot);
});

it("retains zip outer and inner iterator acquisition across successive restores",async()=>{
  const source=`let count=0;
    const input={
      get [Symbol.iterator](){
        delete this[Symbol.iterator];mark(7);
        return function(){mark(8);return {get next(){delete this.next;mark(9);return ()=>({done:true})}}};
      }
    };
    const outer={
      get [Symbol.iterator](){
        delete this[Symbol.iterator];mark(1);
        return function(){
          mark(2);
          return {
            get next(){
              delete this.next;mark(3);
              return function(){
                if(count++)return {done:true};mark(4);
                return {get done(){delete this.done;mark(5);return false},get value(){delete this.value;mark(6);return input}};
              };
            }
          };
        };
      }
    };
    return Iterator.zip(outer).toArray()`;
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=9;step++)snapshot=await checkpoint(source,[],step,snapshot);
});

it("retains zipKeyed proxy key, descriptor and value callbacks",async()=>{
  const source=`const input=new Proxy({}, {
    get ownKeys(){delete this.ownKeys;mark(1);return function(){mark(2);return ["a"]}},
    get getOwnPropertyDescriptor(){delete this.getOwnPropertyDescriptor;mark(3);return function(){mark(4);return {enumerable:true,configurable:true}}},
    get get(){delete this.get;mark(5);return function(){mark(6);return [7]}}
  });return Iterator.zipKeyed(input).toArray()`;
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=6;step++)snapshot=await checkpoint(source,[{a:7}],step,snapshot);
});

it("retains the ownKeys result while its length and entry getters run",async()=>{
  const source=`const input=new Proxy({a:[7]}, {ownKeys(){mark(1);return {get length(){delete this.length;mark(2);return 1},get 0(){delete this[0];mark(3);return "a"}}}});
    return Iterator.zipKeyed(input).toArray()`;
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=3;step++)snapshot=await checkpoint(source,[{a:7}],step,snapshot);
});

it.each(['zip','zipKeyed'])("retains %s bare iterator method and next getters",async method=>{
  const source=`const input={get [Symbol.iterator](){delete this[Symbol.iterator];mark(1);return undefined},get next(){delete this.next;mark(2);return ()=>({done:true})}};
    return Iterator.${method}(${method==='zip'?'[input]':'{a:input}'}).toArray()`;
  let snapshot=await checkpoint(source,[],1);
  snapshot=await checkpoint(source,[],2,snapshot);
});

it("retains padding iterator progress and close before exposing zip",async()=>{
  const source=`let count=0;const padding={get [Symbol.iterator](){delete this[Symbol.iterator];mark(1);return function(){mark(2);return {get next(){delete this.next;mark(3);return function(){const index=count++;mark(4+index*3);
    return {get done(){delete this.done;mark(5+index*3);return false},get value(){delete this.value;mark(6+index*3);return index}}}},
    get return(){delete this.return;mark(10);return function(){mark(11);return {}}}}}}};
    return Iterator.zip([[7],[8]],{mode:"longest",padding}).toArray()`;
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=11;step++)snapshot=await checkpoint(source,[[7,8]],step,snapshot);
});

it.each(['zip','zipKeyed'])("retains %s input acquisition failure through reverse cleanup",async method=>{
  const source=`const log=[];const a={next(){return {done:true}},get return(){delete this.return;mark(3);return function(){mark(4);log.push("a");throw "ignored-a"}}};
    const b={next(){return {done:true}},get return(){delete this.return;mark(1);return function(){mark(2);log.push("b");throw "ignored-b"}}};
    const outer={[Symbol.iterator](){let index=0;return {next(){return {value:[a,b,42][index++],done:index>3}},get return(){delete this.return;mark(5);return function(){mark(6);log.push("outer");throw "ignored-outer"}}}}};
    try{Iterator.${method}(${method==='zip'?'outer':'{a,b,bad:42}'})}catch(e){return [e.name,log]}`;
  const expected=['TypeError',method==='zip'?['b','a','outer']:['b','a']];
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=(method==='zip'?6:4);step++)snapshot=await checkpoint(source,expected,step,snapshot);
});

it("retains nested proxy invariants and descriptor conversion",async()=>{
  const source=`const target=new Proxy({a:[7]}, {
    get isExtensible(){delete this.isExtensible;mark(2);return function(){mark(3);return true}},
    get ownKeys(){delete this.ownKeys;mark(4);return function(){mark(5);return ["a"]}},
    get getOwnPropertyDescriptor(){delete this.getOwnPropertyDescriptor;mark(6);return function(){mark(7);return {enumerable:true,configurable:true,value:[7],writable:true}}}
  });
  const input=new Proxy(target, {ownKeys(){mark(1);return ["a"]},getOwnPropertyDescriptor(){mark(8);return {
    get enumerable(){delete this.enumerable;mark(9);return true},get configurable(){delete this.configurable;mark(10);return true},
    get value(){delete this.value;mark(11);return [7]},get writable(){delete this.writable;mark(12);return true}
  }}});
  return Iterator.zipKeyed(input).toArray()`;
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=12;step++)snapshot=await checkpoint(source,[{a:7}],step,snapshot);
});

it("retains a descriptor proxy's has and get operations",async()=>{
  const source=`const descriptor=new Proxy({enumerable:true,configurable:true},{
    get has(){delete this.has;mark(2);return function(target,key){if(key==="enumerable")mark(3);return key in target}},
    get get(){delete this.get;mark(4);return function(target,key){if(key==="enumerable")mark(5);return target[key]}}
  });
  return Iterator.zipKeyed(new Proxy({a:[7]}, {getOwnPropertyDescriptor(){mark(1);return descriptor}})).toArray()`;
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=5;step++)snapshot=await checkpoint(source,[{a:7}],step,snapshot);
});

it("retains proxy target and handler captured before revocation",async()=>{
  const source=`const pair=Proxy.revocable({a:[7]}, {get ownKeys(){delete this.ownKeys;pair.revoke();mark(1);return ()=>["a"]}});
    try{Iterator.zipKeyed(pair.proxy)}catch(e){return e instanceof TypeError}`;
  await checkpoint(source,true,1);
});

it.each(['call','apply','bound','reflect'])("retains borrowed zip construction through %s",async invocation=>{
  const source=`const inputs={get [Symbol.iterator](){delete this[Symbol.iterator];mark(1);return function*(){yield [7]}}};
    const zip=Iterator.zip;return ${invocation==='call'?'zip.call(null,inputs)':invocation==='apply'?'zip.apply(null,[inputs])':invocation==='bound'?'zip.bind(null)(inputs)':'Reflect.apply(zip,null,[inputs])'}.toArray()`;
  await checkpoint(source,[[7]],1);
});

it("retains an inherited proxy lookup when its receiver changes prototype",async()=>{
  const source=`const options=Object.create(new Proxy({}, {get(target,key,receiver){
    Object.setPrototypeOf(receiver,null);mark(1);return "longest";
  }}));return Iterator.zip([[],[7]],options).toArray()`;
  await checkpoint(source,[[undefined,7]],1);
});

it("retains proxy callbacks while coercing an ownKeys result length",async()=>{
  const source=`const length=new Proxy({}, {get get(){delete this.get;mark(2);return function(target,key){mark(3);return function(){mark(4);return 1}}}});
    const input=new Proxy({a:[7]}, {ownKeys(){mark(1);return {length,0:"a"}}});return Iterator.zipKeyed(input).toArray()`;
  let snapshot:RunSnapshot|undefined;
  for(let step=1;step<=4;step++)snapshot=await checkpoint(source,[{a:7}],step,snapshot);
});

it.each(['zip','zipKeyed'])("delivers cancellation into a restored %s input getter",async method=>{
  const source=`const log=[];const input={get [Symbol.iterator](){try{mark(1);log.push("missed")}catch(e){log.push(e.message)}finally{log.push("finally")}return function*(){yield 7}}};
    return [Iterator.${method}(${method==='zip'?'[input]':'{a:input}'}).toArray(),log]`;
  const rows=method==='zip'?[[7]]:[{a:7}];
  const saved=await checkpoint(source,[rows,['missed','finally']],1);
  const controller=new AbortController();controller.abort(new Error('stop'));
  expect(await run(source,{snapshot:saved,signal:controller.signal,bindings:{mark:()=>{throw new Error('Repeated input getter')}}}))
    .toMatchObject({ok:true,returnValue:[rows,['stop','finally']]});
});

it.each(['zip','zipKeyed'])("preserves %s throwing undefined during construction cleanup",async method=>{
  const source=`const log=[];const first={next(){return {done:true}},return(){mark(2);log.push("first");throw "ignored"}};
    const second={get [Symbol.iterator](){mark(1);throw undefined}};
    try{Iterator.${method}(${method==='zip'?'[first,second]':'{first,second}'})}catch(e){return [e===undefined,log]}`;
  let saved=await checkpoint(source,[true,['first']],1);
  saved=await checkpoint(source,[true,['first']],2,saved);
});

it("retains symbol keys, padding getters and acquired input identity",async()=>{
  const source=`const key=Symbol("key");const input={next(){return {done:true}}};
    const padding={get [key](){delete this[key];mark(1);return 4}};
    const helper=Iterator.zipKeyed({[key]:input,b:[7]}, {mode:"longest",padding});const row=helper.next().value;
    return [Reflect.ownKeys(row)[1]===key,row[key],row.b]`;
  await checkpoint(source,[true,4,7],1);
});
