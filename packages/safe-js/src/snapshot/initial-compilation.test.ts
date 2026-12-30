import {expect,it} from "vitest";
import {Budget} from "../interp/budget.js";
import {parseExecutableModule,parseSourceModule,type DynamicCompilationProgress} from "../parse/parser.js";
import {validateGuestHeapNode} from "./guest-heap-validation.js";
import {serialize,type RuntimeSnapshotValue} from "./serialize.js";

it.each(["executable","module","compact module"])("validates each saved initial %s compilation slice",kind=>{
  const source="/a/; /b/";
  let progress:DynamicCompilationProgress={index:0},completed=false;
  for(let slice=0;slice<200;slice++){
    const budget=new Budget({maxSteps:1}),operation=budget.acquireCompileOwner(false);
    try{if(kind==="executable")parseExecutableModule(source,"input.js",operation.owner,undefined,progress);
      else parseSourceModule(source,"input.js",operation.owner,{compactAst:kind==="compact module",progress});
      completed=true;
    }catch(error){expect(error).toMatchObject({budget:"steps"})}finally{operation.release()}
    if(completed)break;
    const saved=JSON.parse(JSON.stringify(serialize({source:"0;",currentAstNodeId:1,
      scopeChain:[{id:"compiler",bindings:{progress:progress as unknown as RuntimeSnapshotValue}}],
      callStack:[],pendingPromises:[],moduleBindings:{}})));
    expect(Object.values(saved.heap).some((node:any)=>node.kind==="dynamic-compilation")).toBe(true);
    for(const node of Object.values(saved.heap)) expect(()=>validateGuestHeapNode(node,saved.heap)).not.toThrow();
  }
  expect(completed).toBe(true);
});

it.each(["body", "importSpecifiers", "compactAst", "sharedPositions", "pendingAwaits", "loopIterations", "randomSeed", "randomState", "clock"])("rejects inconsistent initial compiler %s before resuming", async field => {
  const {run, dump, restore} = await import("../index.js");
  const {validateDumpEnvelope} = await import("./validation.js");
  const source = "export const x=/ab/.source";
  const task = run(source, {sourceType: "module", budget: new Budget({maxSteps: 1})});
  await expect(task).rejects.toMatchObject({budget: "steps"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  const syntax = snapshot.heap[snapshot.execution.id].syntax;
  if (field === "body") syntax.body = "export const x=/cd/.source";
  else if (field === "importSpecifiers") syntax.importSpecifiers = ["foo"];
  else if (field === "compactAst" || field === "sharedPositions") delete syntax[field];
  else if (field === "pendingAwaits" || field === "loopIterations") snapshot[field] = [];
  else snapshot[field] = 1;
  expect(() => restore(snapshot, {source})).toThrow();
  expect(() => validateDumpEnvelope(snapshot, {source})).toThrow();
});

it("checks supplied source when validating an initial compiler envelope", async () => {
  const {run, dump} = await import("../index.js");
  const {validateDumpEnvelope} = await import("./validation.js");
  const source = "return /a/.source";
  const task = run(source, {budget: new Budget({maxSteps: 1})});
  await expect(task).rejects.toMatchObject({budget: "steps"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(() => validateDumpEnvelope(snapshot, {source})).not.toThrow();
  expect(() => validateDumpEnvelope(snapshot, {source: "return /b/.source"})).toThrow();
});
