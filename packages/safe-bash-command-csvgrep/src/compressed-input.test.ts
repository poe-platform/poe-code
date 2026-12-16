import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts/command";
import { csvgrep, type CsvgrepCommandOptions, type CsvgrepOptions } from "./command.js";

// Recorded gzip/bz2/lzma bytes and a Zstandard raw frame containing the same CSV.
// csvkit 2.2.0 opens named inputs by suffix; zstandard is an optional upstream codec.
const plain = new TextEncoder().encode("name,city\nAda,London\n");
const archives = {
  gz: "1f8b08008ad7216b02ffcb4bcc4dd549ce2ca9e4724c49d4f1c9cf4bc9cfe30200f7f298c515000000",
  bz2: "425a6839314159265359506a9cbf000007d5800010000420042e2384202000228c98d1a040000c2f3f696484342c781bcd177245385090506a9cbf",
  xz: "fd377a585a000004e6d6b4460200210116000000742fe5a30100146e616d652c636974790a4164612c4c6f6e646f6e0a0000000059ee263ffbb98fcc00012d152f0b716d1fb6f37d010000000004595a",
  zst: "28b52ffd2015a900006e616d652c636974790a4164612c4c6f6e646f6e0a",
};
async function run(path: string, bytes: Uint8Array, configuration: CsvgrepCommandOptions = {}, invocation?: CsvgrepOptions) {
  const fs = createMemoryFuseFileSystem();
  if (path !== "-") await writeFuseFile(fs, "/" + path, bytes);
  let stdout = "", stderr = "", stdinReads = 0;
  const context: CommandContext = {
    command: "csvgrep", args: ["-c", "name", "-m", "Ada", path], cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () { stdinReads++; yield bytes; })(),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  };
  try {
    const result = await csvgrep(context, invocation, configuration);
    assert.equal(result.accounting.retainedBytes, 0);
    if (path !== "-") {
      assert.equal(stdinReads, 0);
      assert.deepEqual(await readFuseFile(fs, "/" + path), bytes);
    }
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}
for (const [suffix, hex] of Object.entries(archives)) {
  const bytes = new Uint8Array(Buffer.from(hex, "hex"));
  test(`csvgrep filters named .${suffix} input`, async () => {
    assert.deepEqual(await run("data.csv." + suffix, bytes), {
      exitCode: 0, stdout: "name,city\nAda,London\n", stderr: "",
    });
  });
  test(`csvgrep rejects corrupt and truncated .${suffix} input`, async () => {
    for (const input of [plain, bytes.subarray(0, bytes.length - 8)]) {
      const result = await run("data.csv." + suffix, input);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "error: Invalid compressed CSV input\n");
      if (input === plain) assert.equal(result.stdout, "");
    }
  });
  test(`csvgrep reads concatenated .${suffix} members`, async () => {
    assert.deepEqual(await run("data.csv." + suffix, new Uint8Array([...bytes, ...bytes])), {
      exitCode: 0, stdout: "name,city\nAda,London\nAda,London\n", stderr: "",
    });
  });
  test(`csvgrep bounds compressed and expanded .${suffix} input`, async () => {
    for (const limits of [{ inputBytes: 10 }, { decodedBytes: 10 }, { retainedBytes: 200 }]) {
      const result = await run("data.csv." + suffix, bytes, { limits });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
    }
  });
}
test("csvgrep keeps plain named files, uppercase suffixes and stdin unchanged", async () => {
  for (const path of ["data.csv", "data.csv.GZ", "-"]) assert.deepEqual(await run(path, plain), {
    exitCode: 0, stdout: "name,city\nAda,London\n", stderr: "",
  });
});
test("csvgrep SDK filtering and names mode decompress named files", async () => {
  const bytes = new Uint8Array(Buffer.from(archives.gz, "hex"));
  assert.deepEqual(await run("data.csv.gz", bytes, {}, { filePath: "data.csv.gz", columns: "name", match: "nobody" }), {
    exitCode: 0, stdout: "name,city\n", stderr: "",
  });
  assert.deepEqual(await run("data.csv.gz", bytes, {}, { filePath: "data.csv.gz", names: true }), {
    exitCode: 0, stdout: "  1: name\n  2: city\n", stderr: "",
  });
});
test("csvgrep bounds highly compressed input after expansion", async () => {
  const bytes = new Uint8Array(gzipSync("name,city\n" + "Ada,London\n".repeat(10000)));
  assert.ok(bytes.length < 1024);
  assert.deepEqual(await run("data.csv.gz", bytes, { limits: { inputBytes: 1024 } }), {
    exitCode: 1, stdout: "", stderr: "error: inputBytes limit exceeded\n",
  });
});
test("csvgrep accepts empty gzip input", async () => {
  assert.deepEqual(await run("data.csv.gz", new Uint8Array()), {
    exitCode: 0, stdout: "\n", stderr: "",
  });
});

test("csvgrep keeps match-list files raw even with a compression suffix", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/match.gz", new TextEncoder().encode("Ada\n"));
  await writeFuseFile(fs, "/data.gz", new Uint8Array(Buffer.from(archives.gz, "hex")));
  let stdout = "";
  try {
    const result = await csvgrep({
      command: "csvgrep", args: ["-cname", "-f", "/match.gz", "/data.gz"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { assert.fail("unexpected stdin read"); } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stdout, "name,city\nAda,London\n");
  } finally { await fs.destroy(); }
});

test("compressed CSV cancellation preserves the reason and closes the source", async () => {
  const { CsvBudget } = await import("safe-bash-csv-engine");
  const { openCsvInput } = await import("./compressed-input.js");
  const controller = new AbortController();
  const budget = new CsvBudget({}, controller.signal);
  let started!: () => void, retired = 0;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const source = (async function* () {
    try {
      started();
      await new Promise<void>((_resolve, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true }));
      yield plain;
    } finally { retired++; }
  })();
  const pending = openCsvInput(source, "data.csv.gz", budget, controller.signal)[Symbol.asyncIterator]().next();
  const rejected = assert.rejects(pending, reason => reason === 0);
  await ready;
  controller.abort(0);
  await rejected;
  assert.equal(retired, 1);
  budget.dispose();
});
