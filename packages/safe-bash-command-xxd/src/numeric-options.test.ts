import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createXxdCommand } from "./index.js";

async function run(args: string[], input = "AB", fs = createMemoryFuseFileSystem()) {
  let stdout = "", stderr = "";
  const values = createCommandArguments(args);
  const result = await createXxdCommand().execute({
    command: "xxd", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// Recorded from Vim xxd 2026-06-16, 70af076f9522ecfad79393aae91e6074f391d395 (LP64).
for (const [args, expected] of [
  [["-o", "-1"], "ffffffffffffffff: 41  A\n00000000: 42  B\n"],
  [["-o-0x1"], "ffffffffffffffff: 41  A\n00000000: 42  B\n"],
  [["-o", "-01"], "ffffffffffffffff: 41  A\n00000000: 42  B\n"],
  [["-o", "+-1"], "ffffffffffffffff: 41  A\n00000000: 42  B\n"],
  [["-d", "-o", "-1"], "18446744073709551615: 41  A\n00000000: 42  B\n"],
  [["-o", "+0x10"], "00000010: 41  A\n00000011: 42  B\n"],
  [["-o+020"], "00000010: 41  A\n00000011: 42  B\n"],
  [["-o", "16"], "00000010: 41  A\n00000011: 42  B\n"],
  [["-o", "-0"], "00000000: 41  A\n00000001: 42  B\n"],
  [["-s", "1", "-o", "-1"], "00000000: 42  B\n"],
] as const) {
  test(`signed display displacement ${args.join(" ")}`, async () => {
    assert.deepEqual(await run(["-c", "1", ...args]), { exitCode: 0, stdout: expected, stderr: "" });
  });
}

test("displacement preserves input bytes and writes the formatted output operand", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("AB"));
  assert.deepEqual(await run(["-c1", "-o-1", "input", "output"], "", fs), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "AB");
  assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "ffffffffffffffff: 41  A\n00000000: 42  B\n");
});

for (const mode of [[], ["-b"], ["-e"], ["-r"], ["-r", "-b"]]) {
  test(`column limit rejects 257 before touching files: ${mode.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/output", Buffer.from("keep"));
    assert.deepEqual(await run([...mode, "-c257", "missing", "output"], "", fs), {
      exitCode: 1, stdout: "", stderr: "xxd: invalid number of columns (max. 256).\n",
    });
    assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "keep");
  });
}

test("maximum dump columns round trip and wider plain/include rows remain valid", async () => {
  const dump = await run(["-c256"], "A".repeat(256));
  assert.equal(dump.exitCode, 0, dump.stderr);
  assert.equal(dump.stderr, "");
  assert.deepEqual(await run(["-r", "-c256"], dump.stdout), { exitCode: 0, stdout: "A".repeat(256), stderr: "" });
  assert.deepEqual(await run(["-p", "-c257"]), { exitCode: 0, stdout: "4142\n", stderr: "" });
  assert.deepEqual(await run(["-i", "-c257"]), { exitCode: 0, stdout: "  0x41, 0x42\n", stderr: "" });
});

test("signed displacement retains strict numeric validation and safe address bounds", async () => {
  for (const value of ["+", "-", "--1", "+0xg", "-1junk", "9007199254740992", "-9007199254740992"]) {
    const result = await run(["-o", value]);
    assert.equal(result.exitCode, 1, value);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.startsWith("xxd: "));
  }
  const overflow = await run(["-s1", "-o9007199254740991"]);
  assert.deepEqual(overflow, { exitCode: 1, stdout: "", stderr: "xxd: input address exceeds safe integer range\n" });
});

test("little-endian groups clamp to the row width before power-of-two validation", async () => {
  for (const input of ["ab", "abcde"]) {
    const expected = await run(["-e", "-c", "2", "-g", "2"], input);
    assert.equal(expected.exitCode, 0);
    assert.equal(expected.stderr, "");
    if (input === "ab") assert.equal(expected.stdout, "00000000: 6261  ab\n");
    for (const group of ["3", "9007199254740991"]) {
      assert.deepEqual(await run(["-e", "-c", "2", "-g", group], input), expected);
    }
  }
  const invalid = await run(["-e", "-c", "8", "-g", "3"], "ab");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.ok(invalid.stderr.includes("number of octets per group must be a power of 2 with -e"));
});
