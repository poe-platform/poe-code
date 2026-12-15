import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const document = PdfDocument.create();
for (let width = 101; width <= 105; width++) document.addPage([width, 200]);
const input = document.save();
const keep = new TextEncoder().encode("KEEP");
const seeds = new Map([["in.pdf", input], ["--1-2", keep], ["in-1-2.pdf", keep], ["unrelated", keep]]);

async function execute(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  for (const [name, bytes] of seeds) await writeFuseFile(fs, `/${name}`, bytes);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const carrier = createCommandArguments(args);
  const result = await createQpdfCommand().execute({
    command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
  });
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  const files = new Map<string, Uint8Array>();
  for (const entry of await readFuseDirectory(fs, "/")) {
    const name = new TextDecoder().decode(entry.name);
    if (name !== "scratch") files.set(name, await readFuseFile(fs, `/${name}`));
  }
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString(), files };
}

for (const selection of [[], ["--pages", ".", "5,1,1,2,3,4,5,1,2,3", "--"]]) {
  for (const target of ["-", "--replace-input"]) {
    for (const split of [["--split-pages=2"], ["--split-pages"], ["--split-pages=0", "--split-pages=2junk"]]) {
      it(`rejects ${split.join(" ")} with ${target}, selection=${selection.length > 0}, without changing files`, async () => {
        const result = await execute(["in.pdf", ...selection, ...split, target]);
        assert.equal(result.exitCode, 2);
        assert.equal(result.stdout.length, 0);
        assert.equal(result.stderr, target === "-"
          ? "qpdf: --split-pages may not be used when writing to standard output\n"
          : "qpdf: --split-pages may not be used with --replace-input\n");
        assert.deepEqual(result.files, seeds);
      });
    }
    for (const split of [[], ["--split-pages=0"], ["--split-pages=2", "--split-pages=0"]]) {
      it(`allows ${target} with effective splitting disabled, selection=${selection.length > 0}, options=${split}`, async () => {
        const result = await execute(["in.pdf", ...selection, ...split, target]);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const bytes = target === "-" ? result.stdout : result.files.get("in.pdf")!;
        assert.deepEqual(PdfDocument.load(bytes).getPages().map(page => page.getSize().width), selection.length
          ? [105, 101, 101, 102, 103, 104, 105, 101, 102, 103] : [101, 102, 103, 104, 105]);
        if (target === "--replace-input") assert.equal(result.stdout.length, 0);
        else assert.deepEqual(result.files.get("in.pdf"), input);
        assert.deepEqual([...result.files.keys()].sort(), [...seeds.keys()].sort());
        for (const [name, bytes] of seeds) if (name !== "in.pdf") assert.deepEqual(result.files.get(name), bytes);
      });
    }
  }
  it(`keeps valid split grouping and selected-page padding, selection=${selection.length > 0}`, async () => {
    const result = await execute(["in.pdf", ...selection, "--split-pages=2", "out.pdf"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.length, 0);
    const widths = selection.length ? [105, 101, 101, 102, 103, 104, 105, 101, 102, 103] : [101, 102, 103, 104, 105];
    const expected = new Map(seeds);
    for (let start = 0; start < widths.length; start += 2) {
      const end = Math.min(start + 2, widths.length), digits = String(widths.length).length;
      const name = `out-${String(start + 1).padStart(digits, "0")}-${String(end).padStart(digits, "0")}.pdf`;
      const bytes = result.files.get(name)!;
      assert.deepEqual(PdfDocument.load(bytes).getPages().map(page => page.getSize().width), widths.slice(start, end));
      expected.set(name, bytes);
    }
    assert.deepEqual(result.files, expected);
  });
}

for (const run of [runQpdfCli, runQpdfCliSync]) it(`${run.name} rejects incompatible split destinations`, async () => {
  for (const target of ["-", "--replace-input"]) {
    const files = new Map(seeds);
    const result = await run(["in.pdf", "--split-pages=2", target], files);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.deepEqual(files, seeds);
  }
});
