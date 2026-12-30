import {expect,it} from "vitest";
import {Budget,dump,run,restore,type RunSnapshot} from "./index.js";

it.each([
  {name:"inherited cleanup",source:"const log=[];const it=Object.create(Object.create({get return(){log.push('get');return ()=>{log.push('close');return {}}}}));try{Iterator.prototype.take.call(it,{valueOf(){throw 'bad'}})}catch(e){return [e,log]}",expected:["bad",["get","close"]]},
  {name:"invalid map cleanup",source:"const log=[];const it=Object.create({get return(){log.push('get');return ()=>{log.push('close');return {}}}});try{Iterator.prototype.map.call(it,42)}catch(e){return [e.name,log]}",expected:["TypeError",["get","close"]]},
  {name:"BigInt limit cleanup",source:"let calls=0;const it=Object.create({return(){calls++;return {}}});try{Iterator.prototype.take.call(it,limit)}catch(e){return [e.name,calls]}",expected:["TypeError",1],bindings:{limit:1n}},
  {name:"take",source:"let calls=0;const v={valueOf(){calls++;return 1}};const helper=[1,2].values().take(v);return [typeof helper.next,calls];",expected:["function",1]},
  {name:"drop",source:"let calls=0;const v={valueOf(){calls++;return 1}};const helper=[1,2].values().drop(v);return [typeof helper.next,calls];",expected:["function",1]},
  {name:"inherited next getter",source:"const log=[];const it=Object.create(Object.create({get next(){log.push('next');return ()=>({done:true})}}));const n={valueOf(){log.push('value');return 1}};const helper=Iterator.prototype.take.call(it,n);return [typeof helper.next,log];",expected:["function",["value","next"]]},
  {name:"throwing limit",source:"const log=[];const it={next(){return {done:true}},return(){log.push('closed');return {done:true}}};try{Iterator.prototype.take.call(it,{valueOf(){log.push('value');throw 'bad'}})}catch(e){return [log,e]}",expected:[["value","closed"],"bad"]}
 ].map(test=>({bindings:{},...test})))("retains iterator helper $name across one-step slices",async({source,expected,bindings})=>{
  expect(await run(source,{bindings})).toMatchObject({ok:true,returnValue:expected});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<120;slice++){
    const task=run(source,{snapshot,bindings,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it.each(["limit", "next", "join", "member"])("resumes JSON parsing inside helper %s without repeating its caller",async phase=>{
  const source=phase==="join"
    ?"let calls=0;const value={toString(){calls++;if(calls===1)JSON.parse('[1,2,3,4,5]');return 'x'}};[value].join();return calls;"
    :phase==="member"
    ?"let calls=0;const obj={get x(){calls++;if(calls===1)JSON.parse('[1,2,3,4,5]');return 1}};obj.x;return calls;"
    :phase==="limit"
    ?"let calls=0;const n={valueOf(){calls++;if(calls===1)JSON.parse('[1,2,3,4,5]');return 1}};const h=[1].values().take(n);return calls;"
    :"let calls=0;const it={get next(){calls++;if(calls===1)JSON.parse('[1,2,3,4,5]');return ()=>({done:true})}};const h=Iterator.prototype.take.call(it,1);return calls;";
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:1});
});

it("validates saved helper limits and preparation phases",async()=>{
  const source="const it=Object.create(Object.create({next(){return {done:true}}}));return typeof Iterator.prototype.take.call(it,1).next;";
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({code:"budgetExceeded",budget:"steps"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    const heap=snapshot!.heap as Record<string,any>;
    const entry=Object.entries(heap).find(([,frame])=>frame.kind==="iterator-helper-frame"&&frame.phase==="next-method"&&frame.call===undefined);
    if(entry===undefined)continue;
    expect(()=>restore(snapshot!,{source})).not.toThrow();
    for(const changes of [{phase:"limit",conversion:{phase:"ordinary-get",index:0,hook:{kind:"undefined"}}},{value:-5},{value:{kind:"undefined"}},{conversion:{phase:"ordinary-get",index:0,hook:{kind:"undefined"}}}]){
      const changed=structuredClone(snapshot!);Object.assign(changed.heap![entry[0]],changes);
      expect(()=>restore(changed,{source})).toThrow();
    }
    return;
  }
  throw new Error("No helper preparation checkpoint.");
});

it.each([
  {source:"const it=Object.create(Object.create({next(){return {value:1,done:false}},return(){return {done:true}}}));const h=Iterator.prototype.map.call(it,x=>x);return h.return().done;", expected:true},
  {source:"let calls=0;const it=Object.create(Object.create({next(){return {value:1,done:false}},get return(){calls++;return ()=>({done:true})}}));const h=Iterator.prototype.take.call(it,0);h.next();return calls;", expected:1}
])("retains inherited helper closing across one-step checkpoints: $source",async({source,expected})=>{
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<80;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:'budgetExceeded',budget:'steps'});}
    snapshot=JSON.parse(await dump(task,{onFailure:'checkpoint'}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});
