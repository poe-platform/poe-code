import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

function ordered(body: string, before: string, after: string): void {
  const admission = body.indexOf(before);
  const allocation = body.indexOf(after);
  assert.notEqual(admission, -1, `missing admission marker: ${before}`);
  assert.notEqual(allocation, -1, `missing allocation marker: ${after}`);
  assert.ok(admission < allocation, `${before} must precede ${after}`);
  const mutant = body.replace(before, "__SWAP__").replace(after, before).replace("__SWAP__", after);
  assert.throws(() => orderedWithoutMutant(mutant, before, after), /must precede/u);
}

function orderedWithoutMutant(body: string, before: string, after: string): void {
  const admission = body.indexOf(before);
  const allocation = body.indexOf(after);
  assert.ok(admission >= 0 && allocation >= 0 && admission < allocation, `${before} must precede ${after}`);
}

test("WRK-06 raw document admission precedes retained copy and decode", async () => {
  const text = await readFile(new URL("./query.ts", import.meta.url), "utf8");
  ordered(text, "framer?.admit(chunk)", "new Uint8Array(chunk)");
  ordered(text, 'inputFormat === "toml" && chunk.byteLength > yqCaps.maxDocumentBytes - size', "new Uint8Array(chunk)");
  ordered(text, "ledger.admitDocumentBytes(frame.rawBytes)", "decodeDocument(frame.bytes, options.inputFormat)");
});

test("WRK-07 scalar projection/admission precedes scalar construction", async () => {
  const text = await readFile(new URL("./parser.ts", import.meta.url), "utf8");
  ordered(text, "this.composer.admitScalar(projectedBytes)", "decodeDouble(raw)");
  ordered(text, "this.composer.admitScalar(projectedBytes)", "decodeSingle(raw)");
  ordered(text, "this.composer.admitScalar(projectedBytes)", "buildBlockScalar(values, style, chomping)");
});

test("WRK-13 prospective collection member admission precedes child parsing", async () => {
  const text = await readFile(new URL("./parser.ts", import.meta.url), "utf8");
  ordered(text, "this.composer.member(result.length + 1)", "const v0 = this.#node(");
  ordered(text, "this.composer.member(result.length + 1)", "item = next && indentation(next.text) > indent");
});

test("WRK-17 escaped-fragment byte admission precedes escaped construction", async () => {
  const yaml = await readFile(new URL("./encoder.ts", import.meta.url), "utf8");
  ordered(yaml, "output.reserve(projectedBytes)", "fragment += yamlEscape");
});

test("omitted public caps remain unlimited rather than proof thresholds", async () => {
  const accounting = await readFile(new URL("./accounting.ts", import.meta.url), "utf8");
  assert.match(accounting, /maxDocumentBytes:\s*Infinity/u);
  assert.match(accounting, /maxScalarBytes:\s*Infinity/u);
  assert.match(accounting, /maxCollectionSize:\s*Infinity/u);
  assert.match(accounting, /maxOutputBytes:\s*Infinity/u);
});
