import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand, type YqLimits } from "./index.js";
import recorded from "./xml-projection-cases.json" with { type: "json" };

async function run(args: string[], input: string, limits: Partial<YqLimits> = {}, inplace = false) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    if (inplace) await writeFuseFile(fs, "/doc.xml", new TextEncoder().encode(input));
    const { exitCode } = await createYqCommand({ limits }).execute({
      command: "yq", ...createCommandArguments([...args, ...(inplace ? ["-i", "/doc.xml"] : [])]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(inplace ? "" : input),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    if (inplace) assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/doc.xml")), input);
    return { exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const { name, args, input, ...expected } of recorded.cases) {
  test(`XML projection matches ${recorded.reference}: ${name}`, async () => {
    assert.deepEqual(await run(args, input), expected);
  });
}

for (const input of ['<!DOCTYPE r><r/>', '<?xml version="1.0" encoding="UTF-16"?><r/>', '<r><a></r>']) {
  test(`XML preferences preserve strict input rejection and the original file: ${input}`, async () => {
    const result = await run(["-pxml", "--xml-skip-proc-inst", "."], input, {}, true);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.startsWith("Error: bad xml input:"));
  });
}

for (const limits of [{ maxParserNodes: 5 }, { maxNodes: 5 }, { maxScalarBytes: 4 }, { maxOutputBytes: 4 }]) {
  test(`XML instructions respect ${Object.keys(limits)[0]}`, async () => {
    const result = await run(["-pxml", "-ojson", "."], '<r><?first abcdef?><?second ghijkl?></r>', limits, true);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("limit"), result.stderr);
  });
}

test("load_xml and in-place XML edits retain processing instructions", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = '<?xml version="1.0"?><r><?go ok?><a>old</a></r>';
  let stdout = "", stderr = "";
  try {
    await writeFuseFile(fs, "/doc.xml", new TextEncoder().encode(input));
    const execute = (args: string[]) => createYqCommand().execute({
      command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal((await execute(["-n", "--xml-proc-inst-prefix=pi_", 'load_xml("/doc.xml") | .r.pi_go'])).exitCode, 0);
    assert.deepEqual({ stdout, stderr }, { stdout: "ok\n", stderr: "" });
    stdout = "";
    assert.equal((await execute(["-i", "-I0", '.r.a = "new"', "/doc.xml"])).exitCode, 0);
    assert.deepEqual({ stdout, stderr }, { stdout: "", stderr: "" });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/doc.xml")), '<?xml version="1.0"?>\n<r><?go ok?><a>new</a></r>\n');
  } finally { await fs.destroy(); }
});
