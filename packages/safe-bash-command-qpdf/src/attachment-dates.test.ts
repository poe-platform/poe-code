import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosString, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// Original: qpdf/qpdf at 534fa9a3c02378ea4725d9361dde16bf3d3d3d32,
// qpdf/qtest/qpdf/add-attachments-2.pdf. The distinct fixture changes only
// auto-3's Params/ModDate to D:20240229235958Z. Text captured with native qpdf.
for (const mode of ["attachment-dates", "attachment-dates-distinct", "both", "creation-only", "modification-only", "neither"])
  for (const route of ["command", "async", "sync"]) it(`lists independent attachment dates: ${mode} via ${route}`, async () => {
    let input: Uint8Array, expected: string;
    if (mode.startsWith("attachment-dates")) {
      input = await readFile(new URL(`./fixtures/${mode}.pdf`, import.meta.url));
      expected = await readFile(new URL(`./fixtures/${mode}.txt`, import.meta.url), "utf8");
    } else {
      const doc = PdfDocument.create(); doc.addPage();
      const creation = mode === "both" || mode === "creation-only" ? "D:20210210091359-05'00'" : "";
      const modification = mode === "both" || mode === "modification-only" ? "D:20240229235958Z" : "";
      const params = cosDict({
        ...(creation ? { CreationDate: doc.cos.allocateObject(cosString(creation)) } : {}),
        ...(modification ? { ModDate: doc.cos.allocateObject(cosString(modification)) } : {})
      });
      const stream = doc.cos.allocateObject(cosStream(cosDict({ Type: cosName("EmbeddedFile"),
        Params: doc.cos.allocateObject(params) }), new TextEncoder().encode("payload")));
      const spec = doc.cos.allocateObject(cosDict({ Type: cosName("Filespec"), F: cosString("note.txt"), UF: cosString("note.txt"),
        EF: cosDict({ F: stream, UF: stream }) }));
      dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names", cosDict({ EmbeddedFiles: cosDict({ Names: cosArray([cosString("note"), spec]) }) }));
      input = doc.save();
      expected = `note -> ${stream.objectNumber},0\n  preferred name: note.txt\n  all names:\n    /F -> note.txt\n    /UF -> note.txt\n  all data streams:\n` +
        ["F", "UF"].map(key => `    /${key} -> ${stream.objectNumber},0\n      creation date: ${creation}\n      modification date: ${modification}\n      mime type: \n      checksum: \n`).join("");
    }
    const original = input.slice(), args = ["/in.pdf", "--list-attachments", "--verbose"];
    if (route === "command") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const chunks: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } }, stderr: { async write() { assert.fail("Unexpected diagnostic"); } } });
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.concat(chunks).toString(), expected);
      assert.deepEqual(new Uint8Array(await readFuseFile(fs, "/in.pdf")), new Uint8Array(original));
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const files = new Map([["/in.pdf", input]]);
      const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
      assert.deepEqual(result, { exitCode: 0, stdout: expected, stderr: "" });
      assert.deepEqual(files.get("/in.pdf"), original);
    }
    assert.deepEqual(input, original);
  });
