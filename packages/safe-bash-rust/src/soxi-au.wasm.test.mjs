import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const { cases } = JSON.parse(readFileSync(new URL("../tests/fixtures/soxi-au.json", import.meta.url), "utf8"));
const files = Object.fromEntries(cases.map(c => [`/${c.name}`, Buffer.from(c.input, "base64")]));
const au = files["/in.au"];

test("soxi AU and WAV rates match recorded native SoX through Rust-WASM", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files });
  try {
    for (const c of cases) {
      assert.equal(createHash("sha256").update(files[`/${c.name}`]).digest("hex"), c.sha256);
      for (const command of [`soxi -r ${c.name}`, `soxi -r - < ${c.name}`, `sox --i -r ${c.name}`]) {
        const result = await shell.exec(command);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [c.exitCode, c.stdout, c.stderr], command);
      }
    }
    const result = await shell.exec("soxi -r in.au in.wav");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "8000\n8000\n", ""]);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("soxi rejects malformed AU headers without trapping", async () => {
  const inputs = [0, 3, 4, 15, 19, 23, au.readUInt32BE(4) - 1].map(n => au.subarray(0, n));
  const badMagic = Buffer.from(au);
  badMagic[0] = 0;
  inputs.push(badMagic);
  for (const [offset, value] of [[4, 0], [4, au.length + 1], [12, 0], [12, 0xffffffff],
    [16, 0], [16, 0xffffffff], [20, 0], [20, 65536]]) {
    const input = Buffer.from(au);
    input.writeUInt32BE(value, offset);
    inputs.push(input);
  }
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true,
    files: Object.fromEntries(inputs.map((input, i) => [`/bad${i}.au`, input])) });
  try {
    for (let i = 0; i < inputs.length; i++) {
      const result = await shell.exec(`soxi -r bad${i}.au`);
      assert.equal(result.exitCode, 1, `input ${i}`);
      assert.equal(result.stdout, "", `input ${i}`);
      assert.match(result.stderr, /^soxi: /, `input ${i}`);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("soxi AU inspection keeps input and memory limits without decoding samples", async () => {
  const input = Buffer.concat([au.subarray(0, au.readUInt32BE(4)), Buffer.alloc(32768)]);
  input.writeUInt32BE(0xffffffff, 8); // AU permits an unknown data length.
  input.writeUInt32BE(1, 12); // Decoded mu-law samples would exceed the memory budget.
  input.writeUInt32BE(44100, 16);
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/in.au": input } });
  try {
    const result = await shell.exec("soxi -r in.au", { limits: { maxMemoryBytes: 48 * 1024 } });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "44100\n", ""]);
    await assert.rejects(shell.exec("soxi -r in.au", { limits: { maxInputBytes: input.length - 1 } }),
      { name: "ShellLimitError", limit: "maxInputBytes" });
    const limited = await shell.exec("soxi -r in.au", { limits: { maxMemoryBytes: input.length - 1 } });
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stdout, "");
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
