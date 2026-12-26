import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const fixture = JSON.parse(readFileSync(new URL("../tests/fixtures/soxi-selectors.json", import.meta.url), "utf8"));
const input = Buffer.from(fixture.input, "base64");

// Recorded SoX 14.4.2+git20190427-4build4: -V0 missing.wav exits 1
// with empty streams; -V3 -r on mono PCM16 8000 Hz WAV exits 0 and
// prints 8000\n. Native informational diagnostics at V3 are not required.
test("soxi verbosity matches recorded native status and scalar output through Rust-WASM", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/in.wav": input } });
  try {
    for (const command of ["soxi", "sox --i"]) {
      const quiet = await shell.exec(`${command} -V0 missing.wav`);
      assert.deepEqual([quiet.exitCode, quiet.stdout, quiet.stderr], [1, "", ""]);
      const verbose = await shell.exec(`${command} -V3 -r in.wav`);
      assert.deepEqual([verbose.exitCode, verbose.stdout], [0, "8000\n"]);
      const ordinary = await shell.exec(`${command} missing.wav`);
      assert.equal(ordinary.exitCode, 1);
      assert.equal(ordinary.stdout, "");
      assert.match(ordinary.stderr, /ENOENT: no such file or directory/);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("soxi accepts verbosity levels, increments and grouped selectors without losing scalar output", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/in.wav": input } });
  try {
    for (const command of ["soxi", "sox --i"]) {
      for (const options of ["-V0 -r", "-V1 -r", "-V2 -r", "-V3 -r", "-V4 -r", "-V9 -r", "-V -r", "-V0 -V -r", "-V3 -V0 -r", "-rV0"]) {
        for (const file of ["in.wav", "- < in.wav"]) {
          const script = `${command} ${options} ${file}`;
          const result = await shell.exec(script);
          assert.deepEqual([result.exitCode, result.stdout], [0, "8000\n"], script);
        }
      }
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("soxi quiet mode covers read and format failures and resets between invocations", async () => {
  const shell = await createRustWasmBash({
    cwd: "/", forceNative: true,
    files: {
      "/bad.wav": "bad",
      "/bad.aiff": "FORM\0\0\0\x04AIFF",
      "/bad.smp": "SOUND SAMPLE DATA ",
    },
  });
  try {
    for (const command of ["soxi", "sox --i"]) {
      for (const file of ["missing.wav", "/", "bad.wav", "bad.aiff", "bad.smp"]) {
        for (const options of ["-V0", "-V3 -V0", "-rV0"]) {
          const script = `${command} ${options} -r ${file}`;
          const result = await shell.exec(script);
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", ""], script);
        }
        for (const options of ["", "-V1", "-V3", "-V0 -V"]) {
          const script = `${command} ${options} -r ${file}`;
          const result = await shell.exec(script);
          assert.equal(result.exitCode, 1, script);
          assert.equal(result.stdout, "", script);
          assert.notEqual(result.stderr, "", script);
        }
      }
      for (const level of ["-1", "x", "3r"]) {
        const result = await shell.exec(`${command} -V0 -V${level} missing.wav`);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /Verbosity value .* is not a non-negative integer/);
      }
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
