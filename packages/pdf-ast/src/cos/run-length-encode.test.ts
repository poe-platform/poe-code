import {createHash} from "node:crypto";
import {expect, it} from "vitest";
import {encodeRunLength, decodeRunLength} from "./filters.js";

it.each([
  [[], [128]],
  [[7], [0, 7, 128]],
  [[7, 7], [255, 7, 128]],
  [[7, 7, 7], [254, 7, 128]],
  [[1, 2, 7, 7, 7, 3, 3], [1, 1, 2, 254, 7, 255, 3, 128]],
  [[1, 2, 2], [2, 1, 2, 2, 128]],
  [Array(128).fill(7), [129, 7, 128]],
  [Array(129).fill(7), [129, 7, 0, 7, 128]]
])("preserves PDF RunLength packets for %j", (input, expected) => {
  const bytes=Uint8Array.from(input);
  expect(encodeRunLength(bytes)).toEqual(Uint8Array.from(expected));
  expect(decodeRunLength(encodeRunLength(bytes))).toEqual(bytes);
});

it("preserves packet boundaries across bounded input windows", () => {
  const bytes=Uint8Array.from({length:150000},(_,i)=>i%499<255?19:i%256);
  const output=encodeRunLength(bytes);
  expect(createHash("sha256").update(output).digest("hex")).toBe("380dbba7cda1b2b1d9ecbf22000bbc22d9dae3ad230cf4b106fcf3d8c8a1b5d0");
  expect(decodeRunLength(output)).toEqual(bytes);
});
