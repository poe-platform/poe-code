import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, ghCommands } from "../src/index.js";

test("bundled gh rejects pagination with input before sending HTTP", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/payload.json", new TextEncoder().encode('{"body":1}'));
  let requests = 0;
  const shell = new Shell({ fs }).use(ghCommands({ http: async () => {
    requests++;
    return { status: 200, headers: {}, body: new TextEncoder().encode("[1]") };
  } }));
  try {
    for (const input of ["payload.json", "missing.json", "-"]) {
      for (const method of ["", "--method GET", "--method POST"]) {
        const result = await shell.exec(`gh api probe --paginate --input ${input} ${method}`, { stdin: '{"body":1}' });
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /cannot use --paginate with --input/u);
        assert.equal(requests, 0);
      }
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled gh joins REST array pages and keeps slurp page arrays", async () => {
  const fs = createMemoryFuseFileSystem();
  const pages = ["[1]", "[]", "[2]", "[]"];
  let requests = 0;
  const shell = new Shell({ fs }).use(ghCommands({ http: async () => {
    const page = requests++ % pages.length;
    return { status: 200, body: new TextEncoder().encode(pages[page]), headers: page < pages.length - 1
      ? { link: `<https://api.github.com/probe?page=${page + 2}>; rel="next"` } : {} };
  } }));
  try {
    const raw = await shell.exec("gh api probe --paginate");
    assert.equal(raw.exitCode, 0, raw.stderr);
    assert.deepEqual(JSON.parse(raw.stdout), [1, 2]);
    const slurp = await shell.exec("gh api probe --paginate --slurp");
    assert.equal(slurp.exitCode, 0, slurp.stderr);
    assert.deepEqual(JSON.parse(slurp.stdout), [[1], [], [2], []]);
    assert.equal(requests, 8);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
