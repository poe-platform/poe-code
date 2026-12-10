import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand } from "./index.js";

for (const outline of [true, false]) for (const blocked of [true, false]) {
  test(`framed HTML survives optional outline publication failure (outline=${outline}, blocked=${blocked})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/outline-${outline ? "destination" : "removed"}.pdf`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", input);
    await mkdirFusePath(fs, "/out");
    if (blocked) await mkdirFusePath(fs, "/out/doc-outline.html");
    const carrier = createCommandArguments(["-c", "/input.pdf", "/out/doc"]);
    let stderr = "";
    const result = await createPdftohtmlCommand().execute({
      command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stderr, outline && blocked ? "I/O Error: Couldn't open html file '/out/doc-outline.html'\n" : "");
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    if (blocked) assert.equal((await statFusePath(fs, "/out/doc-outline.html")).type, "directory");
    const html = async (name: string) => new TextDecoder().decode(await readFuseFile(fs, `/out/${name}`));
    assert.ok((await html("doc.html")).includes('src="doc-1.html"'));
    const navigation = await html("doc_ind.html");
    assert.ok(navigation.includes('href="doc-1.html"'));
    assert.equal(navigation.includes('href="doc-outline.html"'), outline && !blocked);
    const page = await html("doc-1.html");
    assert.ok(page.includes('<a name=1>'));
    assert.ok(page.includes('src="doc001.png"'));
    assert.ok((await readFuseFile(fs, "/out/doc001.png")).length > 0);
    if (outline && !blocked) assert.ok((await html("doc-outline.html")).includes('href="doc-1.html#1" target="contents"'));
    assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      ["doc.html", "doc_ind.html", "doc-1.html", "doc001.png", ...(outline || blocked ? ["doc-outline.html"] : [])].sort());
  });
}
