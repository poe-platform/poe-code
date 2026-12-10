import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdfimagesCommand, runPdfimagesCli, runPdfimagesCliSync } from "./index.js";

for (const mode of ["buffered", "sync", "retained"] as const) {
  for (const flags of [["-tiff"], ["-all"], ["-png", "-tiff"], ["-png"], []]) {
    it(`${mode} extracts CMYK with ${flags.join(" ") || "default"}`, async () => {
      const doc = PdfDocument.create(), page = doc.addPage([72, 72]);
      const samples = Uint8Array.from([0, 32, 64, 96, 128, 160, 192, 224, 255, 0, 255, 0, 10, 20, 30, 40]);
      const commands: string[] = [];
      for (const inverted of [false, true]) {
        const ref = doc.cos.allocateObject(cosStream(samples, { dict: cosDict({
          Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(2), Height: cosNumber(2),
          BitsPerComponent: cosNumber(8), ColorSpace: cosName("DeviceCMYK"),
          ...(inverted ? { Decode: cosArray([1, 0, 1, 0, 1, 0, 1, 0].map(value => cosNumber(value))) } : {}),
        }), compress: inverted }));
        commands.push(`q 2 0 0 2 0 0 cm /${page.ensureXObjectResource(ref)} Do Q`);
      }
      commands.push(`q 2 0 0 2 0 0 cm BI /W 2 /H 2 /BPC 8 /CS /CMYK ID ${String.fromCharCode(...samples)} EI Q`);
      page.setRawContentStream(Uint8Array.from(commands.join(" "), char => char.charCodeAt(0)));
      const tiff = flags.includes("-tiff") || flags.includes("-all");
      const ext = tiff ? "tif" : flags.includes("-png") ? "png" : "ppm";
      const argv = [...flags, "in.pdf", "out"], files = new Map([["in.pdf", doc.save()]]);
      if (mode === "retained") {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/tmp"); await writeFuseFile(fs, "/in.pdf", files.get("in.pdf")!);
        const args = createCommandArguments(argv);
        const result = await createPdfimagesCommand().execute({ command: "pdfimages", args: args.args, argumentValues: args, cwd: "/", env: {}, fs: fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { write: async () => {} }, stderr: { write: async () => {} },
        });
        expect(result.exitCode).toBe(0);
        for (let i = 0; i < 3; i++) files.set(`out-00${i}.${ext}`, await readFuseFile(fs, `/out-00${i}.${ext}`));
      } else expect((await (mode === "sync" ? runPdfimagesCliSync : runPdfimagesCli)(argv, files)).exitCode).toBe(0);
      for (let i = 0; i < 3; i++) {
        const output = files.get(`out-00${i}.${ext}`);
        expect(output).toBeDefined();
        if (!tiff) {
          if (ext === "png") expect(decodePng(output!).data.filter((_, at) => at % 4 === 3)).toEqual(new Uint8Array(4).fill(255));
          else expect(new TextDecoder().decode(output!.subarray(0, 2))).toBe("P6");
          continue;
        }
        const view = new DataView(output!.buffer, output!.byteOffset, output!.byteLength);
        const ifd = view.getUint32(4, true), tags = new Map<number, number>();
        for (let j = 0; j < view.getUint16(ifd, true); j++) {
          const at = ifd + 2 + j * 12;
          tags.set(view.getUint16(at, true), view.getUint32(at + 8, true));
        }
        expect(tags.get(262)).toBe(5); // Separated (CMYK), with default InkSet = CMYK.
        expect(tags.get(277)).toBe(4);
        expect(Array.from({ length: 4 }, (_, channel) => view.getUint16(tags.get(258)! + channel * 2, true))).toEqual([8, 8, 8, 8]);
        expect(output!.subarray(tags.get(273)!, tags.get(273)! + tags.get(279)!)).toEqual(i === 1 ? samples.map(v => 255 - v) : samples);
      }
    });
  }
}
