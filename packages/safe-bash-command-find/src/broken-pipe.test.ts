import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

for (const expression of [
  ["-exec", "record", "{}", ";", "-print"],
  ["-exec", "record", "{}", ";", "-exec", "queued", "{}", "+", "-print"],
  [],
]) {
  for (const nested of [false, true]) {
    test(`find stops on a broken pipe: nested=${nested} ${expression.join(" ") || "implicit print"}`, async t => {
      const fs = createMemoryFuseFileSystem();
      if (nested) await mkdirFusePath(fs, "/tree");
      const root = nested ? "/tree" : "";
      await writeFuseFile(fs, `${root}/a`, new Uint8Array());
      await writeFuseFile(fs, "/b", new Uint8Array());
      const lookup = t.mock.method(fs, "lookup");
      const forget = t.mock.method(fs, "forget");
      const calls: string[][] = [];
      let writes = 0;
      let stderr = "";
      const context: CommandContext = {
        command: "find", args: [nested ? root : "/a", "/b", ...(nested ? ["-mindepth", "1"] : []), ...expression],
        cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write() { writes++; throw new FsError("EPIPE"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        async invoke(command, args) { calls.push([command, ...args]); return { exitCode: 0 }; },
      };
      try {
        const result = await createFindCommand().execute(context);
        assert.equal(result.exitCode, 141);
        assert.equal(writes, 1);
        assert.equal(stderr, "");
        assert.deepEqual(calls, expression.length ? [["record", `${root}/a`]] : []);
        assert.ok(lookup.mock.calls.every(call => new TextDecoder().decode(call.arguments[1]) !== "b"), "later roots must not be resolved or statted");
        assert.equal(forget.mock.callCount(), lookup.mock.callCount(), "release every acquired filesystem reference once");

        let stdout = "";
        assert.equal((await createFindCommand().execute({
          ...context, args: ["/b"],
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        })).exitCode, 0);
        assert.equal(stdout, "/b\n", "a subsequent buffered find has no stale output");
      } finally { await fs.destroy(); }
    });
  }
}

test("find continues after a recoverable root error and flushes queued commands", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/b", new Uint8Array());
  let stdout = "", stderr = "";
  const calls: string[][] = [];
  try {
    const result = await createFindCommand().execute({
      command: "find", args: ["/missing", "/b", "-exec", "record", "{}", "+", "-print"],
      cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      async invoke(command, args) { calls.push([command, ...args]); return { exitCode: 0 }; },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, "/b\n");
    assert.match(stderr, /missing/);
    assert.deepEqual(calls, [["record", "/b"]]);
  } finally { await fs.destroy(); }
});
