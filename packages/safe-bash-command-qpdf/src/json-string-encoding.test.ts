import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosHexString, dictSet, serializeCosDocument } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const cases = [
  ["41", "A", "u:A"],
  ["7f", "�", "b:7f"],
  ["ad", "�", "b:ad"],
  ["9f", "�", "b:9f"],
  ["417f42", "A�B", "b:417f42"],
  ["41ad42", "A�B", "b:41ad42"],
  ["419f42", "A�B", "b:419f42"],
  ["feff0041", "A", "u:A"],
  ["feff007f", "\u007f", "u:\u007f"],
  ["fffe7f00", "\u007f", "u:\u007f"],
  ["efbbbf7f", "\u007f", "u:\u007f"],
] as const;

const doc = PdfDocument.create();
doc.addPage();
dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "QAStrings", cosArray(cases.map(([hex]) => cosHexString(hex))));
const input = serializeCosDocument({ objects: [...doc.cos.objects.values()], rootRef: doc.cos.rootRef,
  idArray: cosArray([cosHexString("7f"), cosHexString("417f42")]) });

for (const route of ["sync", "buffered", "streaming"]) for (const version of [1, 2]) {
  it(`decodes PDFDocEncoding without changing Unicode or binary strings (${route}, JSON v${version})`, async () => {
    const args = [`--json=${version}`, "in.pdf"];
    let stdout: string;
    if (route === "streaming") {
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/in.pdf", input);
      const chunks: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: {}, fs: fs,
        signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
      assert.equal(result.exitCode, 0); stdout = Buffer.concat(chunks).toString();
    } else {
      const files = new Map([["in.pdf", input]]);
      const result = route === "sync" ? runQpdfCliSync(args, files) : await runQpdfCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr); stdout = result.stdout;
    }
    const json = JSON.parse(stdout), root = `${doc.cos.rootRef.objectNumber} 0 R`;
    const catalog = version === 1 ? json.objects[root] : json.qpdf[1][`obj:${root}`].value;
    const trailer = version === 1 ? json.objects.trailer : json.qpdf[1].trailer.value;
    assert.deepEqual(catalog["/QAStrings"], cases.map(entry => entry[version]));
    assert.deepEqual(trailer["/ID"], version === 1 ? ["�", "A�B"] : ["b:7f", "b:417f42"]);
  });
}
