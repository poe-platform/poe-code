import assert from "node:assert/strict";
import test from "node:test";
import { BytePath } from "@poe-code/safe-fs/contracts";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { filesystem, run } from "./helpers.test-support.js";

// GNU diffutils 3.10 C-locale filename quoting; labels are copied verbatim.
for (const [name, quoted] of [["a\\b", "a\\\\b"], ["a\tb", "a\\tb"], ["a\rb", "a\\rb"], ["a\nb", "a\\nb"], ["plain", "plain"]]) {
  test(`recursive Unix name ${JSON.stringify(name)}`, async () => {
    const result = await run("diff", ["-r", "left", "right"], {
      files: { [`left/${name}`]: "old\n", [`right/${name}`]: "new\n", "left/same": "same\n", "right/same": "same\n" },
    });
    const path = (side: string) => name === "plain" ? `${side}/${quoted}` : `"${side}/${quoted}"`;
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `diff -r ${path("left")} ${path("right")}\n1c1\n< old\n---\n> new\n`);
    assert.equal(Buffer.from(await readFuseFile(result.fs, `/work/left/${name}`)).toString(), "old\n");
  });
  test(`explicit Unix operand and label ${JSON.stringify(name)}`, async () => {
    const result = await run("diff", ["-u", "-L", name!, "-L", "new", name!, "right"], { files: { [name!]: "old\n", right: "new\n" } });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `--- ${name}\n+++ new\n@@ -1 +1 @@\n-old\n+new\n`);
  });
}

test("recursive byte names retain their identity, quote headers, and match byte exclusion files", async t => {
  const fs = await filesystem({ "left/keep": "old\n", "right/keep": "new\n", patterns: Uint8Array.of(255, 10) });
  for (const side of ["left", "right"]) {
    const dir = new BytePath(Buffer.from(`/work/${side}/raw`));
    await mkdirFusePath(fs, dir);
    await writeFuseFile(fs, new BytePath(Buffer.concat([dir.bytes(), Buffer.from("/f")])), Buffer.from(side === "left" ? "old\n" : "new\n"));
    await writeFuseFile(fs, `/work/${side}/�`, Buffer.from("same\n"));
  }
  const lookup = fs.lookup, readdir = fs.readdir;
  t.mock.method(fs, "lookup", (...[parent, name, options]: Parameters<typeof lookup>) => lookup(parent, name.length === 1 && name[0] === 255 ? Buffer.from("raw") : name, options));
  t.mock.method(fs, "readdir", async (...args: Parameters<typeof readdir>) => {
    const page = await readdir(...args);
    return { ...page, entries: page.entries.map(entry => ({ ...entry, name: Buffer.from(entry.name).toString() === "raw" ? Uint8Array.of(255) : entry.name })) };
  });
  const result = await run("diff", ["-r", "left", "right"], { fs });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, 'diff -r left/keep right/keep\n1c1\n< old\n---\n> new\n'
    + 'diff -r "left/\\377/f" "right/\\377/f"\n1c1\n< old\n---\n> new\n');
  const buffered = await run("diff", ["-r", "-I", "^ignored$", "left", "right"], { fs, buffered: true });
  assert.equal(buffered.exitCode, 1, buffered.stderr);
  assert.equal(buffered.stderr, "");
  assert.equal(buffered.stdout, result.stdout.replaceAll("diff -r ", () => "diff -r -I '^ignored$' "));
  const excluded = await run("diff", ["-rq", "-X", "patterns", "left", "right"], { fs });
  assert.equal(excluded.exitCode, 1, excluded.stderr);
  assert.equal(excluded.stderr, "");
  assert.equal(excluded.stdout, "Files left/keep and right/keep differ\n");
  const chunks: Uint8Array[] = [];
  const brief = await run("diff", ["-rq", "left", "right"], { fs, stdout: { async write(bytes) { chunks.push(bytes.slice()); } } });
  assert.equal(brief.exitCode, 1, brief.stderr);
  assert.deepEqual(Buffer.concat(chunks), Buffer.concat([Buffer.from("Files left/keep and right/keep differ\nFiles left/"), Buffer.from([255]), Buffer.from("/f and right/"), Buffer.from([255]), Buffer.from("/f differ\n")]));
});
