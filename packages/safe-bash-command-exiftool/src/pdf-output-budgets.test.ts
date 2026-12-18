import assert from "node:assert/strict";
import { test } from "node:test";
import { cosDict, cosName, cosNumber, cosRef, cosStream, cosString, decodePdfString, dictGet, parseCosDocument, PdfMemoryArena, serializeCosDocument, serializeCosNodeBytes } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand } from "./index.js";
import { editPdf } from "./pdf.js";
import { Resources } from "./resources.js";

const signal = new AbortController().signal;
const input = serializeCosDocument({ rootRef: cosRef(1), trailer: cosDict({ Application: cosString("keep") }), objects: [
  { objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog"), Pages: cosRef(2) }) },
  { objectNumber: 2, generationNumber: 0, value: cosDict({ Type: cosName("Pages"), Count: cosNumber(0) }) },
] });
const assignments = [{ name: "Author", operation: "set", value: "Zoë 世界 🐈" }, { name: "Title", operation: "set", value: "Title (escaped)" }] as const;
const expected = editPdf(input, assignments, new Resources({ signal }));

for (const maxOutputBytes of [0, input.length - 1, expected.length - 1]) {
  test(`PDF output limit ${maxOutputBytes} prevents final allocation`, t => {
    const resources = new Resources({ signal, maxOutputBytes });
    const allocated: number[] = [];
    const Original = Uint8Array;
    t.mock.method(globalThis, "Uint8Array", new Proxy(Original, { construct(target, args) {
      if (typeof args[0] === "number") allocated.push(args[0]);
      return Reflect.construct(target, args);
    } }));
    assert.throws(() => editPdf(input, assignments, resources), /output.*(budget|limit)/i);
    assert.ok(!allocated.includes(expected.length));
    assert.ok(resources.usage.output <= maxOutputBytes);
  });
}

test("PDF writer reserves retained memory before copying the original prefix", t => {
  const resources = new Resources({ signal });
  const Original = Uint8Array;
  const retain = t.mock.method(PdfMemoryArena.prototype, "retain");
  let prefixReserved = false;
  t.mock.method(globalThis, "Uint8Array", new Proxy(Original, { construct(target, args) {
    if (args[0] instanceof Original && args[0].length === input.length) prefixReserved = retain.mock.calls.at(-1)?.arguments[0] === input.length;
    return Reflect.construct(target, args);
  } }));
  editPdf(input, assignments, resources);
  assert.ok(prefixReserved, "prefix copy must follow its arena reservation");
});

for (const unicode of [false, true]) {
  test(`PDF ${unicode ? "Unicode" : "ASCII"} metadata is admitted before encoding`, t => {
    const value = (unicode ? "世" : "a").repeat(8192);
    const length = unicode ? 2 + value.length * 2 : value.length;
    const baseline = new Resources({ signal });
    editPdf(input, [{ name: "Author", operation: "set", value: "" }], baseline);
    const resources = new Resources({ signal, maxRetainedBytes: baseline.usage.retained + length - 1 });
    const Original = Uint8Array;
    let encoded = false;
    t.mock.method(globalThis, "Uint8Array", new Proxy(Original, { construct(target, args) {
      if (args[0] === length) encoded = true;
      return Reflect.construct(target, args);
    } }));
    assert.throws(() => editPdf(input, [{ name: "Author", operation: "set", value }], resources), /retained.*budget/);
    assert.equal(encoded, false);
  });
}

test("PDF exact output allowance preserves metadata, prefix and trailer", () => {
  const resources = new Resources({ signal, maxOutputBytes: expected.length });
  const output = editPdf(input, assignments, resources);
  assert.equal(resources.usage.output, output.length);
  assert.deepEqual(output, expected);
  assert.deepEqual(output.subarray(0, input.length), input);
  const doc = parseCosDocument(output, { recovery: "strict" });
  const before = parseCosDocument(input);
  assert.deepEqual(serializeCosNodeBytes(dictGet(doc.trailer!, "Application")!), serializeCosNodeBytes(dictGet(before.trailer!, "Application")!));
  assert.equal(dictGet(doc.trailer!, "Prev")?.kind, "number");
  for (const { name, value } of assignments) {
    const tag = dictGet(doc.resolveDict(doc.infoRef)!, name)!;
    assert.equal(tag.kind === "string" && decodePdfString(tag), value);
  }
});

for (const backup of [false, true]) {
  for (const count of [1, 2]) {
    test(`PDF command charges output once for ${count} files, backup=${backup}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.pdf", input);
      const size = expected.length + (backup ? input.length : 0) + (count === 2 ? expected.length : 0);
      const summary = `    ${count} image files updated\n`;
      const result = await createExiftoolCommand({ limits: { maxOutputBytes: size + summary.length * 3 } }).execute({
        command: "exiftool", args: [...assignments.map(a => `-${a.name}=${a.value}`), ...(backup ? [] : ["-overwrite_original"]), ...Array<string>(count).fill("input.pdf")],
        fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), expected);
      if (backup) assert.deepEqual(await readFuseFile(fs, "/input.pdf_original"), input);
    });
  }
}

test("PDF cumulative output failure does not publish a second file or backup", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const name of ["one", "two"]) await writeFuseFile(fs, `/${name}.pdf`, input);
  await assert.rejects(async () => createExiftoolCommand({ limits: { maxOutputBytes: expected.length + input.length } }).execute({
    command: "exiftool", args: [...assignments.map(a => `-${a.name}=${a.value}`), "one.pdf", "two.pdf"],
    fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
  }), /output.*(budget|limit)/i);
  assert.deepEqual(await readFuseFile(fs, "/one.pdf"), expected);
  assert.deepEqual(await readFuseFile(fs, "/one.pdf_original"), input);
  assert.deepEqual(await readFuseFile(fs, "/two.pdf"), input);
  await assert.rejects(() => readFuseFile(fs, "/two.pdf_original"), { code: "ENOENT" });
});


test("PDF retained allowance covers final allocation and accumulates across edits", t => {
  const baseline = new Resources({ signal });
  editPdf(input, assignments, baseline);
  const limit = baseline.usage.retained;
  const resources = new Resources({ signal, maxRetainedBytes: limit });
  assert.deepEqual(editPdf(input, assignments, resources), expected);
  assert.throws(() => editPdf(input, assignments, resources), /retained.*budget/);
  const Original = Uint8Array;
  let concatenated = false;
  t.mock.method(globalThis, "Uint8Array", new Proxy(Original, { construct(target, args) {
    if (args[0] === expected.length) concatenated = true;
    return Reflect.construct(target, args);
  } }));
  assert.throws(() => editPdf(input, assignments, new Resources({ signal, maxRetainedBytes: limit - 1 })), /retained.*budget/);
  assert.equal(concatenated, false);
});

test("embedded XMP is retained staging, charged as output in the PDF revision only", () => {
  const bytes = serializeCosDocument({ rootRef: cosRef(1), objects: [
    { objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog"), Metadata: cosRef(2) }) },
    { objectNumber: 2, generationNumber: 0, value: cosStream(new TextEncoder().encode('<x:xmpmeta xmlns:x="adobe:ns:meta/"><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description/></r:RDF></x:xmpmeta>'), { compress: false }) },
  ] });
  const baseline = new Resources({ signal });
  const output = editPdf(bytes, assignments, baseline);
  assert.equal(baseline.usage.output, output.length);
  assert.deepEqual(editPdf(bytes, assignments, new Resources({ signal, maxOutputBytes: output.length })), output);
});

test("insufficient backup output allowance leaves the original unpublished", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", input);
  await assert.rejects(async () => createExiftoolCommand({ limits: { maxOutputBytes: expected.length + input.length - 1 } }).execute({
    command: "exiftool", args: [...assignments.map(a => `-${a.name}=${a.value}`), "input.pdf"],
    fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
  }), /output.*(budget|limit)/i);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
  await assert.rejects(() => readFuseFile(fs, "/input.pdf_original"), { code: "ENOENT" });
});
