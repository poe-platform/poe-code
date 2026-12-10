import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { appendIncrementalRevision, cosDict, cosName, dictGet, parseCosDocument, serializeCosNodeBytes } from "@poe-code/pdf-ast";
import { createExiftoolArguments, createExiftoolCommand, evalSyncExiftool } from "./index.js";

// qpdf/qpdf 534fa9a3c02378ea4725d9361dde16bf3d3d3d32, qpdf/qtest/qpdf/erase-nntree.pdf.
const fixture = await readFile(new URL("fixtures/qpdf-erase-nntree.pdf", import.meta.url));
for (const prefix of ["Erase", "QAKey"]) {
  for (const assignments of [
    [{ name: "Title", operation: "set", value: "Updated title631" }],
    [{ name: "Producer", operation: "set", value: "Updated producer" }],
    [{ name: "Title", operation: "set", value: "Potato café" }, { name: "Author", operation: "set", value: "Zoë QA" }],
    [{ name: "CreateDate", operation: "set", value: "2026:12:03 08:00:00+00:00" }],
    [{ name: "ModifyDate", operation: "set", value: "2026:12:03 08:10:20-05:30" }],
    [{ name: "CreateDate", operation: "set", value: "2026:12:03 08:00:00+05:30" }, { name: "ModifyDate", operation: "set", value: "2026:12:03 08:10:20-05:30" }],
  ] as const) {
    for (const route of ["command", "typed", "sync"]) {
      test(`PDF trailer graphs and identity survive ${prefix} ${assignments[0].value} via ${route}`, async () => {
        const original = new Uint8Array(Buffer.from(fixture.toString("latin1").split("/Erase").join("/" + prefix), "latin1"));
        const before = parseCosDocument(original);
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input.pdf", original);
        const typed = createExiftoolArguments({ files: ["input.pdf"], assignments, destination: "edited.pdf" }, { signal: new AbortController().signal });
        const args = [...assignments.map(a => `-${a.name}=${a.value}`), "-o", "edited.pdf", "input.pdf"];
        let output: Uint8Array | undefined;
        if (route === "sync") {
          const result = evalSyncExiftool(undefined, args, path => path.endsWith("input.pdf") ? original : undefined,
            (_path, bytes) => { output = bytes; return true; });
          assert.ok(result?.includes("1 image files created"), result);
        } else {
          let stderr = "";
          const result = await createExiftoolCommand().execute({ command: "exiftool", args: route === "typed" ? typed.args : args,
            ...(route === "typed" ? { argumentValues: typed } : {}), fs: fs, cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
          assert.equal(result.exitCode, 0, stderr);
          output = await readFuseFile(fs, "/edited.pdf");
        }
        assert.ok(output);
        const after = parseCosDocument(output, { recovery: "strict" });
        const info = after.resolve(after.infoRef!);
        assert.equal(info?.kind, "dict");
        if (info?.kind !== "dict") assert.fail("missing Info dictionary");
        for (const alias of ["CreateDate", "ModifyDate"]) assert.equal(dictGet(info, alias), undefined);
        for (const key of ["ID", ...[1, 2, 3, 4].map(n => prefix + n)]) {
          const value = dictGet(after.revisions[0]!.trailer, key);
          assert.ok(value, `active trailer lost ${key}`);
          assert.deepEqual(serializeCosNodeBytes(value), serializeCosNodeBytes(dictGet(before.trailer!, key)!));
        }
        assert.deepEqual(output.subarray(0, original.length), original);
        assert.deepEqual(await readFuseFile(fs, "/input.pdf"), original);
        const metadata = JSON.parse(evalSyncExiftool(undefined, ["-j", "edited.pdf"], () => output)!)[0];
        for (const assignment of assignments) assert.equal(metadata[assignment.name], assignment.value);
      });
    }
  }
}

test("PDF xref-stream edits preserve application entries without stale stream fields", () => {
  const offset = fixture.length + 1;
  const entry = Buffer.alloc(7);
  entry[0] = 1;
  entry.writeUInt32BE(offset, 1);
  const trailer = fixture.toString("latin1").split("trailer")[1]!.split("startxref")[0]!.trim();
  const input = Buffer.concat([fixture, Buffer.from(`\n23 0 obj\n${trailer.slice(0, -2).replace("/Size 23", "/Size 24")} /Type /XRef /Prev 1756 /W [1 4 2] /Index [23 1] /Length 7 >>\nstream\n`), entry,
    Buffer.from(`\nendstream\nendobj\nstartxref\n${offset}\n%%EOF\n`)]);
  let output: Uint8Array | undefined;
  assert.ok(evalSyncExiftool(undefined, ["-Title=Stream title", "-o", "edited.pdf", "input.pdf"], path => path.endsWith("input.pdf") ? input : undefined,
    (_path, bytes) => { output = bytes; return true; }));
  const before = parseCosDocument(input);
  const after = parseCosDocument(output!, { recovery: "strict" });
  for (const key of ["Type", "W", "Index", "Length", "Filter", "DecodeParms", "XRefStm"]) {
    assert.equal(dictGet(after.trailer!, key), undefined, key);
  }
  for (const key of ["ID", "Erase1", "Erase2", "Erase3", "Erase4"]) {
    assert.deepEqual(dictGet(after.trailer!, key)?.kind, dictGet(before.trailer!, key)?.kind);
    assert.deepEqual(serializeCosNodeBytes(dictGet(after.trailer!, key)!), serializeCosNodeBytes(dictGet(before.trailer!, key)!));
  }
  assert.deepEqual(serializeCosNodeBytes(dictGet(after.trailer!, "Prev")!), new TextEncoder().encode(String(offset)));
});


test("PDF metadata edits retain the latest Catalog and nested application values", () => {
  const doc = parseCosDocument(fixture);
  const catalog = doc.allocateObject(doc.resolve(doc.rootRef)!);
  doc.rootRef = catalog;
  doc.trailer = cosDict({
    ...Object.fromEntries(doc.trailer!.entries.map(entry => [entry.key.decoded, entry.value])),
    Application: cosDict({ Nested: cosDict({ Name: cosName("name with / delimiter") }) }),
  });
  const input = appendIncrementalRevision(fixture, doc, [doc.objects.get(catalog.objectNumber)!]);
  let output: Uint8Array | undefined;
  assert.ok(evalSyncExiftool(undefined, ["-Producer=Latest", "-o", "edited.pdf", "input.pdf"], path => path.endsWith("input.pdf") ? input : undefined,
    (_path, bytes) => { output = bytes; return true; }));
  const edited = parseCosDocument(output!);
  assert.equal(edited.rootRef.objectNumber, catalog.objectNumber);
  assert.deepEqual(serializeCosNodeBytes(dictGet(edited.trailer!, "Application")!), serializeCosNodeBytes(dictGet(doc.trailer, "Application")!));
});
