import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { RustWasmBash } from "./index.js";

test("native compressed comparisons preserve statuses, bytes, and budgets in WASM", async () => {
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    await shell.exec("cat > /a.gz", { stdin: gzipSync("alpha\nbeta\n") });
    await shell.exec("cat > /b.gz", { stdin: gzipSync("alpha\ngamma\n") });
    await shell.exec("cat > /bad.gz", { stdin: Buffer.from([0x1f, 0x8b, 0]) });
    await shell.exec("cat > /binary.gz", { stdin: gzipSync(Buffer.from([0, 255, 1])) });
    for (const command of ["zcmp", "zdiff"]) {
      const same = await shell.exec(`${command} /a.gz /a.gz`);
      assert.deepEqual([same.exitCode, same.stdout, same.stderr], [0, "", ""]);
      assert.equal((await shell.exec(`${command} /a.gz /b.gz`)).exitCode, 1);
      assert.equal((await shell.exec(`${command} /bad.gz /a.gz`)).exitCode, 2);
      assert.equal((await shell.exec(`${command} /missing.gz /a.gz`)).exitCode, 2);
      const stdin = await shell.exec(`${command} - /a.gz`, { stdin: gzipSync("alpha\nbeta\n") });
      assert.deepEqual([stdin.exitCode, stdin.stdout, stdin.stderr], [0, "", ""]);
      const binary = await shell.exec(`${command} - /binary.gz`, { stdin: gzipSync(Buffer.from([0, 255, 1])) });
      assert.deepEqual([binary.exitCode, binary.stdout, binary.stderr], [0, "", ""]);
      const different = await shell.exec(`${command} - /binary.gz`, { stdin: gzipSync(Buffer.from([0, 254, 1])) });
      assert.equal(different.exitCode, 1);
      assert.equal(different.stdout, command === "zcmp"
        ? "/dev/fd/5 - differ: char 2, line 1\n"
        : "Binary files - and /binary.gz differ\n");
      await assert.rejects(shell.exec(`${command} - /a.gz`, {
        stdin: gzipSync("x".repeat(262144)), limits: { maxMemoryBytes: 65536 },
      }), { name: "ShellLimitError", limit: "maxMemoryBytes" });
      const controller = new AbortController();
      const reason = new Error("comparison cancelled");
      const source = async function* () {
        yield gzipSync("alpha\nbeta\n");
        controller.abort(reason);
      };
      await assert.rejects(shell.exec(`${command} - /a.gz`, {
        stdin: source(), signal: controller.signal,
      }), error => error === reason);
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
