import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosDict, cosName, cosString, cosStream, dictSet, encodeFlate } from "@poe-code/pdf-ast";
import { createPdfinfoCommand, inspectPdfBytes, runPdfinfoCli } from "./index.js";

// Exact output recorded from Poppler 26.12.0 for these inert PDF 1.7 scripts.
const cases = [
  ["ASCII", new TextEncoder().encode('var audit = "ASCII";'), 'var audit = "ASCII";'],
  ["PDFDocEncoding", Uint8Array.from('var audit = "Café";', char => char.charCodeAt(0)), 'var audit = "Café";'],
  ["UTF-16BE", cosString('var audit = "Café 東京 😀";').bytes, 'var audit = "Café 東京 😀";'],
  ["unmarked UTF-8", new TextEncoder().encode('var audit = "Café";'), 'var audit = "CafÃ©";'],
] as const;

for (const [encoding, bytes, text] of cases) for (const carrier of ["string", "stream", "flate"]) {
  it(`prints exact UTF-8 for ${encoding} ${carrier} scripts through the SDK and command`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const script = carrier === "string" ? cosString(bytes) : doc.cos.allocateObject(cosStream(
      cosDict(carrier === "flate" ? { Filter: cosName("FlateDecode") } : {}),
      carrier === "flate" ? encodeFlate(bytes) : bytes,
    ));
    dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "OpenAction", cosDict({ S: cosName("JavaScript"), JS: script }));
    const input = doc.save(), args = ["-js", "in.pdf"];
    const expected = { exitCode: 0, stdout: `Open Document Action:\n${text}\n\n`, stderr: "" };
    assert.deepEqual(inspectPdfBytes(input, args), expected);
    assert.deepEqual(await runPdfinfoCli(args, new Map([["in.pdf", input]])), expected);
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/in.pdf", input);
    const output: Uint8Array[] = []; let stderr = "";
    const result = await createPdfinfoCommand().execute({
      command: "pdfinfo", args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { output.push(chunk.slice()); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    assert.equal(result.exitCode, 0); assert.equal(stderr, "");
    assert.deepEqual(Buffer.concat(output), Buffer.from(expected.stdout, "utf8"));
    assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
  });
}
