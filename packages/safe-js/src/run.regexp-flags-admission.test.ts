import {expect,it,vi} from "vitest";
import {Budget,dump,run,type RunSnapshot} from "./index.js";

it.each(["match","matchAll","replace"].flatMap(method=>[false,true].flatMap(extension=>
  ["toString","[Symbol.toPrimitive]"].map(hook=>({method,extension,hook})))))
("retains $method flags converted by $hook (extension=$extension)",async({method,extension,hook})=>{
  const source=`prefix();const flags={${hook}(){converted();return 1e20}};
    const receiver={get flags(){read();return flags},exec(){after();return null},lastIndex:0,
      constructor:{[Symbol.species]:function(_,text){constructed(text);return {exec(){after();return null}}}}};
    return RegExp.prototype[Symbol.${method}].call(receiver,'a','x')${method==="matchAll"?".next().done":""};`;
  const prefix=vi.fn(),converted=vi.fn(),read=vi.fn(),after=vi.fn(),constructed=vi.fn();
  const bindings={prefix,converted,read,after,constructed};let snapshot:RunSnapshot|undefined;
  for(let failure=0;failure<2;failure++){
    const task=run(source,{snapshot,bindings,extensions:extension?[]:undefined,budget:new Budget({stringLength:16})});
    await expect(task).rejects.toMatchObject({budget:"stringLength"});
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));expect(snapshot?.execution).toBeDefined();
    expect(prefix).toHaveBeenCalledOnce();expect(read).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();
    expect(after).not.toHaveBeenCalled();expect(constructed).not.toHaveBeenCalled();
  }
  for(let cycle=0;cycle<2;cycle++)expect(await run(source,{snapshot,bindings,extensions:extension?[]:undefined}))
    .toMatchObject({ok:true,returnValue:method==="match"?null:method==="matchAll"?true:"a"});
  expect(prefix).toHaveBeenCalledOnce();expect(read).toHaveBeenCalledOnce();expect(converted).toHaveBeenCalledOnce();
  expect(after).toHaveBeenCalledTimes(2);
  expect(constructed.mock.calls).toEqual(method==="matchAll"?[["100000000000000000000"],["100000000000000000000"]]:[]);
});
