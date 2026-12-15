import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftocairoCommand, runPdftocairoCli, runPdftocairoCliSync, createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync } from "./index.js";

for (const [command, createCommand, runCli, runCliSync] of [
  ["pdftoppm", createPdftoppmCommand, runPdftoppmCli, runPdftoppmCliSync],
  ["pdftocairo", createPdftocairoCommand, runPdftocairoCli, runPdftocairoCliSync],
] as const) for (const compression of ["none", "packbits", "deflate", "lzw"]) {
  it.each(["buffered", "sync", "retained"])(`${command} writes bilevel TIFF with ${compression} compression (%s)`, async path => {
    const doc = PdfDocument.create();
    const page = doc.addPage([13, 3]);
    page.drawRect({ x: 0, y: 0, width: 6, height: 3, fill: { r: command === "pdftocairo" ? 1 : 0, g: 0, b: 0 } });
    const argv = ["-mono", "-tiff", "-tiffcompression", compression, "-r", "72", "-singlefile", "in.pdf", "out"];
    let output: Uint8Array;
    if (path === "retained") {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/tmp");
      await writeFuseFile(fs, "/in.pdf", doc.save());
      const args = createCommandArguments(argv);
      const result = await createCommand().execute({ command, args: args.args, argumentValues: args, cwd: "/", env: {}, fs: fs, stdin: (async function* () {})(), signal: new AbortController().signal, stdout: { write: async () => {} }, stderr: { write: async () => {} } });
      expect(result.exitCode).toBe(0);
      output = await readFuseFile(fs, "/out.tif");
    } else {
      const files = new Map([["in.pdf", doc.save()]]);
      const run = path === "sync" ? runCliSync : runCli;
      expect((await run(argv, files)).exitCode).toBe(0);
      output = files.get("out.tif")!;
    }
    const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
    const ifd = view.getUint32(4, true), tags = new Map<number, number>();
    for (let i = 0; i < view.getUint16(ifd, true); i++) {
      const at = ifd + 2 + i * 12;
      tags.set(view.getUint16(at, true), view.getUint32(at + 8, true));
    }
    expect([tags.get(258), tags.get(262), tags.get(277)]).toEqual([1, 1, 1]);
    expect([tags.get(256), tags.get(257), tags.get(296)]).toEqual([13, 3, 2]);
    for (const tag of [282, 283]) {
      const offset = tags.get(tag)!;
      expect(view.getUint32(offset, true) / view.getUint32(offset + 4, true)).toBe(72);
    }
    const strip = output.subarray(tags.get(273)!, tags.get(273)! + tags.get(279)!);
    // MSB first, black=0, white=1, each 13-pixel row padded to two bytes.
    if (compression === "none") expect(Array.from(strip)).toEqual([3, 248, 3, 248, 3, 248]);
    expect(tags.get(259)).toBe({ none: 1, packbits: 32773, deflate: 8, lzw: 5 }[compression]);
  });
}
