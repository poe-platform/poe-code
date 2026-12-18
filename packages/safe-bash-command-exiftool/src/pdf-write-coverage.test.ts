import assert from "node:assert/strict";
import { test } from "node:test";
import { cosDict, cosName, cosRef, cosStream, cosString, decodePdfString, dictGet, encryptCosDocument, parseCosDocument, serializeCosDocument } from "@poe-code/pdf-ast";
import { editPdf } from "./pdf.js";
import { inspectXmpFile } from "./xmp.js";
import { Resources } from "./resources.js";

const signal = new AbortController().signal;
const encoder = new TextEncoder();
const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description xmlns:d="http://purl.org/dc/elements/1.1/" xmlns:p="http://ns.adobe.com/pdf/1.3/" xmlns:c="urn:custom" p:Producer="Old producer" p:Author="Old author" p:Title="Old alias title" c:keep="preserved"><d:title><r:Alt><r:li xml:lang="x-default">Old title</r:li></r:Alt></d:title><d:creator><r:Seq><r:li>Old author</r:li></r:Seq></d:creator></r:Description></r:RDF></x:xmpmeta>';
function fixture(compressed = false) {
  return serializeCosDocument({ version: "1.7", rootRef: cosRef(1), infoRef: cosRef(3), objectStreams: compressed ? "generate" : "disable", objects: [
    { objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog"), Pages: cosRef(2), Metadata: cosRef(4) }) },
    { objectNumber: 2, generationNumber: 0, value: cosDict({ Type: cosName("Pages") }) },
    { objectNumber: 3, generationNumber: 0, value: cosDict({ Title: cosString("Old title"), Author: cosString("Old author"), Producer: cosString("Old producer"), Custom: cosString("keep") }) },
    { objectNumber: 4, generationNumber: 0, value: cosStream(encoder.encode(xmp), { dict: cosDict({ Type: cosName("Metadata"), Subtype: cosName("XML") }) }) },
  ] });
}
for (const compressed of [false, true]) {
  test(`PDF ${compressed ? "compressed" : "plain"} objects synchronize Info and XMP without changing page objects`, () => {
    const input = fixture(compressed);
    const before = parseCosDocument(input);
    const output = editPdf(input, ["Title", "Author", "Producer"].map(name => ({ name, operation: "set", value: "New & Unicode — value" })), new Resources({ signal }));
    assert.deepEqual(output.subarray(0, input.length), input);
    const doc = parseCosDocument(output);
    const info = doc.resolveDict(doc.infoRef)!;
    for (const name of ["Title", "Author", "Producer"]) {
      const value = dictGet(info, name)!;
      assert.equal(value.kind, "string");
      if (value.kind === "string") assert.equal(decodePdfString(value), "New & Unicode — value");
    }
    assert.deepEqual(doc.getObject(2), before.getObject(2));
    const custom = dictGet(info, "Custom")!;
    assert.equal(custom.kind === "string" ? decodePdfString(custom) : undefined, "keep");
    const metadata = doc.resolve(dictGet(doc.resolveDict(doc.rootRef)!, "Metadata"))!;
    assert.equal(metadata.kind, "stream");
    if (metadata.kind !== "stream") return;
    const xml = doc.decodeStream(metadata);
    assert.ok(new TextDecoder().decode(xml).includes('c:keep="preserved"'));
    assert.ok(!new TextDecoder().decode(xml).includes("Old alias title"));
    const tags = inspectXmpFile(xml, { signal }).tags;
    for (const name of ["Title", "Author", "Producer"]) assert.equal(tags.find(tag => tag.name === name)?.value, "New & Unicode — value");
    assert.equal(tags.find(tag => tag.name === "Creator")?.value, "Old author");
    const removed = editPdf(output, [{ name: "all", operation: "set", value: "" }], new Resources({ signal }));
    const cleared = parseCosDocument(removed);
    assert.equal(cleared.resolveDict(cleared.infoRef)?.entries.length ?? 0, 0);
    assert.equal(dictGet(cleared.resolveDict(cleared.rootRef)!, "Metadata"), undefined);
    assert.deepEqual(cleared.getObject(2), before.getObject(2));
    assert.deepEqual(removed.subarray(0, output.length), output); // Metadata deletion is not redaction.
  });
}

test("PDF writes preserve authenticated empty-password encryption and refuse locked input", () => {
  for (const revision of [2, 3, 6] as const) {
    const input = encryptCosDocument(parseCosDocument(fixture()), { ownerPassword: "owner", revision });
    const output = editPdf(input, [{ name: "Title", operation: "set", value: "Changed" }], new Resources({ signal }));
    const doc = parseCosDocument(output);
    assert.ok(doc.encryption);
    assert.equal(doc.encryption.revision, revision);
    const title = dictGet(doc.resolveDict(doc.infoRef)!, "Title")!;
    assert.equal(title.kind === "string" ? decodePdfString(title) : undefined, "Changed");
    assert.throws(() => editPdf(input, [{ name: "Title", operation: "set", value: "Changed" }], new Resources({ signal, maxOutputBytes: 1 })), /output.*(budget|limit)/i);
  }
  const locked = encryptCosDocument(parseCosDocument(fixture()), { userPassword: "secret" });
  assert.throws(() => editPdf(locked, [{ name: "Title", operation: "set", value: "Changed" }], new Resources({ signal })), /password/i);
});
