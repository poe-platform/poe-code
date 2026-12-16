import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosDict, cosName, cosNumber, cosStream, decodePng } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdfimagesCommand } from "./index.js";

it.each(["gray-mode-0", "gray-mode-63", "cmyka"])("extracts decoded %s pixels with clean staging", async name => {
  const cmyk = name === "cmyka", width = cmyk ? 4 : 19, height = cmyk ? 3 : 13;
  const bytes = new Uint8Array(readFileSync(new URL(`../../pdf-ast/src/fixtures/jpx-coding-styles/${name}.j2k`, import.meta.url)));
  const doc = PdfDocument.create(), page = doc.addPage([width, height]);
  const image = doc.cos.allocateObject(cosStream(bytes, { compress: false, dict: cosDict({
    Subtype: cosName("Image"), Width: cosNumber(width), Height: cosNumber(height),
    Filter: cosName("JPXDecode"), ColorSpace: cosName(cmyk ? "DeviceCMYK" : "DeviceGray"),
    ...(cmyk ? { SMaskInData: cosNumber(1) } : {}),
  }) }));
  page.setRawContentStream(`/${page.ensureXObjectResource(image)} Do`);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", doc.save());
  const args = createCommandArguments([cmyk ? "-tiff" : "-png", "-print-filenames", "in.pdf", "out"]);
  let stdout = "", stderr = "";
  try {
    const result = await createPdfimagesCommand().execute({
      command: "pdfimages", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
      stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
    });
    const filename = `out-000.${cmyk ? "tif" : "png"}`;
    expect({ ...result, stdout, stderr }).toEqual({ exitCode: 0, stdout: filename + "\n", stderr: "" });
    const output = await readFuseFile(fs, "/" + filename);
    if (cmyk) {
      const view = new DataView(output.buffer, output.byteOffset, output.byteLength);
      const ifd = view.getUint32(4, true), tags = new Map<number, number>();
      for (let j = 0; j < view.getUint16(ifd, true); j++) {
        const at = ifd + 2 + j * 12;
        tags.set(view.getUint16(at, true), view.getUint32(at + 8, true));
      }
      expect([tags.get(256), tags.get(257), tags.get(262), tags.get(277)]).toEqual([4, 3, 5, 4]);
      const expected = Uint8Array.from({ length: 4 * 3 * 4 }, (_, at) => {
        const pixel = Math.floor(at / 4), x = pixel % 4, y = Math.floor(pixel / 4);
        return (x * 37 + y * 53 + (at % 4) * 29) % 256;
      });
      expect(output.subarray(tags.get(273)!, tags.get(273)! + tags.get(279)!)).toEqual(expected);
    } else {
      const decoded = decodePng(output);
      expect([decoded.width, decoded.height]).toEqual([width, height]);
      expect(decoded.data).toEqual(Uint8Array.from({ length: width * height * 4 }, (_, at) => {
        const pixel = Math.floor(at / 4), x = pixel % width, y = Math.floor(pixel / width);
        return at % 4 === 3 ? 255 : (x * 37 + y * 53 + x * y * 7) % 256;
      }));
    }
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pdf", filename, "scratch"].sort());
  } finally { await fs.destroy?.(); }
});
