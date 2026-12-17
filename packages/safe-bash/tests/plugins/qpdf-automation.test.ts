import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { qpdfCommands } from "../../src/commands/qpdf/index.js";

test("bundled qpdf reads a job from stdin arguments and exposes recovery help", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs }).use(qpdfCommands());
  try {
    await writeFuseFile(fs, "/job.json", new TextEncoder().encode('{"empty":"","outputFile":"/out.pdf"}'));
    const created = await shell.exec("qpdf @-", { stdin: "--job-json-file=/job.json\n--suppress-recovery\n" });
    assert.equal(created.exitCode, 0, created.stderr);
    assert.equal(created.stdout, "");
    assert.equal(created.stderr, "");
    assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/out.pdf")).startsWith("%PDF-"));
    const pages = await shell.exec("qpdf --show-npages /out.pdf");
    assert.equal(pages.exitCode, 0, pages.stderr);
    assert.equal(pages.stdout, "0\n");
    const help = await shell.exec("qpdf --help=--suppress-recovery");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.ok(help.stdout.includes("stream lengths"));
  } finally { await shell.dispose(); await fs.destroy(); }
});
