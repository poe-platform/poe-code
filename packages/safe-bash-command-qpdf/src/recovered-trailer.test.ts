import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const fixtures = JSON.parse(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/recovered-catalogs.json", import.meta.url), "utf8")) as { cases: Record<string, { pdf: string }> };
const original = Buffer.from(fixtures.cases["catalog-without-trailer"]!.pdf, "base64").toString("latin1");
// Native QPDF 12.4.2 prints the recovered Root without inventing a Size.
for (const trailer of ["", "trailer << /Root 1 0 R >>\n"]) for (const operation of ["--show-object=trailer", "--show-npages", "out.pdf"]) {
  const input = Buffer.from(original.replace("%%EOF", trailer + "%%EOF"), "latin1");
  const copy = operation === "out.pdf";
  const expected = copy ? "" : operation === "--show-npages" ? "1\n" : "<< /Root 1 0 R >>\n";
  const args = ["in.pdf", operation];
  for (const run of [runQpdfCli, runQpdfCliSync]) {
    it(`inspects recovered trailer (${trailer ? "explicit" : "missing"}) through ${run.name}: ${args.join(" ")}`, async () => {
      const files = new Map<string, Uint8Array>([["in.pdf", Buffer.from(input)], ["out.pdf", new TextEncoder().encode("KEEP")]]);
      const result = await run(args, files);
      assert.equal(result.exitCode, 3, result.stderr);
      assert.equal(result.stdout, expected);
      assert.ok(result.stderr.includes("reconstructing cross-reference table"), result.stderr);
      assert.ok(result.stderr.endsWith("qpdf: operation succeeded with warnings\n"));
      assert.deepEqual(files.get("in.pdf"), input);
      if (copy) {
        assert.equal(PdfDocument.load(files.get("out.pdf")!).getPageCount(), 1);
        const reopened = await run(["out.pdf", "--show-npages"], files);
        assert.deepEqual([reopened.exitCode, reopened.stdout, reopened.stderr], [0, "1\n", ""]);
      }
      if (!copy) assert.equal(Buffer.from(files.get("out.pdf")!).toString(), "KEEP");
    });
  }
  it(`inspects recovered trailer (${trailer ? "explicit" : "missing"}) through the public FUSE command: ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.pdf", input);
    await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({
      command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
    });
    assert.equal(result.exitCode, 3, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stdout).toString(), expected);
    assert.ok(Buffer.concat(stderr).toString().includes("reconstructing cross-reference table"));
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), new Uint8Array(input));
    if (copy) assert.equal(PdfDocument.load(await readFuseFile(fs, "/out.pdf")).getPageCount(), 1);
    if (!copy) assert.equal(Buffer.from(await readFuseFile(fs, "/out.pdf")).toString(), "KEEP");
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}
