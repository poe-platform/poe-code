import {expect,it} from "vitest";
import {declareHostOperation,dump,run} from "./index.js";

it.each([
 {name:'declaration',source:'function* values(){yield 1;mark();yield 2}const [a,b]=values();return [a,b]',expected:[1,2]},
 {name:'assignment',source:'function* values(){yield 1;mark();yield 2}let a,b;[a,b]=values();return [a,b]',expected:[1,2]},
 {name:'parameter',source:'function* values(){yield 1;mark();yield 2}function f([a,b]){return [a,b]}return f(values())',expected:[1,2]},
 {name:'rest collection',source:'function* values(){yield 1;mark();yield 2;yield 3}const [a,...rest]=values();return [a,rest]',expected:[1,[2,3]]},
 {name:'elision',source:'function* values(){yield 1;mark();yield 2;yield 3}const [,,last]=values();return last',expected:3},
 {name:'nested pattern',source:'function* inner(){yield 1;mark();yield 2}function* values(){yield inner()}const [[a,b]]=values();return [a,b]',expected:[1,2]},
 {name:'assignment reference',source:'function* values(){yield 1;mark();yield 2}const out=[];let refs=0;[out[refs++],out[refs++]]=values();return [out,refs]',expected:[[1,2],2]},
 {name:'ordinary next method',source:'let index=0;const it={[Symbol.iterator](){return this},next(){if(index===1)mark();return {value:++index,done:false}}};const [a,b]=it;return [a,b]',expected:[1,2]},
 {name:'early iterator close',source:'function* values(){try{yield 1;yield 2}finally{mark();after()}}const [a]=values();return a',expected:1},
 {name:'empty pattern close',source:'const it={[Symbol.iterator](){return this},next(){throw new Error("unexpected next")},return(){mark();after();return {done:true}}};const []=it;return 7',expected:7},
 {name:'abrupt binding close',source:'function* values(){try{yield undefined}finally{mark();after()}}try{const [a=missing]=values()}catch(e){return e.name}',expected:'ReferenceError'},
 {name:'abrupt reference close',source:'function* values(){try{yield 1}finally{mark();after()}}const target={set value(v){throw new TypeError("stop")}};try{[target.value]=values()}catch(e){return e.name}',expected:'TypeError'},
 {name:'partial rest and realm',source:'function* values(){yield 1;yield 2;mark();yield 3;yield 4}const [a,...rest]=values();return [a,rest,Object.getPrototypeOf(rest)===Array.prototype]',expected:[1,[2,3,4],true]},
 {name:'private assignment',source:'function* values(){mark();yield 7}class C{#x=0;read(it){[this.#x]=it;return this.#x}}return new C().read(values())',expected:7},
 {name:'super assignment',source:'function* values(){mark();yield 7}const base={set x(v){this.value=v}};const obj={read(it){[super.x]=it;return this.value}};Object.setPrototypeOf(obj,base);return obj.read(values())',expected:7},
 {name:'tail next method',source:'let index=0;function step(){mark();return {value:++index,done:false}}const it={[Symbol.iterator](){return this},next(){return step()}};const [a]=it;return a',expected:1},
 {name:'async generator next result',source:'async function* values(){mark();yield 7}const asyncIt=values();const it={[Symbol.iterator](){return this},next:asyncIt.next.bind(asyncIt)};const [a]=it;return [a]',expected:[undefined]},
])("resumes destructuring inside $name without repeated work",async({source,expected})=>{
 let entered!:()=>void;
 const ready=new Promise<void>(resolve=>{entered=resolve});
 let afterCalls=0;
 const original=run(source,{bindings:{mark:declareHostOperation(()=>entered(),'re-issue'),after:()=>{afterCalls++}}});
 await Promise.race([ready,original.then(()=>{throw new Error('Finished before checkpoint')})]);
 let snapshot;
 try{await original.pause();snapshot=JSON.parse(await dump(original));if(source.includes("after()"))expect(afterCalls).toBe(0);}
 finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:expected});}
 for(let cycle=0;cycle<2;cycle++){
 let restoredAfter=0;
 expect(await run(source,{snapshot,bindings:{after:()=>{restoredAfter++},
  mark:declareHostOperation(()=>{throw new Error('Repeated completed iterator work')},'re-issue')
 }})).toMatchObject({ok:true,returnValue:expected});
 if(source.includes("after()"))expect(restoredAfter).toBe(1);
 }
});

it("preserves a partially collected rest array through successive iterator checkpoints",async()=>{
 const source='function* values(){yield 1;mark(1);yield 2;mark(2);yield 3}const [...rest]=values();return [rest,Object.getPrototypeOf(rest)===Array.prototype]';
 const first=Promise.withResolvers<void>();
 const original=run(source,{bindings:{mark:(stage:number)=>{if(stage===1)first.resolve();}}});
 await first.promise;
 let snapshot;
 try{await original.pause();snapshot=JSON.parse(await dump(original));}
 finally{original.resume();expect(await original).toMatchObject({ok:true,returnValue:[[1,2,3],true]});}
 const second=Promise.withResolvers<void>();
 const restored=run(source,{snapshot,bindings:{mark:(stage:number)=>{expect(stage).toBe(2);second.resolve();}}});
 await Promise.race([second.promise,restored.then(()=>{throw new Error("Skipped second checkpoint");})]);
 try{await restored.pause();snapshot=JSON.parse(await dump(restored));}
 finally{restored.resume();expect(await restored).toMatchObject({ok:true,returnValue:[[1,2,3],true]});}
 expect(await run(source,{snapshot,bindings:{mark:()=>{throw new Error("Repeated completed iterator work");}}}))
  .toMatchObject({ok:true,returnValue:[[1,2,3],true]});
});
