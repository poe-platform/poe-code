import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createNeatoCommand } from "../../src/commands/neato/index.js";

const source = 'digraph G { a [URL="/a",label="é🦋"]; b [URL="/b"]; }';

test("bundled neato bounds vector encoding by the bytes remaining after earlier graphs", async t => {
  const fs = createMemoryFuseFileSystem();
  async function run(input: string, maxOutputBytes = 16777216) {
    let stdout = "", stderr = "";
    const result = await createNeatoCommand({ limits: { maxOutputBytes } }).execute({
      command: "neato", args: createCommandArguments(["-Tcmapx"]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: toByteSource(input),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stdout, stderr };
  }
  const expected = await run(source);
  assert.equal(expected.exitCode, 0, expected.stderr);
  const size = new TextEncoder().encode(expected.stdout).length;
  const encoded: string[] = [];
  const encode = TextEncoder.prototype.encode;
  t.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, text?: string) {
    encoded.push(text ?? "");
    return encode.call(this, text);
  });
  const result = await run(source + source, size + 16);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("output byte limit exceeded"), result.stderr);
  assert.equal(encoded.filter(text => text === expected.stdout).length, 1);
});
