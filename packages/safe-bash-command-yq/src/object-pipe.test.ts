import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand, type YqLimits } from "./index.js";

async function run(expression: string, chunkSize = 65536, limits: Partial<YqLimits> = {}, input = "a: [cat, dog]\nb: 7\n") {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "", live = 0;
  try {
    await writeFuseFile(fs, "/sample.yml", new TextEncoder().encode(input));
    const result = await createYqCommand({ limits }).execute({
      command: "yq", ...createCommandArguments([expression, "sample.yml"]),
      fs: { ...fs, read: (ino, handle, offset, size, options) => fs.read(ino, handle, offset, Math.min(size, chunkSize), options) },
      cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(live, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/sample.yml")), input);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

// Expected outputs recorded with Mike yq 4.53.3 and 4.55.1.
const cases = [
  ['{"k": .a | length}', "k: 2\n"],
  ['{"k": (.a | length)}', "k: 2\n"],
  ['{"k": .a | length, "other": .b}', "k: 2\nother: 7\n"],
  ['{"k": (.a | length), "other": .b}', "k: 2\nother: 7\n"],
  ['{"k": .a | .[]}', "k: cat\nk: dog\n"],
  ['{"k": (.a | .[])}', "k: cat\nk: dog\n"],
  ['{"k": .a | .[] | upcase, "other": .b}', "k: CAT\nother: 7\nk: DOG\nother: 7\n"],
  ['{"k": (.a | .[] | upcase), "other": .b}', "k: CAT\nother: 7\nk: DOG\nother: 7\n"],
  ['[... | {"p": path | join("."), "isKey": is_key}]', '- p: ""\n  isKey: false\n- p: a\n  isKey: true\n- p: a\n  isKey: false\n- p: a.0\n  isKey: false\n- p: a.1\n  isKey: false\n- p: b\n  isKey: true\n- p: b\n  isKey: false\n'],
  ['[... | {"p": (path | join(".")), "isKey": is_key}]', '- p: ""\n  isKey: false\n- p: a\n  isKey: true\n- p: a\n  isKey: false\n- p: a.0\n  isKey: false\n- p: a.1\n  isKey: false\n- p: b\n  isKey: true\n- p: b\n  isKey: false\n'],
  ['{"k": .a, "other": .b}', "k: [cat, dog]\nother: 7\n"],
  ['{"k": .a | length} | .k', "2\n"],
] as const;

for (const chunkSize of [1, 7, 65536]) {
  for (const [expression, stdout] of cases) test(`yq object pipeline (${chunkSize}-byte reads): ${expression}`, async () => {
    assert.deepEqual(await run(expression, chunkSize), { exitCode: 0, stdout, stderr: "" });
  });
}

// Both "Where is the comment" examples from the upstream comment operator docs.
for (const [input, stdout] of [
  ["hello: # hello-world-comment\n  message: world\n", `- p: ""
  isKey: false
  hc: ""
  lc: ""
  fc: ""
- p: hello
  isKey: true
  hc: ""
  lc: hello-world-comment
  fc: ""
- p: hello
  isKey: false
  hc: ""
  lc: ""
  fc: ""
- p: hello.message
  isKey: true
  hc: ""
  lc: ""
  fc: ""
- p: hello.message
  isKey: false
  hc: ""
  lc: ""
  fc: ""
`],
  ["name:\n  # under-name-comment\n  - first-array-child\n", `- p: ""
  isKey: false
  hc: ""
  lc: ""
  fc: ""
- p: name
  isKey: true
  hc: ""
  lc: ""
  fc: ""
- p: name
  isKey: false
  hc: ""
  lc: ""
  fc: ""
- p: name.0
  isKey: false
  hc: under-name-comment
  lc: ""
  fc: ""
`],
] as const) test(`yq locates comments with object pipelines: ${input}`, async () => {
  const expression = '[... | {"p": path | join("."), "isKey": is_key, "hc": headComment, "lc": lineComment, "fc": footComment}]';
  assert.deepEqual(await run(expression, 7, {}, input), { exitCode: 0, stdout, stderr: "" });
});

for (const expression of ['{"k": .a |}', '{"k": .a |, "other": .b}', '{"k": | length}', '{"k": .a | length']) {
  test(`yq rejects malformed object pipeline: ${expression}`, async () => {
    const result = await run(expression);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^Error: /u);
  });
}

for (const limits of [{ maxExpressionDepth: 2 }, { maxExpressionBytes: 10 }, { maxNodes: 1 }]) {
  test(`yq object pipelines retain limits and cleanup: ${JSON.stringify(limits)}`, async () => {
    const result = await run('{"k": .a | .[] | upcase, "other": .b}', 7, limits);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^Error: yq limit exceeded:/u);
  });
}
