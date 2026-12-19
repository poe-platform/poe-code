import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createXmllintCommand } from "./index.js";

for (const [args, exitCode, stdout, stderr] of [
  [["--noout", "/missing.xml"], 1, "", 'warning: failed to load external entity "/missing.xml"\n'],
  [["--noout", "missing.xml"], 1, "", 'warning: failed to load external entity "missing.xml"\n'],
  [["--format", "/absent/input.xml"], 1, "", 'warning: failed to load external entity "/absent/input.xml"\n'],
  [["--xpath", "string(/r)", "missing.xml", "/good.xml"], 1, "\n", 'warning: failed to load external entity "missing.xml"\n'],
  [["--noout", "/good.xml"], 0, "", ""],
  [["--format", "--output", "/absent/output.xml", "/good.xml"], 6, "", "xmllint: ENOENT: no such file or directory, lookup '/absent/output.xml'\n"],
] as const) {
  test(`xmllint input loader diagnostics: ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/good.xml", new TextEncoder().encode("<r/>"));
    let output = "", errors = "";
    const context: CommandContext = {
      command: "xmllint", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
    };
    const result = await createXmllintCommand().execute(context);
    assert.deepEqual({ exitCode: result.exitCode, stdout: output, stderr: errors }, { exitCode, stdout, stderr });
  });
}
