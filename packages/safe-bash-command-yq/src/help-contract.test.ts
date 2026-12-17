import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";

async function run(args: string[], input = "") {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const { exitCode } = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const mode of [[], ["eval"], ["eval-all"]]) test(`yq ${mode.join(" ")} help advertises accepted flags`, async () => {
  const help = await run([...mode, "--help"]);
  assert.equal(help.exitCode, 0);
  assert.equal(help.stderr, "");
  for (const line of help.stdout.split("\n")) {
    if (!line.startsWith("  ")) continue;
    const start = line.indexOf("--");
    if (start < 0) continue;
    const [flag, type] = line.slice(start).split(" ");
    const value = type === "int" ? ["2"] : type === "char" ? [","] : type === "string" ? ["yaml"] : [];
    const result = await run([...mode, flag!, ...value, "--help"]);
    assert.deepEqual(result, help, `advertised option ${flag}`);
  }
});

test("yq help does not advertise unavailable subcommands", async () => {
  const { stdout } = await run(["--help"]);
  assert.ok(!stdout.split("\n").some(line => line.startsWith("  completion ")));
  assert.ok(!stdout.split("\n").some(line => line.startsWith("  help ")));

});

test("documented output format and no-color options preserve compact JSON output", async () => {
  assert.deepEqual(await run(["--no-colors", "--input-format=yaml", "--output-format=json", "--indent=0", "."], "name: sample\ncount: 2\n"), {
    exitCode: 0, stdout: '{"name":"sample","count":2}\n', stderr: "",
  });
});
