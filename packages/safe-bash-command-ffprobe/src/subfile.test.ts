import { expect, it } from "vitest";
import { resolveInputPath } from "./input-path.js";

it("resolves only input protocols, preserving file-prefixed literal names", () => {
  expect(resolveInputPath("/media", "subfile,,start,13,end,185,,:../bundle.bin")).toEqual({ path: "/bundle.bin", start: 13, endExclusive: 185 });
  expect(resolveInputPath("/media", "subfile,,start,13,end,0,,:bundle.bin")).toEqual({ path: "/media/bundle.bin", start: 13 });
  expect(resolveInputPath("/media", "file:subfile:clip.wav")).toEqual({ path: "/media/subfile:clip.wav" });
});

for (const input of [
  "subfile,,start,-1,,:clip.wav", "subfile,,start,1.5,,:clip.wav", "subfile,,start,NaN,,:clip.wav",
  "subfile,,start,9007199254740992,,:clip.wav", "subfile,,start,,,:clip.wav",
  "subfile,,start,13,end,12,,:clip.wav", "subfile,,start,13,end,13,,:clip.wav",
  "subfile,,unknown,1,,:clip.wav", "subfile,,start,13", "subfile:", "subfile:http://example.test/clip.wav"
]) it(`rejects invalid local subfile input ${input}`, () => {
  expect(() => resolveInputPath("/", input)).toThrow();
});
