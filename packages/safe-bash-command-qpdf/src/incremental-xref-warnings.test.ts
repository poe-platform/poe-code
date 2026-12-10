import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const original = readFileSync(new URL("../../pdf-ast/src/fixtures/verapdf-ua-incremental-xref.pdf", import.meta.url));
const earlier = Buffer.concat([original.subarray(0, original.indexOf("%%EOF") + 5), Buffer.from("\n")]);
for (const historical of [false, true]) for (const check of [false, true]) {
  it(`warns only for the active deficient xref revision: historical=${historical}, check=${check}`, async () => {
    const input = historical ? original : earlier;
    const pristine = input.slice();
    const args = check ? ["--check", "in.pdf"] : ["in.pdf", "out.pdf"];
    for (const run of [runQpdfCli, runQpdfCliSync, async (args: string[], files: Map<string, Uint8Array>) => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/in.pdf", files.get("in.pdf")!);
      const stderr: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), new Uint8Array(pristine));
      if (!check) files.set("out.pdf", await readFuseFile(fs, "/out.pdf"));
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      return { exitCode: result.exitCode, stderr: Buffer.concat(stderr).toString() };
    }]) {
      const files = new Map<string, Uint8Array>([["in.pdf", input]]);
      const result = await run(args, files);
      assert.equal(result.exitCode, historical ? 0 : 3, result.stderr);
      if (historical) assert.equal(result.stderr, "");
      else assert.equal(result.stderr, "WARNING: in.pdf: xref entry for the xref stream itself is missing - a common error handled correctly by qpdf and most other applications\nqpdf: operation succeeded with warnings\n");
      assert.deepEqual(input, pristine);
      if (!check) {
        assert.equal(PdfDocument.load(files.get("out.pdf")!).getPageCount(), PdfDocument.load(input).getPageCount());
        const normalized = await runQpdfCli(["--check", "out.pdf"], files);
        assert.equal(normalized.exitCode, 0, normalized.stderr);
        assert.equal(normalized.stderr, "");
      }
    }
  });
}

// Apache PDFBox sampleForSpec.pdf, revision 289a0b2c5bb15f5657ec8caa12da34532bf72cb9:
// pdfbox/src/test/resources/input/sampleForSpec.pdf (Apache-2.0).
const hybrid = readFileSync(new URL("../../pdf-ast/src/fixtures/acrobat-hybrid-xref.pdf", import.meta.url));
const missingSelf = Buffer.concat([
  hybrid,
  Buffer.from("\n44 0 obj\n<< /Type /XRef /Size 45 /Root 32 0 R /Prev 116 /Index [32 1] /W [1 4 2] /Length 7 >>\nstream\n"),
  Buffer.from([1, 0, 0, 3, 110, 0, 0]),
  Buffer.from(`\nendstream\nendobj\nstartxref\n${hybrid.length + 1}\n%%EOF\n`)
]);

for (const deficient of [false, true]) for (const rotate of [false, true]) for (const warningExit0 of [false, true]) {
  it(`handles hybrid supplements without hiding active missing-self warnings: deficient=${deficient}, rotate=${rotate}, warningExit0=${warningExit0}`, async () => {
    const input = deficient ? missingSelf : hybrid;
    const args = ["in.pdf", ...(rotate ? ["--rotate=+90:1"] : []), ...(warningExit0 ? ["--warning-exit-0"] : []), "out.pdf"];
    for (const run of [runQpdfCli, runQpdfCliSync, async (args: string[], files: Map<string, Uint8Array>) => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/in.pdf", input);
      const stderr: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
      files.set("out.pdf", await readFuseFile(fs, "/out.pdf"));
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), new Uint8Array(input));
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      return { exitCode: result.exitCode, stderr: Buffer.concat(stderr).toString() };
    }]) {
      const files = new Map<string, Uint8Array>([["in.pdf", input]]);
      const result = await run(args, files);
      assert.equal(result.exitCode, deficient && !warningExit0 ? 3 : 0, result.stderr);
      if (deficient) assert.ok(result.stderr.includes("xref entry for the xref stream itself is missing"), result.stderr);
      else assert.equal(result.stderr, "");
      assert.equal(PdfDocument.load(files.get("out.pdf")!).getPageCount(), 1);
      const checked = await runQpdfCli(["--check", "out.pdf"], files);
      assert.equal(checked.exitCode, 0, checked.stderr);
    }
  });
}
