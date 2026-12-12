import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const route of ["command", "async", "sync"]) for (const flags of [[], ["--verbose"], ["--warning-exit-0"], ["--no-warn"], ["--no-warn", "--warning-exit-0"]])
  for (const state of ["absent", "direct", "indirect", "removed", "empty-kids"]) it(`lists ${state} attachment tree via ${route}, flags=${flags.join(" ")}`, async (t) => {
    const doc = PdfDocument.create(); doc.addPage();
    if (state === "direct" || state === "indirect" || state === "empty-kids") {
      const tree = cosDict({ [state === "empty-kids" ? "Kids" : "Names"]: cosArray([]) });
      const names = cosDict({ EmbeddedFiles: state === "indirect" ? doc.cos.allocateObject(tree) : tree });
      dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names", state === "indirect" ? doc.cos.allocateObject(names) : names);
    }
    const input = doc.save(), original = input.slice(), payload = new TextEncoder().encode("attachment payload");
    const keep = new TextEncoder().encode("KEEP");
    const files = new Map([["/in.pdf", input], ["/note.txt", payload], ["/out.pdf", keep]]);
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/scratch");
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    async function run(args: string[]) {
      if (route !== "command") return await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], carrier = createCommandArguments(args);
      const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      return { exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
    }
    let path = "/in.pdf";
    if (state === "removed") {
      assert.equal((await run([path, "/added.pdf", "--add-attachment", "/note.txt", "--key=note", "--"])).exitCode, 0);
      const attached = await run(["/added.pdf", "--list-attachments", ...flags]);
      assert.equal(attached.exitCode, 0); assert.equal(attached.stderr, "");
      assert.ok(attached.stdout.startsWith("note -> "));
      const shown = await run(["/added.pdf", "--show-attachment=note"]);
      assert.equal(shown.exitCode, 0); assert.equal(shown.stdout, "attachment payload"); assert.equal(shown.stderr, "");
      assert.equal((await run(["/added.pdf", "/removed.pdf", "--remove-attachment=note"])).exitCode, 0);
      path = "/removed.pdf";
    }
    // Recorded qpdf 12.4.2 output: an empty Kids branch warns twice; empty Names is valid.
    const warning = "WARNING: /in.pdf (Name/Number tree node): name/number tree node has neither non-empty /Names nor /Kids\n";
    assert.deepEqual(await run([path, "--list-attachments", ...flags]), {
      exitCode: state === "empty-kids" && !flags.includes("--warning-exit-0") ? 3 : 0,
      stdout: state === "absent" ? "/in.pdf has no embedded files\n" : "",
      stderr: state === "empty-kids" && !flags.includes("--no-warn") ? warning.repeat(2) + "qpdf: operation succeeded with warnings\n" : ""
    });
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/note.txt"), payload);
    assert.deepEqual(files.get("/out.pdf"), keep);
    assert.deepEqual(new Uint8Array(await readFuseFile(fs, "/in.pdf")), original);
    assert.deepEqual(new Uint8Array(await readFuseFile(fs, "/note.txt")), payload);
    assert.deepEqual(new Uint8Array(await readFuseFile(fs, "/out.pdf")), keep);
  });
