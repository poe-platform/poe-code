import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { appendIncrementalRevision, cosNumber, dictGet, dictSet, parseCosDocument, serializeCosDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, createExiftoolArguments, evalSyncExiftool } from "./index.js";
import { inspectPdf } from "./pdf.js";
import { Resources } from "./resources.js";

function pdf(objects: readonly string[]): Uint8Array {
  let text = "%PDF-1.7\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(text.length);
    text += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const startxref = text.length;
  text += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) text += `${String(offset).padStart(10, "0")} 00000 n \n`;
  text += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`;
  return new TextEncoder().encode(text);
}

const catalog = "<< /Type /Catalog /Pages 2 0 R >>";
const pages = "<< /Type /Pages /Kids [3 0 R] /Count 1 >>";
const page = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>";
const decoy = "<< /Type /Pages /Count 99 >>";
const stream = `<< /Length ${decoy.length} >>\nstream\n${decoy}\nendstream`;

for (const [name, objects, expected] of [
  ["ordinary one-page PDF", [catalog, pages, page, "<< /Length 0 >>\nstream\n\nendstream"], "1"],
  ["stream dictionary decoy", [catalog, pages, page, stream], "1"],
  ["literal string decoy", [catalog, pages, page, `(${decoy})`], "1"],
  ["unreachable Pages dictionary", [catalog, pages, page, decoy], "1"],
  ["nested page tree", [catalog, "<< /Type /Pages /Count 2 /Kids [5 0 R 6 0 R] >>", "<< /Type /Page /Parent 5 0 R >>", "<< /Type /Page /Parent 6 0 R >>", "<< /Type /Pages /Count 1 /Parent 2 0 R /Kids [3 0 R] >>", "<< /Type /Pages /Count 1 /Parent 2 0 R /Kids [4 0 R] >>", decoy], "2"],
  ["empty page tree", [catalog, "<< /Type /Pages /Count 0 /Kids [] >>", decoy], "0"],
  ["cyclic Kids with declared count", [catalog, "<< /Type /Pages /Count 1 /Kids [2 0 R] >>", decoy], "1"],
  ["cyclic Kids without count", [catalog, "<< /Type /Pages /Kids [2 0 R] >>", decoy], undefined],
  ["missing active Pages", [catalog, "null", decoy], undefined],
] as const) {
  test(`PDF PageCount uses active Pages: ${name}`, () => {
    const bytes = pdf(objects);
    assert.equal(parseCosDocument(bytes, { recovery: "strict" }).revisions.length, 1);
    const resources = new Resources({ signal: new AbortController().signal });
    const tags = inspectPdf(bytes, resources).tags;
    assert.equal(tags.find(tag => tag.name === "PageCount")?.value, expected);
  });
}

test("PDF stream decoys are ignored through command, SDK and sync reads", async () => {
  const bytes = pdf([catalog, pages, page, stream]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", bytes);
  const signal = new AbortController().signal;
  const typed = createExiftoolArguments({ files: ["input.pdf"], tags: ["PageCount"], format: "json" }, { signal });
  for (const args of [["-j", "-PageCount", "input.pdf"], typed.args]) {
    let stdout = "", stderr = "";
    const result = await createExiftoolCommand().execute({ command: "exiftool", args,
      ...(args === typed.args ? { argumentValues: typed } : {}),
      cwd: "/", env: {}, fs, signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "input.pdf", PageCount: 1 }]);
    assert.equal(evalSyncExiftool(undefined, args, () => bytes), stdout);
  }
});

test("PDF PageCount ignores a stale Pages revision", () => {
  const original = pdf([catalog, "<< /Type /Pages /Count 99 /Kids [3 0 R] >>", page, stream]);
  const document = parseCosDocument(original);
  dictSet(document.resolveDict(dictGet(document.resolveDict(document.rootRef)!, "Pages"))!, "Count", cosNumber(1));
  const bytes = appendIncrementalRevision(original, document, [document.objects.get(2)!]);
  assert.equal(parseCosDocument(bytes, { recovery: "strict" }).revisions.length, 2);
  assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, ["-j", "-PageCount", "input.pdf"], () => bytes)!), [{ SourceFile: "input.pdf", PageCount: 1 }]);
});

test("PDF PageCount resolves compressed active Pages without decoding page contents", () => {
  const original = pdf([catalog, "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>", page, "<< /Length 7 /Filter /FlateDecode >>\nstream\ninvalid\nendstream", page, decoy]);
  const document = parseCosDocument(original);
  const bytes = serializeCosDocument({ rootRef: document.rootRef, objects: [...document.objects.values()], objectStreams: "generate", decodeLevel: "none" });
  const compressed = parseCosDocument(bytes, { recovery: "strict" });
  const pagesRef = dictGet(compressed.resolveDict(compressed.rootRef)!, "Pages");
  assert.ok(pagesRef?.kind === "ref");
  assert.equal(compressed.revisions[0]?.entries.get(pagesRef.objectNumber)?.type, "compressed");
  const resources = new Resources({ signal: new AbortController().signal, maxDecodedBytes: bytes.length + 1024, maxWork: bytes.length * 4 + 1024 });
  assert.equal(inspectPdf(bytes, resources).tags.find(tag => tag.name === "PageCount")?.value, "2");
});

test("PDF PageCount is omitted without the encryption password", async () => {
  const bytes = await readFile(new URL("../../pdf-ast/src/fixtures/pdfjs-issue17069.pdf", import.meta.url));
  const resources = new Resources({ signal: new AbortController().signal });
  assert.equal(inspectPdf(bytes, resources).tags.find(tag => tag.name === "PageCount"), undefined);
});
