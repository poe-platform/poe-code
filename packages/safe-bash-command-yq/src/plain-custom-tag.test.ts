import assert from "node:assert/strict";
import test from "node:test";
import {isScalar, parseDocument, visit} from "yaml";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./plain-custom-tag-cases.json" with {type: "json"};

function taggedValues(source: string) {
  const document = parseDocument(source);
  assert.deepEqual(document.errors, []);
  const values: {tag: string; value: unknown; type: string | undefined}[] = [];
  visit(document, (_key, node) => {
    if (isScalar(node) && node.tag === "!custom") values.push({tag: node.tag, value: node.value, type: node.type});
  });
  return values;
}

// Output captured from Mike yq 4.54.3, including explicitly quoted controls.
for (const item of cases) test(`yq plain custom tags: ${item.name}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
  const expected = taggedValues(item.stdout);
  assert.ok(expected.length > 0);
  assert.deepEqual(expected, taggedValues(item.input));
  assert.deepEqual(taggedValues(stdout), expected);
});
