import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runMontageCli, runMontageCliSync } from "./index.js";

for (const surround of [false, true])
for (const [filename, listed] of [
  ["two words.ppm", '"two words.ppm"'],
  ["two words.ppm", "'two words.ppm'"],
  ["a\u00a0b.ppm", "a\u00a0b.ppm"],
  ["a\u202fb.ppm", "a\u202fb.ppm"],
  ["two words.ppm", String.raw`two\ words.ppm`],
  ["two words.ppm", String.raw`"two\ words.ppm"`],
  ["Sam's.ppm", String.raw`Sam\'s.ppm`],
  ["Sam's.ppm", String.raw`"Sam\'s.ppm"`],
  ['a"b.ppm', String.raw`"a\"b.ppm"`],
  [String.raw`a\b.ppm`, String.raw`a\\b.ppm`],
  ["ab.ppm", String.raw`a\b.ppm`],
  [String.raw`two\ words.ppm`, String.raw`'two\ words.ppm'`]
] as const)
it(`expands ordered montage filename lists via sync, surrounding inputs: ${surround}, ${listed}`, async () => {

  const files = new Map<string, Uint8Array>();
  const encoder = new TextEncoder();
  for (const [name, pixel] of [["a.ppm", [255, 0, 0]], ["b.ppm", [0, 255, 0]], [filename, [0, 0, 255]]] as const) {
    const bytes = new Uint8Array([...encoder.encode("P6\n1 1\n255\n"), ...pixel]);
    files.set(name, bytes);

  }
  const list = encoder.encode(`b.ppm ${listed}\ta.ppm\vb.ppm\f\r\n`);
  files.set("photos.txt", list);

  const args = ["-geometry", "1x1+0+0", "-tile", "x1", ...(surround ? ["b.ppm"] : []), "@photos.txt", ...(surround ? ["a.ppm"] : []), "-depth", "8", "rgb:-"];
  let bytes: Uint8Array | undefined, stderr = "", exitCode: number;
  {
    const result = runMontageCliSync(args, files);
    ({ exitCode, stderr, stdoutBytes: bytes } = result);
  }
  expect(stderr).toBe("");
  expect(exitCode).toBe(0);
  expect(Array.from(bytes ?? [])).toEqual([
    ...(surround ? [0, 255, 0] : []), 0, 255, 0, 0, 0, 255, 255, 0, 0, 0, 255, 0, ...(surround ? [255, 0, 0] : [])
  ]);
});

it("charges filename-list bytes before reading listed images", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const failure = new Error("list input limit");
  await writeFuseFile(fs, "/photos.txt", new TextEncoder().encode("a.ppm\n"));
  await expect(runMontageCli(["@photos.txt", "out.png"], {
    filesystem: fs, cwd: "/", inputBudget: { check(total) { if (total > 5) throw failure; } }
  })).rejects.toBe(failure);
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["photos.txt"]);
});

it("keeps missing-list diagnostics consistent across execution paths", async () => {
  const args = ["@absent.txt", "rgb:-"], files = new Map<string, Uint8Array>();
  const expected = runMontageCliSync(args, files);
  expect(expected.exitCode).toBe(1);
  expect(expected.stderr).toContain("unable to open image '@absent.txt'");
  expect(await runMontageCli(args, files)).toEqual(expected);
  const fixtureFs1 = createMemoryFuseFileSystem();
  onTestFinished(() => fixtureFs1.destroy());
  expect(await runMontageCli(args, { filesystem: (fixtureFs1), cwd: "/" })).toEqual(expected);
});
