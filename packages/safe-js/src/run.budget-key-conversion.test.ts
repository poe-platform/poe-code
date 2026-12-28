import {expect,it} from "vitest";
import {Budget,dump,run,restore,type RunSnapshot} from "./index.js";

it.each([
  {name:"computed read",source:"let calls=0;const k={toString(){calls++;return 'x'}};const o={x:1};return [o[k],calls];",expected:[1,1]},
  {name:"computed compound write",source:"let calls=0;const k={toString(){calls++;return 'x'}};const o={x:1};o[k]+=2;return [o.x,calls];",expected:[3,1]},
  {name:"computed update",source:"let calls=0;const k={toString(){calls++;return 'x'}};const o={x:1};const old=o[k]++;return [old,o.x,calls];",expected:[1,2,1]},
  {name:"class key",source:"let calls=0;const k={toString(){calls++;return 'x'}};class C{[k](){return 4}}return [new C().x(),calls];",expected:[4,1]},
  {name:"computed write",source:"let calls=0;const k={toString(){calls++;return 'x'}};const o={};o[k]=3;return [o.x,calls];",expected:[3,1]},
  {name:"computed delete",source:"let calls=0;const k={toString(){calls++;return 'x'}};const o={x:1};return [delete o[k],Object.hasOwn(o,'x'),calls];",expected:[true,false,1]},
  {name:"computed call",source:"let calls=0;const k={toString(){calls++;return 'x'}};const o={x(){return this===o}};return [o[k](),calls];",expected:[true,1]},
  {name:"computed tag",source:"let calls=0;const k={toString(){calls++;return 'x'}};const o={x(){return this===o}};return [o[k]`a`,calls];",expected:[true,1]},
  {name:"proxy computed tag",source:"let calls=0,g=0;const k={toString(){calls++;return 'x'}};const p=new Proxy({x(){return this===p}},{get(t,prop){g++;return t[prop]}});return [p[k]`a`,calls,g];",expected:[true,1,1]},
  {name:"proxy computed delete",source:"let calls=0,trap=0;const k={toString(){calls++;return 'x'}};const p=new Proxy({x:1},{deleteProperty(t,prop){trap++;return delete t[prop]}});return [delete p[k],calls,trap];",expected:[true,1,1]},
  {name:"in operator",source:"let calls=0;const k={toString(){calls++;return 'x'}};return [k in {x:1},calls];",expected:[true,1]},
  {name:"throwing class key",source:"let calls=0;const k={toString(){calls++;throw 'bad'}};try{class C{[k](){}}}catch(e){return [e,calls];}",expected:["bad",1]},
])("retains $name conversion across one-step slices",async({source,expected})=>{
  expect(await run(source)).toMatchObject({ok:true,returnValue:expected});
  let snapshot:RunSnapshot|undefined,result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    try{result=await task;break;}catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it.each(["Reflect.get", "Reflect.deleteProperty"])("validates completed keys in %s checkpoints",async operation=>{
  const source=`const k={toString(){return 'x'}};const o={x:1};return ${operation==="Reflect.get"?"o[k]":"delete o[k]"};`;
  let snapshot:RunSnapshot|undefined;
  for(let slice=0;slice<60;slice++){
    const task=run(source,{snapshot,budget:new Budget({maxSteps:1})});
    await expect(task).rejects.toMatchObject({code:"budgetExceeded",budget:"steps"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    const frame=Object.values(snapshot!.heap??{}).find((entry:any)=>entry.kind==="reflection-frame"&&entry.operation===operation&&entry.phase==="key"&&entry.call===undefined) as any;
    if(frame===undefined)continue;
    expect(()=>restore(snapshot!,{source})).not.toThrow();
    frame.phase="read";
    expect(()=>restore(snapshot!,{source})).toThrow();
    return;
  }
  throw new Error("Did not capture key conversion.");
});
