import { writeFuseFile, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createInstallCommand } from "./index.js";
import { run } from "./test-helpers.js";

for (const scenario of [
 { name: "replacement", existing: true, flags: ["-v"], expected: "removed '/dest'\n'/source' -> '/dest'\n" },
 { name: "missing destination", existing: false, flags: ["-v"], expected: "'/source' -> '/dest'\n" },
 { name: "backup", existing: true, flags: ["-v", "-b"], expected: "'/source' -> '/dest' (backup: '/dest~')\n" },
 { name: "custom backup", existing: true, flags: ["-v", "-S", ".bak"], expected: "'/source' -> '/dest' (backup: '/dest.bak')\n" },
 { name: "backup without destination", existing: false, flags: ["-v", "-b"], expected: "'/source' -> '/dest'\n" },
 { name: "quiet replacement", existing: true, flags: [], expected: "" },
]) {
 test(`native install diagnostics: ${scenario.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source", new TextEncoder().encode("new"));
  if (scenario.existing) await writeFuseFile(fs, "/dest", new TextEncoder().encode("old"));
  const result = await run([...scenario.flags, "/source", "/dest"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, scenario.expected);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/dest")), "new");
  if (scenario.existing && scenario.flags.length > 1) {
   const name = scenario.flags.includes("-S") ? "/dest.bak" : "/dest~";
   assert.equal(new TextDecoder().decode(await readFuseFile(fs, name)), "old");
  }
 });
}

test("install help works through the standalone portable factory", async () => {
 const values = createCommandArguments(["--help"]);
 let output = "";
 const result = await createInstallCommand().execute({
  command: "install", args: values.args, argumentValues: values, cwd: "/", env: {},
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
  stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 0, output);
 assert.ok(output.length > 0);
});
