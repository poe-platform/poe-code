import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createXxdCommand, createXxdCommands, xxdCommands } from "./index.js";

test("xxd command definition exports standard contract", () => {
  const def = createXxdCommand();
  assert.equal(def.name, "xxd");
  assert.equal(typeof def.execute, "function");
  assert.equal(createXxdCommands().length, 1);
  assert.equal(xxdCommands().name, "xxd-commands");
});

import { createMemoryFuseFileSystem, createOverlayFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { collectText, createBytePipe, createCommandArguments } from "safe-bash-contracts";

async function run(args: string[], fs: FuseFileSystem, maxInputBytes = 1024) {
  const stdout = createBytePipe();
  const stderr = createBytePipe();
  const result = await createXxdCommand({ limits: { maxInputBytes } }).execute({
    command: "xxd", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: fs,
    stdin: (async function* () {})(), stdout: stdout.writable, stderr: stderr.writable,
    signal: new AbortController().signal,
  });
  await stdout.close();
  await stderr.close();
  return { ...result, stdout: await collectText(stdout.readable, {}), stderr: await collectText(stderr.readable, {}) };
}

test("xxd accepts Infinity through nested and legacy limit options", () => {
  assert.doesNotThrow(() => createXxdCommand({ limits: { maxInputBytes: Infinity } }));
  assert.doesNotThrow(() => xxdCommands({ maxInputBytes: Infinity }));
});

test("xxd streams overlay files through FUSE and enforces limits", async () => {
  const lower = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/16", new TextEncoder().encode("hello\0"));
  const fs = createOverlayFuseFileSystem({ lower, upper: createMemoryFuseFileSystem() });
  const result = await run(["16"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.length > 0);
  const limited = await run(["16"], fs, 2);
  assert.notEqual(limited.exitCode, 0);
  assert.ok(limited.stderr.includes("input limit"));
});

for (const value of [-1, NaN, -Infinity, 1.5]) {
  test(`xxd rejects invalid limit ${value}`, () => {
    assert.throws(() => createXxdCommand({ limits: { maxInputBytes: value } }), RangeError);
  });
}


async function runParity(args: string[], input = new Uint8Array(), fs = createMemoryFuseFileSystem()) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createXxdCommand().execute({
    command: "xxd", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: fs,
    stdin: (async function* () { yield input; })(),
    stdout: { write: async bytes => { stdout.push(bytes.slice()); } },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } },
    signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
  assert.equal(Buffer.concat(stderr).toString(), "");
  return Buffer.concat(stdout).toString();
}

for (const seek of ["-seek", "-skip"]) test(`xxd accepts ${seek} with -len`, async () => {
  assert.equal(await runParity([seek, "2", "-len", "3"], new TextEncoder().encode("abcdefgh")),
    "00000002: 6364 65                                  cde\n");
});

for (const when of ["never", "auto"]) test(`xxd accepts -R ${when} on captured output`, async () => {
  assert.equal(await runParity(["-R", when, "-l", "4"], new TextEncoder().encode("abcdefgh")),
    "00000000: 6162 6364                                abcd\n");
});

test("xxd displays EBCDIC without changing the hex bytes", async () => {
  assert.equal(await runParity(["-E"], new TextEncoder().encode("abcd")),
    "00000000: 6162 6364                                /...\n");
  const input = Uint8Array.from({ length: 256 }, (_, index) => index);
  for (const mode of [[], ["-b"], ["-p"]]) {
    assert.equal(await runParity(["-E", ...mode], input),
      execFileSync("/usr/bin/xxd", ["-E", ...mode], { input }).toString());
  }
});

// xxd 2025-08-24 output: older host versions add an extra little-endian separator.
for (const { args, expected } of [
  {
    args: ["-e"],
    expected: "00000000: 33323130 37363534 62613938 66656463  0123456789abcdef\n",
  },
  {
    args: ["-e", "-E"],
    expected: "00000000: 33323130 37363534 62613938 66656463  ........../.....\n",
  },
  {
    args: ["-e", "-c", "8"],
    expected: "00000000: 33323130 37363534  01234567\n00000008: 62613938 66656463  89abcdef\n",
  },
  {
    args: ["-e", "-c", "13"],
    expected: "00000000: 33323130 37363534 62613938       63  0123456789abc\n0000000d:   666564                             def\n",
  },
  {
    args: ["-e", "-E", "-c", "13"],
    expected: "00000000: 33323130 37363534 62613938       63  ........../..\n0000000d:   666564                             ...\n",
  },
  {
    args: ["-e", "-l", "3"],
    expected: "00000000:   323130                             012\n",
  },
]) {
  test(`xxd little-endian FUSE input aligns the character column with ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", new TextEncoder().encode("0123456789abcdef"));
    assert.deepEqual(await run([...args, "/input"], fs), {
      exitCode: 0,
      stdout: expected,
      stderr: "",
    });
    const colored = await run(["-R", "always", ...args, "/input"], fs);
    assert.equal(colored.exitCode, 0);
    assert.equal(colored.stderr, "");
    assert.equal(colored.stdout.replaceAll(/\x1b\[[0-9;]*m/gu, ""), expected);
  });
}

test("xxd writes output operands and reverses them", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in", new TextEncoder().encode("hello world"));
  assert.equal(await runParity(["in", "out.hex"], undefined, fs), "");
  assert.equal(await runParity(["-r", "out.hex", "rt.bin"], undefined, fs), "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/rt.bin")), "hello world");
});

test("xxd seeks relative to EOF", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in", new TextEncoder().encode("0123456789"));
  for (const seek of ["-5", "+-5"]) {
    assert.equal(await runParity(["-p", "-s", seek, "in"], undefined, fs), "3536373839\n");
  }
});

test("xxd reverses sparse addresses with seek", async () => {
  const input = new TextEncoder().encode("00000004: 4142\n00000008: 43\n");
  assert.equal(await runParity(["-r", "-s", "2"], input), "\0\0\0\0\0\0AB\0\0C");
});

test("xxd autoskips runs of zero rows and capitalizes include identifiers", async () => {
  assert.equal((await runParity(["-a"], new Uint8Array(64))).split("\n")[1], "*");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.bin", new Uint8Array([65]));
  assert.match(await runParity(["-i", "-capitalize", "in.bin"], undefined, fs), /IN_BIN\[\].*IN_BIN_LEN/s);
});

import { execFileSync } from "node:child_process";

test("xxd autoskip matches native at end-of-input and before nonzero data", async () => {
  for (const size of [16, 32, 48, 64, 80]) {
    for (const suffix of [[], [65]]) {
      const input = Uint8Array.from([...new Uint8Array(size), ...suffix]);
      assert.equal(await runParity(["-autoskip"], input), execFileSync("/usr/bin/xxd", ["-a"], { input }).toString());
    }
  }
});

test("xxd reverse accepts nonzero starts and negative seek offsets", async () => {
  const input = new TextEncoder().encode("00000004: 4142\n");
  assert.equal(await runParity(["-r"], input), "\0\0\0\0AB");
  assert.equal(await runParity(["-r", "-s", "-4"], input), "AB");
});

test("xxd reverses autoskip dumps", async () => {
  const bytes = new Uint8Array(64);
  const dump = await runParity(["-a"], bytes);
  assert.equal(await runParity(["-r"], new TextEncoder().encode(dump)), Buffer.from(bytes).toString());
});

test("xxd reverse plain honors the seek offset", async () => {
  const input = new TextEncoder().encode("4142");
  assert.equal(await runParity(["-r", "-p", "-s", "2"], input), "\0\0AB");
});

test("xxd opens include input before emitting its declaration", async () => {
 const result = await run(["-i", "/missing"], createMemoryFuseFileSystem());
 assert.equal(result.exitCode, 2);
 assert.equal(result.stdout, "");
});
test("xxd seeks beyond EOF successfully and resets zero columns", async () => {
 const fs = createMemoryFuseFileSystem();
 await writeFuseFile(fs, "/a", new TextEncoder().encode("abc"));
 assert.equal(await runParity(["-s", "10", "/a"], undefined, fs), "");
 assert.equal(await runParity(["-i", "-s", "10", "/a"], undefined, fs), "unsigned char _a[] = {\n};\nunsigned int _a_len = 0;\n");
 assert.equal(await runParity(["-c", "0", "/a"], undefined, fs), await runParity(["/a"], undefined, fs));
 const before = await run(["-s", "-4", "/a"], fs);
 assert.equal(before.exitCode, 4);
 assert.equal(before.stdout, "");
 assert.equal(before.stderr, "xxd: Sorry, cannot seek.\n");
});

test("xxd rejects a seek beyond stdin EOF", async () => {
  for (const operands of [[], ["-"]]) {
    const result = await run(["-s", "1", ...operands], createMemoryFuseFileSystem());
    assert.deepEqual(result, {
      exitCode: 4,
      stdout: "",
      stderr: "xxd: Sorry, cannot seek.\n",
    });
  }
});

test("xxd zero columns selects the display mode default", async () => {
  const input = new Uint8Array([65, 66, 67]);
  for (const mode of [["-i"], ["-b"]]) {
    assert.equal(await runParity([...mode, "-c", "0"], input), await runParity(mode, input));
  }
});

for (const failure of ["stream", "limit"] as const) test(`xxd retains complete rows on ${failure} failure`, async () => {
 const values = createCommandArguments([]);
 let stdout = "";
 const result = await createXxdCommand({ limits: { maxInputBytes: 64 } }).execute({
  command: "xxd", args: values.args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
  stdin: (async function* () { yield Uint8Array.from({ length: 64 }, (_, i) => i); if (failure === "limit") yield Uint8Array.of(255); else throw new Error("stream failed"); })(),
  stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
  stderr: { async write() {} }, signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 1);
 assert.equal(stdout.trimEnd().split("\n").length, 4);
});

test("xxd reverse retains decoded rows before malformed input", async () => {
 const fs = createMemoryFuseFileSystem();
 await writeFuseFile(fs, "/hex", new TextEncoder().encode("00000000: 6162\n00000002: 6364\ninvalid\n"));
 const result = await run(["-r", "/hex"], fs);
 assert.equal(result.exitCode, 1);
 assert.equal(result.stdout, "abcd");
});

test("xxd reverses rows larger than its output buffer", async () => {
  const input = new TextEncoder().encode("00000000: " + "41".repeat(9000) + "\n");
  assert.equal(await runParity(["-r", "-c", "9000"], input), "A".repeat(9000));
});

test("xxd forced color preserves dump content and validates WHEN", async () => {
  const input = new Uint8Array([0, 9, 65, 193, 255]);
  for (const mode of [[], ["-b"], ["-e"], ["-E"]]) {
    let colored = await runParity(["-R", "always", ...mode], input);
    assert.ok(colored.includes("\x1b[1;32m"));
    for (const code of ["\x1b[0m", ...[31, 32, 33, 34, 37].map(color => `\x1b[1;${color}m`)]) {
      colored = colored.split(code).join("");
    }
    assert.equal(colored, await runParity(mode, input));
  }
  for (const args of [["-R"], ["-R", "invalid"]]) {
    assert.equal((await run(args, createMemoryFuseFileSystem())).exitCode, 2);
  }
});
