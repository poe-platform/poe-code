import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("forceNative Typst queries match compact original CLI output without a bridge", async () => {
  const source = "= First\n\nHello.\n\n= Second\n\nWorld.\n";
  const expected = '[{"func":"text","text":"First"},{"func":"text","text":"Second"}]\n';
  const shell = new RustWasmBash({ forceNative: true, cwd: "/", files: { "/document.typ": source } });
  try {
    const result = await shell.exec("typst query document.typ heading --field body");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    const stdin = await shell.exec("typst query - heading --field=body --one", { stdin: "= First\n" });
    assert.deepEqual([stdin.exitCode, stdin.stdout, stdin.stderr], [0, '{"func":"text","text":"First"}\n', ""]);
    for (const command of [
      "typst query document.typ heading --field body --one",
      "typst query document.typ heading --field body --root /",
      "typst query document.typ heading --field level",
    ]) {
      const error = await shell.exec(command);
      assert.equal(error.exitCode, 1);
      assert.equal(error.stdout, "");
      assert.ok(error.stderr.startsWith("typst:"));
    }
    const controller = new AbortController();
    await assert.rejects(shell.exec("typst query - heading --field body", {
      signal: controller.signal,
      stdin: { async *[Symbol.asyncIterator]() {
        yield new TextEncoder().encode("= First\n");
        controller.abort(new Error("cancel Typst input"));
        yield new TextEncoder().encode("= Second\n");
        assert.fail("read after cancellation");
      } },
    }), /cancel Typst input/);
    for (const [limit, value] of [["maxOutputBytes", 64], ["maxInputBytes", 8], ["maxMemoryBytes", 8]]) {
      shell.setLimits({ maxOutputBytes: 1024, maxInputBytes: 1024, maxMemoryBytes: 64 * 1024 * 1024, [limit]: value });
      await assert.rejects(shell.exec("typst query document.typ heading --field body"), { name: "ShellLimitError", limit });
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
