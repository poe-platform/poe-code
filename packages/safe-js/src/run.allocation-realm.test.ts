import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([
  {name: "Map.groupBy", value: 'foreign("Map.groupBy")([1], x=>x)', prototype: "Map.prototype"},
  {name: "typed array allocation", value: 'new (foreign("Uint8Array"))(1).buffer', prototype: "ArrayBuffer.prototype"},
  {name: "typed array copy", value: 'new (foreign("Uint8Array"))(new Uint8Array(1)).buffer', prototype: "ArrayBuffer.prototype"},
  {name: "typed array iterable", value: 'new (foreign("Uint8Array"))([1]).buffer', prototype: "ArrayBuffer.prototype"},
  {name: "typed array from", value: 'foreign("Uint8Array").from([1]).buffer', prototype: "ArrayBuffer.prototype"},
  {name: "typed array toReversed", value: 'foreign("Uint8Array.prototype.toReversed").call(new Uint8Array(1)).buffer', prototype: "ArrayBuffer.prototype"},
  {name: "typed array toSorted", value: 'foreign("Uint8Array.prototype.toSorted").call(new Uint8Array(1)).buffer', prototype: "ArrayBuffer.prototype"},
  ...[2,3,5].map(length => ({name: `sorted view of length ${length}`,
    value: `foreign("Uint8Array.prototype.toSorted").call(new Uint8Array(${length}).fill(1))`, prototype: "Uint8Array.prototype"})),
  {name: "typed array with", value: 'foreign("Uint8Array.prototype.with").call(new Uint8Array(1),0,2).buffer', prototype: "ArrayBuffer.prototype"},
  {name: "TextEncoder", value: 'foreign("new TextEncoder()").encode("hi").buffer', prototype: "ArrayBuffer.prototype"},
  {name: "Uint8Array.fromHex", value: 'foreign("Uint8Array.fromHex")("ab").buffer', prototype: "ArrayBuffer.prototype"},
  {name: "Uint8Array.fromBase64", value: 'foreign("Uint8Array.fromBase64")("YQ==").buffer', prototype: "ArrayBuffer.prototype"},
  {name: "Map constructor", value: 'new (foreign("Map"))([[1,1]])', prototype: "Map.prototype"},
  {name: "ArrayBuffer constructor", value: 'new (foreign("ArrayBuffer"))(1)', prototype: "ArrayBuffer.prototype"},
])("preserves the allocating realm of $name through checkpoints", async ({value, prototype}) => {
  const owner = await run("return eval");
  const source = `const value=${value};mark();return [Object.getPrototypeOf(value)===foreign(${JSON.stringify(prototype)}),Object.getPrototypeOf(value)===${prototype}];`;
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const execution = run(source, {bindings: {foreign: owner.returnValue,
    mark: declareHostOperation(() => entered(), "re-issue")}});
  await Promise.race([ready, execution.then(() => {throw new Error("Completed before checkpoint");})]);
  await execution.pause();
  let snapshot;
  try {snapshot = JSON.parse(await dump(execution));}
  finally {execution.resume();}
  expect(await execution).toMatchObject({ok: true, returnValue: [true, false]});
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, bindings: {foreign: owner.returnValue,
      mark: declareHostOperation(() => {throw new Error("Completed work repeated");}, "re-issue")
    }})).toMatchObject({ok: true, returnValue: [true, false]});
  }
});

it.each([
  'new (foreign("Uint8Array"))(buffer).buffer',
  'foreign("Uint8Array.prototype.subarray").call(new Uint8Array(buffer)).buffer',
  'foreign("Uint8Array").from.call(Uint8Array,[1]).buffer',
  'foreign("Uint8Array.prototype.slice").call(new Uint8Array(buffer)).buffer',
])("preserves the local buffer or species realm for %s", async expression => {
  const owner = await run("return eval");
  expect(await run(`const buffer=new ArrayBuffer(1);const value=${expression};return [Object.getPrototypeOf(value)===ArrayBuffer.prototype,Object.getPrototypeOf(value)===foreign("ArrayBuffer.prototype")];`, {
    bindings: {foreign: owner.returnValue}
  })).toMatchObject({ok: true, returnValue: [true, false]});
});
