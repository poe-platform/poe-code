import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, decodePng, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdfimagesCommand, runPdfimagesCli, runPdfimagesCliSync } from "./index.js";

const bits = [0xf0, 0xf0, 0x0f, 0x0f];
const blackFirst = [0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 0, 255, 255, 255, 255,
  255, 255, 255, 255, 0, 0, 0, 0, 255, 255, 255, 255, 0, 0, 0, 0];

for (const mode of ["buffered", "sync", "retained"] as const) {
  for (const inline of [false, true]) {
    it.each(["pbm", "png", "tif"])(`${mode} extracts stencil bits independently of Decode (inline=${inline}, %s)`, async format => {
      const doc = PdfDocument.create();
      for (const stencil of [true, false]) {
        for (const decode of [undefined, [0, 1], [1, 0]]) {
          const page = doc.addPage([8, 4]);
          if (inline) {
            const prefix = `BI /W 8 /H 4 /BPC 1 ${stencil ? "/IM true" : "/CS /G"}${decode ? ` /D [${decode.join(" ")}]` : ""} ID `;
            dictSet(page.pageDict, "Contents", doc.cos.allocateObject(cosStream(new Uint8Array([
              ...new TextEncoder().encode(prefix), ...bits, ...new TextEncoder().encode(" EI"),
            ]), { compress: false })));
          } else {
            const image = doc.cos.allocateObject(cosStream(new Uint8Array(bits), { compress: false, dict: cosDict({
              Subtype: cosName("Image"), Width: cosNumber(8), Height: cosNumber(4), BitsPerComponent: cosNumber(1),
              ...(stencil ? { ImageMask: { kind: "boolean" as const, value: true } } : { ColorSpace: cosName("DeviceGray") }),
              ...(decode ? { Decode: cosArray(decode.map(value => cosNumber(value))) } : {}),
            }) }));
            dictSet(page.getResourcesDict(), "XObject", cosDict({ I: image }));
            page.setRawContentStream("/I Do");
          }
        }
      }
      const input = doc.save();
      const argv = [...(format === "pbm" ? [] : [format === "png" ? "-png" : "-tiff"]), "in.pdf", "out"];
      const files = new Map([["in.pdf", input]]);
      if (mode === "retained") {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/in.pdf", input);
        const args = createCommandArguments(argv);
        let stderr = "";
        const result = await createPdfimagesCommand().execute({
          command: "pdfimages", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { write: async () => {} }, stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
        });
        expect({ ...result, stderr }).toEqual({ exitCode: 0, stderr: "" });
        for (let i = 0; i < 6; i++) files.set(`out-00${i}.${format}`, await readFuseFile(fs, `/out-00${i}.${format}`));
        expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      } else {
        const run = mode === "sync" ? runPdfimagesCliSync : runPdfimagesCli;
        expect(await run(argv, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      }
      for (let i = 0; i < 6; i++) {
        const output = files.get(`out-00${i}.${format}`)!;
        const expected = i < 3 || i === 5 ? blackFirst : blackFirst.map(value => 255 - value);
        if (format === "pbm") {
          expect(output).toEqual(new Uint8Array([...new TextEncoder().encode("P4\n8 4\n"),
            ...(i < 3 || i === 5 ? bits : bits.map(value => value ^ 255))]));
        } else if (format === "png") {
          const bitmap = decodePng(output);
          expect([bitmap.width, bitmap.height]).toEqual([8, 4]);
          expect([...bitmap.data.filter((_, index) => index % 4 === 0)]).toEqual(expected);
          expect([...bitmap.data.filter((_, index) => index % 4 === 3)]).toEqual(Array(32).fill(255));
        } else {
          const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
          const ifd = view.getUint32(4, true), tags = new Map<number, number>();
          for (let tag = 0; tag < view.getUint16(ifd, true); tag++) {
            const entry = ifd + 2 + tag * 12;
            tags.set(view.getUint16(entry, true), view.getUint32(entry + 8, true));
          }
          expect(tags.get(259)).toBe(1); // Uncompressed strip.
          const strip = output.subarray(tags.get(273)!, tags.get(273)! + tags.get(279)!);
          const samples = tags.get(277)!;
          const pixels = tags.get(258) === 1
            ? Array.from({ length: 32 }, (_, pixel) => strip[pixel >> 3]! & (128 >> (pixel & 7)) ? 255 : 0)
            : [...strip.filter((_, pixel) => pixel % samples === 0)];
          expect(tags.get(262)).toBe(samples === 1 ? 1 : 2); // BlackIsZero or RGB.
          expect(pixels).toEqual(expected);
        }
      }
    });
  }
}
