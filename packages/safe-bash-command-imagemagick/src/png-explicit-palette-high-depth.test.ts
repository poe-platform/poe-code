import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// GhostPDL aa5e4d93b223eb4193e3d846a53cf0182aa8752e, libpng/contrib/testpngs.
// SHA256: 5b7b3179a4ad997f1d12ae020cb28536d89e71086118bd93e5774cd2de14e236.
const source = new Uint8Array(readFileSync(new URL("../../image-ast/src/fixtures/gray-16-1.8-tRNS.png", import.meta.url)));
const image = decodeImage(source);

for (const mode of ["command", "retained", "buffered", "sync"] as const)
for (const control of ["indexed", "storage depth", "depth", "colors", "png8", "ordinary"] as const)
it(`checks high-depth indexed PNG admission: ${mode}, ${control}`, async () => {
  const original = source.slice();
  const sentinel = new TextEncoder().encode("existing destination");
  const files = new Map<string, Uint8Array>([["/input.png", source], ["/output.png", sentinel]]);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
  const args = ["/input.png",
    ...(control === "storage depth" ? ["-define", "png:bit-depth=8"] : control === "depth" ? ["-depth", "8"] : control === "colors" ? ["-colors", "256"] : []),
    ...(control === "png8" || control === "ordinary" ? [] : ["-define", "png:color-type=3"]),
    control === "png8" ? "PNG8:/output.png" : "/output.png"];
  const argumentValues = createCommandArguments(args);
  let stderr = "";
  const result = mode === "command" ? await createMagickCommand().execute({
    command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }) : mode === "sync" ? runMagickCliSync(args, files)
    : await runMagickCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
  const output = mode === "command" || mode === "retained" ? await readFuseFile(fs, "/output.png") : files.get("/output.png")!;
  const error = "stderr" in result ? result.stderr : stderr;
  expect(files.get("/input.png")).toEqual(original);
  expect(await readFuseFile(fs, "/input.png")).toEqual(original);
  if (control === "indexed" || control === "storage depth") {
    expect(result.exitCode).toBe(1);
    expect(error).toContain("Cannot write PNG8 or color-type 3; colormap is NULL");
    expect(output).toEqual(sentinel);
  } else {
    expect(result.exitCode).toBe(0);
    expect(error).toBe("");
    const decoded = decodeImage(output);
    expect([decoded.width, decoded.height]).toEqual([256, 256]);
    if (control === "ordinary") expect(decoded.data16).toEqual(image.data16);
    else {
      expect(output[25]).toBe(3);
      expect(decoded.pngPalette!.bytes.length).toBeLessThanOrEqual(768);
      if (control === "depth") expect(decoded.data).toEqual(Uint8Array.from(image.data16!, value => Math.round(value / 257)));
    }
  }
});
