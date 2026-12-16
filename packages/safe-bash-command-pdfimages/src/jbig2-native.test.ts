import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cosArray, cosDict, cosName, cosNull, cosNumber, cosStream, dictSet, PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdfimagesCommand, runPdfimagesCli } from "./index.js";

const encoded = new Uint8Array(readFileSync(new URL("../../pdf-ast/src/fixtures/jbig2-generic-stream.bin", import.meta.url)));
// Empty Huffman/refinement symbol dictionary (ISO/IEC 14492). Pixel decoding
// rejects these flags; listing and native export need only the original bytes.
const globals = Uint8Array.of(0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 10, 0x10, 3, 0, 0, 0, 0, 0, 0, 0, 0);

it.each([false, true])("lists and exports JBIG2 without decoding refinement globals (wrapped=%s)", async wrapped => {
  const doc = PdfDocument.create(), page = doc.addPage([64, 32]);
  const parameters = cosDict({ JBIG2Globals: doc.cos.allocateObject(cosStream(globals)) });
  const image = doc.cos.allocateObject(cosStream(wrapped ? new TextEncoder().encode(Buffer.from(encoded).toString("hex") + ">") : encoded, {
    compress: false, dict: cosDict({ Subtype: cosName("Image"), Width: cosNumber(64), Height: cosNumber(32),
      ColorSpace: cosName("DeviceGray"), BitsPerComponent: cosNumber(1),
      Filter: wrapped ? cosArray([cosName("ASCIIHexDecode"), cosName("JBIG2Decode")]) : cosName("JBIG2Decode"),
      DecodeParms: wrapped ? cosArray([cosNull(), parameters]) : parameters }),
  }));
  dictSet(page.getResourcesDict(), "XObject", cosDict({ Im: image }));
  page.setRawContentStream("q 64 0 0 32 0 0 cm /Im Do Q");
  for (const flag of ["-list", "-jbig2", "-all"]) {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", doc.save());
    const argv = [flag, "-print-filenames", "in.pdf", ...(flag === "-list" ? [] : ["out"])];
    const args = createCommandArguments(argv);
    const memoryBudget = new PdfMemoryBudget(128 * 1024 * 1024);
    let stdout = "", stderr = "";
    try {
      const result = await createPdfimagesCommand().execute({ command: "pdfimages", args: args.args, argumentValues: args,
        cwd: "/", env: { TMPDIR: "/scratch" }, fs, memoryBudget, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      expect({ ...result, stderr }).toEqual({ exitCode: 0, stderr: "" });
      if (flag === "-list") {
        expect(stdout).toBe("page   num  type   width height color comp bpc  enc interp  object ID x-ppi y-ppi size ratio\n"
          + "--------------------------------------------------------------------------------------------\n"
          + `   1     0 image      64    32  gray    1   1  jbig2  no         ${image.objectNumber}  0    72    72  ${wrapped ? "229B  89%" : "114B  45%"}\n`);
        expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pdf", "scratch"]);
      } else {
        expect(stdout).toBe("out-000.jb2e\n");
        expect(await readFuseFile(fs, "/out-000.jb2e")).toEqual(encoded);
        expect(await readFuseFile(fs, "/out-000.jb2g")).toEqual(globals);
      }
      const files = new Map([["in.pdf", doc.save()]]);
      expect(await runPdfimagesCli(argv, files)).toEqual({ ...result, stdout, stderr });
      if (flag === "-list") expect([...files.keys()]).toEqual(["in.pdf"]);
      else {
        expect(files.get("out-000.jb2e")).toEqual(encoded);
        expect(files.get("out-000.jb2g")).toEqual(globals);
      }
      expect(memoryBudget.liveBytes).toBe(0);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } finally { await fs.destroy(); }
  }
});
