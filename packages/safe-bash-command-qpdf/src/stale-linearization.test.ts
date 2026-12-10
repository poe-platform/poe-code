import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const mode of ["active", "incremental", "malformed"] as const) for (const flag of ["--check", "--check-linearization"]) for (const api of ["sync", "async", "command"]) {
  it(`${api} ${flag} distinguishes ${mode} linearization`, async () => {
    const document = PdfDocument.create();
    document.addPage([200, 300]).drawText("Original content", { x: 20, y: 30 });
    let input = document.save({ linearize: true });
    if (mode === "incremental") {
      const updated = PdfDocument.load(input);
      updated.setTitle("Incremental revision");
      input = updated.save({ incremental: true });
    } else if (mode === "malformed") {
      const text = Buffer.from(input).toString("latin1"), start = text.indexOf("/E ") + 3;
      assert.ok(start > 2);
      input = Buffer.from(text.slice(0, start) + "0".repeat(text.indexOf("\n", start) - start) + text.slice(text.indexOf("\n", start)), "latin1");
    }
    const args = [flag, "in.pdf"];
    let result;
    if (api === "command") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const execution = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
        stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } });
      result = { exitCode: execution.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pdf")), Buffer.from(input));
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else result = await (api === "sync" ? runQpdfCliSync : runQpdfCli)(args, new Map([["in.pdf", input]]));
    assert.equal(result.exitCode, mode === "malformed" ? 3 : 0, result.stderr);
    if (mode === "malformed") assert.ok(result.stderr.includes("first_page_end out of range"));
    else {
      assert.equal(result.stderr, "");
      assert.ok(result.stdout.includes(mode === "incremental" ? "is not linearized" : flag === "--check" ? "File is linearized" : "no linearization errors"), result.stdout);
    }
    const loaded = PdfDocument.load(input);
    assert.equal(loaded.getPageCount(), 1);
    if (mode === "incremental") assert.equal(loaded.cos.getInfoString("Title"), "Incremental revision");
  });
}
