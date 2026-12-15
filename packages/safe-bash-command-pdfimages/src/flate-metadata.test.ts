import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfFileSource, PdfRetainedDecodedImage, cosDict, cosName, cosNumber, cosStream, dictSet } from "@poe-code/pdf-ast";
import { deflateSync } from "node:zlib";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdfimagesCommand } from "./index.js";

vi.mock("@poe-code/pdf-ast", () => vi.importActual("../../pdf-ast/src/index.js"));

it("lists repeated Flate images and masks identically without retaining their compressed streams", async () => {
  const doc = PdfDocument.create(), page = doc.addPage();
  const samples = Uint8Array.from({ length: 8192 }, (_, i) => (i * 71 + Math.floor(i / 256)) % 256);
  const dict = () => cosDict({ Subtype: cosName("Image"), Width: cosNumber(128), Height: cosNumber(64),
    BitsPerComponent: cosNumber(8), ColorSpace: cosName("DeviceGray"), Filter: cosName("FlateDecode") });
  const mask = doc.cos.allocateObject(cosStream(dict(), deflateSync(samples)));
  const imageDict = dict(); dictSet(imageDict, "SMask", mask);
  const image = doc.cos.allocateObject(cosStream(imageDict, deflateSync(samples)));
  dictSet(page.pageDict, "Resources", cosDict({ XObject: cosDict({ I: image }) }));
  dictSet(page.pageDict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode("/I Do /I Do"))));
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", doc.save());
  const originalOpen = PdfRetainedDecodedImage.open;
  const staged = vi.spyOn(PdfFileSource, "fromStream");
  let copies = 0, opened = 0, optimized = false;
  const open = vi.spyOn(PdfRetainedDecodedImage, "open").mockImplementation(async (document, occurrence, storage, options) => {
    const before = staged.mock.calls.length;
    const result = await originalOpen.call(PdfRetainedDecodedImage, document, occurrence, storage,
      optimized ? options : { ...options, metadataOnly: false });
    copies += staged.mock.calls.length - before; opened++;
    return result;
  });
  try {
    const listings: string[] = [];
    for (const skipCopies of [false, true]) {
      optimized = skipCopies; copies = 0; opened = 0;
      let stdout = "", stderr = "";
      const args = createCommandArguments(["-list", "in.pdf"]);
      const result = await createPdfimagesCommand().execute({ command: "pdfimages", args: args.args, argumentValues: args,
        fs, cwd: "/", env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      expect(opened).toBe(4);
      expect(copies).toBe(skipCopies ? 0 : 4);
      expect(stdout.trimEnd().split("\n")).toHaveLength(6);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
      listings.push(stdout);
    }
    expect(listings[1]).toBe(listings[0]);
  } finally { open.mockRestore(); staged.mockRestore(); await fs.destroy(); }
});
