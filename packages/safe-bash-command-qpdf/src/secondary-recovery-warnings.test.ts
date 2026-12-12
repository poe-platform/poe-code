import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// Native qpdf 12.4.2 repairs this valid one-page input and exits 3.
const recovered = new TextEncoder().encode(readFileSync(new URL("./fixtures/qpdf-numeric-root-recovered.pdf", import.meta.url), "utf8")
  .replace("/Root 9 0 R", "/Root 1 0 R"));
const primary = PdfDocument.create();
primary.addPage([100, 200]);
const primaryBytes = primary.save();
const operations = [
  { name: "empty", args: ["--empty", "--pages", "in.pdf", "1"], widths: [10], sources: ["in.pdf"] },
  { name: "pages", args: ["base.pdf", "--pages", ".", "1", "in.pdf", "1"], widths: [100, 10], sources: ["in.pdf"] },
  { name: "collate", args: ["base.pdf", "--collate", "--pages", ".", "1", "in.pdf", "1,1"], widths: [100, 10, 10], sources: ["in.pdf"] },
  { name: "reopen", args: ["base.pdf", "--pages", "in.pdf", "1", ".", "1", "in.pdf", "1"], widths: [10, 100, 10], sources: ["in.pdf"] },
  { name: "multiple recovered sources", args: ["--empty", "--collate", "--pages", "in.pdf", "1", "other.pdf", "1"], widths: [10, 10], sources: ["in.pdf", "other.pdf"] },
];

for (const route of ["buffered", "sync", "retained"]) for (const operation of operations) {
  for (const noWarn of [false, true]) for (const warningExit0 of [false, true]) {
    it(`${route}: ${operation.name} reports secondary recovery, noWarn=${noWarn}, warningExit0=${warningExit0}`, async () => {
      const args = [...operation.args, "--", "out.pdf", ...(noWarn ? ["--no-warn"] : []), ...(warningExit0 ? ["--warning-exit-0"] : [])];
      const files = new Map<string, Uint8Array>([["base.pdf", primaryBytes.slice()], ["in.pdf", recovered.slice()], ["other.pdf", recovered.slice()], ["out.pdf", new TextEncoder().encode("KEEP")]]);
      let result: { exitCode: number; stdout: string; stderr: string };
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem();
        try {
          await mkdirFusePath(fs, "/scratch");
          for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          const execution = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
          result = { exitCode: execution.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
          for (const name of files.keys()) files.set(name, await readFuseFile(fs, `/${name}`));
          assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        } finally { await fs.destroy(); }
      } else result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
      assert.deepEqual(files.get("base.pdf"), primaryBytes);
      assert.deepEqual(files.get("in.pdf"), recovered);
      assert.deepEqual(files.get("other.pdf"), recovered);
      assert.equal(result.stdout, "");
      assert.equal(result.exitCode, warningExit0 ? 0 : 3, result.stderr);
      if (noWarn) assert.equal(result.stderr, "");
      else {
        const warnings = result.stderr.trimEnd().split("\n");
        assert.equal(warnings.pop(), "qpdf: operation succeeded with warnings");
        assert.equal(new Set(warnings).size, warnings.length, "do not repeat warnings when reopening a source");
        for (const source of operation.sources) {
          assert.ok(warnings.some(line => line.startsWith(`WARNING: ${source}: `) && line.includes("reconstructing cross-reference table")), result.stderr);
        }
        assert.ok(warnings.every(line => operation.sources.some(source => line.startsWith(`WARNING: ${source}: `))), result.stderr);
      }
      const output = PdfDocument.load(files.get("out.pdf")!);
      assert.deepEqual(Array.from({ length: output.pageCount }, (_, index) => output.getPage(index).getSize().width), operation.widths);
      const checked = await runQpdfCli(["--check", "out.pdf"], files);
      assert.equal(checked.exitCode, 0, checked.stderr);
      assert.equal(checked.stderr, "");
    });
  }
}
