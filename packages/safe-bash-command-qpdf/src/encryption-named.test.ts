import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const { flags, user, owner } of [
  { flags: ["--user-password=u", "--owner-password=o"], user: "u", owner: "o" },
  { flags: ["--owner-password=own=er", "--user-password=read=er"], user: "read=er", owner: "own=er" },
  { flags: ["--user-password=", "--owner-password=o"], user: "", owner: "o" },
  { flags: ["--owner-password=o"], user: "", owner: "o" }
]) {
  for (const path of ["buffered", "sync", "retained"]) it(`encrypts with named passwords ${flags.join(" ")} (${path})`, async () => {
    const doc = PdfDocument.create(); doc.addPage(); doc.setTitle("Protected document");
    const input = doc.save();
    const args = ["in.pdf", "--encrypt", ...flags, "--bits=256", "--print=none", "--extract=n", "--", "out.pdf"];
    let encrypted: Uint8Array;
    if (path === "retained") {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } } });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      encrypted = await readFuseFile(fs, "/out.pdf");
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const files = new Map([["in.pdf", input]]);
      const result = await (path === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
      assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
      encrypted = files.get("out.pdf")!;
      assert.deepEqual(files.get("in.pdf"), input);
    }
    assert.throws(() => PdfDocument.load(encrypted, { password: "wrong" }));
    for (const password of [user, owner]) {
      const decrypted = PdfDocument.load(encrypted, { password });
      assert.equal(decrypted.getPageCount(), 1);
      assert.equal(decrypted.getMetadata().title, "Protected document");
    }
    const report = await runQpdfCli(["out.pdf", `--password=${owner}`, "--show-encryption"], new Map([["out.pdf", encrypted]]));
    assert.equal(report.exitCode, 0);
    assert.ok(report.stdout.includes("stream encryption method: AESv3"));
    assert.ok(report.stdout.includes("print low resolution: not allowed"));
    assert.ok(report.stdout.includes("extract for any purpose: not allowed"));
  });
}
