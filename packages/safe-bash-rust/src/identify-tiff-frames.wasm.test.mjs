import assert from "node:assert/strict";
import test from "node:test";
import {inflateSync} from "node:zlib";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs";
import {RustWasmBash} from "./index.js";

// Independently Pillow-generated, LZW TIFF; ImageMagick 7.1.2-37 reference.
const bytes = inflateSync(Buffer.from("eJzz9NRiUGFgYKiYk+xx85BBl9tFDSnXxRkivYsCTSYJMOTVeOgxcDEwMDIzMAJVKQAxI5QtAcRMQDYzkF4ExMxQcQ4gZoOymYBYkJEFLi4KFQfpEUMyRxyqRhqIZaDiIHwNrI8DrBcCPIHuVYO41+fmIQsU93axqTIx8PR07kdysSKSiyWRXBzCSNjFO3C4WBLJxbJoLm5jRHUxknu9bh4yQXWvm6CpAMMUkbPfEO5VQnKvFJJ7WZgIuzeDEbt7pZDcK4fmXjMmXO59e8hRkIGBh2lBe2hvxgFWSZmXi1at6pf3vi7yAil8lZHcK43k3i1EuFeCCbt7pfGE7zM87jXkBLqXecPyIO2NTMuTJ0woCQwNrbfb9DmuFuFeFST3yiC5N4WZsHtP4HCvDJ7wncaMMz343jxkhZYeLhY4MtTYccZiz3GySO4VYSHs3gpm7O6VxeNeNxY84csLCt8F672A4auezN8CCt/98mfuBDliz29ySO49QoR7NViwu1cOj3u/4XRvsv/NQ3Zo5QMfI8O8oEn/GLDnN+QSrYSVsHtv4HAvcomGnn6XseJy72Ng+WuIXj5c5GBYVXajD3t+Qy7PVNgIu7eDlXB5hh6+YWw43Qssfy0x0q87g7iAwlPs+Q25PLtChHst2EgvzxgYUN0LALC+m44=", "base64"));

test("native WASM identifies each TIFF frame and preserves input", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/frames.tiff", bytes);
  const bash = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const ping of ["", "-ping"]) {
      for (const [selection, frames] of [["", Array.from({length: 10}, (_, i) => i)],
        ["[9]", [9]], ["[2-0]", [2, 1, 0]], ["[2,0,2]", [2, 0, 2]]]) {
        const result = await bash.exec(`identify ${ping} -format '%s %w %h %n\\n' '/frames.tiff${selection}'`, {fs});
        const expected = frames.map(i => `${i} ${32 + i % 5} ${24 + i % 7} ${frames.length}\n`).join("");
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
      }
      const missing = await bash.exec(`identify ${ping} '/frames.tiff[10]'`, {fs});
      assert.equal(missing.exitCode, 1);
      assert.equal(missing.stdout, "");
    }
    assert.equal(bash._companion, null);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/frames.tiff")), bytes);
  } finally {await bash.dispose();}
});

test("TIFF frame output stays within the configured output budget", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/frames.tiff", bytes);
  const bash = new RustWasmBash({cwd: "/", forceNative: true, limits: {maxOutputBytes: 128}});
  try {
    const result = await bash.exec("identify -ping -format '%s %w %h %n 01234567890123456789\\n' /frames.tiff", {fs});
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /output byte limit exceeded/);
    assert.equal(bash._companion, null);
  } finally {await bash.dispose();}
});
