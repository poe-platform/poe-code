import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { createPdfdetachCommand } from "./index.js";

for (const encoding of [undefined, "UTF-8", "Latin1", "ASCII7"]) {
  it(`writes ${encoding ?? "default UTF-8"} attachment listing bytes without extracting files`, async () => {
    const doc = PdfDocument.create();
    doc.addPage();
    const stream = doc.cos.allocateObject(cosStream(cosDict({ Type: cosName("EmbeddedFile") }), new Uint8Array([42])));
    const spec = doc.cos.allocateObject(cosDict({ Type: cosName("Filespec"), F: cosString("é"), EF: cosDict({ F: stream }) }));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray([cosString("key"), spec]) }) }));
    const input = doc.save();
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/in.pdf", input);
    const chunks: Uint8Array[] = [];
    const result = await createPdfdetachCommand().execute({
      command: "pdfdetach", args: ["-list", ...(encoding ? ["-enc", encoding] : []), "in.pdf"],
      cwd: "/work", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    const name = encoding === "ASCII7" ? "e" : "é";
    assert.deepEqual(Buffer.concat(chunks), Buffer.from(`1 embedded files\n1: ${name}\n`, encoding === "Latin1" ? "latin1" : "utf8"));
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => entry.name), [new TextEncoder().encode("in.pdf")]);
    assert.deepEqual(await readFuseFile(fs, "/work/in.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
  });
}
