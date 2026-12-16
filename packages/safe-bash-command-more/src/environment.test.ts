import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMoreCommand } from "./index.js";

for (const [defaults, output, stderr, exitCode] of [
  ["-s +2", "match\n\ntail\n", "", 0],
  ["--lines=65536", "", "more: numeric value required after --lines\n", 1],
] as const) {
  test(`more forwards MORE defaults to its published engine: ${defaults}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stdout = "", errors = "";
    const result = await createMoreCommand().execute({
      command: "more", args: [], cwd: "/", env: { MORE: defaults }, fs,
      signal: new AbortController().signal, stdin: toByteSource("skip\nmatch\n\n\ntail\n"),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stdout, stderr: errors }, { exitCode, stdout: output, stderr });
  });
}
