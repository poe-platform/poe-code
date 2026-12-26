import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const { cases } = JSON.parse(readFileSync(new URL("../tests/fixtures/soxi-smp.json", import.meta.url), "utf8"));
const files = Object.fromEntries(cases.map(c => [`/${c.name}`, Buffer.from(c.input, "base64")]));
const smp = files["/in.smp"];

test("soxi SampleVision and WAV rates match recorded native SoX through Rust-WASM", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files });
  try {
    for (const c of cases) {
      assert.equal(createHash("sha256").update(files[`/${c.name}`]).digest("hex"), c.sha256);
      for (const command of [`soxi -r ${c.name}`, `sox --i -r ${c.name}`]) {
        const result = await shell.exec(command);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [c.exitCode, c.stdout, c.stderr], command);
      }
    }
    const result = await shell.exec("soxi -r in.smp in.wav");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "8000\n8000\n", ""]);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("soxi rejects malformed SampleVision headers and trailers without trapping", async () => {
  const badMagic = Buffer.from(smp);
  badMagic[0] = 0;
  const badVersion = Buffer.from(smp);
  badVersion.write("9.9 ", 18);
  const hugeCount = Buffer.from(smp);
  hugeCount.writeUInt32LE(0xffffffff, 112);
  const zeroRate = Buffer.from(smp);
  zeroRate.writeUInt32LE(0, smp.length - 12);
  const negativeRate = Buffer.from(smp);
  negativeRate.writeUInt32LE(0xffffffff, smp.length - 12);
  const inputs = [badMagic, badVersion, hugeCount, zeroRate, negativeRate,
    ...[17, 21, 111, 115, 116, smp.length - 13, smp.length - 9, smp.length - 1].map(n => smp.subarray(0, n))];
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true,
    files: Object.fromEntries(inputs.map((input, i) => [`/bad${i}.smp`, input])) });
  try {
    for (let i = 0; i < inputs.length; i++) {
      const result = await shell.exec(`soxi -r bad${i}.smp`);
      assert.equal(result.exitCode, 1, `input ${i}`);
      assert.equal(result.stdout, "", `input ${i}`);
      assert.match(result.stderr, /^soxi: /, `input ${i}`);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("soxi SampleVision inspection keeps input and memory limits without decoding samples", async () => {
  const input = Buffer.concat([smp.subarray(0, 116), Buffer.alloc(32768 * 2), smp.subarray(-215)]);
  input.writeUInt32LE(32768, 112);
  input.writeUInt32LE(44100, input.length - 12);
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/in.smp": input } });
  try {
    const result = await shell.exec("soxi -r in.smp", { limits: { maxMemoryBytes: 96 * 1024 } });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "44100\n", ""]);
    await assert.rejects(shell.exec("soxi -r in.smp", { limits: { maxInputBytes: input.length - 1 } }),
      { name: "ShellLimitError", limit: "maxInputBytes" });
    const limited = await shell.exec("soxi -r in.smp", { limits: { maxMemoryBytes: input.length - 1 } });
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stdout, "");
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
