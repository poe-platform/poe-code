import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandDefinition } from "safe-bash-contracts";
import { createZcmpCommand } from "./index.js";

async function compare(args: string[], files: Record<string, Uint8Array>, command: CommandDefinition = createZcmpCommand()) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", stdinReads = 0;
  try {
    for (const [name, bytes] of Object.entries(files)) await writeFuseFile(fs, `/${name}`, bytes);
    const carrier = createCommandArguments(args);
    const result = await command.execute({
      command: "zcmp", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: {},
      stdin: { async *[Symbol.asyncIterator]() { stdinReads++; yield new TextEncoder().encode("hi\n"); } },
      signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    for (const [name, bytes] of Object.entries(files)) assert.deepEqual(await readFuseFile(fs, `/${name}`), new Uint8Array(bytes));
    return { exitCode: result.exitCode, stdout, stderr, stdinReads };
  } finally { await fs.destroy(); }
}

// GNU gzip 1.12 zdiff's single-file branch strips these suffixes (including
// .tgz/.taz, which select the bare basename, not a .tar filename).
for (const suffix of [".gz", ".Z", ".z", "-gz", "-Z", "-z", ".tgz", ".taz"]) {
  test(`zcmp derives the counterpart for ${suffix}`, async () => {
    assert.deepEqual(await compare([`a${suffix}`], {
      [`a${suffix}`]: gzipSync("hi\n"), a: new TextEncoder().encode("hi\n"),
    }), { exitCode: 0, stdout: "", stderr: "", stdinReads: 0 });
  });
}

for (const name of ["a", "-", "a.GZ"]) {
  test(`zcmp rejects the unknown single-file extension in ${name}`, async () => {
    assert.deepEqual(await compare([name], { [name]: new TextEncoder().encode("hi\n") }), {
      exitCode: 2, stdout: "", stderr: `zcmp: ${name}: unknown compressed file extension\n`, stdinReads: 0,
    });
  });
}

test("zcmp preserves options and -- when deriving a counterpart", async () => {
  assert.deepEqual(await compare(["-s", "--", "-a.Z"], {
    "-a.Z": gzipSync("hi\n"), "-a": new TextEncoder().encode("ho\n"),
  }), { exitCode: 1, stdout: "", stderr: "", stdinReads: 0 });
});

test("zcmp still accepts an explicit stdin comparison", async () => {
  assert.deepEqual(await compare(["a", "-"], { a: new TextEncoder().encode("hi\n") }), {
    exitCode: 0, stdout: "", stderr: "", stdinReads: 1,
  });
});

test("zcmp keeps the decoded byte limit for a derived counterpart", async () => {
  const result = await compare(["a.Z"], { "a.Z": gzipSync("hi\n"), a: new TextEncoder().encode("hi\n") }, createZcmpCommand({ maxDecodedBytes: 2 }));
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /decompression decoded byte limit exceeded/);
  assert.equal(result.stdinReads, 0);
});

// Recorded GNU gzip 1.12 zdiff descriptor branch: decoded input is '-' with
// one archive, and '/dev/fd/5' followed by '-' with two decoded operands.
for (const [args, labels] of [
  [["a.gz"], "- a"],
  [["a.gz", "b"], "- b"],
  [["a", "b.gz"], "a -"],
  [["a.gz", "b.gz"], "/dev/fd/5 -"],
  [["a", "b"], "a b"],
] as const) {
  test(`zcmp labels differences for ${args.join(" ")}`, async () => {
    assert.deepEqual(await compare([...args], {
      "a.gz": gzipSync("x"), "b.gz": gzipSync("y"),
      a: Buffer.from(args.length === 1 ? "y" : "x"), b: Buffer.from("y"),
    }), { exitCode: 1, stdout: `${labels} differ: char 1, line 1\n`, stderr: "", stdinReads: 0 });
  });
}

test("zcmp labels EOF on both decoded operands", async () => {
  for (const [left, right, label] of [["x", "xy", "/dev/fd/5"], ["xy", "x", "-"]]) {
    assert.deepEqual(await compare(["a.gz", "b.gz"], {
      "a.gz": gzipSync(left!), "b.gz": gzipSync(right!),
    }), { exitCode: 1, stdout: "", stderr: `cmp: EOF on '${label}' after byte 1, in line 1\n`, stdinReads: 0 });
  }
});

test("zcmp owns help and version without reading inputs", async () => {
  const help = await compare(["--help"], {});
  assert.equal(help.exitCode, 0);
  assert.ok(help.stdout.startsWith("Usage: zcmp [OPTION]... FILE1 [FILE2]\n"));
  assert.ok(help.stdout.includes("If FILE2 is omitted"));
  assert.equal(help.stderr, "");
  assert.equal(help.stdinReads, 0);
  assert.deepEqual(await compare(["--version"], {}), {
    exitCode: 0, stdout: "zcmp (virtual-bash, GNU gzip 1.12 profile)\n", stderr: "", stdinReads: 0,
  });
});

test("zcmp does not interpret --help after --", async () => {
  assert.deepEqual(await compare(["--", "--help", "b"], {
    "--help": Buffer.from("x"), b: Buffer.from("x"),
  }), { exitCode: 0, stdout: "", stderr: "", stdinReads: 0 });
});
