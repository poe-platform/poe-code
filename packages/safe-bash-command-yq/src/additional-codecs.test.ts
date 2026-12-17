import assert from "node:assert/strict";
import test from "node:test";
import cases from "./additional-codecs-cases.json" with { type: "json" };
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import type { MikeLimits } from "./native-work.js";

async function run(args: string[], input: string, limits: Partial<MikeLimits> = {}) {
  let stdout = "", stderr = "";
  const fs = createMemoryFuseFileSystem();
  const result = await createYqCommand({ limits }).execute({
    command: "yq", ...createCommandArguments(args), cwd: "/work", env: {},
    fs, signal: new AbortController().signal,
    stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  await fs.destroy();
  return { exitCode: result.exitCode, stdout, stderr };
}

// Recorded with Mike Farah yq v4.53.3; tests never invoke a native binary.
for (const entry of cases) test(`${entry.args.join(" ")} on ${JSON.stringify(entry.input)}`, async () => {
  assert.deepEqual(await run(entry.args, entry.input), {
    exitCode: entry.exitCode, stdout: entry.stdout, stderr: entry.stderr,
  });
});

for (const [format, input] of [["hcl", "x = [[[1]]]"], ["lua", "return {{{1}}}"]] as const) {
  test(`${format} respects depth limits`, async () => {
    const result = await run(["-p", format, "-o=json", "."], input, { maxDepth: 2 });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("maxDepth"), result.stderr);
  });
}

test("Lua input cannot execute host code", async () => {
  const result = await run(["-p=lua", "."], 'return os.execute("touch /escape")');
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
});

for (const [format, input] of [
  ["hcl", 'name = "unfinished'], ["hcl", "x = [1, 2"],
  ["lua", "return {a = 1"], ["lua", "return {1 2}"],
  ["kyaml", "{a: [1}"],
] as const) test(`${format} rejects malformed input ${input}`, async () => {
  const result = await run(["-p", format, "-o=json", "."], input);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.startsWith("Error: "));
});

for (const [format, input] of [["hcl", 'x = ["hello", "world"]'], ["lua", 'return {"hello", "world"}']] as const) {
  for (const limits of [{ maxParserNodes: 2 }, { maxScalarBytes: 4 }, { maxDocumentBytes: 4 }]) {
    test(`${format} enforces ${Object.keys(limits)[0]}`, async () => {
      const result = await run(["-p", format, "-o=json", "."], input, limits);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(Object.keys(limits)[0]!), result.stderr);
    });
  }
}
for (const format of ["hcl", "kyaml"]) test(`${format} limits encoded output`, async () => {
  const result = await run(["-o", format, "."], "x: hello", { maxOutputBytes: 4 });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("maxOutputBytes"), result.stderr);
});
