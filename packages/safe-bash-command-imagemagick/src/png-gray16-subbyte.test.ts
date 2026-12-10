import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { decodePngImage } from "@poe-code/image-ast";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// ArtifexSoftware/ghostpdl aa5e4d93b223eb4193e3d846a53cf0182aa8752e,
// libpng/contrib/testpngs/gray-16-1.8-tRNS.png (opaque, all 65,536 gray samples).
const input = readFileSync(new URL("./fixtures/gray16-subbyte.png", import.meta.url));
// Native ImageMagick: input -depth N -define png:bit-depth=N output.png;
// hash decoded eight-bit RGBA. Plain definitions are not a native pixel oracle.
const nativeHashes = {
  1: "2a8e8d080370d156d555c6d451ba9bb6e43e6c6d6b7fb96b276df7500d6a62b1",
  2: "d0146e97af4f39a8f267ddd0f37807b7f80e2344c0109d4a45a4d8df2f19eb09",
  4: "265f1a9d74d3477af98d60176ea399ff5d1576271ff4b490cca34f8ab8d9ce7c"
};

for (const mode of ["command", "retained", "buffered", "sync"] as const)
for (const depth of [1, 2, 4] as const)
for (const write of [false, true])
for (const control of ["plain", "depth", "gray8"] as const)
it(`writes gray16 at depth ${depth}: ${mode}, intermediate=${write}, ${control}`, async () => {
  const sentinel = Buffer.from("existing destination");
  const files = new Map<string, Uint8Array>([["/input.png", input], ["/output.png", sentinel]]);
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
  const argv = ["/input.png", "-regard-warnings", ...(control === "plain" ? [] : ["-depth", control === "gray8" ? "8" : String(depth)]), "-define", `png:bit-depth=${depth}`, ...(write ? ["-write", "/output.png", "null:"] : ["/output.png"])];
  const argumentValues = createCommandArguments(argv);
  let stderr = "";
  const result = mode === "command" ? await createMagickCommand().execute({
    command: "magick", args: argumentValues.args, argumentValues, fs: filesystem, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }) : mode === "sync" ? runMagickCliSync(argv, files)
    : await runMagickCli(argv, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
  expect(result.exitCode).toBe(control === "gray8" && !write ? 1 : 0);
  expect("stderr" in result ? result.stderr : stderr).toBe(control === "gray8" ? "magick: Cannot write image with defined png:bit-depth or png:color-type\n" : "");
  const output = mode === "command" || mode === "retained" ? await readFuseFile(filesystem, "/output.png") : files.get("/output.png")!;
  expect(Array.from(output.subarray(24, 26))).toEqual([control === "gray8" ? 8 : depth, 0]);
  const decoded = decodePngImage(output);
  expect([decoded.width, decoded.height]).toEqual([256, 256]);
  if (control === "depth") expect(createHash("sha256").update(decoded.data).digest("hex")).toBe(nativeHashes[depth]);
  else {
    const source = decodePngImage(input).data;
    const expected = control === "gray8" ? Uint8Array.from(decodePngImage(input).data16!, value => Math.round(value / 257)) : Uint8Array.from(source, (value, i) => i % 4 === 3 ? 255 : Math.round(value * (2 ** depth - 1) / 255) * 255 / (2 ** depth - 1));
    expect(Buffer.from(decoded.data).equals(Buffer.from(expected))).toBe(true);
  }
  expect(Buffer.from(mode === "command" || mode === "retained" ? await readFuseFile(filesystem, "/input.png") : files.get("/input.png")!)).toEqual(input);
});
