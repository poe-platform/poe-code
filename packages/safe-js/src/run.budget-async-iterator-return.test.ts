import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run, type RunSnapshot} from "./index.js";

it("keeps promise constructor lookup when closing without a return method", async () => {
  const source=`const log=[];
    Object.defineProperty(Promise.prototype,'constructor',{get(){log.push('ctor');return Promise},configurable:true});
    const it={[Symbol.iterator](){return this},next(){log.push('next');return {done:false,value:1}},return:null};
    for await(const x of it){log.push('body');break}return log`;
  // PerformPromiseThen inside the adapter does not perform SpeciesConstructor.
  // Each outer await still reads the adapter promise's constructor.
  expect(await run(source)).toMatchObject({ok:true,returnValue:['next','ctor','body','ctor']});
});

it.each(["return:null", "return:undefined", "get return(){log.push('return');return null}"])(
  "resumes async-from-sync close with %s", async member => {
    const source=`const log=[];const it={
      [Symbol.iterator](){return this},next(){log.push('next');return {done:false,value:1}},${member}};
      for await(const x of it){log.push('body:'+x);break}return log`;
    const expected={ok:true,returnValue:member.startsWith("get") ? ["next","body:1","return"] : ["next","body:1"]};
    const initial=run(source);
    let snapshot:RunSnapshot=JSON.parse(await dump(initial)),result,checked=false;
    expect(await initial).toMatchObject(expected);
    for(let slice=0;slice<100;slice++){
      const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
      try{result=await task;break;}
      catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
      snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
      expect(snapshot.execution).toBeDefined();
      if(!checked && Object.values(snapshot.heap ?? {}).some(entry => Object.values(
        (entry as {expressionStates?:Record<string,{iterator?:{prepare?:{result?:true}}}>}).expressionStates ?? {}
      ).some(state => state.iterator?.prepare?.result))){
        checked=true;
        for(let fork=0;fork<2;fork++)expect(await run(source,{snapshot})).toMatchObject(expected);
      }
    }
    expect(result).toMatchObject(expected);
    expect(checked).toBe(true);
  }
);

it.each([false,true])("retains the missing-return result then getter (throw=%s)", async throws => {
  const source=`let calls=0;const it={[Symbol.iterator](){return this},next(){return {value:1}},return:null};
    try{for await(const x of it){
      Object.defineProperty(Object.prototype,'then',{configurable:true,get(){
        if(this.done){calls++;delete Object.prototype.then;mark();${throws ? "throw 7" : "return undefined"}}}});
      break;
    }}catch(e){return [e,calls]}return [0,calls]`;
  const expected={ok:true,returnValue:[throws ? 7 : 0,1]};
  const entered=Promise.withResolvers<void>();
  const initial=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await Promise.race([entered.promise,initial.then(()=>{throw new Error("Missing return-result getter");})]);
  let snapshot:RunSnapshot;
  try{await initial.pause();snapshot=JSON.parse(await dump(initial));}
  finally{initial.resume();expect(await initial).toMatchObject(expected);}
  for(let fork=0;fork<2;fork++)expect(await run(source,{snapshot:snapshot!,
    bindings:{mark:()=>{throw new Error("Repeated result getter");}}
  })).toMatchObject(expected);
});
