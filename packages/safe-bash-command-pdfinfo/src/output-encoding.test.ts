import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosString, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createPdfinfoCommand, createPdfdetachCommand, inspectPdfBytes, runPdfdetachCliSync } from "./index.js";

// Symbol/ZapfDingbats recorded with Poppler 26.09.0; UCS-2 is big-endian
// BMP code points without a BOM, omitting unrepresentable supplementary points.
const title = "é Αα ∀ ✁✂ 😀";
for (const [encoding, hex] of [
  ["UCS-2", "00e90020039103b1002022000020270127020020"],
  ["Symbol", "20416120222020"],
  ["ZapfDingbats", "202020212220"],
  ["Latin1", "e920202020"],
  ["UTF-8", Buffer.from(title).toString("hex")],
] as const) {
  for (const command of ["pdfinfo", "pdfdetach"] as const) {
    it(`${command} emits ${encoding} value bytes while preserving ASCII framing`, async () => {
      const doc = PdfDocument.create(); doc.addPage(); doc.setMetadata({ title });
      const payload = doc.cos.allocateObject(cosStream(cosDict({ Type: cosName("EmbeddedFile") }), new Uint8Array([42])));
      const name = cosString(new Uint8Array([0xfe, 0xff, ...Buffer.from(title, "utf16le").swap16()]));
      const spec = cosDict({ Type: cosName("Filespec"), F: name, UF: name, EF: cosDict({ F: payload }) });
      dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray([cosString("key"), spec]) }) }));
      const input = doc.save(), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.pdf", input);
      const args = ["-enc", encoding, ...(command === "pdfdetach" ? ["-list"] : []), "in.pdf"];
      const chunks: Uint8Array[] = [];
      const result = await (command === "pdfinfo" ? createPdfinfoCommand() : createPdfdetachCommand()).execute({
        command, args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      const prefix = command === "pdfinfo" ? "Title:           " : "1 embedded files\n1: ";
      const expected = Buffer.concat([Buffer.from(prefix), Buffer.from(hex, "hex"), Buffer.from("\n")]);
      assert.deepEqual(Buffer.concat(chunks).subarray(0, expected.length), expected);
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
      const buffered = command === "pdfinfo" ? inspectPdfBytes(input, args) : runPdfdetachCliSync(args, new Map([["in.pdf", input]]));
      assert.equal(buffered.exitCode, 0); assert.equal(buffered.stderr, "");
      assert.deepEqual(Buffer.from(buffered.stdoutBytes ?? new TextEncoder().encode(buffered.stdout)).subarray(0, expected.length), expected);
    });
  }
}
