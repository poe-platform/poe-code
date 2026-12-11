import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

import { decodePngImage } from "@poe-code/image-ast";
import { runMagickCliSync } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/gray16-subbyte.png", import.meta.url)));
const native = new Map([1, 2, 4, 8].map(depth => [depth, new Uint8Array(readFileSync(new URL(`./fixtures/png-gray-depth/depth${depth}.png`, import.meta.url)))]));
const reducible = new Uint8Array(readFileSync(new URL("./fixtures/png-gray-depth/reducible16.png", import.meta.url)));
const precise = new Uint8Array(readFileSync(new URL("./fixtures/png-gray-depth/precise16.png", import.meta.url)));
const cases: { name: string; args: string[]; depth: number; color: number; reference: Uint8Array; source?: Uint8Array; write?: boolean; frames?: boolean }[] = [
  ...[reducible, precise].flatMap((source, index) => [
    { name: `${index ? "precise" : "reducible"} gray16 default`, args: [], depth: index ? 16 : 8, color: 0, source, reference: source },
    { name: `${index ? "precise" : "reducible"} gray16 explicit 16`, args: ["-define", "png:bit-depth=16"], depth: 16, color: 0, source, reference: source },
    { name: `${index ? "precise" : "reducible"} gray16 explicit 8`, args: ["-depth", "8"], depth: 8, color: 0, source, reference: reducible },
  ]),
  { name: "unchanged gray16", args: [], depth: 16, color: 0, reference: input },
  ...[1, 2, 4, 8].map(depth => ({ name: `automatic depth ${depth}`, args: ["-depth", String(depth)], depth, color: 0, reference: native.get(depth)! })),
  { name: "intermediate write", args: ["-depth", "2"], depth: 2, color: 0, reference: native.get(2)!, write: true },
  { name: "multiple frames", args: ["-depth", "2"], depth: 2, color: 0, reference: native.get(2)!, frames: true },
  { name: "explicit 8-bit override", args: ["-depth", "2", "-define", "png:bit-depth=8"], depth: 8, color: 0, reference: native.get(2)! },
  { name: "explicit 16-bit override", args: ["-depth", "2", "-define", "png:bit-depth=16"], depth: 16, color: 0, reference: native.get(2)! },
  { name: "explicit RGB output", args: ["-depth", "2", "-define", "png:color-type=2"], depth: 8, color: 2, reference: native.get(2)! },
];

  it.each(cases)(`sync: $name`, async ({ args, depth, color, reference, source = input, write, frames }) => {

    const files = new Map([["/input.png", source.slice()]]);

    const argv = ["/input.png", ...(frames ? ["/input.png"] : []), ...args, ...(write ? ["-write", "/write.png"] : []), "/out.png"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    for (const path of frames ? ["/out-0.png", "/out-1.png"] : write ? ["/write.png", "/out.png"] : ["/out.png"]) {
      const output = files.get(path)!;
      expect([output[24], output[25]]).toEqual([depth, color]);
      const actual = decodePngImage(output), expected = decodePngImage(reference);
      expect(Buffer.from((actual.data16 ?? Uint16Array.from(actual.data, value => value * 257)).buffer))
        .toEqual(Buffer.from((expected.data16 ?? Uint16Array.from(expected.data, value => value * 257)).buffer));
    }
    expect(files.get("/input.png")).toEqual(source);
  });
