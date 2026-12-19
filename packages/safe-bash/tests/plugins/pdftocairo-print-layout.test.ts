import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { pdftoppmCommands } from "../../src/commands/pdftoppm/index.js";

test("published pdftocairo preserves native point crops independently of DPI", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, env: { TMPDIR: "/scratch" } }).use(pdftoppmCommands());
  try {
    await mkdirFusePath(fs, "/scratch");
    const source = PdfDocument.create();
    source.addPage([144, 144]).setRawContentStream("1 0 0 rg 0 0 144 144 re f 0 0 1 rg 72 0 72 72 re f");
    const input = source.save();
    await writeFuseFile(fs, "/in.pdf", input);
    const result = await shell.exec("pdftocairo -ps -r 150 -x 72 -y 72 -W 72 -H 72 -paperw 144 -paperh 216 -expand -nocenter /in.pdf /out.ps");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const output = new TextDecoder().decode(await readFuseFile(fs, "/out.ps"));
    assert.ok(output.includes("144 216 cairo_set_page_size"), output);
    assert.ok(output.includes("%%PageBoundingBox: 72 0 144 72"), output);
    assert.ok(output.includes("q 72 0 72 72 rectclip\n1 0 0 -1 0 216 cm q"), output);
    assert.ok(output.includes("0 0 1 rg\n72 144 144 144 re f"), output);
    assert.ok(output.includes("%%LanguageLevel: 2"));
    assert.ok(!output.includes("colorimage"));
    const lower = await shell.exec("pdftocairo -ps -r 72 -x 72 -y 72 -W 72 -H 72 -paperw 144 -paperh 216 -expand -nocenter /in.pdf /lower.ps");
    assert.equal(lower.exitCode, 0, lower.stderr);
    const withoutDate = (text: string) => text.split("\n").filter(line => !line.startsWith("%%CreationDate:")).join("\n");
    assert.equal(withoutDate(new TextDecoder().decode(await readFuseFile(fs, "/lower.ps"))), withoutDate(output));
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
