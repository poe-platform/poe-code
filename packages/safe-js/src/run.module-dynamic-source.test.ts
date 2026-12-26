import {expect, it} from "vitest";
import {run} from "./run.js";
import {dump} from "./dump.js";
import {restore} from "./restore.js";
import {declareHostOperation} from "./interp/host-bridge.js";

it.each([
  {name: "direct eval", expression: 'eval(\'import("./value")\')'},
  {name: "indirect eval", expression: '(0,eval)(\'import("./value")\')'},
  {name: "Function", expression: 'Function(\'return import("./value")\')()'},
  {name: "AsyncFunction", expression: '(async function(){}).constructor(\'return await import("./value")\')()'},
  {name: "GeneratorFunction", expression: '(function*(){}).constructor(\'yield import("./value")\')().next().value'},
  {name: "AsyncGeneratorFunction", expression: '(async function*(){}).constructor(\'yield import("./value")\')().next().then(r=>r.value)'}
])("uses the defining module for imports from $name", async ({expression}) => {
  const source = 'import {load} from "factory"; export const result=(await load()).value;';
  const requests: Array<[string, string]> = [];
  const result = await run(source, {sourceType: "module", filename: "entry", sourceResolver(specifier, referrer) {
    requests.push([specifier, referrer]);
    if (specifier === "factory") return {id: "factory", source: `export function load(){return ${expression};}`};
    return {id: referrer+"/value", source: `export const value=${JSON.stringify(referrer)};`};
  }});
  expect(result).toMatchObject({ok: true, returnValue: {result: "factory"}});
  expect(requests).toEqual([["factory", "entry"], ["./value", "factory"]]);
});

it("restores dynamic function imports with a source-only module environment", async () => {
  const source = `export const load=Function('return import("./value")');
    await import("gate"); export const result=(await load()).value;`;
  let finish!: (value: {id: string; source: string}) => void;
  const gate = new Promise<{id: string; source: string}>(resolve => {finish=resolve;});
  const original = run(source, {sourceType: "module", filename: "entry", sourceResolver: specifier =>
    specifier === "gate" ? gate : {id: "value", source: "export const value=42;"}});
  let checkpoint: string;
  try {checkpoint=await dump(original);}
  finally {finish({id: "gate", source: ""}); expect(await original).toMatchObject({ok: true, returnValue: {result: 42}});}
  const requests: Array<[string, string]> = [];
  expect(await run(source, {snapshot: restore(JSON.parse(checkpoint), {source}), sourceResolver(specifier, referrer) {
    requests.push([specifier, referrer]);
    return {id: specifier, source: specifier === "gate" ? "" : "export const value=42;"};
  }})).toMatchObject({ok: true, returnValue: {result: 42}});
  expect(requests).toEqual([["gate", "entry"], ["./value", "entry"]]);
});

it.each([
  {name: "indirect eval", expression: '(0,eval)(\'() => import("./value")\')'},
  {name: "Function", expression: 'Function(\'return import("./value")\')'}
])("retains separate $name import referrers through restore", async ({expression}) => {
  const source = `import {load as first} from "first"; import {load as second} from "second";
    import {wait} from "host"; await wait();
    export const result=[(await second()).value,(await first()).value];`;
  const resolve = (specifier: string, referrer: string) => specifier === "./value"
    ? {id: referrer+"/value", source: `export const value=${JSON.stringify(referrer)};`}
    : {id: specifier, source: `export const load=${expression};`};
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => {finish=resolve;});
  const original = run(source, {sourceType: "module", filename: "entry", sourceResolver: resolve,
    modules: {host: {wait: declareHostOperation(() => waiting, "re-issue")}}});
  let checkpoint: string;
  try {checkpoint=await dump(original);}
  finally {finish(); expect(await original).toMatchObject({ok: true, returnValue: {result: ["second", "first"]}});}
  const requests: Array<[string, string]> = [];
  expect(await run(source, {snapshot: restore(JSON.parse(checkpoint), {source}),
    sourceResolver(specifier, referrer) {requests.push([specifier, referrer]); return resolve(specifier, referrer);},
    modules: {host: {wait: declareHostOperation(() => Promise.resolve(), "re-issue")}}}))
    .toMatchObject({ok: true, returnValue: {result: ["second", "first"]}});
  expect(requests).toEqual([["./value", "second"], ["./value", "first"]]);
});
