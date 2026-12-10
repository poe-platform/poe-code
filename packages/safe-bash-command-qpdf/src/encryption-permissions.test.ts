import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const fixtures = JSON.parse(readFileSync(new URL("./fixtures/encryption-permissions.json", import.meta.url), "utf8")) as {
  cases: { flags: string[]; report: string }[];
};
for (const { flags, report } of [...fixtures.cases, ...["n", "y"].map(value => ({
  flags: [`--accessibility=${value}`], report: fixtures.cases[0]!.report
}))]) {
  const expectedStderr = flags.includes("--accessibility=n")
    ? "qpdf: -accessibility=n is ignored for modern encryption formats\n" : "";
  for (const path of ["buffered", "sync", "retained"]) it(`encrypts with native qpdf permissions: ${flags.join(" ") || "default"} (${path})`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const input = doc.save();
    const args = ["--encrypt", "reader", "owner", "256", ...flags, "--", "/in.pdf", "/out.pdf"];
    let encrypted: Uint8Array;
    if (path === "retained") {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } } });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.equal(Buffer.concat(errors).toString(), expectedStderr);
      encrypted = await readFuseFile(fs, "/out.pdf");
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const files = new Map([["/in.pdf", input]]);
      const result = await (path === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, expectedStderr);
      encrypted = files.get("/out.pdf")!;
    }
    const result = await runQpdfCli(["--password=owner", "--show-encryption", "/out.pdf"], new Map([["/out.pdf", encrypted]]));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, report);
  });
}
