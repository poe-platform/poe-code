import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createAwkCommand } from "./index.js";

// Recorded GNU gawk 5.3.2 source-file diagnostics; no host commands are run.
for (const { args, file } of [
  { args: ["-f", "/missing.awk"], file: "/missing.awk" },
  { args: ["-f/missing.awk", "/a"], file: "/missing.awk" },
  { args: ["--file=/missing.awk"], file: "/missing.awk" },
  { args: ["-f", "missing"], file: "missing" },
]) {
  test(`missing source is fatal: ${args.join(" ")}`, async () => {
    assert.deepEqual(await run(args), {
      exitCode: 2,
      stdout: "",
      stderr: "awk: fatal: cannot open source file `" + file + "' for reading: No such file or directory\n",
    });
  });
}

test("source-file loading preserves valid data and stdin programs", async () => {
  assert.deepEqual(await run(["-f", "/program.awk", "/a"]), { exitCode: 0, stdout: "one\ntwo\n", stderr: "" });
  assert.deepEqual(await run(["-f", "program", "/a"]), { exitCode: 0, stdout: "one\ntwo\n", stderr: "" });
  assert.deepEqual(await run(["-f", "-", "/a"], "{ print }"), { exitCode: 0, stdout: "one\ntwo\n", stderr: "" });
});

async function run(values: string[], stdin = "") {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    await writeFuseFile(fs, "/a", new TextEncoder().encode("one\ntwo\n"));
    await writeFuseFile(fs, "/program.awk", new TextEncoder().encode("{ print }"));
    const argumentValues = createCommandArguments(values);
    const context: CommandContext = {
      command: "awk", args: argumentValues.args, argumentValues, cwd: "/", env: { LC_ALL: "C", TZ: "UTC", AWKPATH: "/absent:/" },
      fs, stdin: toByteSource(stdin), signal: new AbortController().signal,
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    };
    return { ...await createAwkCommand().execute(context), stdout, stderr };
  } finally {
    await fs.destroy();
  }
}
