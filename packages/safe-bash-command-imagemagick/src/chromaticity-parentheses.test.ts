import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI results; PNG rounds coordinates to 1/100000.
const input = Buffer.from("89504e470d0a1a0a0000000d49484452000000050000000308060000005b36c5f80000004849444154789c636000027d7659c6383eabfa5ed1f07f7b644afe33f006cb33d844d930662746d6cfca28fb77327ff27f06a965760c9e6ba3192bb654d42fdf3df5dfb5439bfe030053e318a3cf90e7130000000049454e44ae426082", "hex");
const settings = [
  { name: "red-primary", outer: "0.68,0.32", inner: "0.640005,0.330005", rounded: [0.64001, 0.33001] },
  { name: "green-primary", outer: "0.265,0.69", inner: "0.300005,0.600005", rounded: [0.30001, 0.60001] },
  { name: "blue-primary", outer: "0.15,0.07", inner: "0.150005,0.060005", rounded: [0.15001, 0.06001] },
  { name: "white-point", outer: "0.3457,0.3585", inner: "0.312705,0.329005", rounded: [0.31271, 0.32901] }
];

for (const retained of [false, true])
for (const respect of [false, true])
it.each(settings)(`saves effective $name after a group (retained=${retained}, respect=${respect})`, async ({ name, outer, inner, rounded }) => {
  const files = new Map<string, Uint8Array>([["/in.png", input]]);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  if (retained) await writeFuseFile(fs, "/in.png", input);
  const value = respect ? outer : inner;
  const args = [
    ...(respect ? ["-respect-parentheses"] : []), `-${name}`, outer,
    "(", "/in.png", `-${name}`, inner, ")", "-depth", "8", "-define", "png:color-type=6",
    "-write", "/out.miff", "-write", "/out.png",
    "-format", `%[${name}]|%[option:${name}]`, "-write", "info:", "/final.miff"
  ];
  const result = retained
    ? await runMagickCli(args, { filesystem: fs, cwd: "/" })
    : await runConvertCli(args, files);
  expect(result).toEqual({ exitCode: 0, stdout: `${value}|${value}`, stderr: "" });
  for (const path of ["/out.miff", "/out.png", "/final.miff"]) {
    const output = retained ? await readFuseFile(fs, path) : files.get(path)!;
    const expected = path.endsWith(".png") && !respect ? rounded : value.split(",").map(Number);
    expect(readImageMetadata(output).chromaticity, path).toMatchObject({ [name]: expected });
    expect(decodeImage(output).data, path).toEqual(decodeImage(input).data);
  }
});
