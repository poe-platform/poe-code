import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createExiftoolArguments, createExiftoolCommand, evalSyncExiftool } from "./index.js";
import { editPdf } from "./pdf.js";
import { dictGet, parseCosDocument } from "@poe-code/pdf-ast";
import { inspectXmpFile } from "./xmp.js";
import { Resources } from "./resources.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

test("PDF refuses an invalid active XMP stream before publication", () => {
  for (const metadata of [
    "9 0 obj << /Type /Metadata /Subtype /XML /Length 13 >> stream\nmalformed XML\nendstream\nendobj",
    "9 0 obj << /Type /Metadata /Filter /FlateDecode /Length 11 >> stream\nundecodable\nendstream\nendobj",
  ]) {
    const input = encoder.encode(`%PDF-1.7\n1 0 obj << /Type /Catalog /Met#61data 9 0 R >> endobj\n${metadata}\ntrailer << /Root 1 0 R >>\n%%EOF`);
    assert.throws(() => editPdf(input, [{ name: "Title", operation: "set", value: "Changed" }], new Resources({ signal: new AbortController().signal })));
  }
});

test("PDF metadata-like names in comments, strings and page streams do not block Info edits", () => {
  const input = encoder.encode(`%PDF-1.7
% /Metadata /ObjStm
1 0 obj << /Type /Catalog /Pages 2 0 R /Other (/Metadata /ObjStm) >> endobj
2 0 obj << /Type /Pages /Count 0 /Kids [] >> endobj
3 0 obj << /Length 17 >> stream
/Metadata /ObjStm
endstream
endobj
trailer << /Root 1 0 R >>
%%EOF`);
  const output = editPdf(input, [{ name: "Title", operation: "set", value: "New title" }], new Resources({ signal: new AbortController().signal }));
  assert.deepEqual(output.subarray(0, input.length), input);
  assert.equal(JSON.parse(evalSyncExiftool(undefined, ["-j", "-Title", "input.pdf"], () => output)!)[0].Title, "New title");
});

for (const name of ["Title", "Author", "Producer"]) {
  for (const value of ["New & Unicode — value", "", `Old ${name.toLowerCase()}`]) {
    test(`PDF XMP ${name}=${value} synchronizes all write routes and preserves originals`, async () => {
      const original = new Uint8Array(await readFile(new URL(name === "Producer" ? "fixtures/verapdf-rdf-attributes.pdf" : "fixtures/verapdf-title-author-xmp.pdf", import.meta.url)));
      for (const destination of [undefined, "edited.pdf"]) {
        const typed = createExiftoolArguments({ files: ["input.pdf"], assignments: [{ name, operation: "set", value }],
          ...(destination ? { destination } : {}) }, { signal: new AbortController().signal });
        for (const route of ["command", "typed", "sync"]) {
          const fs = createMemoryFuseFileSystem();
          await writeFuseFile(fs, "/input.pdf", original);
          const args = [`-${name}=${value}`, ...(destination ? ["-o", destination] : []), "input.pdf"];
          if (route === "sync") {
            let edited: Uint8Array | undefined;
            assert.ok(evalSyncExiftool(undefined, args, path => path.endsWith("input.pdf") ? original : undefined,
              (path, bytes) => { if (!path.endsWith("_original")) edited = bytes; return true; }));
            assert.ok(edited);
            await writeFuseFile(fs, destination ? "/edited.pdf" : "/input.pdf", edited);
          } else {
            let stderr = "";
            const result = await createExiftoolCommand().execute({ command: "exiftool", args: route === "typed" ? typed.args : args,
              ...(route === "typed" ? { argumentValues: typed } : {}), fs: fs, cwd: "/", env: {}, signal: new AbortController().signal,
              stdin: (async function* () {})(), stdout: { async write() {} },
              stderr: { async write(bytes) { stderr += decoder.decode(bytes); } } });
            assert.equal(result.exitCode, 0, stderr);
            assert.equal(stderr, "");
            assert.deepEqual(await readFuseFile(fs, destination ? "/input.pdf" : "/input.pdf_original"), original);
          }
          const edited = await readFuseFile(fs, destination ? "/edited.pdf" : "/input.pdf");
          assert.deepEqual(edited.subarray(0, original.length), original);
          const doc = parseCosDocument(edited);
          const metadata = doc.resolve(dictGet(doc.resolveDict(doc.rootRef)!, "Metadata"))!;
          assert.equal(metadata.kind, "stream");
          if (metadata.kind !== "stream") continue;
          const tags = inspectXmpFile(doc.decodeStream(metadata), { signal: new AbortController().signal }).tags;
          assert.equal(tags.find(tag => tag.name === (name === "Author" ? "Creator" : name))?.value, value || undefined);
          const read = JSON.parse(evalSyncExiftool(undefined, ["-j", "-" + name, "input.pdf"], () => edited)!)[0];
          assert.equal(read[name], value || undefined);
        }
      }
    });
  }
}

test("PDF Title/Author/Producer writes without XMP still roundtrip through every route", async () => {
  const original = encoder.encode("%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 0 /Kids [] >>\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");
  for (const route of ["command", "typed", "sync"]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", original);
    for (const value of ["Café — Title & Author", ""]) {
      const assignments = ["Title", "Author", "Producer"].map(name => ({ name, operation: "set" as const, value }));
      const typed = createExiftoolArguments({ files: ["input.pdf"], assignments, overwrite: "replace" }, { signal: new AbortController().signal });
      const args = ["-overwrite_original", ...assignments.map(a => `-${a.name}=${value}`), "input.pdf"];
      if (route === "sync") {
        const input = await readFuseFile(fs, "/input.pdf");
        let edited: Uint8Array | undefined;
        assert.ok(evalSyncExiftool(undefined, args, () => input, (_path, bytes) => { edited = bytes; return true; }));
        assert.ok(edited);
        await writeFuseFile(fs, "/input.pdf", edited);
      } else {
        const result = await createExiftoolCommand().execute({ command: "exiftool", args: route === "typed" ? typed.args : args,
          ...(route === "typed" ? { argumentValues: typed } : {}), fs: fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } });
        assert.equal(result.exitCode, 0);
      }
      const edited = await readFuseFile(fs, "/input.pdf");
      const metadata = JSON.parse(evalSyncExiftool(undefined, ["-j", "-Title", "-Author", "-Producer", "input.pdf"], () => edited)!)[0];
      assert.equal(metadata.Title, value || undefined);
      assert.equal(metadata.Author, value || undefined);
      assert.equal(metadata.Producer, value || undefined);
    }
  }
});

test("PDF -all= removes active Info and XMP through command, typed and sync writers", async () => {
  const original = new Uint8Array(await readFile(new URL("fixtures/verapdf-title-author-xmp.pdf", import.meta.url)));
  for (const route of ["command", "typed", "sync"]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", original);
    const typed = createExiftoolArguments({ files: ["input.pdf"], assignments: [{ name: "all", operation: "set", value: "" }] }, { signal: new AbortController().signal });
    if (route === "sync") {
      let edited: Uint8Array | undefined;
      assert.ok(evalSyncExiftool(undefined, ["-all=", "input.pdf"], path => path.endsWith("input.pdf") ? original : undefined,
        (path, bytes) => { if (!path.endsWith("_original")) edited = bytes; return true; }));
      assert.ok(edited);
      await writeFuseFile(fs, "/input.pdf", edited);
    } else {
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand().execute({ command: "exiftool", args: route === "typed" ? typed.args : ["-all=", "input.pdf"],
        ...(route === "typed" ? { argumentValues: typed } : {}), fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += decoder.decode(bytes); } }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } } });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stdout, "    1 image files updated\n");
      assert.equal(stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/input.pdf_original"), original);
    }
    const output = await readFuseFile(fs, "/input.pdf");
    const document = parseCosDocument(output);
    assert.equal(document.resolveDict(document.infoRef)?.entries.length ?? 0, 0);
    assert.equal(dictGet(document.resolveDict(document.rootRef)!, "Metadata"), undefined);
    assert.deepEqual(output.subarray(0, original.length), original);
  }
});
