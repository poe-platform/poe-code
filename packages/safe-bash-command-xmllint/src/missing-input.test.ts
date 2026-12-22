import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, setattrFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createXmllintCommand } from "./index.js";

for (const [args, exitCode, stdout, stderr] of [
  [["--noout", "/missing.xml"], 1, "", 'warning: failed to load external entity "/missing.xml"\n'],
  [["--noout", "missing.xml"], 1, "", 'warning: failed to load external entity "missing.xml"\n'],
  [["--format", "/absent/input.xml"], 1, "", 'warning: failed to load external entity "/absent/input.xml"\n'],
  [["--xpath", "string(/r)", "missing.xml", "/good.xml"], 1, "\n", 'warning: failed to load external entity "missing.xml"\n'],
  [["locked/../good.xml", "/good.xml"], 1, '<?xml version="1.0"?>\n<r/>\n', 'warning: failed to load external entity "locked/../good.xml"\n'],
  [["good.xml/../good.xml", "/good.xml"], 1, '<?xml version="1.0"?>\n<r/>\n', 'warning: failed to load external entity "good.xml/../good.xml"\n'],
  [["good.xml/", "/good.xml"], 1, '<?xml version="1.0"?>\n<r/>\n', 'warning: failed to load external entity "good.xml/"\n'],
  [["loop", "/good.xml"], 1, '<?xml version="1.0"?>\n<r/>\n', 'warning: failed to load external entity "loop"\n'],
  [["", "/good.xml"], 1, '<?xml version="1.0"?>\n<r/>\n', 'warning: failed to load external entity ""\n'],
  [["--noout", "/good.xml"], 0, "", ""],
  [["--format", "--output", "/absent/output.xml", "/good.xml"], 6, "", "xmllint: ENOENT: no such file or directory, lookup '/absent/output.xml'\n"],
] as const) {
  test(`xmllint input loader diagnostics: ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/good.xml", new TextEncoder().encode("<r/>"));
    await mkdirFusePath(fs, "/locked");
    await setattrFusePath(fs, "/locked", {mode: 0o666});
    await symlinkFusePath(fs, "/loop", "/loop");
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
