import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand } from "./index.js";

for (const outline of [true, false]) for (const blocked of [true, false]) {
  test(`framed HTML survives optional outline publication failure (outline=${outline}, blocked=${blocked})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/outline-${outline ? "destination" : "removed"}.pdf`, import.meta.url)));
    const fs = createMemoryFileSystem();
    await fs.writeFile("/input.pdf", input);
    await fs.mkdir("/out");
    if (blocked) await fs.mkdir("/out/doc-outline.html");
    const carrier = createCommandArguments(["-c", "/input.pdf", "/out/doc"]);
    let stderr = "";
    const result = await createPdftohtmlCommand().execute({
      command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs.fuse!,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stderr, outline && blocked ? "I/O Error: Couldn't open html file '/out/doc-outline.html'\n" : "");
    assert.deepEqual(await fs.readFile("/input.pdf"), input);
    assert.deepEqual(await fs.readdir("/scratch"), []);
    if (blocked) assert.equal((await fs.stat("/out/doc-outline.html")).type, "directory");
    const html = async (name: string) => new TextDecoder().decode(await fs.readFile(`/out/${name}`));
    assert.ok((await html("doc.html")).includes('src="doc-1.html"'));
    const navigation = await html("doc_ind.html");
    assert.ok(navigation.includes('href="doc-1.html"'));
    assert.equal(navigation.includes('href="doc-outline.html"'), outline && !blocked);
    const page = await html("doc-1.html");
    assert.ok(page.includes('<a name=1>'));
    assert.ok(page.includes('src="doc001.png"'));
    assert.ok((await fs.readFile("/out/doc001.png")).length > 0);
    if (outline && !blocked) assert.ok((await html("doc-outline.html")).includes('href="doc-1.html#1" target="contents"'));
    assert.deepEqual((await fs.readdir("/out")).map(entry => entry.name).sort(),
      ["doc.html", "doc_ind.html", "doc-1.html", "doc001.png", ...(outline || blocked ? ["doc-outline.html"] : [])].sort());
  });
}
