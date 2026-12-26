import {expect,it} from "vitest";
import {run} from "../run.js";
import {createRawJson} from "./raw-json.js";
import {cloneSandboxValue} from "./values.js";

it.each(["raw","[raw]","({raw})","new Map([[raw,1]])","new Set([raw])"])
("rejects a raw JSON value in structured cloning: %s", async expression => {
  expect(await run(`const raw=JSON.rawJSON("1");const buffer=new ArrayBuffer(1);
    try{structuredClone(${expression},{transfer:[buffer]});return "accepted"}
    catch(e){return [e.name,buffer.detached]}`))
    .toMatchObject({ok:true,returnValue:["DataCloneError",false]});
});

it("rejects raw JSON in SDK structured clones while preserving data copy support", () => {
  const raw=createRawJson("1");
  expect(cloneSandboxValue(raw)).toMatchObject({rawJSON:"1"});
  for(const value of [raw,[raw],{raw}])
    expect(()=>cloneSandboxValue(value,{structuredClone:true}))
      .toThrow(expect.objectContaining({name:"DataCloneError"}));
});
