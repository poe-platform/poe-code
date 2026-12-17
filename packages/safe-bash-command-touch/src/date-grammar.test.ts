import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { resolveFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createTouchCommand } from "./index.js";

for (const [date, expected] of [
  ['TZ="America/New_York" 2024-01-05 12:00:00.123456789', 1704474000123456789n],
  ['next Friday 12:00', 1705060800000000000n],
  ['2024-01-05 12:00', 1704456000000000000n],
  ['TZ="America/New_York" 2024-03-10 02:30', undefined],
] as const) {
  test(`touch date grammar: ${date}`, async context => {
    const fs = createMemoryFuseFileSystem();
    context.after(() => fs.destroy());
    await writeFuseFile(fs, "/reference", new Uint8Array());
    const reference = await resolveFusePath(fs, "/reference");
    await fs.setattr!(reference.ino, { atimeNs: 1704412800000000000n, mtimeNs: 1704412800000000000n });
    await reference.forget();
    const values = createCommandArguments(["-r", "/reference", "-d", date, "/new"]);
    let output = "", diagnostic = "";
    const env = { TZ: "UTC" };
    const result = await createTouchCommand().execute({
      command: "touch", args: values.args, argumentValues: values, cwd: "/", env, fs,
      stdin: toByteSource(""), stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.equal(output, "");
    assert.deepEqual(env, { TZ: "UTC" });
    if (expected === undefined) {
      assert.equal(result.exitCode, 1);
      assert.ok(diagnostic.includes("nonexistent local time"), diagnostic);
      await assert.rejects(statFusePath(fs, "/new"), { code: "ENOENT" });
    } else {
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      const stat = await statFusePath(fs, "/new");
      assert.equal(stat.atimeNs, expected);
      assert.equal(stat.mtimeNs, expected);
      assert.equal(stat.size, 0n);
    }
    assert.equal((await statFusePath(fs, "/reference")).mtimeNs, 1704412800000000000n);
  });
}
