import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdfimagesCommand, runPdfimagesCli } from "./index.js";

// Native pdfimages 24.02 and 26.12 agree on every RGB pixel in these fixtures.
const rgbRow = [237, 28, 36, 0, 166, 80, 46, 49, 146, 255, 255, 255];
const inkRow = [0, 255, 255, 0, 255, 0, 255, 0, 255, 255, 0, 0, 0, 0, 0, 0];
const rgbControl = [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255,
  0, 0, 0, 128, 128, 128, 255, 255, 0, 0, 255, 255, 12, 34, 56, 78, 90, 123, 200, 30, 80, 250, 100, 10];

for (const retained of [false, true]) for (const format of ["ppm", "png", "tiff", "all"]) {
  it.each(["cmyk", "uncompressed", "sixteen-bit", "decode-reversed", "rgb"])(
    `matches native %s ${format} pixels (retained=${retained})`, async name => {
      const input = new Uint8Array(readFileSync(new URL(`../../pdf-ast/src/fixtures/device-cmyk-images/${name}.pdf`, import.meta.url)));
      const tiff = format === "tiff" || format === "all" && name !== "rgb";
      const ext = tiff ? "tif" : format === "ppm" ? "ppm" : "png";
      const argv = [...(format === "ppm" ? [] : [`-${format}`]), "in.pdf", "out"];
      let output: Uint8Array;
      if (retained) {
        const fs = createMemoryFuseFileSystem();
        try {
          await mkdirFusePath(fs, "/scratch");
          await writeFuseFile(fs, "/in.pdf", input);
          const args = createCommandArguments(argv);
          let stderr = "";
          const result = await createPdfimagesCommand().execute({
            command: "pdfimages", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
            stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          expect({ ...result, stderr }).toEqual({ exitCode: 0, stderr: "" });
          output = await readFuseFile(fs, `/out-000.${ext}`);
          expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
        } finally { await fs.destroy?.(); }
      } else {
        const files = new Map([["in.pdf", input]]);
        expect(await runPdfimagesCli(argv, files)).toMatchObject({ exitCode: 0, stderr: "" });
        output = files.get(`out-000.${ext}`)!;
      }
      const rgb = new Uint8Array(name === "rgb" ? rgbControl : [...rgbRow, ...rgbRow, ...rgbRow]);
      if (tiff) {
        const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
        const ifd = view.getUint32(4, true), tags = new Map<number, number>();
        for (let i = 0; i < view.getUint16(ifd, true); i++) {
          const at = ifd + 2 + i * 12;
          tags.set(view.getUint16(at, true), view.getUint32(at + 8, true));
        }
        const cmyk = name !== "rgb";
        expect([tags.get(256), tags.get(257), tags.get(262), tags.get(277)]).toEqual([4, 3, cmyk ? 5 : 2, cmyk ? 4 : 3]);
        expect(output.subarray(tags.get(273)!, tags.get(273)! + tags.get(279)!))
          .toEqual(cmyk ? new Uint8Array([...inkRow, ...inkRow, ...inkRow]) : rgb);
      } else if (ext === "png") {
        const bitmap = decodePng(output);
        expect([bitmap.width, bitmap.height]).toEqual([4, 3]);
        expect(bitmap.data.filter((_, at) => at % 4 !== 3)).toEqual(rgb);
        expect(bitmap.data.filter((_, at) => at % 4 === 3)).toEqual(new Uint8Array(12).fill(255));
      } else {
        const header = new TextEncoder().encode("P6\n4 3\n255\n");
        expect(output).toEqual(new Uint8Array([...header, ...rgb]));
      }
    });
}
