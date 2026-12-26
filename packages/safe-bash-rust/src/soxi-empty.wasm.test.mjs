import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

// Recorded SoX 14.4.2+git20190427-4build4: bare soxi prints usage on
// stdout and exits 0; soxi -r exits 0 with both streams empty. Use the
// Rust command's own usage text, without the native executable/version banner.
test("soxi with no operands prints its owning usage and succeeds through Rust-WASM", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true });
  try {
    const result = await shell.exec("soxi");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
      0, "Usage: soxi [-V[level]] [-T] [-t|-r|-c|-s|-d|-D|-b|-B|-p|-e|-a] FILE...\n", "",
    ]);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("soxi valid empty inspections succeed silently through Rust-WASM", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true });
  try {
    for (const command of ["soxi", "sox --i"]) {
      for (const options of ["-r", "-t", "-c", "-s", "-d", "-D", "-b", "-B", "-p", "-e", "-a", "-rs", "-V", "-V0", "-V3 -r"]) {
        const script = `${command} ${options}`;
        const result = await shell.exec(script);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""], script);
      }
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("soxi empty inspection handling preserves option, file and operand-limit failures", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true });
  try {
    for (const command of ["soxi", "sox --i"]) {
      for (const [operands, diagnostic] of [
        ["-x", /Unsupported info option/],
        ["-r -x", /Unsupported info option/],
        ["-Vbad", /Verbosity value/],
        ["-r missing.wav", /ENOENT: no such file or directory/],
        ["-r " + Array(65).fill("missing.wav").join(" "), /Expected bounded input files/],
      ]) {
        const script = `${command} ${operands}`;
        const result = await shell.exec(script);
        assert.equal(result.exitCode, 1, script);
        assert.equal(result.stdout, "", script);
        assert.match(result.stderr, diagnostic, script);
      }
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
