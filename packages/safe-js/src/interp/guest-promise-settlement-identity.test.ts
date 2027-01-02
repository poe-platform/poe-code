import {expect, it} from "vitest";
import {createSandboxPromise, deepCopyFromSandbox, type SandboxObject} from "./values.js";

it.each([false, true])("preserves exported sibling Promise identity through settlement (rejected=%s)", async rejected => {
  const sibling = createSandboxPromise(Promise.resolve(3));
  const value = {sibling};
  const original = createSandboxPromise(rejected ? Promise.reject(value) : Promise.resolve(value));
  const copied = deepCopyFromSandbox({original, sibling}) as {original: Promise<{sibling: Promise<number>}>; sibling: Promise<number>};
  const settled = await copied.original.then(value => value, reason => reason);
  expect(settled.sibling).toBe(copied.sibling);
  await expect(copied.sibling).resolves.toBe(3);
});

it("preserves an exported Promise fulfillment back-reference", async () => {
  const value: SandboxObject = {};
  const original = createSandboxPromise(Promise.resolve(value));
  value.original = original;
  const copied = deepCopyFromSandbox(original) as Promise<{original: Promise<unknown>}>;
  const settled = await copied;
  // Keep a broken copier from recursively exporting more Promise wrappers.
  delete value.original;
  expect(settled.original).toBe(copied);
});

it("keeps export calls independent and ordinary settlement data separately copied", async () => {
  const data = {count: 1};
  const original = createSandboxPromise(Promise.resolve({data}));
  const first = deepCopyFromSandbox({original, data}) as {original: Promise<{data: {count: number}}>; data: {count: number}};
  const second = deepCopyFromSandbox(original) as Promise<{data: {count: number}}>;
  data.count = 2;
  const left = await first.original;
  const right = await second;
  expect(first.original).not.toBe(second);
  expect(left).not.toBe(right);
  expect(first.data).toEqual({count: 1});
  expect(left).toEqual({data: {count: 2}});
  expect(left.data).not.toBe(first.data);
});
