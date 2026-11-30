import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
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
      const fs = createMemoryFileSystem();
      await fs.mkdir("/scratch");
      await fs.writeFile("/in.pdf", files.get("in.pdf")!);
      const stderr: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
      assert.deepEqual(await fs.readFile("/in.pdf"), new Uint8Array(pristine));
      if (!check) files.set("out.pdf", await fs.readFile("/out.pdf"));
      assert.deepEqual(await fs.readdir("/scratch"), []);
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
