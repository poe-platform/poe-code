import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { StoredXmlDocument } from "safe-bash-xml-engine/stored-document";
import { createXmllintCommand } from "./index.js";

for (const stored of [false, true]) for (const [expression, expected] of [
  ['false() and count("bad")', 'false'],
  ['true() or count("bad")', 'true'],
  ['count(/r/a[false() and count("bad")])', '0'],
  ['count(/r/a[true() or count("bad")])', '2'],
  ['false() or (true() and (true() or count("bad")))', 'true'],
  ['true() and count("bad")', undefined],
  ['false() or count("bad")', undefined],
  ['count(/r/a[true() and count("bad")])', undefined],
  ['count(/r/a[false() or count("bad")])', undefined],
] as const) test(`XPath short-circuit (stored=${stored}): ${expression}`, async t => {
  const parse = t.mock.method(StoredXmlDocument, "parse");
  const fs = createMemoryFuseFileSystem();
  let output = "", errors = "", live = 0;
  const result = await createXmllintCommand().execute({
    command: "xmllint", ...createCommandArguments(["--xpath", expression, "-"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    // Namespace declarations select the stored evaluator, even for small inputs.
    stdin: toByteSource(stored ? '<r xmlns:p="urn:p"><a/><a/></r>' : '<r><a/><a/></r>'),
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
  });
  assert.equal(result.exitCode, expected === undefined ? 10 : 0, errors);
  assert.equal(output, expected === undefined ? "" : expected + "\n");
  if (expected === undefined) assert.match(errors, /requires a node-set/);
  else assert.equal(errors, "");
  assert.equal(parse.mock.callCount(), stored ? 1 : 0);
  assert.equal(live, 0, "all working memory is released");
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});
