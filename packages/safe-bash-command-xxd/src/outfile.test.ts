import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createXxdCommand, xxdCommands } from "./index.js";

import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";

async function run(args: string[], input = new Uint8Array(), fs = createMemoryFuseFileSystem()) {
  const chunks: Uint8Array[] = [];
  const errors: Uint8Array[] = [];
  const context: CommandContext = {
    command: "xxd", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: fs,
    stdin: (async function* () { yield input; })(),
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { errors.push(bytes.slice()); } },
    signal: new AbortController().signal,
  };
  const result = await createXxdCommand().execute(context);
  return { ...result, bytes: Buffer.concat(chunks), error: Buffer.concat(errors).toString(), fs };
}

for (const existing of [false, true]) {
  test(`reverse refuses unavailable positioned writes before creating output (existing=${existing})`, async () => {
    const fs = createMemoryFuseFileSystem();
    if (existing) await writeFuseFile(fs, "/out", Uint8Array.of(1, 2));
    Object.defineProperty(fs, "write", { value: undefined });
    const result = await run(["-r", "-p", "-", "/out"], new TextEncoder().encode("4142"), fs);
    assert.notEqual(result.exitCode, 0);
    if (existing) assert.deepEqual(await readFuseFile(fs, "/out"), Uint8Array.of(1, 2));
    else await assert.rejects(statFusePath(fs, "/out"), { code: "ENOENT" });
  });
}

test("reverse output supports sequential native writes without optional file information", async () => {
  const fs = createMemoryFuseFileSystem();
  Object.defineProperty(fs, "fileInfo", { value: undefined });
  const result = await run(["-r", "-p", "-", "/out"], new TextEncoder().encode("4142"), fs);
  assert.equal(result.exitCode, 0, result.error);
  assert.deepEqual(await readFuseFile(fs, "/out", { maxBytes: 2 }), Uint8Array.of(65, 66));
});

test("explicit infinite input limits are accepted in both option forms", () => {
  for (const options of [{ maxInputBytes: Infinity }, { limits: { maxInputBytes: Infinity } }]) {
    assert.doesNotThrow(() => xxdCommands(options));
  }
});

test("autoskip preserves short zero runs and the final row", async () => {
  for (const flag of ["-a", "-autoskip"]) {
    for (const length of [16, 32, 48, 64, 80]) {
      const input = new Uint8Array(length);
      const normal = await run([], input);
      const lines = normal.bytes.toString().trimEnd().split("\n");
      const expected = length < 64 ? normal.bytes.toString() : `${lines[0]}\n*\n${lines.at(-1)}\n`;
      const actual = await run([flag], input);
      assert.equal(actual.exitCode, 0, actual.error);
      assert.equal(actual.bytes.toString(), expected);
      const reversed = await run(["-r"], actual.bytes);
      assert.equal(reversed.exitCode, 0, reversed.error);
      assert.deepEqual(reversed.bytes, Buffer.from(input));
    }
  }
  const input = new Uint8Array(49); input[48] = 120;
  const actual = await run(["-a"], input);
  assert.equal(actual.bytes.toString().split("\n")[1], "*");
  assert.deepEqual((await run(["-r"], actual.bytes)).bytes, Buffer.from(input));
});

test("signed file seeks accept negative and plus-prefixed offsets", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/text.txt", new TextEncoder().encode("0123456789"));
  for (const seek of ["-6", "+4"]) {
    const actual = await run(["-s", seek, "-p", "/text.txt"], undefined, fs);
    assert.equal(actual.exitCode, 0, actual.error);
    assert.equal(actual.bytes.toString(), "343536373839\n");
  }
  assert.equal((await run(["-s", "+-6", "/text.txt"], undefined, fs)).exitCode, 4);
  assert.notEqual((await run(["-s", "-6"], new Uint8Array(10))).exitCode, 0);
});

test("outfile supports dumps and sparse reverse without truncating existing tails", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new Uint8Array([65, 66]));
  const dump = await run(["/input", "/dump"], undefined, fs);
  assert.equal(dump.exitCode, 0, dump.error);
  assert.equal(dump.bytes.length, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/dump")), (await run([], new Uint8Array([65, 66]))).bytes.toString());
  const reverse = await run(["-r", "/dump", "/output"], undefined, fs);
  assert.equal(reverse.exitCode, 0, reverse.error);
  assert.deepEqual(await readFuseFile(fs, "/output"), new Uint8Array([65, 66]));
  await writeFuseFile(fs, "/output", new Uint8Array([1, 2, 3, 4, 5]));
  const patch = await run(["-r", "-", "/output"], new TextEncoder().encode("00000002: ff\n"), fs);
  assert.equal(patch.exitCode, 0, patch.error);
  assert.deepEqual(await readFuseFile(fs, "/output"), new Uint8Array([1, 2, 255, 4, 5]));
});

test("reverse zero-fills sparse addresses, including a final unterminated line", async () => {
  const actual = await run(["-r"], new TextEncoder().encode("00000004: 4142\n*\n00000008: 43"));
  assert.equal(actual.exitCode, 0, actual.error);
  assert.deepEqual(actual.bytes, Buffer.from([0, 0, 0, 0, 65, 66, 0, 0, 67]));
});

test("capitalize applies to include variable and length identifiers", async () => {
  for (const flag of ["-C", "-capitalize"]) {
    const actual = await run(["-i", flag, "-n", "text.txt"], new Uint8Array([65]));
    assert.equal(actual.exitCode, 0, actual.error);
    assert.equal(actual.bytes.toString(), "unsigned char TEXT_TXT[] = {\n  0x41\n};\nunsigned int TEXT_TXT_LEN = 1;\n");
  }
});

// Native xxd replaces each non-alphanumeric UTF-8 byte with an underscore.
for (const [name, identifier] of [
  ["asset-猫.bin", "asset_____bin"],
  ["λ.bin", "___bin"],
  ["é.bin", "___bin"],
  ["e\u0301.bin", "e___bin"],
  ["😀.bin", "_____bin"],
  ["9猫.bin", "__9____bin"],
  ["Az_09-!.bin", "Az_09___bin"],
  ["9Az.bin", "__9Az_bin"],
] as const) {
  for (const explicit of [false, true]) {
    for (const outfile of [false, true]) {
      for (const binary of [false, true]) {
        test(`include identifiers: ${name}, explicit=${explicit}, outfile=${outfile}, binary=${binary}`, async () => {
          const fs = createMemoryFuseFileSystem();
          const input = Uint8Array.of(0x41, 0x00, 0xff);
          const filename = explicit ? "original-猫.bin" : name;
          await writeFuseFile(fs, `/${filename}`, input);
          const args = ["-i", ...(binary ? ["-C", "-b", "-t"] : []),
            ...(explicit ? ["-n", name] : []), filename, ...(outfile ? ["output-猫.h"] : [])];
          const actual = await run(args, undefined, fs);
          assert.equal(actual.exitCode, 0, actual.error);
          assert.equal(actual.error, "");
          assert.deepEqual(await readFuseFile(fs, `/${filename}`), input);
          const symbol = binary ? identifier.toUpperCase() : identifier;
          const payload = binary ? "0b01000001, 0b00000000, 0b11111111, 0b00000000" : "0x41, 0x00, 0xff";
          const expected = `unsigned char ${symbol}[] = {\n  ${payload}\n};\nunsigned int ${symbol}${binary ? "_LEN" : "_len"} = 3;\n`;
          if (outfile) {
            assert.equal(actual.bytes.length, 0);
            assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output-猫.h")), expected);
          } else {
            assert.equal(actual.bytes.toString(), expected);
          }
        });
      }
    }
  }
}


test("reverse outfile accepts out-of-order addresses and plain seeks", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/output", new Uint8Array([1, 2, 3, 4, 5]));
  const patched = await run(["-r", "-", "/output"], new TextEncoder().encode("00000003: aa\n00000001: bb\n"), fs);
  assert.equal(patched.exitCode, 0, patched.error);
  assert.deepEqual(await readFuseFile(fs, "/output"), new Uint8Array([1, 187, 3, 170, 5]));
  const plain = await run(["-r", "-p", "-s", "2", "-", "/output"], new TextEncoder().encode("cc"), fs);
  assert.equal(plain.exitCode, 0, plain.error);
  assert.deepEqual(await readFuseFile(fs, "/output"), new Uint8Array([1, 187, 204, 170, 5]));
  const empty = await run(["-r", "-", "/output"], undefined, fs);
  assert.equal(empty.exitCode, 0, empty.error);
  assert.deepEqual(await readFuseFile(fs, "/output"), new Uint8Array([1, 187, 204, 170, 5]));
});

test("reverse outfile handles short writes and closes after ignored text", async () => {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  const write = core.write!.bind(core);
  const release = core.release.bind(core);
  let closed = 0;
  core.write = (ino, fh, offset, bytes, options) => write(ino, fh, offset, bytes.subarray(0, 1), options);
  core.release = async (ino, fh) => { closed++; await release(ino, fh); };
  const result = await run(["-r", "-", "/output"], new TextEncoder().encode("00000002: 4142\nxyz!\n"), fs);
  assert.equal(result.exitCode, 0);
  assert.equal(result.error, "");
  assert.equal(closed, 1);
  assert.deepEqual(await readFuseFile(fs, "/output"), new Uint8Array([0, 0, 65, 66]));
});
