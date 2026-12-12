import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const keep = new TextEncoder().encode("KEEP");
const primary = PdfDocument.create();
primary.addPage([100, 200]);
const primaryBytes = primary.save();
const strict = readFileSync(new URL("./fixtures/qpdf-numeric-root-strict.pdf", import.meta.url), "utf8");
const recovered = readFileSync(new URL("./fixtures/qpdf-numeric-root-recovered.pdf", import.meta.url), "utf8");
const corpus = JSON.parse(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/qpdf-selection-parity.json", import.meta.url), "utf8")) as { name: string; pdf: string }[];
const cases = [
  { name: "invalid PDF header", input: new TextEncoder().encode("broken"), error: "Invalid PDF header: missing %PDF- signature", widths: [] },
  // Native qpdf 12.4.2 rejects both numeric roots with exit 2 and retains KEEP.
  // Changing only the root reference selects the 10 x 20 page in both files.
  ...([["strict", strict], ["recovered", recovered]] as const).flatMap(([name, pdf]) => [
    { name: `${name} numeric root`, input: new TextEncoder().encode(pdf), error: "unable to find /Root dictionary", widths: [] },
    { name: `${name} corrected root`, input: new TextEncoder().encode(pdf.replace("/Root 9 0 R", "/Root 1 0 R")), widths: [10] },
  ]),
  { name: "numeric page tree", input: new TextEncoder().encode(strict.replace("/Root 9 0 R", "/Root 1 0 R").replace("/Pages 2 0 R", "/Pages 9 0 R")), error: "unable to find page tree", widths: [] },
  { name: "empty recovered document", input: new Uint8Array(Buffer.from(corpus.find(fixture => fixture.name === "zeroPages")!.pdf, "base64")), error: "unable to find any pages while recovering damaged file", widths: [] },
  { name: "dangling recovered root", input: new Uint8Array(Buffer.from(corpus.find(fixture => fixture.name === "missing")!.pdf, "base64")), widths: [10] },
];

for (const route of ["buffered", "sync", "retained"]) for (const operation of ["empty", "pages", "collate"]) {
  for (const fixture of cases) it(`${route}: ${operation} validates ${fixture.name} before publishing`, async () => {
    const args = [operation === "empty" ? "--empty" : "base.pdf", ...(operation === "collate" ? ["--collate"] : []),
      "--pages", ...(operation === "empty" ? [] : [".", "1"]), "in.pdf", "1", "--", "out.pdf"];
    const input = fixture.input.slice();
    const files = new Map([["base.pdf", primaryBytes], ["in.pdf", input], ["out.pdf", keep]]);
    let result: { exitCode: number; stdout: string; stderr: string };
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/scratch");
        for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
        const namespace = await readFuseDirectory(fs, "/");
        const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
        const execution = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
        result = { exitCode: execution.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
        for (const name of files.keys()) files.set(name, await readFuseFile(fs, `/${name}`));
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        assert.deepEqual(await readFuseDirectory(fs, "/"), namespace);
      } finally { await fs.destroy(); }
    } else result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
    assert.deepEqual(files.get("base.pdf"), primaryBytes);
    assert.deepEqual(files.get("in.pdf"), fixture.input);
    assert.equal(result.stdout, "");
    if (fixture.error) {
      assert.equal(result.exitCode, 2, result.stderr);
      assert.ok(result.stderr.endsWith(`qpdf: in.pdf: ${fixture.error}\n`), result.stderr);
      assert.deepEqual(files.get("out.pdf"), keep);
    } else {
      assert.equal(result.exitCode, fixture.name.startsWith("strict") ? 0 : 3, result.stderr);
      if (fixture.name.startsWith("strict")) assert.equal(result.stderr, "");
      const output = PdfDocument.load(files.get("out.pdf")!);
      const widths = operation === "empty" ? fixture.widths : [100, ...fixture.widths];
      assert.deepEqual(Array.from({ length: output.pageCount }, (_, index) => output.getPage(index).getSize().width), widths);
    }
  });
}
