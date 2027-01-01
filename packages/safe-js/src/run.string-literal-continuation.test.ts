import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each([
  {name:"root",body:`effect();return 'hours';`,expected:"hours"},
  {name:"function",body:`function f(){effect();return 'hours'}return f();`,expected:"hours"},
  {name:"getter",body:`const object={get value(){effect();return 'hours'}};return object.value;`,expected:"hours"},
  {name:"conversion",body:`const object={toString(){effect();return 'hours'}};return String(object);`,expected:"hours"},
  {name:"array callback",body:`return [1].map(()=>{effect();return 'hours'});`,expected:["hours"]}
])("retains a string literal admission failure inside a $name",async({body,expected})=>{
  const source=`prefix();await 0;${body}`,prefix=vi.fn(),effect=vi.fn();
  const initial=run(source,{bindings:{prefix,effect:()=>{}}});
  let snapshot:RunSnapshot=JSON.parse(await dump(initial));expect(await initial).toMatchObject({ok:true,returnValue:expected});
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings:{prefix,effect},budget:new Budget({stringLength:3})});
    await expect(task).rejects.toMatchObject({budget:"stringLength",span:{start:{offset:source.indexOf("'hours'")}}});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot.execution).toBeDefined();
    expect(prefix).toHaveBeenCalledOnce();expect(effect).toHaveBeenCalledOnce();
  }
  expect(await run(source,{snapshot,bindings:{prefix,effect}})).toMatchObject({ok:true,returnValue:expected});
  expect(prefix).toHaveBeenCalledOnce();expect(effect).toHaveBeenCalledOnce();
});
