import {expect,it} from "vitest";
import {run} from "../index.js";

// Current ECMA-262 rejects abrupt IteratorNext/IteratorComplete/IteratorValue
// without IteratorClose. V8 also closes these paths, so it is not the oracle here.
it.each([
  {name:"next call",method:"next(){throw reason;}",typeError:false},
  {name:"non-object result",method:"next(){return 7;}",typeError:true},
  {name:"done getter",method:"next(){return {get done(){throw reason;}};}",typeError:false},
  {name:"value getter",method:"next(){return {done:false,get value(){throw reason;}};}",typeError:false}
].flatMap(test=>["for-await","yield-star","Array.fromAsync"].map(consumer=>({...test,consumer}))))("does not close the sync iterator after $name fails in $consumer",async({method,typeError,consumer})=>{
  const operation=consumer==="for-await"?"for await(const value of iterator){}":consumer==="yield-star"?"async function* f(){yield* iterator;}await f().next();":"await Array.fromAsync(iterator);";
  expect(await run(`let closed=0;const reason={};const iterator={[Symbol.iterator](){return this;},${method},return(){closed++;return {done:true};}};try{${operation}}catch(e){return [${typeError?"e instanceof TypeError":"e===reason"},closed];}`))
    .toMatchObject({ok:true,returnValue:[true,0]});
});

it.each([
  {name:"method getter",method:"get throw(){throw reason;}",typeError:false},
  {name:"non-callable method",method:"throw:7",typeError:true},
  {name:"method call",method:"throw(){throw reason;}",typeError:false},
  {name:"non-object result",method:"throw(){return 7;}",typeError:true},
  {name:"done getter",method:"throw(){return {get done(){throw reason;}};}",typeError:false},
  {name:"value getter",method:"throw(){return {done:false,get value(){throw reason;}};}",typeError:false}
])("does not close after the delegated throw $name fails",async({method,typeError})=>{
  expect(await run(`let closed=0;const reason={};
    const iterator={[Symbol.iterator](){return this;},next(){return {done:false,value:1};},
      ${method},return(){closed++;return {done:true};}};
    async function* f(){yield* iterator;}const g=f();await g.next();
    try{await g.throw(0);}catch(e){return [${typeError?"e instanceof TypeError":"e===reason"},closed];}`))
    .toMatchObject({ok:true,returnValue:[true,0]});
});
