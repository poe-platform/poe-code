import assert from "node:assert/strict";
import { test } from "node:test";
import { createFsFromVolume, Volume } from "memfs";
import { evalSyncTruncate } from "./index.js";

for (const failure of ["denied", "throw", "unsafe-path", "oversized", "repeated"]) {
  test(`sync truncate declines multiple operands before any write: ${failure}`, () => {
    const fs = createFsFromVolume(Volume.fromJSON({ "/file": "hello", "/oversized": "x".repeat(1048576) }));
    const second = failure === "unsafe-path" ? "dir/../file" : failure === "repeated" ? "file" : failure;
    const result = evalSyncTruncate(["-s+1", "file", second],
      path => fs.existsSync(`/${path}`) ? fs.readFileSync(`/${path}`) as Buffer : undefined,
      (path, bytes) => {
        if (path === "denied") return false;
        if (path === "throw") throw new Error("write denied");
        fs.writeFileSync(`/${path}`, bytes);
        return true;
      });
    assert.equal(result, undefined);
    assert.equal(fs.readFileSync("/file", "utf8"), "hello");
    assert.equal(fs.statSync("/oversized").size, 1048576);
  });
}

for (const name of ["plain", "é", "文件", "📝", "\uFEFFfile"]) {
  test(`sync truncate preserves target pathname ${JSON.stringify(name)}`, () => {
    const fs = createFsFromVolume(Volume.fromJSON({ [`/${name}`]: "abcd", "/Ã©": "untouched" }));
    const result = evalSyncTruncate(["-s2", name],
      path => fs.existsSync(`/${path}`) ? fs.readFileSync(`/${path}`) as Buffer : undefined,
      (path, bytes) => { fs.writeFileSync(`/${path}`, bytes); return true; });
    assert.equal(result, "");
    assert.deepEqual(fs.readdirSync("/").sort(), [name, "Ã©"].sort());
    assert.equal(fs.readFileSync(`/${name}`, "utf8"), "ab");
    assert.equal(fs.readFileSync("/Ã©", "utf8"), "untouched");
  });

  test(`sync truncate preserves reference pathname ${JSON.stringify(name)}`, () => {
    const fs = createFsFromVolume(Volume.fromJSON({ [`/${name}`]: "ab", "/target": "abcd", "/Ã©": "untouched" }));
    const result = evalSyncTruncate([`--reference=${name}`, "target"],
      path => fs.existsSync(`/${path}`) ? fs.readFileSync(`/${path}`) as Buffer : undefined,
      (path, bytes) => { fs.writeFileSync(`/${path}`, bytes); return true; });
    assert.equal(result, "");
    assert.equal(fs.readFileSync("/target", "utf8"), "ab");
    assert.equal(fs.readFileSync(`/${name}`, "utf8"), "ab");
    assert.equal(fs.readFileSync("/Ã©", "utf8"), "untouched");
  });
}

test("sync truncate declines unsafe paths and oversized output without writes", () => {
  for (const args of [["-s2", "é/../target"], ["-s2", "é/"], ["-ré/../ref", "target"], ["-s1048577", "é"]]) {
    const writes: string[] = [];
    assert.equal(evalSyncTruncate(args, () => new TextEncoder().encode("abcd"),
      path => { writes.push(path); return true; }), undefined);
    assert.deepEqual(writes, []);
  }
});
