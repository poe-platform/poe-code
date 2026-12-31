import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createOdCommand } from "./index.js";

for (const [size, endian, hex, expected] of [
  [4, "little", "0000c07f0000c0ff0100807f010080ff0000803f000000800000807f000080ff",
    "             nan            -nan             nan            -nan\n               1              -0             inf            -inf\n"],
  [4, "big", "7fc00000ffc000007f800001ff8000013f800000800000007f800000ff800000",
    "             nan            -nan             nan            -nan\n               1              -0             inf            -inf\n"],
  [8, "little", "000000000000f87f000000000000f8ff010000000000f07f010000000000f0ff000000000000f03f0000000000000080000000000000f07f000000000000f0ff",
    "                      nan                     -nan\n                      nan                     -nan\n                        1                       -0\n                      inf                     -inf\n"],
  [8, "big", "7ff8000000000000fff80000000000007ff0000000000001fff00000000000013ff000000000000080000000000000007ff0000000000000fff0000000000000",
    "                      nan                     -nan\n                      nan                     -nan\n                        1                       -0\n                      inf                     -inf\n"],
] as const) {
  for (const chunkSize of [1, 7, 65536]) {
    test(`od f${size} preserves ${endian} NaN signs with ${chunkSize}-byte chunks`, async () => {
      // Recorded IEEE-754 quiet/signaling NaNs and GNU od output, including field widths.
      const bytes = Buffer.from(hex, "hex");
      let stdout = "";
      const result = await createOdCommand().execute({
        command: "od", args: createCommandArguments(["-An", `-tf${size}`, `--endian=${endian}`]).args,
        cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
        stdin: (async function* () {
          for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            yield bytes.subarray(offset, offset + chunkSize);
          }
        })(),
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write() { assert.fail("unexpected diagnostic"); } },
        signal: new AbortController().signal,
      });
      assert.equal(result.exitCode, 0);
      assert.equal(stdout, expected);
    });
  }
}

for (const endian of ["little", "big"]) {
  test(`od f4 preserves ${endian} signed zeros and subnormal boundaries`, async () => {
    const bytes = Buffer.from("00000000800000000000000180000001007fffff807fffff0080000080800000", "hex");
    if (endian === "little") bytes.swap32();
    const original = bytes.slice();
    let stdout = "";
    const result = await createOdCommand().execute({
      command: "od", args: createCommandArguments(["-An", "-tf4", `--endian=${endian}`]).args,
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      stdin: (async function* () { yield bytes; })(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write() { assert.fail("unexpected diagnostic"); } },
      signal: new AbortController().signal,
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stdout, "               0              -0           1e-45          -1e-45\n" +
      "   1.1754942e-38  -1.1754942e-38   1.1754944e-38  -1.1754944e-38\n");
    assert.deepEqual(bytes, original);
  });
}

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
