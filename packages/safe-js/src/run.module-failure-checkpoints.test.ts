import {expect, it, vi} from "vitest";
import {Budget, defineExtension, dump, run, type RunSnapshot} from "./index.js";

it.each([false, true])("resumes module step failures without repeating work (extension: %s)", async extension => {
  const source = `import {mark} from "host"; mark();
    let sum=0; for(let i=0;i<100;i++)sum+=i; export {sum};`;
  const mark = vi.fn();
  const extensions = extension ? [defineExtension({manifest: {version: 1, name: "noop"}, setup() {return {};}})] : undefined;
  let snapshot: RunSnapshot | undefined;
  let result;
  for (let slice=0;slice<40;slice++) {
    const execution = run(source, {sourceType: "module", extensions, modules: {host: {mark}},
      snapshot, budget: new Budget({maxSteps: 220})});
    try {result=await execution; break;}
    catch(error) {expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"});}
    snapshot=JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
    expect(snapshot?.moduleGraph).toBeDefined();
  }
  expect(result).toMatchObject({ok: true, returnValue: {sum: 4950}});
  expect(mark).toHaveBeenCalledOnce();
});

it.each([false, true].flatMap(extension => ["paused", "checkpointed", "waiting"].flatMap(state =>
  ["entry", "dependency", "cycle"].map(location => ({extension, state, location})))))(
  "resumes a cancelled module wait (extension: $extension, state: $state, location: $location)", async ({extension, state, location}) => {
  const body='import {mark,wait} from "host"; mark(); export const value=await wait();';
  const source=location === "entry" ? body : 'export {value} from "leaf";';
  const sourceResolver=(specifier: string) => ({id: specifier, source: specifier === "entry" ? source
    : (location === "cycle" ? 'import "entry";' : "") + body});
  const mark=vi.fn();
  const entered=Promise.withResolvers<void>();
  const controller=new AbortController();
  const extensions=extension ? [defineExtension({manifest: {version: 1, name: "noop"}, setup() {return {};}})] : undefined;
  const execution=run(source,{sourceType: "module",filename:"entry",sourceResolver,extensions,signal:controller.signal,
    modules:{host:{mark,wait:()=>{entered.resolve();return new Promise(()=>{});}}}});
  const rejected=expect(execution).rejects.toThrow("stopped");
  await entered.promise;
  if (state === "paused") await execution.pause();
  else if (state === "checkpointed") await dump(execution);
  else await new Promise<void>(resolve => setImmediate(resolve));
  controller.abort(new Error("stopped"));
  await rejected;
  const snapshot=JSON.parse(await dump(execution,{onFailure:"checkpoint"}));
  for(let cycle=0;cycle<2;cycle++)
    expect(await run(source,{sourceType:"module",filename:"entry",sourceResolver,extensions,snapshot,modules:{host:{mark,wait:async()=>7}}}))
      .toMatchObject({ok:true,returnValue:{value:7}});
  expect(mark).toHaveBeenCalledOnce();
});
