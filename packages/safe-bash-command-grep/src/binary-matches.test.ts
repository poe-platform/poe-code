import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";

// GNU grep 3.11, LC_ALL=C.UTF-8. Native commands are not used by these tests.
for (const hex of ["613100620a", "ff61310a", "61310a00620a", "00620a61310a"]) {
  for (const [flags, stdout, stderr, exitCode] of [
    [[], "", "grep: (standard input): binary file matches\n", 0],
    [["-c"], "1\n", "", 0],
    [["-q"], "", "", 0],
    [["-l"], "(standard input)\n", "", 0],
  ] as const) test(`grep binary selection ${hex} ${flags.join(" ")}`, async () => {
    let out = "", err = "";
    const result = await createGrepCommand().execute({
      command: "grep", args: ["-E", ...flags, "a[0-9]"], cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), stdin: toByteSource(Buffer.from(hex, "hex")),
      signal: new AbortController().signal,
      stdout: { async write(bytes) { out += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) { err += Buffer.from(bytes).toString(); } },
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout: out, stderr: err }, { exitCode, stdout, stderr });
  });
}

for (const [name, args, hex, expectedOut, expectedErr, code] of [
  ["literal fast path", ["a1"], "00620a61310a", "", "grep: (standard input): binary file matches\n", 0],
  ["fixed pattern", ["-F", "a1"], "613100620a", "", "grep: (standard input): binary file matches\n", 0],
  ["explicit text ERE", ["-aE", "a[0-9]"], "ff613100620a", "ff613100620a", "", 0],
  ["text match offsets", ["-aEob", "a[0-9]"], "ff613100620a", "313a61310a", "", 0],
  ["ignore binary", ["-IE", "a[0-9]"], "613100620a", "", "", 1],
  ["binary nonmatch", ["-E", "z[0-9]"], "ff613100620a", "", "", 1],
  ["neighboring Unicode", ["-E", "a[0-9]"], "c3a961310a", "c3a961310a", "", 0],
  ["NUL delimiters", ["-zE", "a[0-9]"], "6131006200", "613100", "", 0],
] as const) test(`grep ${name}`, async () => {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createGrepCommand().execute({
    command: "grep", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(Buffer.from(hex, "hex")), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  assert.deepEqual({ code: result.exitCode, stdout: Buffer.concat(stdout).toString("hex"), stderr: Buffer.concat(stderr).toString() },
    { code, stdout: expectedOut, stderr: expectedErr });
});

test("grep retains selection after a binary batch and closes input on a match", async () => {
  let closed = false, stderr = "";
  const result = await createGrepCommand().execute({
    command: "egrep", args: ["-E", "--label=data", "a[0-9]"], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: (async function* () {
      try {
        yield Uint8Array.of(0, 98, 10);
        yield Buffer.from("a1\n");
        assert.fail("read beyond binary match");
      } finally { closed = true; }
    })(), signal: new AbortController().signal,
    stdout: { async write() { assert.fail("binary data must not be printed"); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
  });
  assert.deepEqual({ code: result.exitCode, stderr, closed }, { code: 0, stderr: "egrep: data: binary file matches\n", closed: true });
});

// A single small GNU grep 3.11 input buffer spans several matcher batches.
for (const [flags, exitCode, expectedOut] of [
  [[], 0, ""], [["-F"], 0, ""], [["-FI"], 1, ""],
  [["-FIc"], 1, "0\n"], [["-FIl"], 1, ""], [["-FIq"], 1, ""],
] as const) {
  test(`grep checks NUL input before matcher batches ${flags.join(" ")}`, async () => {
    let stdout = "", stderr = "", closed = false;
    const result = await createGrepCommand().execute({
      command: "grep", args: [...flags, "a1"], cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: (async function* () {
        try {
          yield Buffer.from("a1\n".repeat(129) + "\0b\n");
          assert.fail("binary input should close without reading another chunk");
        } finally { closed = true; }
      })(),
      stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr, closed }, {
      exitCode,
      stdout: expectedOut,
      stderr: exitCode ? "" : "grep: (standard input): binary file matches\n",
      closed: true,
    });
  });
}
