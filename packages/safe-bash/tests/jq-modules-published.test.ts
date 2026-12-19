import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createJqCommand } from "../src/commands/jq/index.js";

test("bundled jq loads virtual default libraries, JSON imports and metadata", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/home/user/.jq/nested/a", { recursive: true });
  await writeFuseFile(fs, "/home/user/.jq/nested/a/a.jq", new TextEncoder().encode('module {description:"demo"}; import "values" as $d {search:"./"}; def value: $d::d[0].answer;'));
  await writeFuseFile(fs, "/home/user/.jq/nested/a/values.json", new TextEncoder().encode('{"answer":42}'));
  let stdout = "";
  let stderr = "";
  const result = await createJqCommand().execute({
    command: "jq", args: ["-nc", 'import "nested/a" as a; [a::value, ("nested/a" | modulemeta | .description)]'],
    cwd: "/", env: { HOME: "/home/user" }, fs, signal: new AbortController().signal,
    stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.equal(stdout, '[42,"demo"]\n');
});
