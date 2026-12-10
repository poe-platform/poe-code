import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";

async function run(args: string[], input: string, fs = createMemoryFuseFileSystem()) {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(args), cwd: "/", env: {}, fs: fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  return [result.exitCode, stdout, stderr] as const;
}

test("mapping keys keep YAML scalar types", async () => {
  for (const [key, value, tag] of [
    ["true", true, "!!bool"], ["false", false, "!!bool"], ["1.25", 1.25, "!!float"], ["12", 12, "!!int"], ["null", null, "!!null"],
    ['"true"', "true", "!!str"], ["'12'", "12", "!!str"], ['"null"', "null", "!!str"],
    ["!!str", "", "!!str"],
  ] as const) {
    for (const [source, prefix] of [[`${key} : keep\n`, ""], [`{${key} : keep}\n`, ""], [`- {${key} : keep}\n`, ".[0] | "]] as const) {
      for (const query of ["keys | .[0]", ".[] | key"]) {
        assert.deepEqual(await run(["-ojson", `${prefix}${query}`], source), [0, `${JSON.stringify(value)}\n`, ""], source);
        assert.deepEqual(await run(["-ojson", `${prefix}${query} | type`], source), [0, `${JSON.stringify(tag)}\n`, ""], source);
      }
    }
  }
});

test("numeric mapping lookup does not index string-only maps", async () => {
  for (const [source, query, value] of [
    ["hello: world\n", ".[0]", null], ["12: keep\n", ".[12]", "keep"],
    ["true: keep\n", ".[true]", "keep"], ["null: keep\n", ".[null]", "keep"],
  ] as const) assert.deepEqual(await run(["-ojson", query], source), [0, `${JSON.stringify(value)}\n`, ""]);
});

test("saved YAML retains key types and empty explicit strings", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [source, expected] of [
    ["true: keep\n", "true: keep\n"], ["12: keep\n", "12: keep\n"],
    ["null: keep\n", "null: keep\n"], ["'true': keep\n", "'true': keep\n"],
    ['"12": keep\n', '"12": keep\n'],
    ["? !!str\n: keep\n", "!!str '': keep\n"],
    ["{!!str : keep}\n", "{!!str '': keep}\n"],
  ]) {
    await writeFuseFile(fs, "/doc.yaml", new TextEncoder().encode(source));
    assert.deepEqual(await run(["-i", ".", "/doc.yaml"], "", fs), [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/doc.yaml")), expected);
  }
});

test("plain and quoted key pairs retain their types and order after editing", async () => {
  const source = "outer:\n  true: plain\n  'true': quoted\n  12: plain\n  '12': quoted\n  null: plain\n  'null': quoted\n";
  for (const [query, expected] of [
    [".outer | keys", '[true,"true",12,"12",null,"null"]\n'],
    [".outer[12]", '"quoted"\n'],
    [".outer | .[] | key", '"true"\n"12"\n"null"\n'],
  ] as const) assert.deepEqual(await run(["-ojson", "-I0", query], source), [0, expected, ""]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.yaml", new TextEncoder().encode(source));
  assert.deepEqual(await run(["-i", ".revision = 2", "/doc.yaml"], "", fs), [0, "", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/doc.yaml")), `${source}revision: 2\n`);
});

test("editing values preserves typed keys", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const key of ["true", "12", "null"]) {
    await writeFuseFile(fs, "/doc.yaml", new TextEncoder().encode(`${key}: keep\n`));
    assert.deepEqual(await run(["-i", `.[${key}] = "new"`, "/doc.yaml"], "", fs), [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/doc.yaml")), `${key}: new\n`);
  }
});
