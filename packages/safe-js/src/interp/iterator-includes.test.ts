import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "../index.js";

it.each([
  {expression: "[1, 2, 3].values().includes(2)", expected: true},
  {expression: "[1, 2, 3].values().includes(4)", expected: false},
  {expression: "[NaN].values().includes(NaN)", expected: true},
  {expression: "[-0].values().includes(0)", expected: true},
  {expression: "[1, 2].values().includes(1, 1)", expected: false},
  {expression: "[1, 2].values().includes(2, 1)", expected: true},
  {expression: "[1, 2].values().includes(1, Infinity)", expected: false},
  {expression: "[1].values().includes(1, -0)", expected: true}
])("implements Iterator.prototype.includes: $expression", async ({expression, expected}) => {
  expect(await run(`return ${expression};`)).toMatchObject({ok: true, returnValue: expected});
});

it.each([
  {skip: "NaN", error: "TypeError"}, {skip: "0.5", error: "TypeError"},
  {skip: '"1"', error: "TypeError"}, {skip: "null", error: "TypeError"},
  {skip: "1n", error: "TypeError"}, {skip: "({valueOf(){throw 99}})", error: "TypeError"},
  {skip: "-1", error: "RangeError"}, {skip: "-Infinity", error: "RangeError"},
  {skip: "2 ** 53", error: "RangeError"}
])("closes before reading next for skippedElements $skip", async ({skip, error}) => {
  expect(await run(`const log = []; const it = {get next(){log.push("next"); throw 1},
    return(){log.push("return"); throw 2}};
    try {Iterator.prototype.includes.call(it, 1, ${skip})}
    catch(e){return [e.name, log]}`)).toMatchObject({ok: true, returnValue: [error, ["return"]]});
});

it.each(["next", "done", "value", "return"])("restores includes inside its %s operation", async stage => {
  const source = `let n = 0; const it = {next(){${stage === "next" ? "mark();" : ""}
    return {get done(){${stage === "done" ? "mark();" : ""} return false},
      get value(){${stage === "value" ? "mark();" : ""} return ++n}}},
    return(){${stage === "return" ? "mark();" : ""} return {done: true}}};
    Object.setPrototypeOf(it, Iterator.prototype); return it.includes(1);`;
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await Promise.race([entered.promise, original.then(() => {throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try {await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {original.resume(); await original;}
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {throw new Error("Repeated iterator work");}, "re-issue")}}))
      .toMatchObject({ok: true, returnValue: true});
  }
});
