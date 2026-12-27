import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createYqCommand } from "./index.js";
import { Evaluator } from "./evaluate.js";
import { compileExpression } from "./expression.js";
import { NativeWork, limitsFor } from "./native-work.js";
import { cloneNode, loadYaml, root } from "./nodes.js";

for (const expression of ["unique_by(.id)", "pick([0])"]) test(`${expression} does not clone discarded collection members`, async t => {
  const yaml = await loadYaml();
  const fs = createMemoryFuseFileSystem();
  const work = new NativeWork({
    command: "yq", ...createCommandArguments([]), cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write() { assert.fail("unexpected stderr"); } },
  }, limitsFor());
  try {
    const doc = yaml.parseDocument('- id: 1\n  nested: {name: "first"}\n- id: 1\n  nested: {name: "discarded"}\n');
    const source = doc.toString();
    const copies = t.mock.method(yaml.YAMLMap.prototype, "clone");
    const [result] = await new Evaluator(yaml, work).run(compileExpression(expression), [root({doc, filename: "-", fileIndex: 0, documentIndex: 0, format: "yaml"})]);
    assert.ok(result && yaml.isSeq(result.node));
    assert.equal(result.node.items.length, 1);
    // Only the retained record and its nested map need copies.
    assert.equal(copies.mock.callCount(), 2);
    assert.equal(doc.toString(), source);
    const retained = result.node.items[0];
    assert.ok(yaml.isMap(retained));
    retained.set("id", 99);
    assert.equal(doc.toString(), source);
  } finally { await work.close(); await fs.destroy(); }
});

// Recorded from the previous command implementation; preserve YAML presentation.
const cases = [
  {
    "args": [
      "unique_by(.id)"
    ],
    "input": "# head\n- &a {id: 1, text: \"one\", n: 1.20} # first\n- {id: 1, text: two}\n- {id: 2, ref: *a}\n# foot\n",
    "expected": [
      0,
      "# head\n- &a {id: 1, text: \"one\", n: 1.20} # first\n- {id: 2, ref: *a}\n",
      ""
    ]
  },
  {
    "args": [
      "pick([0, 2, 0])"
    ],
    "input": "# head\n- &a {id: 1, text: \"one\", n: 1.20} # first\n- {id: 1, text: two}\n- {id: 2, ref: *a}\n# foot\n",
    "expected": [
      0,
      "# head\n- &a {id: 1, text: \"one\", n: 1.20} # first\n- {id: 2, ref: *a}\n# head\n- &a {id: 1, text: \"one\", n: 1.20} # first\n\n# foot\n",
      ""
    ]
  },
  {
    "args": [
      "(. head_comment = \"edited\") | unique_by(.id)"
    ],
    "input": "# head\n- &a {id: 1, text: \"one\", n: 1.20} # first\n- {id: 1, text: two}\n- {id: 2, ref: *a}\n# foot\n",
    "expected": [
      0,
      "# edited\n- &a {id: 1, text: \"one\", n: 1.20} # first\n- {id: 2, ref: *a}\n",
      ""
    ]
  },
  {
    "args": [
      "(.[0].text line_comment = \"edited\") | unique_by(.id)"
    ],
    "input": "# head\n- &a {id: 1, text: \"one\", n: 1.20} # first\n- {id: 1, text: two}\n- {id: 2, ref: *a}\n# foot\n",
    "expected": [
      0,
      "# head\n- &a {\n    id: 1,\n    text: \"one\", # edited\n    n: 1.20\n  } # first\n- {id: 2, ref: *a}\n",
      ""
    ]
  },
  {
    "args": [
      "unique_by(.id)"
    ],
    "input": "&items [!tag {id: 1, text: 'one'}, {id: 1, text: \"two\"}, {id: 2, nested: [yes, no]}] # tail\n",
    "expected": [
      0,
      "&items [!tag {id: 1, text: 'one'}, {id: 2, nested: [yes, no]}] # tail\n",
      ""
    ]
  },
  {
    "args": [
      "pick([\"b\", \"a\", \"b\"])"
    ],
    "input": "&root {a: &item {id: 1, text: \"x\"}, b: *item, a: {id: 2}} # end\n",
    "expected": [
      0,
      "&root {b: *item, a: &item {id: 1, text: \"x\"}, b: *item} # end\n",
      ""
    ]
  }
];

for (const item of cases) test(`collection copy preserves presentation: ${item.args[0]} on ${item.input}`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createYqCommand().execute({
      command: "yq", ...createCommandArguments(item.args), cwd: "/", env: {}, fs,
      stdin: toByteSource(item.input), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual([result.exitCode, stdout, stderr], item.expected);
  } finally { await fs.destroy(); }
});

test("empty collection copies retain metadata and the original accounting", async t => {
  const yaml = await loadYaml();
  const fs = createMemoryFuseFileSystem();
  const charges = [];
  try {
    for (const empty of [false, true]) {
      const work = new NativeWork({
        command: "yq", ...createCommandArguments([]), cwd: "/", env: {}, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write() {} }, stderr: { async write() {} },
      }, limitsFor());
      try {
        const node = yaml.parseDocument('&root [{id: 1, nested: [a, b]}, {id: 1}] # tail\n').contents!;
        work.implicitTags.add(node);
        work.emptyMapLiterals.add(node);
        work.aliasTargets.set(node, node);
        work.positions.set(node, {line: 1, column: 0});
        work.commentEdits.set(node, {head_comment: "edited"});
        work.headComments.set(node, "head");
        const ticks = t.mock.method(work, "tick"), nodes = t.mock.method(work, "node");
        const copy = await cloneNode(node, yaml, work, empty);
        assert.ok(yaml.isSeq(copy));
        assert.equal(copy.items.length, empty ? 0 : 2);
        assert.equal(copy.anchor, "root");
        assert.equal(copy.flow, true);
        assert.equal(copy.comment, " tail");
        assert.deepEqual(copy.range, node.range);
        assert.notEqual(copy.range, node.range);
        assert.equal(work.implicitTags.has(copy), true);
        assert.equal(work.emptyMapLiterals.has(copy), true);
        assert.equal(work.aliasTargets.get(copy), node);
        assert.deepEqual(work.positions.get(copy), {line: 1, column: 0});
        assert.deepEqual(work.commentEdits.get(copy), {head_comment: "edited"});
        assert.notEqual(work.commentEdits.get(copy), work.commentEdits.get(node));
        assert.equal(work.headComments.get(copy), "head");
        charges.push([ticks.mock.calls.map(call => call.arguments), nodes.mock.calls.map(call => call.arguments)]);
      } finally { await work.close(); }
    }
    assert.deepEqual(charges[0], charges[1]);
  } finally { await fs.destroy(); }
});

test("empty collection inspection yields and honors cancellation", async () => {
  const yaml = await loadYaml();
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel collection copy");
  const work = new NativeWork({
    command: "yq", ...createCommandArguments([]), cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write() { assert.fail("unexpected stderr"); } },
  }, limitsFor());
  try {
    const node = new yaml.YAMLSeq();
    node.items = Array.from({length: 2048}, (_, index) => new yaml.Scalar(index));
    const pending = cloneNode(node, yaml, work, true);
    const rejected = assert.rejects(pending, error => error === reason);
    controller.abort(reason);
    await rejected;
  } finally { await work.close(); await fs.destroy(); }
});
