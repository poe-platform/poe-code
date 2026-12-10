import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createPdfinfoCommand } from "./index.js";

for (const custom of [false, true]) {
  for (const encoding of ["Latin1", "UTF-8", "ASCII7"]) {
    it(`writes ${encoding} metadata bytes (custom=${custom})`, async () => {
      const doc = PdfDocument.create();
      doc.addPage();
      doc.setMetadata({ title: "Résumé Über", author: "Zoë" });
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.pdf", doc.save());
      const chunks: Uint8Array[] = [];
      const result = await createPdfinfoCommand().execute({
        command: "pdfinfo", args: ["-enc", encoding, ...(custom ? ["-custom"] : []), "in.pdf"],
        cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      const output = Buffer.concat(chunks);
      const title = encoding === "ASCII7" ? "Resume Uber" : "Résumé Über";
      const author = encoding === "ASCII7" ? "Zoe" : "Zoë";
      const byteEncoding = encoding === "Latin1" ? "latin1" : "utf8";
      for (const [key, value] of [["Title", title], ["Author", author]]) {
        const expected = Buffer.from(`${(key + ":").padEnd(16)} ${value}\n`, byteEncoding);
        assert.ok(output.includes(expected), `missing ${expected.toString("hex")} in ${output.toString("hex")}`);
      }
    });
  }
}
