import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, toByteSource, type ShellValue } from "safe-bash-contracts";
import { createStatCommand } from "./command.js";

async function fixture(t: test.TestContext, maxOutputBytes = Infinity) {
  const memory = createMemoryFuseFileSystem();
  t.after(() => memory.destroy());
  await writeFuseFile(memory, "/file", Buffer.from("abc"));
  const fs = { ...memory, async lookup(...args: Parameters<typeof memory.lookup>) {
    const entry = await memory.lookup(...args);
    return { ...entry, attr: { ...entry.attr, mtimeNs: 1_700_000_000_123_456_789n } };
  } };
  return async (args: ShellValue[]) => {
    const values = createCommandArguments(args);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createStatCommand({ limits: { maxOutputBytes } }).execute({
      command: "stat", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C", TZ: "UTC" }, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    });
    return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) };
  };
}

// Recorded GNU stat 9.4/9.10 outputs with LC_ALL=C and TZ=UTC.
for (const option of ["-c", "--format", "--printf"]) {
  for (const attached of [false, true]) test(`stat preserves raw formats with ${option}${attached ? " attached" : " separate"}`, async t => {
    const run = await fixture(t);
    for (const [format, expected] of [
      ["ff2573fe", "ff33fe"],
      ["fe256eff", "fe2f66696c65ff"],
      ["ff252e3959fe", "ff" + Buffer.from("1700000000.123456789").toString("hex") + "fe"],
      ["fe2579ff", "fe" + Buffer.from("2023-11-14 22:13:20.123456789 +0000").toString("hex") + "ff"],
      ["ff254efe", "ff272f66696c6527fe"],
      ["417c25735a", "417c335a"],
      ["41c3a9f09f988025735a", "41c3a9f09f9880335a"],
      ["efbbbf2573", "efbbbf33"],
    ]) {
      const bytes = Buffer.from(format!, "hex");
      const args = attached
        ? [shellValueFromBytes(Buffer.concat([Buffer.from(option + (option === "-c" ? "" : "=")), bytes]))]
        : [option, shellValueFromBytes(bytes)];
      assert.deepEqual(await run([...args, "/file"]), {
        exitCode: 0, stdout: Buffer.from(expected + (option === "--printf" ? "" : "0a"), "hex"), stderr: Buffer.alloc(0),
      }, format);
    }
  });
}

test("raw printf literals coexist with escapes and byte warnings", async t => {
  const run = await fixture(t);
  for (const [format, expected, warning] of [
    ["ff5c33373725735c333736fe5c6e", "ffff33fefe0a", ""],
    ["5cff25735cfec3a9", "ff33fec3a9", "737461743a207761726e696e673a20756e7265636f676e697a65642065736361706520275cff270a737461743a207761726e696e673a20756e7265636f676e697a65642065736361706520275cfe270a"],
    ["415c33373725735a", "41ff335a", ""],
  ]) {
    assert.deepEqual(await run(["--printf", shellValueFromBytes(Buffer.from(format!, "hex")), "/file"]), {
      exitCode: 0, stdout: Buffer.from(expected!, "hex"), stderr: Buffer.from(warning!, "hex"),
    });
  }
});

test("the last format option selects its own bytes, including empty formats", async t => {
  const run = await fixture(t);
  const ff = shellValueFromBytes(Uint8Array.of(255)), fe = shellValueFromBytes(Uint8Array.of(254));
  assert.deepEqual(await run(["-c", ff, "--printf", fe, "/file"]), {
    exitCode: 0, stdout: Buffer.from([254]), stderr: Buffer.alloc(0),
  });
  assert.deepEqual(await run(["--printf", ff, "-Lc", fe, "/file"]), {
    exitCode: 0, stdout: Buffer.from([254, 10]), stderr: Buffer.alloc(0),
  });
  assert.deepEqual(await run(["--printf", ff, "--format=", "/file"]), {
    exitCode: 0, stdout: Buffer.from([10]), stderr: Buffer.alloc(0),
  });
});

test("raw literal output uses exact byte limits across spans and rows", async t => {
  const run = await fixture(t, 4098);
  const bytes = Buffer.concat([Buffer.alloc(4095, 255), Buffer.from("%s"), Buffer.from([254])]);
  const expected = Buffer.concat([Buffer.alloc(4095, 255), Buffer.from([51, 254, 10])]);
  assert.deepEqual(await run(["-c", shellValueFromBytes(bytes), "/file"]), {
    exitCode: 0, stdout: expected, stderr: Buffer.alloc(0),
  });
  for (const args of [
    ["-c", shellValueFromBytes(Buffer.concat([bytes, Buffer.from([255])])), "/file"],
    ["-c", shellValueFromBytes(bytes), "/file", "/file"],
  ]) {
    const result = await run(args);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.stdout, args.length === 4 ? expected : Buffer.alloc(0));
    assert.match(result.stderr.toString(), /EFBIG/);
  }
});
