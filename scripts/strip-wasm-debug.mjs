import assert from "node:assert/strict";
import { gzipSync, gunzipSync } from "node:zlib";
import ts from "typescript";

export function stripWasmDebug(bytes) {
  assert.ok(bytes.subarray(0, 8).equals(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])), "Expected a WebAssembly module");
  const retained = [bytes.subarray(0, 8)];
  let cursor = 8;
  let removed = false;
  const size = limit => {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      assert.ok(cursor < limit, "Truncated WebAssembly size");
      const byte = bytes[cursor++];
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) {
        assert.ok(value <= 0xffffffff, "Invalid WebAssembly size");
        return value;
      }
    }
    throw new Error("Invalid WebAssembly size");
  };
  while (cursor < bytes.length) {
    const start = cursor;
    const kind = bytes[cursor++];
    const length = size(bytes.length);
    const end = cursor + length;
    assert.ok(end <= bytes.length, "Truncated WebAssembly section");
    let debug = false;
    if (kind === 0) {
      const nameLength = size(end);
      assert.ok(cursor + nameLength <= end, "Truncated WebAssembly section name");
      debug = bytes.toString("utf8", cursor, cursor + nameLength).startsWith(".debug_");
    }
    if (debug) removed = true;
    else retained.push(bytes.subarray(start, end));
    cursor = end;
  }
  return removed ? Buffer.concat(retained) : bytes;
}

export function stripCsvkitWasmDebug(text) {
  const outer = ts.createSourceFile("python-worker-source.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const declaration = outer.statements.filter(ts.isVariableStatement)
    .flatMap(statement => statement.declarationList.declarations)
    .find(declaration => declaration.name.getText(outer) === "source");
  const source = declaration?.initializer;
  assert.ok(source && ts.isStringLiteral(source), "Expected CSVkit's serialized worker source");
  const worker = ts.createSourceFile("worker.js", source.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits = [];
  const visit = node => {
    if (ts.isStringLiteral(node) && node.text.startsWith("H4sI")) {
      const bytes = gunzipSync(Buffer.from(node.text, "base64"));
      if (bytes.subarray(0, 8).equals(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]))) {
        const stripped = stripWasmDebug(bytes);
        if (stripped !== bytes) edits.push({
          start: node.getStart(worker), end: node.end,
          value: JSON.stringify(gzipSync(stripped, { level: 9 }).toString("base64"))
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(worker);
  if (!edits.length) return text;
  let result = source.text;
  for (const edit of edits.reverse()) result = result.slice(0, edit.start) + edit.value + result.slice(edit.end);
  return text.slice(0, source.getStart(outer)) + JSON.stringify(result) + text.slice(source.end);
}
