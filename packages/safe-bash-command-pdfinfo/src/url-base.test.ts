import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosString, dictSet } from "@poe-code/pdf-ast";
import { createPdfinfoCommand, inspectPdfBytes } from "./index.js";

for (const base of [undefined, "direct", "indirect"] as const) {
  const doc = PdfDocument.create();
  doc.addPage().addLinkAnnotation({ rect: [0, 0, 10, 10], uri: "excluded.pdf" });
  const page = doc.addPage();
  const uris = [Buffer.from("guide.pdf"), Buffer.from("#section"), Buffer.from("https://example.test/guide.pdf"), Buffer.from([0xa5, 0xc7])];
  dictSet(page.pageDict, "Annots", cosArray(uris.map(uri => cosDict({ A: cosDict({ S: cosName("URI"), URI: cosString(uri) }) }))));
  if (base) {
    const value = cosString("https://example.test/docs/");
    const uri = cosDict({ Base: base === "indirect" ? doc.cos.allocateObject(value) : value });
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "URI", base === "indirect" ? doc.cos.allocateObject(uri) : uri);
  }
  const bytes = doc.save();
  const args = ["-url", "-f", "2", "-l", "2", "in.pdf"];
  const expected = Buffer.concat([Buffer.from("Page  Type          URL\n"), ...uris.flatMap((uri, index) => [
    Buffer.from("   2  Annotation    "),
    ...(base && index !== 2 ? [Buffer.from("https://example.test/docs/")] : []), uri, Buffer.from("\n"),
  ])]);
  it(`buffered URL report honors ${base ?? "absent"} catalog Base`, () => {
    const result = inspectPdfBytes(bytes, args);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdoutBytes, new Uint8Array(expected));
  });
  it(`retained URL report honors ${base ?? "absent"} catalog Base and cleans storage`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.pdf", bytes);
    await writeFuseFile(fs, "/KEEP", Buffer.from("unchanged"));
    const chunks: Uint8Array[] = [];
    const result = await createPdfinfoCommand({ limits: { maxInputBytes: bytes.length } }).execute({
      command: "pdfinfo", args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { chunks.push(chunk.slice()); } },
      stderr: { async write(chunk) { assert.fail(new TextDecoder().decode(chunk)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(Buffer.concat(chunks), expected);
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), bytes);
    assert.deepEqual(await readFuseFile(fs, "/KEEP"), new Uint8Array(Buffer.from("unchanged")));
    assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
  });
}
