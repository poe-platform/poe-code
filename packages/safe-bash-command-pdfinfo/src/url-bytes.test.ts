import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosString, dictSet } from "@poe-code/pdf-ast";
import { createPdfinfoCommand, inspectPdfBytes, runPdfinfoCli } from "./index.js";

// Original PDFium fixture at a84323421e94f484faca52dd9d027934eba42ab8:
// testing/resources/uri_action_nonascii.pdf; repaired adds empty page Resources.
for (const tail of ["input", "repaired", Buffer.from("a56f6374616cc76368617273", "hex"), Buffer.from("é中"), Buffer.from("plain"), Buffer.from("%A5octal%C7chars")]) {
  for (const encoding of [[], ["-enc", "UTF-8"], ["-enc", "Latin1"]]) {
    it(`preserves URI octets ${(typeof tail === "string" ? tail : tail.toString("hex"))} ${encoding.join(" ")}`, async () => {
      const uri = Buffer.concat([Buffer.from("https://example.com/"), typeof tail === "string" ? Buffer.from("a56f6374616cc76368617273", "hex") : tail]);
      const doc = PdfDocument.create();
      doc.addPage();
      const page = doc.addPage();
      dictSet(page.pageDict, "Annots", cosArray([cosDict({ A: cosDict({ S: cosName("URI"), URI: cosString(uri) }) })]));
      const bytes = typeof tail === "string" ? readFileSync(new URL(`fixtures/uri-${tail}.pdf`, import.meta.url)) : doc.save({ encrypt: { revision: 3, userPassword: "secret", ownerPassword: "owner" } });
      const args = ["-url", "-f", typeof tail === "string" ? "1" : "2", "-l", typeof tail === "string" ? "1" : "2", "-upw", "secret", ...encoding, "in.pdf"];
      const expected = Buffer.concat([Buffer.from(`Page  Type          URL\n   ${typeof tail === "string" ? 1 : 2}  Annotation    `), uri, Buffer.from("\n")]);
      for (const result of [inspectPdfBytes(bytes, args), await runPdfinfoCli(args, new Map([["in.pdf", bytes]]))]) {
        assert.equal(result.exitCode, 0);
        assert.deepEqual(result.stdoutBytes, new Uint8Array(expected));
        assert.equal(result.stdout, new TextDecoder().decode(expected));
      }
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.pdf", bytes);
      const chunks: Uint8Array[] = [];
      const result = await createPdfinfoCommand().execute({
        command: "pdfinfo", args, cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(Buffer.concat(chunks), expected);
    });
  }
}
