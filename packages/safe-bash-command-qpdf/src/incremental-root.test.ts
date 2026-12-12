import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const corpus = JSON.parse(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/strict-catalogs.json", import.meta.url), "utf8")) as { cases: Record<string, { pdf: string }> };
const missing = Buffer.from(corpus.cases.incrementMissing!.pdf, "base64").toString();
const keep = new TextEncoder().encode("KEEP");
for (const corrected of [false, true]) {
  const input = new TextEncoder().encode(corrected ? missing.replace("/Size 4 /Prev 145", "/Size 4 /Prev 145 /Root 1 0 R") : missing);
  for (const flag of ["--show-object=trailer", "--show-npages", "out.pdf"]) {
    it(`requires the latest incremental root (${corrected ? "corrected" : "missing"}): ${flag}`, async () => {
      const args = ["in.pdf", flag];
      for (const run of [runQpdfCli, runQpdfCliSync]) {
        const files = new Map([["in.pdf", input], ["out.pdf", keep]]);
        const result = await run(args, files);
        assert.equal(result.exitCode, corrected ? 0 : 2, result.stderr);
        assert.equal(result.stderr, corrected ? "" : "qpdf: in.pdf: unable to find /Root dictionary\n");
        if (!corrected) assert.equal(result.stdout, "");
        if (corrected && flag === "--show-npages") assert.equal(result.stdout, "0\n");
        if (corrected && flag === "out.pdf") assert.equal(PdfDocument.load(files.get("out.pdf")!).getPageCount(), 0);
        else assert.deepEqual(files.get("out.pdf"), keep);
        assert.deepEqual(files.get("in.pdf"), input);
      }
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/in.pdf", input);
      await writeFuseFile(fs, "/out.pdf", keep);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
      assert.equal(result.exitCode, corrected ? 0 : 2, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), corrected ? "" : "qpdf: in.pdf: unable to find /Root dictionary\n");
      if (!corrected) assert.equal(Buffer.concat(stdout).length, 0);
      if (corrected && flag === "--show-npages") assert.equal(Buffer.concat(stdout).toString(), "0\n");
      if (corrected && flag === "out.pdf") assert.equal(PdfDocument.load(await readFuseFile(fs, "/out.pdf")).getPageCount(), 0);
      else assert.deepEqual(await readFuseFile(fs, "/out.pdf"), keep);
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    });
  }
}
it("preserves root inheritance for other PDF consumers", () => {
  assert.equal(PdfDocument.load(new TextEncoder().encode(missing)).getPageCount(), 0);
});
