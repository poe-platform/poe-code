import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("fc-scan preserves ordered distinct family/style names in WASM", async () => {
  const fixtures = new URL("../tests/fixtures/fc-scan/", import.meta.url);
  const recorded = JSON.parse(readFileSync(new URL("recorded.json", fixtures), "utf8"));
  for (const { font, stdout, stderr, exitCode } of recorded.cases) {
    const shell = new RustWasmBash({ forceNative: true, cwd: "/", files: { "/font.ttf": readFileSync(new URL(font, fixtures)) } });
    try {
      const result = await shell.exec(recorded.command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [exitCode, stdout, stderr], font);
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  }
});

test("fc-scan uses the shared Rust font scanner and execution limits in WASM", async () => {
  const font = readFileSync(new URL("../../terminal-png-rust/tests/fixtures/fonttools/TestTTF-Regular.ttf", import.meta.url));
  const shell = new RustWasmBash({ forceNative: true, cwd: "/", files: { "/font.ttf": font, "/bad.ttf": "not a font" } });
  try {
    const result = await shell.exec("fc-scan --format '%{family}\\n%{style}\\n' font.ttf");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "TestTTF\nRegular\n", ""]);
    for (const file of ["missing.ttf", "bad.ttf"]) {
      const result = await shell.exec(`fc-scan -f '%{family}' ${file}`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", ""]);
    }
    shell.setLimits({ maxOutputBytes: 3 });
    await assert.rejects(shell.exec("fc-scan -f '%{family}' font.ttf"), { name: "ShellLimitError", limit: "maxOutputBytes" });
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
