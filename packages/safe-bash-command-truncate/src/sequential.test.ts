import assert from "node:assert/strict";
import { test } from "node:test";
import { createFsFromVolume, Volume } from "memfs";
import { evalSyncTruncate } from "./sync.js";

// GNU coreutils 9.7: each operand observes the preceding operand's resize.
for (const [size, operands, expected] of [
  ["+1", ["/file", "/file"], "abcde\0\0"],
  ["-1", ["/file", "/file"], "abc"],
  ["+1", ["/file", "/alias"], "abcde\0\0"],
  ["-1", ["/alias", "/file"], "abc"],
  ["+1", ["/file"], "abcde\0"],
  ["3", ["/file", "/alias"], "abc"],
] as const) {
  test(`sync truncate applies ${size} sequentially to ${operands.join(" ")}`, () => {
    const fs = createFsFromVolume(Volume.fromJSON({ "/file": "abcde" }));
    fs.symlinkSync("/file", "/alias");
    const result = evalSyncTruncate([`-s${size}`, ...operands],
      path => fs.readFileSync(path) as Buffer,
      (path, bytes) => { fs.writeFileSync(path, bytes); return true; });
    assert.equal(result, "");
    assert.equal(fs.readFileSync("/file", "utf8"), expected);
    assert.equal(fs.readFileSync("/alias", "utf8"), expected);
  });
}

test("sync truncate snapshots the reference size before resizing repeated operands", () => {
  const fs = createFsFromVolume(Volume.fromJSON({ "/file": "abcde" }));
  assert.equal(evalSyncTruncate(["-r/file", "-s+1", "/file", "/file"],
    path => fs.readFileSync(path) as Buffer,
    (path, bytes) => { fs.writeFileSync(path, bytes); return true; }), "");
  assert.equal(fs.readFileSync("/file", "utf8"), "abcde\0");
});

test("sync truncate keeps its output bound for repeated growth", () => {
  const fs = createFsFromVolume(Volume.fromJSON({ "/file": Buffer.alloc(1048575) }));
  const sizes: number[] = [];
  assert.equal(evalSyncTruncate(["-s+1", "/file", "/file"],
    path => fs.readFileSync(path) as Buffer,
    (path, bytes) => { sizes.push(bytes.length); fs.writeFileSync(path, bytes); return true; }), undefined);
  assert.deepEqual(sizes, [1048576]);
  assert.equal(fs.statSync("/file").size, 1048576);
});
