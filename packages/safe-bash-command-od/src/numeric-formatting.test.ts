import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createOdCommand } from "./index.js";

test("od formats narrow integers without constructing a BigInt for each byte", async context => {
  const bigint = context.mock.method(globalThis, "BigInt");
  let stdout = "";
  const result = await createOdCommand().execute({
    command: "od", args: createCommandArguments(["-v", "-td1d2d4u4x4", "-An"]).args,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: (async function* () { yield new Uint8Array(256).fill(255); })(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 0);
  assert.equal(stdout.split("\n").length, 81);
  assert.ok(stdout.includes("4294967295"));
  assert.ok(stdout.includes("ffffffff"));
  assert.ok(stdout.includes("-1"));
  assert.ok(bigint.mock.callCount() < 256, "narrow formatting must avoid per-byte BigInt conversion");
});

for (const [kind, bytes, little, big] of [
  ["d1", [0, 127, 128, 255], ["0", "127", "-128", "-1"], ["0", "127", "-128", "-1"]],
  ["d2", [0, 128, 255, 127, 255], ["-32768", "32767", "255"], ["128", "-129", "-256"]],
  ["d4", [0, 0, 0, 128, 255, 255, 255, 127, 255], ["-2147483648", "2147483647", "255"], ["128", "-129", "-16777216"]],
  ["u4", [255, 255, 255, 255, 128], ["4294967295", "128"], ["4294967295", "2147483648"]],
  ["x4", [255, 255, 255], ["00ffffff"], ["ffffff00"]],
  ["o4", [255, 255, 255, 255], ["37777777777"], ["37777777777"]],
] as const) {
  for (const endian of ["little", "big"] as const) {
    test(`od ${kind} preserves ${endian} signed boundaries and partial values`, async () => {
      let stdout = "";
      const result = await createOdCommand().execute({
        command: "od", args: createCommandArguments(["-An", "-t", kind, `--endian=${endian}`]).args,
        cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
        stdin: (async function* () {
          for (const byte of bytes) yield Uint8Array.of(byte);
        })(),
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write() { assert.fail("unexpected diagnostic"); } },
        signal: new AbortController().signal,
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(stdout.trim().split(" ").filter(Boolean), endian === "little" ? little : big);
    });
  }
}
