import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const named of [false, true]) for (const length of ["40", "128", "0", "invalid", "256junk", undefined]) {
  for (const weak of [false, true]) it(`rejects ${named ? "named" : "positional"} encryption length ${length} without changing output (allow-weak-crypto=${weak})`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const input = doc.save(), original = new TextEncoder().encode("existing output");
    const args = ["in.pdf", "out.pdf", ...(weak ? ["--allow-weak-crypto"] : []), "--encrypt", ...(named ? ["--user-password=reader", "--owner-password=owner", ...(length === undefined ? [] : [`--bits=${length}`])] : ["reader", "owner", ...(length === undefined ? [] : [length])]), "--"];
    for (const run of [runQpdfCli, runQpdfCliSync]) {
      const files = new Map([["in.pdf", input], ["out.pdf", original]]);
      const result = await run(args, files);
      assert.equal(result.exitCode, 2);
      assert.ok(result.stderr.includes("only 256-bit encryption is supported"));
      assert.equal(result.stdout, "");
      assert.deepEqual(files.get("out.pdf"), original);
      assert.deepEqual(files.get("in.pdf"), input);
    }
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.pdf", original);
    const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } } });
    assert.equal(result.exitCode, 2);
    assert.ok(Buffer.concat(errors).toString().includes("only 256-bit encryption is supported"));
    assert.deepEqual(await readFuseFile(fs, "/out.pdf"), original);
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
