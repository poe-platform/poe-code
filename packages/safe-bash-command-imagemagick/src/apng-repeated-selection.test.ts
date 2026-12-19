import { deflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { makeChunk, PNG_SIGNATURE } from "../tests/png-chunk.js";
import { runConvertCli, runConvertCliSync } from "./index.js";

const red = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACGFjVEwAAAABAAAAALQt6aAAAAAaZmNUTAAAAAAAAAABAAAAAQAAAAAAAAAAAAcAZAAAl3YjWgAAAA1JREFUeJxj+M/A8B8ABQAB/4mZPR0AAAAASUVORK5CYII=", "base64");

it.each(["sync", "buffered", "retained"] as const)("keeps both copies of a single APNG frame after depth 8 (%s)", async mode => {
  const files = new Map<string, Uint8Array>([["/in.png", red]]);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.png", red);
  const args = ["APNG:/in.png[0,0]", "-depth", "8", "rgba:/out"];
  const result = mode === "sync" ? runConvertCliSync(args, files)
    : await runConvertCli(args, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(Array.from(mode === "retained" ? await readFuseFile(fs, "/out") : files.get("/out")!))
    .toEqual([255, 0, 0, 255, 255, 0, 0, 255]);
});

const colors = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255]];
const delays = [7, 11, 19, 31];

function animation(depth: number): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1); header.writeUInt32BE(1, 4); header[8] = depth; header[9] = 6;
  const control = Buffer.alloc(8);
  control.writeUInt32BE(colors.length); control.writeUInt32BE(2, 4);
  const chunks = [PNG_SIGNATURE, makeChunk("IHDR", header), makeChunk("acTL", control)];
  let sequence = 0;
  for (const [page, color] of colors.entries()) {
    const frame = Buffer.alloc(26);
    frame.writeUInt32BE(sequence++); frame.writeUInt32BE(1, 4); frame.writeUInt32BE(1, 8);
    frame.writeUInt16BE(delays[page]!, 20); frame.writeUInt16BE(100, 22);
    chunks.push(makeChunk("fcTL", frame));
    const pixels = Buffer.from([0, ...color.flatMap(value => depth === 16 ? [value, value] : [value])]);
    const encoded = deflateSync(pixels);
    if (page === 0) chunks.push(makeChunk("IDAT", encoded));
    else {
      const data = Buffer.alloc(encoded.length + 4);
      data.writeUInt32BE(sequence++); data.set(encoded, 4);
      chunks.push(makeChunk("fdAT", data));
    }
  }
  return Buffer.concat([...chunks, makeChunk("IEND", new Uint8Array())]);
}

for (const retained of [false, true]) for (const inputDepth of [8, 16]) for (const outputDepth of [8, 16]) {
  it.each([{ pages: [3, 1, 3] }, { pages: [3, 1] }])(`preserves APNG selection $pages pixels and delays (retained=${retained}, depth=${inputDepth}→${outputDepth})`, async ({ pages }) => {
    const bytes = animation(inputDepth), files = new Map([["/in.png", bytes]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.png", bytes);
    const result = await runConvertCli([
      `APNG:/in.png[${pages.join(",")}]`, "-depth", String(outputDepth), "-endian", "MSB",
      "-write", "rgba:/out", "-format", "%T;", "info:"
    ], retained ? { filesystem: fs, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: pages.map(page => `${delays[page]};`).join("") });
    const output = retained ? await readFuseFile(fs, "/out") : files.get("/out")!;
    expect(Array.from(output)).toEqual(pages.flatMap(page => colors[page]!.flatMap(value => outputDepth === 16 ? [value, value] : [value])));
  });
}
