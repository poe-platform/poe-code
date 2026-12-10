import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdfimagesCommand, runPdfimagesCli, runPdfimagesCliSync } from "./index.js";

for (const mode of ["buffered", "sync", "retained"] as const) {
  for (const flag of ["-png", "-tiff", "-all"]) {
    it(`${mode} preserves gray and bilevel samples with ${flag}`, async () => {
      const doc = PdfDocument.create(), page = doc.addPage([72, 72]);
      const gray = [0, 32, 64, 96, 128, 160, 192, 224, 255, 255, 224, 192, 160, 128, 96, 64, 32, 0];
      const packed = [0x55, 0x80, 0xaa, 0x00];
      const mono = Array.from({ length: 18 }, (_, i) => (packed[Math.floor(i / 9) * 2 + Math.floor(i % 9 / 8)]! >> (7 - i % 9 % 8) & 1) * 255);
      const image = (bits: number, samples: number[], stencil = false, decode?: number[]) => doc.cos.allocateObject(cosStream(Uint8Array.from(samples), {
        dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(9), Height: cosNumber(2),
          BitsPerComponent: cosNumber(bits), ...(stencil ? { ImageMask: { kind: "boolean" as const, value: true } } : { ColorSpace: cosName("DeviceGray") }),
          ...(decode ? { Decode: cosArray(decode.map(value => doc.cos.allocateObject(cosNumber(value)))) } : {}),
        }), compress: false,
      }));
      const refs = [image(8, gray), image(1, packed), image(1, packed, false, [1, 0]), image(1, packed, true)];
      const soft = image(8, gray);
      refs.push(doc.cos.allocateObject(cosStream(new Uint8Array(54).fill(120), { dict: cosDict({
        Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(9), Height: cosNumber(2),
        BitsPerComponent: cosNumber(8), ColorSpace: cosName("DeviceRGB"), SMask: soft,
      }), compress: false })));
      refs.push(image(1, packed, false, [0.25, 0.75]), image(1, packed, false, [0.5, 0.5]));
      page.setRawContentStream(refs.map(ref => `q 9 0 0 2 0 0 cm /${page.ensureXObjectResource(ref)} Do Q`).join(" "));
      const argv = [flag, "in.pdf", "out"], ext = flag === "-tiff" ? "tif" : "png";
      const files = new Map([["in.pdf", doc.save()]]);
      if (mode === "retained") {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/tmp");
        await writeFuseFile(fs, "/in.pdf", files.get("in.pdf")!);
        const args = createCommandArguments(argv);
        let stderr = "";
        const result = await createPdfimagesCommand().execute({ command: "pdfimages", args: args.args, argumentValues: args, cwd: "/", env: {}, fs: fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { write: async () => {} }, stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
        });
        expect(stderr).toBe("");
        expect(result.exitCode).toBe(0);
        for (let i = 0; i < 8; i++) files.set(`out-${String(i).padStart(3, "0")}.${ext}`, await readFuseFile(fs, `/out-${String(i).padStart(3, "0")}.${ext}`));
      } else {
        const run = mode === "sync" ? runPdfimagesCliSync : runPdfimagesCli;
        expect((await run(argv, files)).exitCode).toBe(0);
      }
      for (const [i, expected] of [gray, mono, mono.map(v => 255 - v), mono.map(v => 255 - v), Array<number>(18).fill(120), gray, mono.map(v => v ? 191 : 64), Array<number>(18).fill(128)].entries()) {
        const output = files.get(`out-${String(i).padStart(3, "0")}.${ext}`)!;
        const bits = i >= 1 && i <= 3 ? 1 : 8, rgb = i === 4;
        if (ext === "png") {
          expect([output[24], output[25]], `image ${i}`).toEqual([bits, rgb ? 2 : 0]);
          const decoded = decodePng(output);
          expect(Array.from(decoded.data.filter((_, at) => at % 4 === 0))).toEqual(expected);
        } else {
          const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
          const ifd = view.getUint32(4, true), tags = new Map<number, number>();
          for (let j = 0; j < view.getUint16(ifd, true); j++) {
            const at = ifd + 2 + j * 12;
            tags.set(view.getUint16(at, true), view.getUint32(at + 8, true));
          }
          expect([rgb ? view.getUint16(tags.get(258)!, true) : tags.get(258), tags.get(262), tags.get(277)], `image ${i}`).toEqual([bits, rgb ? 2 : 1, rgb ? 3 : 1]);
          const strip = output.subarray(tags.get(273)!, tags.get(273)! + tags.get(279)!);
          expect(strip.length).toBe(bits === 1 ? 4 : rgb ? 54 : 18);
          expect(Array.from({ length: 18 }, (_, at) => bits === 1 ? (strip[Math.floor(at / 9) * 2 + Math.floor(at % 9 / 8)]! >> (7 - at % 9 % 8) & 1) * 255 : strip[at * (rgb ? 3 : 1)])).toEqual(expected);
        }
      }
    });
  }
}
