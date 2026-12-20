import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const argumentFile of [false, true]) {
  for (const excess of [false, true]) {
    it(`validates rewrite filenames before publishing (argument file: ${argumentFile}, excess: ${excess})`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/scratch");
        const doc = PdfDocument.create(); doc.addPage(); doc.addPage();
        const encoder = new TextEncoder();
        const args = ["input.pdf", "first.pdf", ...(excess ? ["extra.pdf"] : [])];
        const files = new Map([
          ["input.pdf", doc.save()],
          ["first.pdf", encoder.encode("FIRST")],
          ["extra.pdf", encoder.encode("EXTRA")],
          ["keep", encoder.encode("KEEP")],
          ["job args.txt", encoder.encode(args.join("\n"))],
        ]);
        for (const [path, bytes] of files) await writeFuseFile(fs, "/" + path, bytes);
        const before = await readFuseDirectory(fs, "/");
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({
          command: "qpdf", args: argumentFile ? ["@job args.txt"] : args, fs, cwd: "/",
          env: { TMPDIR: "/scratch" }, signal: new AbortController().signal,
          stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        });
        assert.equal(result.exitCode, excess ? 2 : 0);
        assert.equal(Buffer.concat(stdout).toString(), "");
        assert.equal(Buffer.concat(stderr).toString(), excess ? "qpdf: unknown argument extra.pdf\n" : "");
        for (const [path, bytes] of files) {
          const actual = await readFuseFile(fs, "/" + path);
          if (path === "first.pdf" && !excess) assert.equal(PdfDocument.load(actual).getPageCount(), 2);
          else assert.deepEqual(actual, bytes, path);
        }
        assert.deepEqual(await readFuseDirectory(fs, "/"), before);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } finally { await fs.destroy(); }
    });
  }
}

for (const execute of [runQpdfCli, runQpdfCliSync]) {
  it(`${execute.name} rejects an excess filename before reading input`, async () => {
    const files = new Map([["first.pdf", new TextEncoder().encode("FIRST")]]);
    const before = new Map(files);
    const result = await execute(["missing.pdf", "first.pdf", "extra.pdf"], files);
    assert.deepEqual(result, { exitCode: 2, stdout: "", stderr: "qpdf: unknown argument extra.pdf\n" });
    assert.deepEqual(files, before);
  });
}
