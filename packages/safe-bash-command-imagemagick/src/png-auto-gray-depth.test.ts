import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { decodePngImage } from "@poe-code/image-ast";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/gray16-subbyte.png", import.meta.url)));
const native = new Map([1, 2, 4, 8].map(depth => [depth, new Uint8Array(readFileSync(new URL(`./fixtures/png-gray-depth/depth${depth}.png`, import.meta.url)))]));
const reducible = new Uint8Array(readFileSync(new URL("./fixtures/png-gray-depth/reducible16.png", import.meta.url)));
const precise = new Uint8Array(readFileSync(new URL("./fixtures/png-gray-depth/precise16.png", import.meta.url)));
const cases: { name: string; args: string[]; depth: number; color: number; reference: Uint8Array; source?: Uint8Array; write?: boolean; frames?: boolean }[] = [
  ...[reducible, precise].flatMap((source, index) => [
    { name: `${index ? "precise" : "reducible"} gray16 default`, args: [], depth: index ? 16 : 8, color: 0, source, reference: source },
    { name: `${index ? "precise" : "reducible"} gray16 forced gray`, args: ["-define", "png:color-type=0"], depth: index ? 16 : 8, color: 0, source, reference: source },
    { name: `${index ? "precise" : "reducible"} gray16 explicit 16`, args: ["-define", "png:bit-depth=16"], depth: 16, color: 0, source, reference: source },
    { name: `${index ? "precise" : "reducible"} gray16 explicit 8`, args: ["-depth", "8"], depth: 8, color: 0, source, reference: reducible },
  ]),
  { name: "unchanged gray16", args: [], depth: 16, color: 0, reference: input },
  ...[1, 2, 4, 8].flatMap(depth => [
    { name: `automatic depth ${depth}`, args: ["-depth", String(depth)], depth, color: 0, reference: native.get(depth)! },
    { name: `explicit depth ${depth}`, args: ["-depth", String(depth), "-define", `png:bit-depth=${depth}`], depth, color: 0, reference: native.get(depth)! },
  ]),
  { name: "unchanged gray8", args: [], depth: 8, color: 0, source: native.get(8)!, reference: native.get(8)! },
  { name: "intermediate write", args: ["-depth", "2"], depth: 2, color: 0, reference: native.get(2)!, write: true },
  { name: "multiple frames", args: ["-depth", "2"], depth: 2, color: 0, reference: native.get(2)!, frames: true },
  { name: "explicit 8-bit override", args: ["-depth", "2", "-define", "png:bit-depth=8"], depth: 8, color: 0, reference: native.get(2)! },
  { name: "explicit 16-bit override", args: ["-depth", "2", "-define", "png:bit-depth=16"], depth: 16, color: 0, reference: native.get(2)! },
  { name: "explicit RGB output", args: ["-depth", "2", "-define", "png:color-type=2"], depth: 8, color: 2, reference: native.get(2)! },
];

for (const mode of ["command", "retained", "buffered", "sync"] as const) {
  it.each(cases)(`${mode}: $name`, async ({ args, depth, color, reference, source = input, write, frames }) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map([["/input.png", source.slice()]]);
    await writeFuseFile(fs, "/input.png", source);
    const argv = ["/input.png", ...(frames ? ["/input.png"] : []), ...args, ...(write ? ["-write", "/write.png"] : []), "/out.png"];
    const argumentValues = createCommandArguments(argv);
    let stderr = "";
    const result = mode === "command" ? await createMagickCommand().execute({
      command: "magick", args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    }) : mode === "sync" ? runMagickCliSync(argv, files)
      : await runMagickCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
    expect(result.exitCode).toBe(0);
    expect("stderr" in result ? result.stderr : stderr).toBe("");
    for (const path of frames ? ["/out-0.png", "/out-1.png"] : write ? ["/write.png", "/out.png"] : ["/out.png"]) {
      const output = mode === "command" || mode === "retained" ? await readFuseFile(fs, path) : files.get(path)!;
      expect([output[24], output[25]]).toEqual([depth, color]);
      const actual = decodePngImage(output), expected = decodePngImage(reference);
      expect(Buffer.from((actual.data16 ?? Uint16Array.from(actual.data, value => value * 257)).buffer))
        .toEqual(Buffer.from((expected.data16 ?? Uint16Array.from(expected.data, value => value * 257)).buffer));
    }
    expect(mode === "command" || mode === "retained" ? await readFuseFile(fs, "/input.png") : files.get("/input.png")).toEqual(source);
  });
}
