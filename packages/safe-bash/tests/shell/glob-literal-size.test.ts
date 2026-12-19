import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const pattern of ["p*/manifest.json", "**/manifest.json"]) {
  for (const depth of [1, 16]) test(`size sorting reuses literal stats for ${pattern} at depth ${depth}`, async context => {
    const cwd = "/d".repeat(depth);
    const { fs, shell } = setup({ cwd });
    await mkdirFusePath(fs, cwd, { recursive: true });
    const count = 8;
    for (let index = 0; index < count; index++) {
      await mkdirFusePath(fs, `${cwd}/p${index}`);
      await writeFuseFile(fs, `${cwd}/p${index}/manifest.json`, new Uint8Array(count - index - 1));
    }
    const lookup = context.mock.method(fs, "lookup");
    const forget = context.mock.method(fs, "forget");
    const decoder = new TextDecoder();
    try {
      for (const sort of ["name", "size", "-size"]) {
        const before = lookup.mock.callCount();
        const result = await shell.exec(`shopt -s globstar nullglob; GLOBSORT=${sort}; args ${pattern}`);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        const expected = Array.from({ length: count }, (_, index) => `p${index}/manifest.json`);
        if (sort === "size") expected.reverse();
        assert.deepEqual(JSON.parse(result.stdout), expected);
        const manifests = lookup.mock.calls.slice(before).filter(call => decoder.decode(call.arguments[1]) === "manifest.json");
        assert.equal(manifests.length, count, `${sort} must look up each manifest once`);
      }
    } finally { await shell.dispose(); }
    assert.equal(forget.mock.calls.reduce((count, call) => count + call.arguments[1], 0), lookup.mock.callCount());
  });

  test(`literal size metadata preserves links, missing files, filtering and ties for ${pattern}`, async () => {
    const { fs, shell } = setup({ cwd: "/work", env: { LC_ALL: "C" } });
    for (const name of ["pabsolute", "prelative", "pbroken", "pmissing", "pplain", "ptie", "pignored"]) {
      await mkdirFusePath(fs, `/work/${name}`, { recursive: true });
    }
    await writeFuseFile(fs, "/absolute", new Uint8Array(4));
    await writeFuseFile(fs, "/work/relative", new Uint8Array(2));
    await symlinkFusePath(fs, "/absolute", "/work/pabsolute/manifest.json");
    await symlinkFusePath(fs, "../relative", "/work/prelative/manifest.json");
    await symlinkFusePath(fs, "missing", "/work/pbroken/manifest.json");
    for (const name of ["pplain", "ptie", "pignored"]) await writeFuseFile(fs, `/work/${name}/manifest.json`, new Uint8Array(3));
    try {
      for (const sort of ["size", "-size"]) {
        const result = await shell.exec(`shopt -s globstar nullglob; GLOBIGNORE='pignored/*'; GLOBSORT=${sort}; args ${pattern}`);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        const expected = ["pbroken", "prelative", "pplain", "ptie", "pabsolute"].map(name => `${name}/manifest.json`);
        if (sort === "-size") expected.reverse();
        assert.deepEqual(JSON.parse(result.stdout), expected);
      }
    } finally { await shell.dispose(); }
  });
}
