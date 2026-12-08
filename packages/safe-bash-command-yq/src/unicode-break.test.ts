import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";
import cases from "./unicode-break-cases.json" with {type: "json"};

// Expected values and presentation captured from Mike yq 4.54.3.
for (const item of cases) test(`yq Unicode line breaks: ${item.args.at(-1)} on ${JSON.stringify(item.input)}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments(item.args),
    cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!, stdin: toByteSource(item.input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [item.exitCode, item.stdout, item.stderr]);
});

for (const lineBreak of ["\u0085", "\u2028", "\u2029"]) test(`Unicode break diagnostics and positions ${JSON.stringify(lineBreak)}`, async () => {
  const {decodeDocuments, loadYaml} = await import("./nodes.js");
  const {NativeWork, limitsFor} = await import("./native-work.js");
  const work = new NativeWork({
    command: "yq", ...createCommandArguments([]), cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write() {}}, stderr: {async write() {}},
  }, limitsFor());
  work.capturePositions = true;
  try {
    const yaml = await loadYaml();
    const [document] = await decodeDocuments(`a: |\n  one${lineBreak}b: two`, "-", 0, "yaml", yaml, work);
    assert.ok(yaml.isMap(document!.doc.contents));
    const node = document!.doc.contents.items[1]!.value;
    assert.ok(yaml.isNode(node));
    assert.deepEqual(work.positions.get(node), {line: 3, column: 4});
    await assert.rejects(decodeDocuments(`a: 1${lineBreak}b: *absent`, "-", 0, "yaml", yaml, work), {message: "bad file '-': yaml: line 2, column 5: unknown anchor 'absent' referenced"});
    await assert.rejects(decodeDocuments(`a: "one${lineBreak}two`, "-", 0, "yaml", yaml, work), {message: "bad file '-': yaml: while scanning a quoted scalar at line 1: line 2, column 4: found unexpected end of stream"});
  } finally {await work.close();}
});

test("Unicode breaks retain original byte and work accounting", async () => {
  for (const limits of [{maxInputBytes: 10}, {maxDocumentBytes: 10}, {maxScalarBytes: 3}, {maxSteps: 10}]) {
    let stderr = "", stdout = "";
    const result = await createYqCommand({limits}).execute({
      command: "yq", ...createCommandArguments(["-ojson", "."]), cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!,
      stdin: toByteSource("|\n  one\u2028  two\n"), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode, 1);
    assert.equal(stdout, "");
    assert.ok(stderr.includes(`yq limit exceeded: ${Object.keys(limits)[0]}`), stderr);
  }
});

test("Unicode document separators reset the original-byte document budget", async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand({limits: {maxDocumentBytes: 13}}).execute({
    command: "yq", ...createCommandArguments(["-ojson", "-I0", "."]), cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!,
    stdin: toByteSource("a: 1\u0085---\u0085b: 2\u0085"), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual([result.exitCode, stdout, stderr], [0, '{"a":1}\n{"b":2}\n', ""]);
});
