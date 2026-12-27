import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each(["guest", "reaction"].flatMap(entry => ["eval", "eval.bind(null)", "Function"].map(callee => ({entry, callee}))))(
"retains Proxy $callee's module after its apply getter resumes through $entry", async ({entry, callee}) => {
  const source = 'import {load} from "factory"; export const result=(await ' +
    (entry === "guest" ? 'load()' : 'Promise.resolve().then(load)') + ').value;';
  const sourceResolver = (specifier: string, referrer: string) => specifier === "factory"
    ? {id: "factory", source: `export function load(){return new Proxy(${callee},Object.create(null,{
      apply:{get:eval.bind(null,"mark(); import('./getter'); undefined")}
    }))(${JSON.stringify((callee === "Function" ? "return " : "") + "import('./value')")})${callee === "Function" ? "()" : ""}}`}
    : {id: referrer + "/" + specifier, source: `export const value=${JSON.stringify(referrer)};`};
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
    }, bindings: {mark: declareHostOperation(() => {throw new Error("Repeated completed getter");}, "re-issue")}}))
      .toMatchObject({ok: true, returnValue: {result: "factory"}});
    expect(requests).toEqual([["./getter", "factory"], ["./value", "factory"]]);
  }
});
