import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createExiftoolArguments, createExiftoolCommand, evalSyncExiftool } from "./index.js";
import { editPdf } from "./pdf.js";
import { Resources } from "./resources.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

test("PDF XMP write admission handles escaped names, unreadable metadata and object streams", () => {
  for (const structure of [
    "1 0 obj << /Type /Catalog /Met#61data 9 0 R >> endobj",
    "9 0 obj << /Type /Metadata /Subtype /XML >> stream\nmalformed XML\nendstream\nendobj",
    "9 0 obj << /Type /Metadata /Filter /FlateDecode >> stream\nundecodable\nendstream\nendobj",
    "9 0 obj << /Type /Obj#53tm /Filter /FlateDecode >> stream\nundecodable\nendstream\nendobj",
  ]) {
    for (const operation of ["set", "add", "remove"] as const) {
      for (const name of ["title", "AUTHOR", "pRoDuCeR"]) {
        const input = encoder.encode(`%PDF-1.7\n${structure}\ntrailer << /Root 1 0 R >>\n%%EOF`);
        assert.throws(() => editPdf(input, [{ name, operation, value: "" }], new Resources({ signal: new AbortController().signal })),
          { message: "PDF Title/Author/Producer edits with XMP or compressed objects are not supported; no metadata was changed" });
      }
    }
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
    test(`PDF XMP ${name}=${value} refuses all write routes without publishing`, async () => {
      const original = new Uint8Array(await readFile(new URL(name === "Producer" ? "fixtures/verapdf-rdf-attributes.pdf" : "fixtures/verapdf-title-author-xmp.pdf", import.meta.url)));
      for (const destination of [undefined, "edited.pdf"]) {
        const typed = createExiftoolArguments({ files: ["input.pdf"], assignments: [{ name, operation: "set", value }],
          ...(destination ? { destination } : {}) }, { signal: new AbortController().signal });
        for (const route of ["command", "typed", "sync"]) {
          const fs = createMemoryFuseFileSystem();
          await writeFuseFile(fs, "/input.pdf", original);
          const args = [`-${name}=${value}`, ...(destination ? ["-o", destination] : []), "input.pdf"];
          if (route === "sync") {
            let writes = 0;
            assert.equal(evalSyncExiftool(undefined, args, path => path.endsWith("input.pdf") ? original : undefined,
              () => { writes++; return true; }), undefined);
            assert.equal(writes, 0);
          } else {
            let stderr = "";
            const result = await createExiftoolCommand().execute({ command: "exiftool", args: route === "typed" ? typed.args : args,
              ...(route === "typed" ? { argumentValues: typed } : {}), fs: fs, cwd: "/", env: {}, signal: new AbortController().signal,
              stdin: (async function* () {})(), stdout: { async write() {} },
              stderr: { async write(bytes) { stderr += decoder.decode(bytes); } } });
            assert.equal(result.exitCode, 1, stderr);
            assert.ok(stderr.includes("PDF Title/Author/Producer edits with XMP or compressed objects are not supported"), stderr);
          }
          assert.deepEqual(await readFuseFile(fs, "/input.pdf"), original);
          assert.deepEqual((await readFuseDirectory(fs, "/")).map(({name, type}) => ({name: new TextDecoder().decode(name), type})), [{ name: "input.pdf", type: "file" }]);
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
