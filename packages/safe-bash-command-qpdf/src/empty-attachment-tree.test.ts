import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const route of ["command", "async", "sync"]) for (const verbose of [false, true])
  for (const state of ["absent", "direct", "indirect", "removed"]) it(`lists ${state} attachment tree via ${route}, verbose=${verbose}`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    if (state === "direct" || state === "indirect") {
      const tree = cosDict({ Names: cosArray([]) });
      const names = cosDict({ EmbeddedFiles: state === "indirect" ? doc.cos.allocateObject(tree) : tree });
      dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names", state === "indirect" ? doc.cos.allocateObject(names) : names);
    }
    const input = doc.save(), original = input.slice(), payload = new TextEncoder().encode("attachment payload");
    const files = new Map([["/in.pdf", input], ["/note.txt", payload]]);
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    async function run(args: string[]) {
      if (route !== "command") return await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      return { exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
    }
    let path = "/in.pdf";
    if (state === "removed") {
      assert.equal((await run([path, "/added.pdf", "--add-attachment", "/note.txt", "--key=note", "--"])).exitCode, 0);
      const attached = await run(["/added.pdf", "--list-attachments", ...(verbose ? ["--verbose"] : [])]);
      assert.equal(attached.exitCode, 0); assert.equal(attached.stderr, "");
      assert.ok(attached.stdout.startsWith("note -> "));
      const shown = await run(["/added.pdf", "--show-attachment=note"]);
      assert.equal(shown.exitCode, 0); assert.equal(shown.stdout, "attachment payload"); assert.equal(shown.stderr, "");
      assert.equal((await run(["/added.pdf", "/removed.pdf", "--remove-attachment=note"])).exitCode, 0);
      path = "/removed.pdf";
    }
    // Native qpdf 12.4.2 prints the diagnostic only when the tree is absent.
    assert.deepEqual(await run([path, "--list-attachments", ...(verbose ? ["--verbose"] : [])]),
      { exitCode: 0, stdout: state === "absent" ? "/in.pdf has no embedded files\n" : "", stderr: "" });
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/note.txt"), payload);
    assert.deepEqual(new Uint8Array(await readFuseFile(fs, "/in.pdf")), original);
    assert.deepEqual(new Uint8Array(await readFuseFile(fs, "/note.txt")), payload);
  });
