import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/shell.js";
import { fileCommands } from "../../../src/commands/file/index.js";
import { toByteSource } from "../../../src/contracts/index.js";
import { run } from "./helpers.js";

for (const size of [65535, 65536, 65537, 131072, 262143]) {
  test(`complete ${size}-byte JSON is recognized through Shell`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", Buffer.from(`{"value":"${"x".repeat(size - 12)}"}`));
    const shell = new Shell({ fs: fs });
    shell.use(fileCommands());
    try {
      for (const [flags, expected] of [["-bi", "application/json; charset=us-ascii\n"], ["-b --mime-type", "application/json\n"]]) {
        const result = await shell.exec(`file ${flags} /input`);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, expected);
      }
    } finally { await shell.dispose(); }
  });
}

test("native file and stdin JSON share the larger bounded extent", async () => {
  const bytes = Buffer.from(`{"value":"${"x".repeat(65537 - 12)}"}`);
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input", bytes);
  const fs = memory;
  for (const result of [
    await run(["-bi", "/input"], {}, { fs }),
    await run(["-bi", "-"], {}, { stdin: toByteSource(bytes) }),
  ]) {
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "application/json; charset=us-ascii\n");
  }
});

test("an explicit cap and invalid suffix retain plain-text classification", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const text of [
    `{"value":"${"x".repeat(262144 - 12)}"}`,
    `${" ".repeat(65534)}{} trailing bytes`,
  ]) {
    await writeFuseFile(fs, "/input", Buffer.from(text));
    const result = await run(["-bi", "/input"], { limits: { maxSniffBytes: 256 * 1024 } }, { fs: fs });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "text/plain; charset=us-ascii\n");
  }
});

test("the configured sniff cap never certifies a JSON prefix from metadata", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/input", Buffer.from("{} trailing bytes"));
  let reads = 0;
  let closed = false;
  const fs = memory, lookup = fs.lookup, read = fs.read, release = fs.release;
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, size: 2n } };
  };
  fs.read = async (...args) => { reads++; assert.equal(args[3], 2); return read(...args); };
  fs.release = async (...args) => { await release(...args); closed = true; };
  const result = await run(["-bi", "/input"], { limits: { maxSniffBytes: 2 } }, { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "text/plain; charset=us-ascii\n");
  assert.equal(reads, 1);
  assert.equal(closed, true);
});
