import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { openFuseFile, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { bytes, run } from "./helpers.js";

for (const flag of ["direct", "cio", "nolinks", "noatime", "nocache", "nonblock"]) {
  test(`default dd adapter applies ${flag} to named files`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input", bytes("abcd"));
      const input = await openFuseFile(fs, "/input", { flag: "r" });
      try {
        await fs.setattr!(input.ino, { atimeNs: 1n }, input.fh);
        const result = await run(["if=/input", "of=/output", `iflag=${flag}`, `oflag=${flag}`, "bs=2", "count=1", "status=none"], undefined, { fs });
        assert.deepEqual(result, { exitCode: 0, stdout: bytes(""), stderr: "" });
        assert.deepEqual(await readFuseFile(fs, "/output"), bytes("ab"));
        if (flag === "noatime") assert.equal((await fs.getattr(input.ino, input.fh)).atimeNs, 1n);
        const limited = await run(["if=/input", `iflag=${flag}`, "bs=2", "status=none"], undefined, { fs }, { limits: { maxTransferBytes: 1 } });
        assert.equal(limited.exitCode, 1);
        assert.deepEqual(limited.stdout, bytes(""));
      } finally { await input.release(); }
    } finally { await fs.destroy(); }
  });
}

test("directory flags admit directory inputs but refuse files before truncation", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/output", bytes("keep"));
    assert.deepEqual(await run(["if=/", "iflag=directory", "count=0", "status=none"], undefined, { fs }),
      { exitCode: 0, stdout: bytes(""), stderr: "" });
    const reading = await run(["if=/", "iflag=directory", "status=none"], undefined, { fs });
    assert.equal(reading.exitCode, 1);
    assert.match(reading.stderr, /Is a directory/);
    const result = await run(["of=/output", "oflag=directory", "status=none"], bytes("new"), { fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /Not a directory/);
    assert.deepEqual(await readFuseFile(fs, "/output"), bytes("keep"));
  } finally { await fs.destroy(); }
});

test("nolinks refuses multiply linked output without changing either name", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/output", bytes("keep"));
    const file = await openFuseFile(fs, "/output", { flag: "r" });
    try { await fs.link!(file.ino, fs.root, bytes("alias")); }
    finally { await file.release(); }
    const result = await run(["of=/output", "oflag=nolinks", "status=none"], bytes("new"), { fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /Too many links/);
    assert.deepEqual(await readFuseFile(fs, "/output"), bytes("keep"));
    assert.deepEqual(await readFuseFile(fs, "/alias"), bytes("keep"));
  } finally { await fs.destroy(); }
});

test("unavailable provider I/O controls fail before output mutation", async () => {
  const backing = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(backing, "/output", bytes("keep"));
    const fs = new Proxy(backing, { get(target, key) {
      if (key === "setIoFlags") return undefined;
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const result = await run(["of=/output", "oflag=noatime", "status=none"], bytes("new"), { fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /Operation not supported/);
    assert.deepEqual(await readFuseFile(backing, "/output"), bytes("keep"));
  } finally { await backing.destroy(); }
});
