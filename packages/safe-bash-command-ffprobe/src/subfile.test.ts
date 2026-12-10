import { expect, it } from "vitest";
import { resolveInputPath } from "./input-path.js";

it("resolves only input protocols, preserving file-prefixed literal names", () => {
  expect(resolveInputPath("/media", "subfile,,start,13,end,185,,:../bundle.bin")).toEqual({ path: "/bundle.bin", start: 13, endExclusive: 185 });
  expect(resolveInputPath("/media", "subfile,,start,13,end,0,,:bundle.bin")).toEqual({ path: "/media/bundle.bin", start: 13 });
  expect(resolveInputPath("/media", "file:subfile:clip.wav")).toEqual({ path: "/media/subfile:clip.wav" });
});
