import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, dictSet } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const backend of ["sync", "async", "command"]) {
  for (const mode of ["orphan", "linked", "removed", "nested", "cycle", "malformed-fields", "malformed-annotation", "missing-form", "indirect", "malformed-kids", "malformed-subtype"]) {
    for (const flags of [[], ["--warning-exit-0"], ["--no-warn"], ["--warning-exit-0", "--no-warn"]]) {
      it(`checks widget reachability: ${backend}, ${mode}, ${flags.join(" ")}`, async () => {
        const doc = PdfDocument.create(), page = doc.addPage([612, 792]);
        const widget = doc.cos.allocateObject(cosDict({ Subtype: cosName("Widget"), T: cosString("SignatureField1"),
          F: cosNumber(132), Rect: cosArray([0, 0, 0, 0].map(value => cosNumber(value))), P: page.ref }));
        const parent = doc.cos.allocateObject(cosDict({ T: cosString("parent"), Kids: cosArray([widget]) }));
        if (mode === "nested") dictSet(doc.cos.resolveDict(widget)!, "Parent", parent);
        if (mode === "malformed-subtype") dictSet(doc.cos.resolveDict(widget)!, "Subtype", cosNumber(42));
        if (mode === "malformed-kids") dictSet(doc.cos.resolveDict(parent)!, "Kids", cosNumber(42));
        if (mode === "cycle") dictSet(doc.cos.resolveDict(parent)!, "Kids", cosArray([widget, parent]));
        const fields = mode === "malformed-fields" ? cosNumber(42) : cosArray(["linked", "indirect"].includes(mode) ? [widget] : ["nested", "cycle", "malformed-kids"].includes(mode) ? [parent] : []);
        if (mode !== "missing-form") dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", mode === "indirect" ? doc.cos.allocateObject(cosDict({ Fields: doc.cos.allocateObject(fields) })) : cosDict({ Fields: fields }));
        if (mode !== "removed") dictSet(page.dict, "Annots", cosArray([mode === "malformed-annotation" ? cosNumber(42) : widget]));
        const input = doc.save(mode === "indirect" ? { objectStreams: "generate" } : {}), pristine = input.slice(), args = ["--check", ...flags, "in.pdf"];
        let result;
        if (backend === "command") {
          const fs = createMemoryFuseFileSystem();
          await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          const status = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
          result = { exitCode: status.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
          assert.deepEqual(await readFuseFile(fs, "/in.pdf"), pristine);
          assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        } else {
          const files = new Map([["in.pdf", input]]);
          result = await (backend === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
          assert.deepEqual([...files.keys()], ["in.pdf"]);
        }
        const warns = !["linked", "removed", "nested", "indirect"].includes(mode);
        assert.equal(result.exitCode, warns && !flags.includes("--warning-exit-0") ? 3 : 0, result.stderr);
        assert.equal(result.stdout.includes("No syntax or stream encoding errors found"), !warns);
        if (!warns || flags.includes("--no-warn")) assert.equal(result.stderr, "");
        else {
          assert.ok(result.stderr.includes("WARNING:"), result.stderr);
          if (["orphan", "missing-form"].includes(mode)) assert.ok(result.stderr.includes("this widget annotation is not reachable from /AcroForm in the document catalog"), result.stderr);
        }
        assert.deepEqual(input, pristine);
      });
    }
  }
}

for (const backend of ["sync", "async", "command"]) {
  for (const selection of [[], ["--json-key=acroform"], ["--json-key=pages"], ["--json-key=qpdf"]]) {
    it(`reports orphaned fields during JSON form inspection: ${backend}, ${selection.join(" ")}`, async () => {
      const doc = PdfDocument.create(), page = doc.addPage([612, 792]);
      const widget = doc.cos.allocateObject(cosDict({ Subtype: cosName("Widget"), FT: cosName("Tx"), T: cosString("name"), Rect: cosArray([0, 0, 100, 20].map(value => cosNumber(value))) }));
      dictSet(page.dict, "Annots", cosArray([widget]));
      dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([]) }));
      const input = doc.save(), args = ["--json", ...selection, "in.pdf"];
      let result;
      if (backend === "command") {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const status = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
        result = { exitCode: status.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
        assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else result = await (backend === "sync" ? runQpdfCliSync : runQpdfCli)(args, new Map([["in.pdf", input]]));
      const form = !selection.length || selection.includes("--json-key=acroform");
      assert.equal(result.exitCode, form ? 3 : 0);
      assert.equal(result.stderr.includes("this widget annotation is not reachable from /AcroForm in the document catalog"), form);
      if (form) assert.equal(JSON.parse(result.stdout).acroform.fields[0].fullname, "name");
    });
  }
}
