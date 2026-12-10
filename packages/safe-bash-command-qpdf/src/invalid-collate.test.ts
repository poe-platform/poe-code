import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const [groups, sources, negative] of [
  ["1,2", ["in.pdf", "in.pdf", "in.pdf"]],
  ["0,0", ["in.pdf", "in.pdf", "in.pdf"]],
  ["1,2,3", ["in.pdf", "in.pdf"]],
  ["1,2", ["in.pdf"]],
  ["-1", ["in.pdf", "in.pdf"], "-1"],
  ["1,-2", ["in.pdf", "in.pdf"], "-2"],
  ["-3,1", ["in.pdf", "in.pdf"], "-3"],
] as const) {
  const diagnostic = negative ? `underflow converting ${negative} to 64-bit unsigned integer` : "--pages: if --collate has more than one value, it must have one value per page specification";
  for (const existing of [false, true]) it(`rejects collate ${groups} for ${sources.length} specifications without publishing output (existing=${existing})`, async () => {
    const doc = PdfDocument.create(); for (let i = 0; i < 3; i++) doc.addPage();
    const input = doc.save(), original = new TextEncoder().encode("existing output");
    const args = ["--empty", `--collate=${groups}`, "--pages", ...sources, "--", "out.pdf"];
    for (const run of [runQpdfCli, runQpdfCliSync]) {
      const files = new Map([["in.pdf", input]]);
      if (existing) files.set("out.pdf", original);
      const result = await run(args, files);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stderr, `qpdf: ${diagnostic}\n`);
      assert.equal(result.stdout, "");
      assert.deepEqual(files.get("out.pdf"), existing ? original : undefined);
      assert.deepEqual(files.get("in.pdf"), input);
    }
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
    if (existing) await writeFuseFile(fs, "/out.pdf", original);
    const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } } });
    assert.equal(result.exitCode, 2);
    assert.equal(Buffer.concat(errors).toString(), `qpdf: ${diagnostic}\n`);
    if (existing) assert.deepEqual(await readFuseFile(fs, "/out.pdf"), original);
    else await assert.rejects(statFusePath(fs, "/out.pdf"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
