import assert from "node:assert/strict";
import test from "node:test";
import { Volume } from "memfs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createLineEndingExecutor } from "./command.js";
import { evalSyncLineEndings } from "./sync.js";

for (const command of ["dos2unix", "unix2dos"] as const) {
  const input = command === "dos2unix" ? "a\r\n" : "a\n";
  const expected = command === "dos2unix" ? "a\n\n" : "a\r\n\r\n";
  for (const newFile of [false, true]) {
    test(`${command} defers multiple ${newFile ? "new" : "old"} files before any write`, async context => {
      const volume = Volume.fromJSON({ "/first": input, "/second": input });
      const args = ["-q", "-l", ...(newFile ? ["-n", "/first", "/first-out", "/second", "/second-out"] : ["/first", "/second"])];
      let writes = 0;
      const result = evalSyncLineEndings(command, undefined, args,
        path => new Uint8Array(volume.readFileSync(path) as Buffer),
        (path, bytes) => {
          if (++writes === 2) return false;
          volume.writeFileSync(path, bytes);
          return true;
        });
      assert.equal(result, undefined);
      assert.equal(writes, 0, "fallback must not follow a committed prefix");
      assert.deepEqual(volume.toJSON(), { "/first": input, "/second": input });

      const fs = createMemoryFuseFileSystem();
      context.after(() => fs.destroy());
      for (const path of ["/first", "/second"]) await writeFuseFile(fs, path, volume.readFileSync(path) as Buffer);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const completed = await createLineEndingExecutor(command, {})({
        command, args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: toByteSource(""),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.deepEqual({ ...completed, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }, {
        exitCode: 0, stdout: "", stderr: "",
      });
      for (const path of ["/first", "/second"]) {
        assert.equal(Buffer.from(await readFuseFile(fs, newFile ? `${path}-out` : path)).toString(), expected);
        if (newFile) assert.equal(Buffer.from(await readFuseFile(fs, path)).toString(), input);
      }
    });

    test(`${command} still converts a single ${newFile ? "new" : "old"} file synchronously`, () => {
      const volume = Volume.fromJSON({ "/input": input });
      let writes = 0;
      assert.deepEqual(evalSyncLineEndings(command, undefined, ["-q", "-l", ...(newFile ? ["-n", "/input", "/output"] : ["/input"])],
        path => new Uint8Array(volume.readFileSync(path) as Buffer),
        (path, bytes) => { writes++; volume.writeFileSync(path, bytes); return true; }), new Uint8Array());
      assert.equal(writes, 1);
      assert.equal(volume.readFileSync(newFile ? "/output" : "/input", "utf8"), expected);
      if (newFile) assert.equal(volume.readFileSync("/input", "utf8"), input);
    });
  }

  test(`${command} defers repeated operands without writing`, () => {
    let writes = 0;
    assert.equal(evalSyncLineEndings(command, undefined, ["-q", "-l", "/input", "/input"],
      () => Buffer.from(input), () => { writes++; return true; }), undefined);
    assert.equal(writes, 0);
  });
}
