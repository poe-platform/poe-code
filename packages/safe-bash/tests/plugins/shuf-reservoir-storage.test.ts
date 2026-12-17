import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError, type FuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createShufCommand } from "../../src/shuf.js";

test("public shuf samples a stream within bounded scratch storage", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/entropy", new Uint8Array(1024));
  let peak = 0, live = 0, stdout = "", stderr = "";
  const fs: FuseFileSystem = new Proxy(backing, { get(target, key) {
    if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      peak = Math.max(peak, Number(args[2]) + args[3].length);
      if (peak > 256 * 1024) throw new FsError("ENOSPC");
      return target.write!(...args);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const result = await createShufCommand().execute({
    command: "shuf", args: ["-n1", "--random-source=/entropy"], fs, cwd: "/", env: { LC_ALL: "C" },
    signal: new AbortController().signal,
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    stdin: { async *[Symbol.asyncIterator]() {
      for (let i = 0; i < 64; i++) yield new TextEncoder().encode(`${i}:`.padEnd(16383, "x") + "\n");
    } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.equal(stdout, "63:".padEnd(16383, "x") + "\n");
  assert.ok(peak <= 256 * 1024);
  assert.equal(live, 0);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)), ["entropy"]);
});
