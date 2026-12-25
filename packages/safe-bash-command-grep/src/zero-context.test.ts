import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";
import { createGrepAliases } from "./aliases.js";

// GNU grep 3.11: an explicit zero enables grouping without surrounding lines.
const cases: [string[], string][] = [
  [["-A0"], "hit\n--\nhit\n"],
  [["-B0"], "hit\n--\nhit\n"],
  [["-C0"], "hit\n--\nhit\n"],
  [["-0"], "hit\n--\nhit\n"],
  [["--after-context=0"], "hit\n--\nhit\n"],
  [["--before-context", "0"], "hit\n--\nhit\n"],
  [["--context=0"], "hit\n--\nhit\n"],
  [["-C1", "-C0"], "hit\n--\nhit\n"],
  [["-C0", "--group-separator=SEP"], "hit\nSEP\nhit\n"],
  [["-C0", "-n"], "1:hit\n--\n3:hit\n"],
  [["-C0", "-o"], "hit\n--\nhit\n"],
  [["-C0", "-no"], "1:hit\n--\n3:hit\n"],
  [[], "hit\nhit\n"],
  [["--group-separator=SEP"], "hit\nhit\n"],
  [["-C0", "--no-group-separator"], "hit\nhit\n"],
  [["-C0", "-c"], "2\n"],
];

for (const [flags, expected] of cases) test(`grep zero context: ${flags.join(" ")}`, async () => {
  const command = createGrepCommand();
  const values = createCommandArguments([...flags, "hit", "-"]);
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: command.name, args: values.args, argumentValues: values,
    cwd: "/", env: { LC_ALL: "C" }, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource("hit\nx\nhit\n"),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
});

for (const command of createGrepAliases(createGrepCommand())) {
  test(`${command.name} groups separated matches but keeps adjacent matches together`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", new TextEncoder().encode("hit\nhit\nx\nhit\n"));
    const values = createCommandArguments(["-C0", "-no", "hit", "input"]);
    let stdout = "", stderr = "";
    const result = await command.execute({
      command: command.name, args: values.args, argumentValues: values,
      cwd: "/", env: { LC_ALL: "C" }, fs, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, stdout, stderr }, {
      exitCode: 0, stdout: "1:hit\n2:hit\n--\n4:hit\n", stderr: "",
    });
  });
}
