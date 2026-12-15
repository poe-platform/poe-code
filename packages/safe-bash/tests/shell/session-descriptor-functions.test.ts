import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const [name, body, probe] of [
  ["output close", "exec 3>log; say hi >&3; exec 3>&-", "say leaked 2>/dev/null >&3"],
  ["output move", "exec 3>log; exec 4>&3-; say hi >&4; exec 4>&-", "say leaked 2>/dev/null >&3"],
  ["input close", "exec 3<input; pass <&3 >log; exec 3<&-", ": 2>/dev/null 5<&3"],
  ["input move", "exec 3<input; exec 4<&3-; pass <&4 >log; exec 4<&-", ": 2>/dev/null 5<&3"],
] as const) {
  test(`JSON sessions preserve function descriptor ${name}`, async () => {
    const { shell, fs } = setup();
    const session = shell.createSession();
    await writeFuseFile(fs, "/input", new TextEncoder().encode("hi\n"));
    const definition = `f(){ set -e; ${body}; if ${probe}; then return 9; fi; say done; }`;
    try {
      const control = await shell.exec(`${definition}; f`);
      assert.deepEqual([control.stdout, control.stderr, control.exitCode], ["done\n", "", 0]);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), "hi\n");
      const defined = await session.exec(definition);
      assert.deepEqual([defined.stdout, defined.stderr, defined.exitCode], ["", "", 0]);

      session.state = JSON.parse(JSON.stringify(session.state));
      const restored = await session.exec("f");
      assert.deepEqual([restored.stdout, restored.stderr, restored.exitCode], [control.stdout, control.stderr, control.exitCode]);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), "hi\n");
      const independent = await shell.exec("f");
      assert.deepEqual([independent.stdout, independent.exitCode], ["", 127]);
    } finally {
      await session.dispose();
      await shell.dispose();
    }
  });
}
