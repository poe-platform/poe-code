import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const { cases } = JSON.parse(readFileSync(new URL("../tests/fixtures/soxi-aiff.json", import.meta.url), "utf8"));
const files = Object.fromEntries(cases.map(c => [`/${c.name}`, Buffer.from(c.input, "base64")]));

test("soxi AIFF and WAV sample rates match recorded native SoX through Rust-WASM", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files });
  try {
    for (const c of cases) {
      for (const command of [`soxi -r ${c.name}`, `soxi -r - < ${c.name}`, `sox --i -r ${c.name}`]) {
        const result = await shell.exec(command);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [c.exitCode, c.stdout, c.stderr], command);
      }
    }
    const result = await shell.exec("soxi -r in.aiff in.wav");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "8000\n8000\n", ""]);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("soxi rejects malformed AIFF headers without trapping", async () => {
  const aiff = files["/in.aiff"];
  const missingComm = Buffer.from(aiff);
  missingComm.write("JUNK", 12);
  const shortComm = Buffer.from(aiff);
  shortComm.writeUInt32BE(17, 16);
  const zeroChannels = Buffer.from(aiff);
  zeroChannels.writeUInt16BE(0, 20);
  const zeroRate = Buffer.from(aiff);
  zeroRate.fill(0, 28, 38);
  const negativeRate = Buffer.from(aiff);
  negativeRate[28] |= 0x80;
  const infiniteRate = Buffer.from(aiff);
  infiniteRate.writeUInt16BE(0x7fff, 28);
  for (const input of [aiff.subarray(0, 11), aiff.subarray(0, 37), missingComm, shortComm, zeroChannels, zeroRate, negativeRate, infiniteRate]) {
    const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/bad.aiff": input } });
    try {
      const result = await shell.exec("soxi -r bad.aiff");
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /^soxi: /);
    } finally {
      await shell.dispose();
    }
  }
});

test("soxi AIFF inspection keeps input and memory limits without allocating decoded frames", async () => {
  const aiff = Buffer.from(files["/in.aiff"]);
  aiff.writeUInt32BE(0xffffffff, 22);
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/in.aiff": aiff } });
  try {
    const result = await shell.exec("soxi -r in.aiff", { limits: { maxMemoryBytes: 64 * 1024 } });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "8000\n", ""]);
    await assert.rejects(shell.exec("soxi -r in.aiff", { limits: { maxInputBytes: aiff.length - 1 } }),
      { name: "ShellLimitError", limit: "maxInputBytes" });
    const limited = await shell.exec("soxi -r in.aiff", { limits: { maxMemoryBytes: aiff.length - 1 } });
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stdout, "");
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
