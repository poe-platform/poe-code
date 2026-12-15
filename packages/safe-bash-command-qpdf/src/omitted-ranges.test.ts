import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const a = new Uint8Array(readFileSync(new URL("./fixtures/omitted-ranges/a.pdf", import.meta.url)));
const b = new Uint8Array(readFileSync(new URL("./fixtures/omitted-ranges/b.pdf", import.meta.url)));
const keep = new TextEncoder().encode("KEEP");
// QPDF 12.4.3: omitted and explicit ranges have identical page identities.
const expected = ["A PAGE 1", "A PAGE 2", "A PAGE 3", "A PAGE 4", "A PAGE 5", "B PAGE 1", "B PAGE 2", "B PAGE 3"];
const cases: { specs: string[]; pages?: string[]; error?: string }[] = [
  ...["b.pdf", "B.PDF", "chapter"].flatMap(name => [
    { specs: ["a.pdf", name], pages: expected },
    { specs: ["a.pdf", "1-z", name, "1-z"], pages: expected },
  ]),
  { specs: ["b.pdf", "."], pages: [...expected.slice(5), ...expected.slice(0, 5)] },
  { specs: ["a.pdf", "1-foo"], error: "invalid range syntax" },
  { specs: ["a.pdf", "missing"], error: "invalid range syntax" },
  { specs: ["a.pdf", "1-z", "missing"], error: "cannot open missing" },
];

for (const { specs, pages, error } of cases) {
  for (const route of ["retained", "buffered", "sync"] as const) it(`${route} page operands: ${specs.join(" ")}`, async () => {
    const files = new Map<string, Uint8Array>([["a.pdf", a], ["b.pdf", b], ["B.PDF", b], ["chapter", b], ["out.pdf", keep]]);
    const args = ["a.pdf", "--pages", ...specs, "--", "out.pdf"];
    let result;
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/scratch");
      for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
      const before = await readFuseDirectory(fs, "/");
      const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
      const status = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier,
        cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
      result = { ...status, stderr: Buffer.concat(errors).toString() };
      for (const name of files.keys()) files.set(name, await readFuseFile(fs, `/${name}`));
      assert.deepEqual(await readFuseDirectory(fs, "/"), before);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      result = route === "sync" ? runQpdfCliSync(args, files) : await runQpdfCli(args, files);
      assert.equal(result.stdout, "");
    }
    assert.equal(result.exitCode, pages ? 0 : 2, result.stderr);
    if (pages) {
      assert.equal(result.stderr, "");
      assert.deepEqual(PdfDocument.load(files.get("out.pdf")!).getPages().map(page => page.extractText().trim()), pages);
    } else {
      assert.ok(result.stderr.includes(error!), result.stderr);
      assert.deepEqual(files.get("out.pdf"), keep);
    }
    assert.deepEqual(files.get("a.pdf"), a);
    for (const name of ["b.pdf", "B.PDF", "chapter"]) assert.deepEqual(files.get(name), b);
  });
}
