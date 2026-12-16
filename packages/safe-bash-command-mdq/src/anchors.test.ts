import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { toByteSource } from "safe-bash-contracts/io";
import { mdq } from "./index.js";

// mdq 0.10.0 grammar.pest: an anchor needs text, or the paired ^$ anchors.
for (const query of ["P: ^", "# ^", "P: ^  ", "P: ^ | P:", "[^](*)", "[*](^)", ":-: * :-: ^", "```^"]) {
  test(`reject bare start anchor ${JSON.stringify(query)}`, async () => {
    let stdout = "", stderr = "";
    const result = await mdq({
      command: "mdq", args: [query], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal,
      stdin: toByteSource(new TextEncoder().encode("# Heading\n\nAlpha\n\nBeta\n")),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, "");
    assert.ok(stderr.startsWith("Syntax error in select specifier:\n"));
  });
}

for (const [query, expected] of [
  ["P: ^Alpha", "Alpha\n"],
  ['P: ^"Alpha"', "Alpha\n"],
  ['P: ^""', "Alpha\n\n   -----\n\nBeta\n"],
  ["P: ^$", ""],
  ["P: ^ $", ""],
  ["P:", "Alpha\n\n   -----\n\nBeta\n"]
] as const) {
  test(`preserve valid anchor query ${JSON.stringify(query)}`, async () => {
    let stdout = "", stderr = "";
    const result = await mdq({
      command: "mdq", args: [query], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal,
      stdin: toByteSource(new TextEncoder().encode("Alpha\n\nBeta\n")),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, expected ? 0 : 1);
    assert.equal(stdout, expected);
    assert.equal(stderr, "");
  });
}
