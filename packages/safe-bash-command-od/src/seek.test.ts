import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createOdCommand } from "./index.js";

async function run(fs: CommandContext["fs"], args: string[], context: Partial<CommandContext> = {}, maxInputBytes = Infinity) {
  let stdout = "", stderr = "";
  const result = await createOdCommand({ maxInputBytes }).execute({
    command: "od", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...context,
  });
  return { ...result, stdout, stderr };
}

async function measuredFile(size: number) {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(size).fill(65);
  await writeFuseFile(fs, "/input", input);
  const reads: { offset: bigint; requested: number; bytes: number }[] = [];
  const read = fs.read.bind(fs);
  fs.read = async (ino, fh, offset, requested, options) => {
    const bytes = await read(ino, fh, offset, requested, options);
    reads.push({ offset, requested, bytes: bytes.length });
    return bytes;
  };
  let releases = 0;
  const release = fs.release.bind(fs);
  fs.release = async (...args) => { releases++; await release(...args); };
  return { fs, input, reads, releases: () => releases };
}

// Recorded GNU od output for a 16-byte suffix of ASCII A bytes.
for (const size of [32, 52_000, 5_200_000]) {
  test(`od reads only 16 bytes from a ${size}-byte file`, async () => {
    const { fs, input, reads, releases } = await measuredFile(size);
    assert.deepEqual(await run(fs, ["-An", "-tx1", "-j", String(size - 16), "-N16", "/input"]), {
      exitCode: 0, stdout: " 41".repeat(16) + "\n", stderr: "",
    });
    assert.deepEqual(reads, [{ offset: BigInt(size - 16), requested: 16, bytes: 16 }]);
    assert.equal(releases(), 1);
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
  });
}

for (const capability of ["absent", "false", "unsupported"] as const) {
  test(`od reads sequentially when seek capability is ${capability}`, async () => {
    const { fs, reads } = await measuredFile(20_000);
    if (capability === "absent") delete fs.fileInfo;
    else fs.fileInfo = async () => {
      if (capability === "unsupported") throw new FsError("ENOTSUP");
      return { seekable: false, wholeFile: true };
    };
    assert.deepEqual(await run(fs, ["-An", "-tx1", "-j19984", "-N16", "/input"]), {
      exitCode: 0, stdout: " 41".repeat(16) + "\n", stderr: "",
    });
    assert.deepEqual(reads.map(read => read.offset), [0n, 8192n, 16384n]);
    assert.equal(reads.reduce((sum, read) => sum + read.bytes, 0), 20_000);
  });
}

test("od uses range handles before snapshots even without handle seekability", async () => {
  const { fs, reads, releases } = await measuredFile(32);
  const open = fs.open.bind(fs);
  const ranges: [bigint, bigint | undefined][] = [];
  fs.openReadRange = async (ino, start, end, controls) => {
    ranges.push([start, end]);
    return open(ino, { access: "read", ...controls });
  };
  fs.fileInfo = async () => ({ seekable: false });
  fs.openSnapshot = fs.open = async () => assert.fail("range must retain its handle");
  assert.equal((await run(fs, ["-An", "-tx1", "-j16", "-N16", "/input"])).stdout, " 41".repeat(16) + "\n");
  assert.deepEqual(ranges, [[16n, 32n]]);
  assert.deepEqual(reads, [{ offset: 16n, requested: 16, bytes: 16 }]);
  assert.equal(releases(), 1);
});

test("od uses retained snapshot size and contents when pathname contents change", async () => {
  const { fs, reads, releases } = await measuredFile(32);
  const snapshot = fs.openSnapshot!.bind(fs);
  fs.openReadRange = async () => { throw new FsError("ENOTSUP"); };
  fs.openSnapshot = async (ino, controls) => {
    const fh = await snapshot(ino, controls);
    await writeFuseFile(fs, "/input", Uint8Array.of(66));
    return fh;
  };
  assert.deepEqual(await run(fs, ["-Ad", "-tx1", "-j16", "-N16", "/input"]), {
    exitCode: 0, stdout: "0000016" + " 41".repeat(16) + "\n0000032\n", stderr: "",
  });
  assert.deepEqual(reads, [{ offset: 16n, requested: 16, bytes: 16 }]);
  assert.equal(releases(), 2); // Writer and retained reader.
});

test("od skips across operands and joins partial rows", async () => {
  const { fs, reads } = await measuredFile(32);
  await writeFuseFile(fs, "/last", Buffer.from("BCDE"));
  assert.deepEqual(await run(fs, ["-Ad", "-tx1", "-j62", "-N6", "/input", "/input", "/last"]), {
    exitCode: 0, stdout: "0000062 41 41 42 43 44 45\n0000068\n", stderr: "",
  });
  assert.equal(reads.reduce((sum, read) => sum + read.bytes, 0), 6);
  assert.equal(reads[0]?.offset, 30n);
});

test("od reports skipped unreadable operands and continues without counting them", async () => {
  const { fs } = await measuredFile(32);
  const snapshot = fs.openSnapshot!.bind(fs);
  let opened = 0;
  fs.openSnapshot = async (...args) => {
    if (++opened === 1) throw new FsError("EACCES", { path: "/input" });
    return snapshot(...args);
  };
  const result = await run(fs, ["-An", "-tx1", "-j48", "-N16", "/input", "/input", "/input"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, " 41".repeat(16) + "\n");
  assert.ok(result.stderr.includes("EACCES"));
});

for (const skip of [32, 33, 64, 65]) {
  test(`od preserves EOF diagnostics at offset ${skip}`, async () => {
    const { fs } = await measuredFile(32);
    assert.deepEqual(await run(fs, ["-Ad", "-tx1", `-j${skip}`, "-N0", "/input", "/input"]),
      skip <= 64 ? { exitCode: 0, stdout: String(skip).padStart(7, "0") + "\n", stderr: "" }
        : { exitCode: 1, stdout: "", stderr: "od: cannot skip past end of input\n" });
  });
}

for (const operands of [[], ["-"], ["-", "-", "/input"]]) {
  test(`od preserves sequential stdin and closes it: ${JSON.stringify(operands)}`, async () => {
    const { fs } = await measuredFile(32);
    let consumed = 0, closed = false;
    const stdin = (async function* () {
      try { for (const value of ["abcd", "efgh"]) { consumed += 4; yield Buffer.from(value); } }
      finally { closed = true; }
    })();
    assert.deepEqual(await run(fs, ["-An", "-tx1", "-j5", "-N2", ...operands], { stdin }), {
      exitCode: 0, stdout: " 66 67\n", stderr: "",
    });
    assert.equal(consumed, 8);
    assert.equal(closed, true);
  });
}

test("od handles short reads and charges only retrieved bytes to the shared budget", async () => {
  const { fs, reads, releases } = await measuredFile(32);
  const read = fs.read.bind(fs);
  fs.read = (ino, fh, offset, size, controls) => read(ino, fh, offset, Math.min(size, 3), controls);
  const totals: number[] = [];
  assert.equal((await run(fs, ["-An", "-tx1", "-j30", "-N6", "/input", "/input"], {
    inputBudget: { maxBytes: 6, check(total) { totals.push(total); } },
  }, 6)).stdout, " 41".repeat(6) + "\n");
  assert.equal(reads.reduce((sum, read) => sum + read.bytes, 0), 6);
  assert.equal(totals.at(-1), 6);
  assert.equal(releases(), 2);
});

test("od closes range handles on local and shared budget failures", async () => {
  const { fs, releases } = await measuredFile(32);
  const args = ["-An", "-tx1", "-j16", "-N16", "/input"];
  assert.ok((await run(fs, args, {}, 15)).stderr.includes("input limit exceeded"));
  const failure = Object.assign(new Error("budget"), { name: "BudgetExceededError" });
  await assert.rejects(run(fs, args, { inputBudget: { maxBytes: 15, check() { throw failure; } } }), error => error === failure);
  assert.equal(releases(), 2);
});

for (const operation of ["openReadRange", "openSnapshot", "fileInfo", "read"] as const) {
  test(`od preserves permission errors from ${operation}`, async () => {
    const { fs, releases } = await measuredFile(32);
    fs[operation] = async () => { throw new FsError("EACCES"); };
    const result = await run(fs, ["-An", "-j16", "-N16", "/input"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("EACCES"));
    assert.equal(releases(), operation === "fileInfo" || operation === "read" ? 1 : 0);
  });
}

test("od releases a range handle when a read is cancelled", async () => {
  const { fs, releases } = await measuredFile(32);
  const controller = new AbortController();
  const read = fs.read.bind(fs);
  fs.read = async (...args) => { const bytes = await read(...args); controller.abort(); return bytes; };
  await assert.rejects(run(fs, ["-j16", "-N16", "/input"], { signal: controller.signal }), { name: "AbortError" });
  assert.equal(releases(), 1);
});

test("od falls back to ordinary opens only when optional opens are unsupported", async () => {
  const { fs, reads, releases } = await measuredFile(32);
  fs.openReadRange = fs.openSnapshot = async () => { throw new FsError("ENOTSUP"); };
  assert.deepEqual(await run(fs, ["-An", "-tx1", "-j16", "-N16", "/input"]), {
    exitCode: 0, stdout: " 41".repeat(16) + "\n", stderr: "",
  });
  assert.deepEqual(reads, [{ offset: 16n, requested: 16, bytes: 16 }]);
  assert.equal(releases(), 1);
});

test("od counts discarded sequential bytes against the input budget", async () => {
  const { fs, releases } = await measuredFile(32);
  fs.fileInfo = async () => ({ seekable: false });
  const result = await run(fs, ["-An", "-tx1", "-j16", "-N16", "/input"], {}, 16);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("input limit exceeded"));
  assert.equal(releases(), 1);
});

test("od skips across files, stdin and missing operands without rereading stdin", async () => {
  const { fs, reads } = await measuredFile(32);
  assert.deepEqual(await run(fs, ["-An", "-tx1", "-j38", "-N2", "/input", "-", "-", "/input"], {
    stdin: toByteSource("bcde"),
  }), { exitCode: 0, stdout: " 41 41\n", stderr: "" });
  assert.deepEqual(reads, [{ offset: 2n, requested: 2, bytes: 2 }]);
  const missing = await run(fs, ["-An", "-tx1", "-j16", "-N16", "/missing", "/input"]);
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stdout, " 41".repeat(16) + "\n");
  assert.ok(missing.stderr.includes("ENOENT"));
});

test("od string mode uses the bounded range and preserves addresses", async () => {
  const { fs, reads } = await measuredFile(32);
  await writeFuseFile(fs, "/input", Buffer.from("x".repeat(16) + "hello\0tail"));
  assert.deepEqual(await run(fs, ["-Ad", "-S3", "-j16", "-N6", "/input"]), {
    exitCode: 0, stdout: "0000016 hello\n", stderr: "",
  });
  assert.deepEqual(reads, [{ offset: 16n, requested: 6, bytes: 6 }]);
});

for (const skip of [32, 33]) {
  test(`od handles nonzero count at or beyond EOF (${skip})`, async () => {
    const { fs, reads, releases } = await measuredFile(32);
    assert.deepEqual(await run(fs, ["-Ad", "-tx1", `-j${skip}`, "-N16", "/input"]),
      skip === 32 ? { exitCode: 0, stdout: "0000032\n", stderr: "" }
        : { exitCode: 1, stdout: "", stderr: "od: cannot skip past end of input\n" });
    assert.equal(reads.length, 0);
    assert.equal(releases(), 1);
  });
}

test("od releases a retained input when stdout fails", async () => {
  const { fs, releases } = await measuredFile(20_000);
  assert.equal((await run(fs, ["-j16", "/input"], {
    stdout: { async write() { throw new Error("sink failed"); } },
  })).exitCode, 1);
  assert.equal(releases(), 1);
});

for (const readFails of [false, true]) {
  test(`od forgets lookups and preserves errors when release fails (read failure: ${readFails})`, async () => {
    const { fs, releases } = await measuredFile(32);
    let forgotten = 0;
    const forget = fs.forget.bind(fs);
    fs.forget = async (...args) => { forgotten++; await forget(...args); };
    const release = fs.release.bind(fs);
    fs.release = async (...args) => { await release(...args); throw new FsError("EIO"); };
    if (readFails) fs.read = async () => { throw new FsError("EACCES"); };
    const result = await run(fs, ["-An", "-tx1", "-j16", "-N16", "/input"]);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(readFails ? "EACCES" : "EIO"));
    assert.equal(releases(), 1);
    assert.ok(forgotten > 0);
  });
}

for (const [count, skip] of [["1T", 1024n ** 4n], ["9007199254740993", 9007199254740993n], ["18446744073709551614", 18446744073709551614n]] as const) {
  test(`od retains exact sparse-file offset ${count} and bounded reads`, async () => {
    const { fs, releases } = await measuredFile(1);
    const getattr = fs.getattr.bind(fs);
    fs.getattr = async (...args) => ({ ...await getattr(...args), size: skip + 1n });
    const open = fs.open.bind(fs);
    fs.openReadRange = async (ino, start, end, controls) => {
      assert.equal(start, skip);
      assert.equal(end, skip + 1n);
      return open(ino, { access: "read", ...controls });
    };
    let reads = 0;
    fs.read = async (_ino, _fh, offset, size) => {
      reads++;
      assert.equal(offset, skip);
      assert.equal(size, 1);
      return Uint8Array.of(65);
    };
    assert.deepEqual(await run(fs, ["-Ad", "-tx1", `-j${count}`, "-N1", "/input"], {}, 1), {
      exitCode: 0, stdout: `${skip} 41\n${skip + 1n}\n`, stderr: "",
    });
    assert.equal(reads, 1);
    assert.equal(releases(), 1);
  });
}
