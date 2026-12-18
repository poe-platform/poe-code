import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createXmllintCommand, evalSyncXmllint } from "./index.js";

// XPath 1.0 node-set/string equality succeeds when any direct text child matches.
for (const [input, value, matches] of [
  ["<a><b>x</b></a>", "x", false],
  ["<a>x</a>", "x", true],
  ["<a>x<![CDATA[y]]>z</a>", "xyz", true],
  ["<a>x<b>y</b></a>", "x", true],
  ["<a>y<b/>x</a>", "x", true],
  ["<a>x<b/>y</a>", "xy", false],
  ["<a>x<!--split-->y</a>", "xy", false],
  ["<a><![CDATA[x]]><b>y</b></a>", "x", true],
  ["<a/>", "", false],
] as const) {
  const xml = `<r>${input}</r>`;
  const query = `/r/a[text()="${value}"]`;
  test(`sync text predicate ${query} on ${input}`, () => {
    const bytes = new TextEncoder().encode(xml);
    assert.equal(evalSyncXmllint(bytes, ["--xpath", query]), matches ? input + "\n" : undefined);
    assert.equal(evalSyncXmllint(bytes, ["--xpath", `count(${query})`]), matches ? "1\n" : "0\n");
    assert.equal(evalSyncXmllint(bytes, ["--xpath", `boolean(${query})`]), matches ? "true\n" : "false\n");
  });

  test(`command text predicate ${query} on ${input}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    const result = await createXmllintCommand().execute({
      command: "xmllint", ...createCommandArguments(["--xpath", query, "-"]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: toByteSource(xml),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, matches ? 0 : 11);
    assert.equal(stdout, matches ? input + "\n" : "");
    assert.equal(stderr, matches ? "" : "xmllint: XPath set is empty\n");
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  });
}

test("sync string and child equality retain descendant string values", () => {
  const input = new TextEncoder().encode("<r><a><b>x</b></a></r>");
  assert.equal(evalSyncXmllint(input, ["--xpath", "string(/r/a)"]), "x\n");
  assert.equal(evalSyncXmllint(input, ["--xpath", '/r[a="x"]']), "<r><a><b>x</b></a></r>\n");
});

for (const [query, expected] of [
  ["count(/r/text())", "1\n"],
  ["string(/r/text())", "abc\n"],
  ["/r/text()", "abc\n"],
] as const) test(`sync XPath merges CDATA: ${query}`, () => {
  assert.equal(evalSyncXmllint(new TextEncoder().encode("<r>a<![CDATA[b]]>c</r>"), ["--xpath", query]), expected);
});
