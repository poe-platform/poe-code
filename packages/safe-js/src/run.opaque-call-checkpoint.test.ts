import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([
  "class B{constructor(){mark();this.n=7}}class C extends B{}return new C().n;",
])("keeps an unrepresented caller out of saved frames: %s", async source => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation(() => entered(), "re-issue")}});
  await ready;
  await original.pause();
  try {await expect(dump(original)).rejects.toThrow(/Cannot snapshot an active async function/);}
  finally {original.resume();}
  expect(await original).toMatchObject({ok: true, returnValue: 7});
});

it("resumes a function defined by eval after eval returns", async () => {
  const source = "const work=eval('(function(){mark();return 7})');return work();";
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation(() => entered(), "re-issue")}});
  await ready;
  await original.pause();
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));}
  finally {original.resume();}
  expect(snapshot.execution).toBeDefined();
  expect(await original).toMatchObject({ok: true, returnValue: 7});
  expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {
    throw new Error("Completed call repeated");
  }, "re-issue")}})).toMatchObject({ok: true, returnValue: 7});
});

it("captures the active entry-point frame before its first yield", async () => {
  const source = "export default function(){function work(){mark();return 7}return eval('work()')}";
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = run(source, {entryPointArgs: [], bindings: {mark: declareHostOperation(() => entered(), "re-issue")}});
  await ready;
  await original.pause();
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));}
  finally {original.resume();}
  expect(snapshot.execution).toBeDefined();
  expect(await original).toMatchObject({ok: true, returnValue: 7});
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, entryPointArgs: [], bindings: {mark: declareHostOperation(() => {
      throw new Error("Completed entry-point call repeated");
    }, "re-issue")}})).toMatchObject({ok: true, returnValue: 7});
  }
});
