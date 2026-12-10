import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} preserves yq JSON output before later parse errors`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({ cwd: "/", forceNative: true });
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  }
  try {
    for (const input of ["1\n[0x10]\n", '1\n{"bad":', "1\n2\n[0x10]\n"]) {
      assert.equal((await shell.exec("cat > /input.json", { stdin: input })).exitCode, 0);
      for (const operand of ["", " /input.json"]) {
        for (const mode of ["eval", "eval-all"]) {
          const result = await shell.exec(`yq ${mode} -p=json -ojson -I0 .${operand}`, { stdin: input });
          assert.equal(result.exitCode, 1, JSON.stringify(result));
          assert.equal(result.stdout, mode === "eval-all" ? "" : input.startsWith("1\n2\n") ? "1\n2\n" : "1\n");
          assert.ok(result.stderr.length > 0, "parse failure must include a diagnostic");
        }
      }
      for (const mode of ["eval", "eval-all"]) {
        const result = await shell.exec(`yq ${mode} -i . /input.json`);
        assert.equal(result.exitCode, 1);
        assert.equal(result.stdout, "");
        assert.equal((await shell.exec("cat /input.json")).stdout, input);
      }
    }
    const unavailable = await shell.exec("yq -p=json -ojson -I0 . /missing.json");
    assert.equal(unavailable.exitCode, 1);
    assert.ok(unavailable.stderr.includes("no such file"), unavailable.stderr);
    if (runtime === "Rust") {
      assert.equal(shell._companion, null);
      const command = "yq -p=json -ojson -I0 .";
      const stdin = "1\n[0x10]\n";
      const expected = await shell.exec(command, { stdin });
      const bytes = Buffer.byteLength(expected.stdout + expected.stderr);
      assert.equal((await shell.exec(command, { stdin, limits: { maxOutputBytes: bytes } })).stdout, "1\n");
      await assert.rejects(shell.exec(command, { stdin, limits: { maxOutputBytes: bytes - 1 } }), { limit: "maxOutputBytes" });
    }
  } finally { await shell.dispose(); }
});
