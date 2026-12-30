import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each(["function", "module"])("forks saved %s compiler progress independently", async kind => {
  const source = kind === "module" ? "export const value = /(?<name>a|b){2}/u.source" : "return /(?<name>a|b){2}/u.source";
  const options = kind === "module" ? {sourceType: "module" as const} : {};
  const task = run(source, {...options, budget: new Budget({maxSteps: 1})});
  await expect(task).rejects.toMatchObject({budget: "steps"});
  const text = await dump(task, {onFailure: "checkpoint"});
  const snapshot: RunSnapshot = JSON.parse(text);
  for (let fork = 0; fork < 2; fork++) {
    const result = await run(source, {snapshot});
    expect(result).toMatchObject({ok: true, returnValue: kind === "module" ? {value: "(?<name>a|b){2}"} : "(?<name>a|b){2}"});
    expect(JSON.stringify(snapshot)).toBe(JSON.stringify(JSON.parse(text)));
  }
  await expect(run(source + ";", {snapshot})).rejects.toThrow("source changed");
});

it.each(["function", "module"])("keeps host inputs untouched while resuming invalid %s syntax", async kind => {
  const source = "mark();if(false){ /(/; }";
  const effects: string[] = [];
  const bindings = new Proxy({mark: () => effects.push("guest")}, {
    ownKeys(target) {effects.push("bindings"); return Reflect.ownKeys(target);}
  });
  const options = kind === "module" ? {sourceType: "module" as const} : {};
  const task = run(source, {...options, bindings, budget: new Budget({maxSteps: 1})});
  await expect(task).rejects.toMatchObject({budget: "steps"});
  const snapshot: RunSnapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  await expect(run(source, {snapshot, bindings})).rejects.toThrow();
  expect(effects).toEqual([]);
});

it.each([
  {name:"function",source:"return /ab/g.source",expected:"ab"},
  {name:"module",source:"export const pattern=/ab/g.source",expected:{pattern:"ab"}}
])("retains initial $name RegExp compilation across budget slices", async ({name,source,expected}) => {
  const options=name === "module" ? {sourceType:"module" as const} : {};
  expect(await run(source,options)).toMatchObject({ok:true,returnValue:expected});
  let snapshot: RunSnapshot | undefined, result;
  for(let slice=0;slice<100;slice++){
    const task=run(source,{...options,snapshot,budget:new Budget({maxSteps:3})});
    try{result=await task;break;}
    catch(error){expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot?.execution ?? snapshot?.moduleGraph).toBeDefined();
  }
  expect(result).toMatchObject({ok:true,returnValue:expected});
});

it.each(["function","module"])("validates %s RegExp syntax before host input inspection or guest effects", async name => {
  const effects:string[]=[];
  const bindings=new Proxy({mark:()=>effects.push("guest")},{ownKeys(target){effects.push("bindings");return Reflect.ownKeys(target)}});
  await expect(run("mark();if(false){ /(/; }",{bindings,...(name === "module" ? {sourceType:"module" as const} : {})})).rejects.toThrow();
  expect(effects).toEqual([]);
});

it("retains the transition from compilation to module registration with a one-step budget", async () => {
  const source = "export const x=1";
  let snapshot: RunSnapshot | undefined;
  for (let slice = 0; slice < 60; slice++) {
    const task = run(source, {sourceType: "module", snapshot, budget: new Budget({maxSteps: 1})});
    try {
      expect(await task).toMatchObject({ok: true, returnValue: {x: 1}});
      return;
    } catch (error) {expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"});}
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot?.execution ?? snapshot?.moduleGraph).toBeDefined();
  }
  throw new Error("Module preparation made no progress");
});

it("preserves a compiler budget failure when checkpoint storage fails", async () => {
  const writeFailure = new Error("disk full");
  const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const task = run("return /a/.source", {budget: new Budget({maxSteps: 1}), snapshotBackend: {
      async read() {return undefined;}, async write() {throw writeFailure;}, async remove() {}
    }});
    await expect(task).rejects.toMatchObject({code: "budgetExceeded", budget: "steps"});
    expect(warning).toHaveBeenCalledWith("Failed to write failure snapshot.", writeFailure);
    expect(JSON.parse(await dump(task, {onFailure: "checkpoint"})).execution).toBeDefined();
  } finally {warning.mockRestore();}
});

it("ignores executable import specifiers in module compiler identity", async () => {
  const source = "export const x=/a/.source";
  const task = run(source, {sourceType: "module", importSpecifiers: ["foo"], budget: new Budget({maxSteps: 1})});
  await expect(task).rejects.toMatchObject({budget: "steps"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: {x: "a"}});
});

it("retains the compiler checkpoint when the resume data budget cannot hold it", async () => {
  const source = "return /a/g.source";
  const initial = run(source, {budget: new Budget({maxSteps: 46})});
  await expect(initial).rejects.toMatchObject({budget: "steps"});
  const snapshot = JSON.parse(await dump(initial, {onFailure: "checkpoint"}));
  const resumed = run(source, {snapshot, budget: new Budget({dataSize: 100})});
  await expect(resumed).rejects.toMatchObject({code: "budgetExceeded"});
  const retained = JSON.parse(await dump(resumed, {onFailure: "checkpoint"}));
  expect(retained).toEqual(snapshot);
  expect(await run(source, {snapshot: retained})).toMatchObject({ok: true, returnValue: "a"});
});
