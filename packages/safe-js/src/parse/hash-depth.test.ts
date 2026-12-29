import { expect, it, vi } from "vitest";
import { hashParsedAst } from "./hash.js";
import { parseModule, parseSourceModule } from "./parser.js";
import { run } from "../run.js";
import { dump } from "../dump.js";
import { declareHostOperation } from "../interp/host-bridge.js";

it.each([
  "{".repeat(4096) + "0;" + "}".repeat(4096),
  "const value=" + "[".repeat(4096) + "0" + "]".repeat(4096) + ";"
])("hashes deep ordinary and compact ASTs identically", source => {
  const ordinary = parseModule(source);
  const compact = parseSourceModule(source, "deep.js", undefined, { compactAst: true }).module;
  expect(hashParsedAst(ordinary)).toBe(hashParsedAst(compact));
});

it("executes and restores a deeply nested source without repeating completed work", async () => {
  const source = "if(true){while(false)".repeat(1024) + ";" + "}".repeat(1024) +
    "effect(); await wait(); return 42;";
  const effect = vi.fn();
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const original = run(source, { bindings: {
    effect,
    wait: declareHostOperation(() => pending, "re-issue")
  } });
  void original.catch(() => undefined);
  const checkpoint = JSON.parse(await dump(original));
  finish();
  expect(await original).toMatchObject({ ok: true, returnValue: 42 });
  expect(effect).toHaveBeenCalledOnce();
  effect.mockClear();
  expect(await run(source, { snapshot: checkpoint, bindings: {
    effect, wait: declareHostOperation(() => Promise.resolve(), "re-issue")
  } })).toMatchObject({ ok: true, returnValue: 42 });
  expect(effect).not.toHaveBeenCalled();
});

it.each([
  ['function outer(a){return function inner(){return a}}', "e27d91dc", "0009a9b8"],
  ['tag`a\\nb${undefined}c`;', "aa6bd390", "aa6bd390"],
  ['const o={undefined: undefined, [undefined]: null}; o.undefined; o[undefined];', "8f7313c6", "8f7313c6"],
  ['import {undefined as value} from "mod"; export const x=undefined;', "5e936511", "5e936511"],
  ['const pattern=/a+/gi;', "1e025fb5", "1e025fb5"],
  ['[true,false,null,undefined,0,-0,123,1.25,"x"]', "a6d595ad", "a6d595ad"],
  ['const f = (a={x:1})=> a?.x ?? 2;', "700ad205", "de86d37d"],
  ['class C {method(){return "x"}}', "186627f4", "463ddb56"],
  ['tag`x${()=>1}y`', "c663c9d0", "22bd6f54"]
])("preserves historical checkpoint hashes: %s", (source, withSource, withoutSource) => {
  const ast = parseModule(source);
  expect(hashParsedAst(ast)).toBe(withSource);
  expect(hashParsedAst(ast, false)).toBe(withoutSource);
});

it.each([
  ['export {value as undefined}; const value=1;', "bdd82cce"],
  ['import data from "data" with {type:"json"}; export default data;', "5e55a8ae"]
])("preserves historical source-module hashes: %s", (source, expected) => {
  expect(hashParsedAst(parseSourceModule(source))).toBe(expected);
});
