import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const fixture = JSON.parse(readFileSync(new URL("../tests/fixtures/soxi-selectors.json", import.meta.url), "utf8"));
const input = Buffer.from(fixture.input, "base64");
const stereo = Buffer.alloc(44 + 240 * 4);
input.copy(stereo, 0, 0, 44);
stereo.writeUInt32LE(stereo.length - 8, 4);
stereo.writeUInt16LE(2, 22);
stereo.writeUInt32LE(48000, 24);
stereo.writeUInt32LE(48000 * 4, 28);
stereo.writeUInt16LE(4, 32);
stereo.writeUInt32LE(stereo.length - 44, 40);
const files = { "/in.wav": input, "/second.wav": input, "/stereo.wav": stereo };

// Recorded SoX 14.4.2+git20190427-4build4: 128 mono frames at 8000 Hz
// plus 240 stereo frames at 48000 Hz total 368 samples and 0.021 seconds.
// Sample totals count frames, not interleaved channel values.
test("soxi totals match recorded native SoX through the public Rust-WASM route", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files });
  try {
    for (const command of ["soxi", "sox --i"]) {
      for (const [args, stdout] of [
        ["-T -s in.wav stereo.wav", "368.000000\n"],
        ["-T -d in.wav stereo.wav", "00:00:00.02\n"],
        ["-T -D in.wav stereo.wav", "0.021000\n"],
        ["-s -TD in.wav second.wav", "0.032000\n"],
        ["-Ts", "0.000000\n"],
        ["-Td", "00:00:00.00\n"],
        ["-TD", "0.000000\n"],
        ["-sT in.wav in.wav stereo.wav", "496.000000\n"],
        ["-Td in.wav in.wav", "00:00:00.03\n"],
        ["-TTsD in.wav in.wav stereo.wav", "0.037000\n"],
        ["-Ts - < stereo.wav", "240.000000\n"],
        ["-Ts -- in.wav stereo.wav", "368.000000\n"],
        ["-Ts " + Array(64).fill("in.wav").join(" "), "8192.000000\n"],
      ]) {
        const script = `${command} ${args}`;
        const result = await shell.exec(script);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], script);
      }
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("soxi totals retain per-file failures, quiet errors and resource bounds", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { ...files, "/bad.wav": "bad" } });
  try {
    for (const command of ["soxi", "sox --i"]) {
      for (const quiet of ["", "-V0"]) {
        for (const [args, stdout] of [
          ["-Ts missing.wav in.wav bad.wav stereo.wav", "368.000000\n"],
          ["-TD in.wav bad.wav stereo.wav missing.wav", "0.021000\n"],
          ["-Td missing.wav bad.wav", "00:00:00.00\n"],
        ]) {
          const script = `${command} ${quiet} ${args}`;
          const result = await shell.exec(script);
          assert.deepEqual([result.exitCode, result.stdout], [1, stdout], script);
          assert.equal(result.stderr.split("\n").length - 1, quiet ? 0 : 2, script);
        }
      }
      const bounded = await shell.exec(`${command} -Ts ${Array(65).fill("in.wav").join(" ")}`);
      assert.deepEqual([bounded.exitCode, bounded.stdout, bounded.stderr], [1, "", `${command === "soxi" ? "soxi" : "sox"}: Expected bounded input files\n`]);
      await assert.rejects(shell.exec(`${command} -Ts in.wav`, { limits: { maxInputBytes: input.length - 1 } }),
        { name: "ShellLimitError", limit: "maxInputBytes" });
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

// SoX str_time splits hours/minutes before formatting seconds to two
// decimals, so 59.996 seconds prints 00:00:60.00 without carrying.
test("soxi total clocks preserve SoX formatting and inspect declared samples without decoding", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true });
  try {
    for (const [frames, stdout] of [[59996, "00:00:60.00\n"], [3599996, "00:59:60.00\n"], [3661230, "01:01:01.23\n"]]) {
      const header = Buffer.from(input.subarray(0, 44));
      header.writeUInt32LE(36 + frames * 2, 4);
      header.writeUInt32LE(1000, 24);
      header.writeUInt32LE(2000, 28);
      header.writeUInt32LE(frames * 2, 40);
      for (const command of ["soxi", "sox --i"]) {
        const result = await shell.exec(`${command} -Td -`, {
          stdin: header, limits: { maxInputBytes: 44, maxMemoryBytes: 4096 },
        });
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], `${command}/${frames}`);
      }
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("soxi total modifier leaves full reports and unrelated selectors intact", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files });
  try {
    for (const command of ["soxi", "sox --i"]) {
      const plain = await shell.exec(`${command} in.wav stereo.wav`);
      const total = await shell.exec(`${command} -T in.wav stereo.wav`);
      assert.deepEqual([total.exitCode, total.stdout, total.stderr], [plain.exitCode, plain.stdout, plain.stderr]);
      for (const quiet of ["", "-V0"]) {
        const rate = await shell.exec(`${command} ${quiet} -Tsr in.wav stereo.wav`);
        assert.deepEqual([rate.exitCode, rate.stdout, rate.stderr], [
          0, "8000\n48000\n", "soxi: ignoring -T; n/a with other given option",
        ]);
      }
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
