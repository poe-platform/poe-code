import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli } from "./index.js";

// Effective labels from the input number trees, independently of either copy path.
const sources = {
  tiny: [
    { "/P": "u:Part-", "/S": "/D", "/St": 7 },
    { "/P": "u:Part-", "/S": "/D", "/St": 8 }
  ],
  nested: [
    ...[1, 2, 3].map(start => ({ "/P": "u:前言-", "/S": "/r", "/St": start })),
    ...[7, 8, 9, 10, 11].map(start => ({ "/P": "b:a720412d", "/S": "/D", "/St": start })),
    ...[25, 26, 27].map(start => ({ "/P": "u:Annex-A-", "/S": "/A", "/St": start })),
    { "/P": "u:終-A", "/St": 1 }
  ]
};
for (const source of ["tiny", "nested"] as const) for (const group of [1, 3]) {
  for (const mode of ["plain", "selected-rotated", "removed"] as const) {
    for (const route of ["buffered", "retained"] as const) it(`${route} split labels: ${source}, group ${group}, ${mode}`, async () => {
      const input = readFileSync(new URL(`../../safe-bash-rust/tests/fixtures/qpdf-split-labels-${source}.pdf`, import.meta.url));
      const args = ["in.pdf", `--split-pages=${group}`,
        ...(mode === "selected-rotated" ? ["--pages", ".", "z,1,z", "--", "--rotate=+90:1-z"] : []),
        ...(mode === "removed" ? ["--remove-page-labels"] : []), "out.pdf"];
      const files = new Map<string, Uint8Array>([["in.pdf", input]]);
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      await writeFuseFile(fs, "/in.pdf", input);
      if (route === "buffered") {
        const result = await runQpdfCli(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
      } else {
        const stderr: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
          stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
        assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      }
      const labels = sources[source];
      const expected = mode === "selected-rotated" ? [labels.at(-1)!, labels[0]!, labels.at(-1)!] : labels;
      for (let start = 0; start < expected.length; start += group) {
        const end = Math.min(expected.length, start + group), width = String(expected.length).length;
        const first = String(start + 1).padStart(width, "0"), last = String(end).padStart(width, "0");
        const name = `out-${group === 1 ? first : `${first}-${last}`}.pdf`;
        if (route === "retained") files.set(name, await readFuseFile(fs, `/${name}`));
        const report = await runQpdfCli([name, "--json", "--json-key=pages"], files);
        assert.equal(report.exitCode, 0, report.stderr);
        const pages = JSON.parse(report.stdout).pages as { label: unknown }[];
        assert.deepEqual(pages.map(page => page.label), mode === "removed" ? Array(end - start).fill(null) : expected.slice(start, end));
        const doc = PdfDocument.load(files.get(name)!);
        assert.equal(doc.getPageCount(), end - start);
        if (mode === "selected-rotated") for (const page of doc.getPages()) assert.equal(page.getRotation(), 90);
      }
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    });
  }
}
