import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

async function run(fs: CommandContext["fs"], args: string[]) {
  let stdout = "", stderr = "", live = 0;
  const result = await createFindCommand().execute({
    command: "find", args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
    signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
  });
  assert.equal(live, 0, "all admitted memory is released");
  return { ...result, stdout, stderr };
}

// GNU findutils 4.9.0, Optimisation Options: -O0 permits ordinary evaluation.
// No optimizer is required; actions retain their left-to-right lazy ordering.
for (const options of [[], ["-O0"], ["-P", "-O0"], ["-O0", "-P", "-O0"]]) {
  test(`find ${options.join(" ")} prints a single file and preserves lazy actions`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/a", new Uint8Array());
    assert.deepEqual(await run(fs, [...options, "/a", "-print"]), {
      exitCode: 0, stdout: "/a\n", stderr: "",
    });
    assert.deepEqual(await run(fs, [...options, "/a",
      "(", "-false", "-a", "-printf", "skipped", ")", "-o",
      "(", "-printf", "first:", ",", "-print", ",", "-printf", "last", ")",
    ]), { exitCode: 0, stdout: "first:/a\nlast", stderr: "" });
  });
}

for (const option of ["-O", "-Oinvalid", "-O0x"]) {
  test(`find rejects malformed optimization option ${option} before filesystem work`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    t.mock.method(fs, "lookup", async () => { assert.fail("unexpected filesystem lookup"); });
    const result = await run(fs, [option, "/a", "-print"]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(option));
  });
}
