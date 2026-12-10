import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosStream, cosString, dictSet } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, type QpdfCliResult } from "./index.js";

for (const retained of [false, true]) for (const removeAll of [false, true]) {
  it(`removes attachments also referenced by the catalog (retained=${retained}, all=${removeAll})`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const greeting = new TextEncoder().encode("hello attachment\n"), binary = Uint8Array.from({ length: 256 }, (_, i) => i);
    const specs = [greeting, binary].map((bytes, index) => {
      const stream = doc.cos.allocateObject(cosStream(bytes));
      const filename = cosString(index === 0 ? "hello.txt" : "data.bin");
      return doc.cos.allocateObject(cosDict({ Type: cosName("Filespec"), F: filename, UF: filename, EF: cosDict({ F: stream, UF: stream }) }));
    });
    const root = doc.cos.resolveDict(doc.cos.rootRef)!;
    dictSet(root, "Names", cosDict({ EmbeddedFiles: doc.cos.allocateObject(cosDict({
      Names: cosArray([cosString("data.bin"), specs[1]!, cosString("hello.txt"), specs[0]!])
    })) }));
    dictSet(root, "AF", cosArray(specs));
    const input = doc.save(), files = new Map([["/in.pdf", input]]), fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    async function run(args: string[]): Promise<QpdfCliResult> {
      if (!retained) return runQpdfCli(args, files);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
      return { exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stdoutBytes: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
    }
    const removal = await run(["/in.pdf", "--remove-attachment=hello.txt", ...(removeAll ? ["--remove-attachment=data.bin"] : []), "/out.pdf"]);
    assert.equal(removal.exitCode, 0, removal.stderr);
    const listed = await run(["--list-attachments", "/out.pdf"]);
    assert.equal(listed.exitCode, 0, listed.stderr);
    if (removeAll) assert.equal(listed.stdout, "/out.pdf has no embedded files\n");
    else {
      assert.equal(listed.stdout.split(" -> ")[0], "data.bin");
      assert.equal(listed.stdout.trim().split("\n").length, 1);
      const remaining = await run(["--show-attachment=data.bin", "/out.pdf"]);
      assert.equal(remaining.exitCode, 0, remaining.stderr);
      assert.deepEqual(new Uint8Array(remaining.stdoutBytes!), binary);
    }
    for (const key of removeAll ? ["hello.txt", "data.bin"] : ["hello.txt"]) {
      const removed = await run([`--show-attachment=${key}`, "/out.pdf"]);
      assert.equal(removed.exitCode, 2);
      assert.equal(removed.stdout, "");
      assert.equal(removed.stderr, `qpdf: attachment ${key} not found\n`);
    }
    assert.deepEqual(retained ? await readFuseFile(fs, "/in.pdf") : files.get("/in.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
