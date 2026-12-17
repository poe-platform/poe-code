import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

// ripgrep 14.1.1 GUIDE: config arguments precede CLI arguments; the config
// can provide --regexp, while --no-config disables reading it entirely.
async function run(args: string[], config: string | undefined = "--regexp=foo\n--ignore-case\n", options = {}) {
  const fs = createMemoryFuseFileSystem();
  if (config !== undefined) await writeFuseFile(fs, "/rgconfig", new TextEncoder().encode(config));
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createRgCommand(options).execute({
    command: "rg", args: values.args, argumentValues: values, cwd: "/",
    env: { RIPGREP_CONFIG_PATH: "/rgconfig" }, fs,
    stdin: toByteSource("foo\nFOO\nbar\n--no-config\n"), stdinIsDefault: false, signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  await fs.destroy();
  return { stdout, stderr, exitCode: result.exitCode };
}

test("config supplies the only pattern and CLI flags override config flags", async () => {
  assert.deepEqual(await run([]), { stdout: "foo\nFOO\n", stderr: "", exitCode: 0 });
  assert.deepEqual(await run(["--case-sensitive"]), { stdout: "foo\n", stderr: "", exitCode: 0 });
  assert.deepEqual(await run(["-e", "bar"]), { stdout: "foo\nFOO\nbar\n", stderr: "", exitCode: 0 });
});

test("no-config skips config contents but still requires a CLI pattern", async () => {
  assert.deepEqual(await run(["--no-config", "bar"], "--invalid-option\n"), { stdout: "bar\n", stderr: "", exitCode: 0 });
  assert.deepEqual(await run(["--no-config"]), { stdout: "", stderr: "rg: a search pattern is required\n", exitCode: 2 });
  assert.deepEqual(await run([], ""), { stdout: "", stderr: "rg: a search pattern is required\n", exitCode: 2 });
});

test("no-config used as a flag value does not disable configuration", async () => {
  assert.deepEqual(await run(["-e", "--no-config"]), { stdout: "foo\nFOO\n--no-config\n", stderr: "", exitCode: 0 });
});

test("config reads retain the file byte limit", async () => {
  const result = await run([], "--regexp=foo\n", { maxFileBytes: 4 });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.notEqual(result.stderr, "");
});
