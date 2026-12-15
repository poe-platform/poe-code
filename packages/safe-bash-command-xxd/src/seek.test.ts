import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createXxdCommand } from "./index.js";

async function run(fs: CommandContext["fs"], args: string[], context: Partial<CommandContext> = {}, maxInputBytes = Infinity) {
  let stdout = "", stderr = "";
  const result = await createXxdCommand({ maxInputBytes }).execute({
    command: "xxd", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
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

// Recorded native xxd output for a 16-byte suffix of ASCII A bytes.
for (const size of [32, 52_000, 5_200_000]) {
  for (const negative of [false, true]) {
    test(`xxd reads only 16 bytes at ${negative ? "negative" : "positive"} offset in ${size} bytes`, async () => {
      const measured = await measuredFile(size);
      const start = size - 16;
      const result = await run(measured.fs, ["-s", negative ? "-16" : String(start), "-l", "16", "/input"]);
      assert.deepEqual(result, {
        exitCode: 0,
        stdout: `${start.toString(16).padStart(8, "0")}: 4141 4141 4141 4141 4141 4141 4141 4141  AAAAAAAAAAAAAAAA\n`,
        stderr: "",
      });
      assert.equal(measured.reads.length, 1);
      assert.deepEqual(measured.reads, [{ offset: BigInt(start), requested: 16, bytes: 16 }]);
      assert.equal(measured.releases(), 1);
      assert.deepEqual(await readFuseFile(measured.fs, "/input"), measured.input);
    });
  }
}

for (const capability of ["absent", "false", "unsupported"] as const) {
  test(`xxd keeps sequential reads when seek capability is ${capability}`, async () => {
    const { fs, reads, releases } = await measuredFile(20_000);
    if (capability === "absent") delete fs.fileInfo;
    else fs.fileInfo = async () => {
      if (capability === "unsupported") throw new FsError("ENOTSUP");
      return { seekable: false, wholeFile: true };
    };
    assert.deepEqual(await run(fs, ["-p", "-s", "19984", "-l", "16", "/input"]), {
      exitCode: 0, stdout: "41".repeat(16) + "\n", stderr: "",
    });
    assert.deepEqual(reads.map(read => read.offset), [0n, 8192n, 16384n]);
    assert.equal(reads.reduce((total, read) => total + read.bytes, 0), 20_000);
    assert.equal(releases(), 1);
  });
}

test("xxd uses a provider range even when its handle is not seekable", async () => {
  const { fs, reads, releases } = await measuredFile(20_000);
  const open = fs.open.bind(fs);
  const ranges: [bigint, bigint | undefined][] = [];
  fs.openReadRange = async (ino, start, end, controls) => {
    ranges.push([start, end]);
    return open(ino, { access: "read", ...controls });
  };
  fs.fileInfo = async () => ({ seekable: false });
  fs.openSnapshot = async () => { assert.fail("range must take precedence over snapshot"); };
  fs.open = async () => { assert.fail("range must not reopen the file"); };
  assert.equal((await run(fs, ["-p", "-s", "10000", "-l", "16", "/input"])).stdout, "41".repeat(16) + "\n");
  assert.deepEqual(ranges, [[10000n, 10016n]]);
  assert.deepEqual(reads, [{ offset: 10000n, requested: 16, bytes: 16 }]);
  assert.equal(releases(), 1);
});

test("xxd preserves snapshot selection when range opens are unsupported", async () => {
  const { fs, reads, releases } = await measuredFile(20_000);
  const open = fs.open.bind(fs);
  let snapshots = 0;
  fs.openReadRange = async () => { throw new FsError("ENOTSUP"); };
  fs.openSnapshot = async (ino, controls) => { snapshots++; return open(ino, { access: "read", ...controls }); };
  fs.open = async () => { assert.fail("snapshot must not reopen the file"); };
  assert.equal((await run(fs, ["-p", "-s", "-16", "-l", "16", "/input"])).stdout, "41".repeat(16) + "\n");
  assert.equal(snapshots, 1);
  assert.deepEqual(reads, [{ offset: 19984n, requested: 16, bytes: 16 }]);
  assert.equal(releases(), 1);
});

test("xxd handles short reads without skipping bytes or reading beyond the range", async () => {
  const { fs, reads, releases } = await measuredFile(20_000);
  const read = fs.read.bind(fs);
  fs.read = (ino, fh, offset, size, controls) => read(ino, fh, offset, Math.min(size, 3), controls);
  assert.equal((await run(fs, ["-p", "-s", "10000", "-l", "16", "/input"])).stdout, "41".repeat(16) + "\n");
  assert.deepEqual(reads.map(read => read.offset), [10000n, 10003n, 10006n, 10009n, 10012n, 10015n]);
  assert.equal(reads.reduce((total, read) => total + read.bytes, 0), 16);
  assert.equal(releases(), 1);
});

test("xxd preserves EOF and displaced addresses", async () => {
  const { fs, reads } = await measuredFile(32);
  assert.deepEqual(await run(fs, ["-s", "100", "-l", "16", "/input"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(reads, [{ offset: 100n, requested: 16, bytes: 0 }]);
  assert.deepEqual(await run(fs, ["-s", "-33", "/input"]), { exitCode: 4, stdout: "", stderr: "xxd: Sorry, cannot seek.\n" });
  assert.deepEqual(await run(fs, ["-s", "-2", "-o", "10", "-l", "16", "/input"]), {
    exitCode: 0, stdout: "00000028: 4141                                     AA\n", stderr: "",
  });
});

for (const operand of [[], ["-"]]) {
  test(`xxd keeps stdin sequential with operands ${JSON.stringify(operand)}`, async () => {
    let consumed = 0, closed = false;
    const stdin = (async function* () {
      try {
        for (const text of ["abcd", "efgh", "ijkl"]) { consumed += text.length; yield Buffer.from(text); }
      } finally { closed = true; }
    })();
    assert.deepEqual(await run(createMemoryFuseFileSystem(), ["-s", "5", "-l", "2", ...operand], { stdin }), {
      exitCode: 0, stdout: "00000005: 6667                                     fg\n", stderr: "",
    });
    assert.equal(consumed, 8);
    assert.equal(closed, true);
    assert.equal((await run(createMemoryFuseFileSystem(), ["-s", "-1", ...operand])).exitCode, 2);
  });
}

test("xxd reverse seek changes output addresses and never skips input", async () => {
  const { fs, reads } = await measuredFile(0);
  await writeFuseFile(fs, "/input", Buffer.from("00000000: 4142\n"));
  assert.deepEqual(await run(fs, ["-r", "-s", "2", "/input"]), { exitCode: 0, stdout: "\0\0AB", stderr: "" });
  assert.equal(reads[0]?.offset, 0n);
});

test("xxd budgets only admitted range bytes and closes on input-budget failures", async () => {
  const { fs, releases } = await measuredFile(20_000);
  const args = ["-p", "-s", "10000", "-l", "16", "/input"];
  const totals: number[] = [];
  assert.equal((await run(fs, args, { inputBudget: { maxBytes: 16, check(total) { totals.push(total); } } }, 16)).exitCode, 0);
  assert.deepEqual(totals, [16]);
  const limited = await run(fs, args, {}, 15);
  assert.equal(limited.exitCode, 1);
  assert.match(limited.stderr, /input limit exceeded/u);
  const failure = Object.assign(new Error("budget"), { name: "BudgetExceededError" });
  await assert.rejects(run(fs, args, { inputBudget: { maxBytes: 15, check() { throw failure; } } }), error => error === failure);
  assert.equal(releases(), 3);
});

for (const operation of ["openReadRange", "openSnapshot", "fileInfo", "read"] as const) {
  test(`xxd preserves permission errors from ${operation}`, async () => {
    const { fs, reads, releases } = await measuredFile(32);
    fs[operation] = async () => { throw new FsError("EACCES"); };
    const result = await run(fs, ["-s", "16", "-l", "16", "/input"]);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /EACCES/u);
    assert.equal(result.stdout, "");
    assert.equal(reads.length, 0);
    assert.equal(releases(), operation === "fileInfo" || operation === "read" ? 1 : 0);
  });
}

test("xxd releases a positioned input when a read is cancelled", async () => {
  const { fs, releases } = await measuredFile(32);
  const controller = new AbortController();
  const read = fs.read.bind(fs);
  fs.read = async (...args) => {
    const bytes = await read(...args);
    controller.abort();
    return bytes;
  };
  await assert.rejects(run(fs, ["-s", "16", "/input"], { signal: controller.signal }), { name: "AbortError" });
  assert.equal(releases(), 1);
});

test("xxd releases a positioned input when stdout fails", async () => {
  const { fs, releases } = await measuredFile(20_000);
  const result = await run(fs, ["-s", "16", "/input"], { stdout: { async write() { throw new Error("sink failed"); } } });
  assert.equal(result.exitCode, 1);
  assert.equal(releases(), 1);
});

test("xxd falls back to a normal retained handle only for unsupported opens", async () => {
  const { fs, reads, releases } = await measuredFile(32);
  fs.openReadRange = fs.openSnapshot = async () => { throw new FsError("ENOTSUP"); };
  assert.equal((await run(fs, ["-p", "-s", "16", "-l", "16", "/input"])).stdout, "41".repeat(16) + "\n");
  assert.deepEqual(reads, [{ offset: 16n, requested: 16, bytes: 16 }]);
  assert.equal(releases(), 1);
});

test("xxd counts discarded bytes against the sequential input budget", async () => {
  const { fs, releases } = await measuredFile(32);
  fs.fileInfo = async () => ({ seekable: false });
  const result = await run(fs, ["-p", "-s", "16", "-l", "16", "/input"], {}, 16);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /input limit exceeded/u);
  assert.equal(releases(), 1);
});

for (const readFails of [false, true]) {
  test(`xxd forgets lookups and preserves the primary error when release fails (read failure: ${readFails})`, async () => {
    const { fs, releases } = await measuredFile(32);
    let forgotten = 0;
    const forget = fs.forget.bind(fs);
    fs.forget = async (...args) => { forgotten++; await forget(...args); };
    const release = fs.release.bind(fs);
    fs.release = async (...args) => { await release(...args); throw new FsError("EIO"); };
    if (readFails) fs.read = async () => { throw new FsError("EACCES"); };
    const result = await run(fs, ["-p", "-s", "16", "-l", "16", "/input"]);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(readFails ? "EACCES" : "EIO"));
    assert.equal(releases(), 1);
    assert.ok(forgotten > 0);
  });
}
