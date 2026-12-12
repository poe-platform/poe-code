import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const path of ["buffered", "sync", "retained"]) {
  for (const [target, stem, extension] of [["out.pdf", "out", ".pdf"], ["OUT.PDF", "OUT", ".PDF"], ["out.PdF", "out", ".PdF"], ["out", "out", ""], ["out.txt", "out.txt", ""]] as const) for (const option of ["--split-pages=0", "--split-pages=junk", "--split-pages", "--split-pages=1", "--split-pages=", "--split-pages --split-pages=", "--split-pages= --split-pages=0", "--split-pages=0 --split-pages=", "--split-pages=2"]) {
    it(`${path}: ${option} targeting ${target} preserves native output names and page grouping`, async () => {
      const input = new Uint8Array(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/qpdf-rewrite.pdf", import.meta.url)));
      const document = PdfDocument.load(input);
      const args = ["in.pdf", ...option.split(" "), target];
      const files = new Map<string, Uint8Array>([["in.pdf", input]]);
      if (path === "retained") {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/in.pdf", input);
        const carrier = createCommandArguments(args);
        const result = await createQpdfCommand().execute({
          command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() { assert.fail("Unexpected stdout"); } },
          stderr: { async write() { assert.fail("Unexpected stderr"); } }
        });
        assert.equal(result.exitCode, 0);
        for (const entry of await readFuseDirectory(fs, "/")) {
          if (new TextDecoder().decode(entry.name) !== "scratch") files.set(new TextDecoder().decode(entry.name), await readFuseFile(fs, `/${new TextDecoder().decode(entry.name)}`));
        }
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const result = await (path === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "");
      }
      assert.deepEqual(files.get("in.pdf"), input);
      files.delete("in.pdf");
      const lastOption = args.at(-2);
      const expected: [string, number[]][] = lastOption === "--split-pages=0" || lastOption === "--split-pages=junk" ? [[target, [0, 1]]]
        : lastOption === "--split-pages=2" ? [[`${stem}-1-2${extension}`, [0, 1]]]
        : [[`${stem}-1${extension}`, [0]], [`${stem}-2${extension}`, [1]]];
      assert.deepEqual([...files.keys()].sort(), expected.map(([name]) => name).sort());
      for (const [name, indices] of expected) {
        const pages = PdfDocument.load(files.get(name)!).getPages();
        assert.equal(pages.length, indices.length);
        for (const [index, page] of pages.entries()) {
          assert.deepEqual(page.getSize(), document.getPages()[indices[index]!]!.getSize());
          assert.deepEqual(page.getContentAst(), document.getPages()[indices[index]!]!.getContentAst());
        }
      }
    });
  }
}
