import assert from "node:assert/strict";
import { it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

it("-? matches short help without consuming input in both execution paths", async () => {
  const fs = createMemoryFuseFileSystem();
  const outputs: string[] = [];
  try {
    for (const flag of ["-h", "-?"]) {
      const args = ["-hide_banner", flag];
      let stdout = "";
      let stderr = "";
      const result = await createFfprobeCommand().execute({
        command: "ffprobe", args, fs, cwd: "/", env: {},
        signal: new AbortController().signal,
        stdin: (async function* () { throw new Error("help consumed stdin"); yield new Uint8Array(); })(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.ok(stdout.includes("safe-bash pure-AST engine"));
      assert.ok(stdout.includes("usage: ffprobe"));
      assert.equal(evalSyncFfprobe(undefined, args), stdout);
      outputs.push(stdout);
    }
    assert.equal(outputs[1], outputs[0]);
  } finally { await fs.destroy(); }
});

it("-? retains the help output limit", async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "";
  let stderr = "";
  try {
    const result = await createFfprobeCommand({ limits: { maxOutputBytes: 1 } }).execute({
      command: "ffprobe", args: ["-hide_banner", "-?"], fs, cwd: "/", env: {},
      signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, "");
    assert.ok(stderr.includes("maxOutputBytes"), stderr);
  } finally { await fs.destroy(); }
});
