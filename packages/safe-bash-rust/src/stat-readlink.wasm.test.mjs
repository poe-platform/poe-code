import assert from "node:assert/strict";
import test from "node:test";
import { FsError, createMemoryFuseFileSystem, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { RustWasmBash } from "./index.js";

for (const error of [null, "EIO", "EFBIG"]) {
  test(`stat preserves symlink read ${error ?? "success"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/target", new TextEncoder().encode("ABC"));
    await symlinkFusePath(fs, "target", "/link");
    let reads = 0;
    const shell = new RustWasmBash({cwd: "/", forceNative: true, fs: {
      ...fs,
      readlink: async (...args) => {
        reads++;
        if (error) throw new FsError(error, {syscall: "readlink", message: `stat-link-${error}`});
        return fs.readlink(...args);
      },
    }});
    try {
      for (const [command, stdout] of [
        ["stat -c '%n' link", "link\n"],
        ["stat -c '%N' target", "'target'\n"],
        ["stat -f '%Y' target", "\n"],
      ]) {
        const result = await shell.exec(command);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, stdout);
        assert.equal(result.stderr, "");
      }
      assert.equal(reads, 0);
      for (const [command, stdout] of [
        ["stat -c '%N' link", "'link' -> 'target'\n"],
        ["stat -f '%Y' link", "target\n"],
        ["stat -L -c '%N' link", "'link'\n"],
      ]) {
        const result = await shell.exec(command);
        assert.equal(result.exitCode, error ? 1 : 0, result.stderr);
        assert.equal(result.stdout, error ? "" : stdout);
        if (error) assert.match(result.stderr, new RegExp(`stat: ${error}:.*stat-link-${error}`));
        else assert.equal(result.stderr, "");
      }
      assert.equal(reads, 3);
      const multiple = await shell.exec("stat -c '%N' target link target");
      assert.equal(multiple.exitCode, error ? 1 : 0, multiple.stderr);
      assert.equal(multiple.stdout, error === "EFBIG" ? "'target'\n"
        : error === "EIO" ? "'target'\n'target'\n"
        : "'target'\n'link' -> 'target'\n'target'\n");
      if (error) assert.match(multiple.stderr, new RegExp(`stat: ${error}:.*stat-link-${error}`));
      else assert.equal(multiple.stderr, "");
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
