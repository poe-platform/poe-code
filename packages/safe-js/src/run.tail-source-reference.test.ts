import {expect, it} from "vitest";
import {createRealm, declareHostOperation, dump, run} from "./index.js";

it.each(["run", "realm"].flatMap(api => ["guest", "host", "reaction"].flatMap(entry => [
  '(0,eval)(\'import("./value").then(m=>m.value)\')',
  'eval.call(null,\'import("./value").then(m=>m.value)\')',
  'eval.bind(null)(\'import("./value").then(m=>m.value)\')',
  'new Proxy(eval,{ })(\'import("./value").then(m=>m.value)\')',
  'new Proxy(Function,{ })(\'return import("./value").then(m=>m.value)\')()',
  `new Proxy(eval,Object.create(null,{apply:{get:eval.bind(null,'import("./getter"); undefined')}}))('import("./value").then(m=>m.value)')`
].map(expression => ({api, entry, expression}))))) ("keeps the active module through $api $entry tail call: $expression", async ({api, entry, expression}) => {
  const source = 'import {load} from "factory"; import {call} from "host"; export {load};' +
    (entry === "guest" ? 'export const result=await load();' :
      entry === "host" ? 'export const result=await call(load);' : 'export const result=await Promise.resolve().then(load);');
  const requests: Array<[string, string]> = [];
  const options = {
    modules: {host: {call: async (callback: () => Promise<unknown>) => callback()}},
    sourceResolver(specifier: string, referrer: string) {
      requests.push([specifier, referrer]);
      return specifier === "factory" ? {id: "factory", source: `export function load(){return ${expression};}`} :
        {id: referrer + "/value", source: `export const value=${JSON.stringify(referrer)};`};
    }
  };
  const realm = api === "realm" ? createRealm(options) : undefined;
  try {
  const result = await (realm === undefined ? run(source, {...options, sourceType: "module", filename: "entry"})
    : realm.evaluate(source, {sourceType: "module", filename: "entry"}));
  if (!result.ok) throw new Error(result.error.message);
  expect(result.returnValue).toMatchObject({result: "factory"});
  expect(requests).toEqual([["factory", "entry"],
    ...(expression.includes("./getter") ? [["./getter", "factory"]] : []), ["./value", "factory"]]);
  } finally {await realm?.close();}
});

it.each(["run", "realm"])("keeps a tail-created Function's module in %s", async api => {
  const options = {sourceResolver: (specifier: string, referrer: string) => specifier === "factory"
    ? {id: "factory", source: 'export function make(){return Function(\'return import("./value")\')}'}
    : {id: referrer + "/value", source: `export const value=${JSON.stringify(referrer)};`}};
  const source = 'import {make} from "factory"; export const result=(await make()()).value;';
  const realm = api === "realm" ? createRealm(options) : undefined;
  try {
    expect(await (realm === undefined ? run(source, {...options, sourceType: "module", filename: "entry"})
      : realm.evaluate(source, {sourceType: "module", filename: "entry"})))
      .toMatchObject({ok: true, returnValue: {result: "factory"}});
  } finally {await realm?.close();}
});

it.each(["guest", "reaction"].flatMap(entry => [false, true].flatMap(strict => ["(0,eval)", "eval.bind(null)", "new Proxy(eval,{})"].map(callee => ({entry, strict, callee})))))("retains a tail eval's module through $entry with $callee (strict: $strict)", async ({entry, strict, callee}) => {
  const source = 'import {load} from "factory"; export const result=(await ' +
    (entry === "guest" ? 'load()' : 'Promise.resolve().then(load)') + ').value;';
  const sourceResolver = (specifier: string, referrer: string) => specifier === "factory"
    ? {id: "factory", source: `export function load(){return ${callee}(${JSON.stringify((strict ? '"use strict";' : '') + 'mark(); import("./value")')})}`}
    : {id: referrer + "/value", source: `export const value=${JSON.stringify(referrer)};`};
  const entered = Promise.withResolvers<void>();
  const original = run(source, {sourceType: "module", filename: "entry", sourceResolver,
    bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await Promise.race([entered.promise, original.then(() => {throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try {await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {original.resume(); expect(await original).toMatchObject({ok: true, returnValue: {result: "factory"}});}
  for (let cycle = 0; cycle < 2; cycle++) {
    const requests: Array<[string, string]> = [];
    expect(await run(source, {snapshot, sourceResolver(specifier, referrer) {
      requests.push([specifier, referrer]); return sourceResolver(specifier, referrer);
    }, bindings: {mark: declareHostOperation(() => {throw new Error("Repeated completed eval work");}, "re-issue")}}))
      .toMatchObject({ok: true, returnValue: {result: "factory"}});
    expect(requests).toEqual([["./value", "factory"]]);
  }
});


it.each([false, true].flatMap(classicScripts => [
  `(0,eval)('import("./value").then(m=>m.value)')`,
  `Function('return import("./value").then(m=>m.value)')()`
].map(expression => ({classicScripts, expression}))))("uses the script source after a module tail call (classic: $classicScripts): $expression", async ({classicScripts, expression}) => {
  const requests: string[][] = [];
  const realm = createRealm({classicScripts, sourceResolver(specifier, referrer) {
    requests.push([specifier, referrer]);
    return specifier === "factory" ? {id: "factory", source: "export function load(){return scriptFn()}"}
      : {id: referrer + "/value", source: `export const value=${JSON.stringify(referrer)}`};
  }});
  try {
    expect(await realm.evaluate(`function scriptFn(){'use strict';return ${expression};}`, {filename: "script"})).toMatchObject({ok: true});
    expect(await realm.evaluate('import {load} from "factory"; export const result=await load();', {filename: "entry", sourceType: "module"}))
      .toMatchObject({ok: true, returnValue: {result: "script"}});
    expect(requests).toEqual([["factory", "entry"], ["./value", "script"]]);
  } finally {await realm.close();}
});

it.each(["module", "script"])("preserves the active %s through a bound intrinsic Promise executor", async sourceType => {
  const requests: string[][] = [];
  const realm = createRealm({classicScripts: true, sourceResolver(specifier, referrer) {
    requests.push([specifier, referrer]);
    return specifier === "factory" ? {id: "factory", source: `export function load(){
      new Promise(eval.bind(null,'import("./getter"); undefined')); return "done";
    }`} : {id: referrer + "/value", source: "export const value=1;"};
  }});
  try {
    expect(await realm.evaluate("void 0;", {filename: "bootstrap"})).toMatchObject({ok: true});
    const result = sourceType === "module"
      ? await realm.evaluate('import {load} from "factory"; export const result=load();', {sourceType: "module", filename: "entry"})
      : await realm.evaluate('new Promise(eval.bind(null,\'import("./getter"); undefined\')); "done";', {filename: "script"});
    expect(result).toMatchObject({ok: true, returnValue: sourceType === "module" ? {result: "done"} : "done"});
    expect(requests).toEqual(sourceType === "module" ? [["factory", "entry"], ["./getter", "factory"]] : [["./getter", "script"]]);
  } finally {await realm.close();}
});
