import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { Evaluator } from "./evaluate.js";
import { NativeWork, limitsFor } from "./native-work.js";
import { loadYaml, root } from "./nodes.js";

test("field lookup allocates only matching candidates and observes later mutations", async t => {
  const yaml = await loadYaml();
  const fs = createMemoryFuseFileSystem();
  const work = new NativeWork({
    command: "yq", ...createCommandArguments([]), cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  }, limitsFor());
  try {
    const doc = new yaml.Document({ id: 1, ...Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`field${i}`, i])) });
    const input = root({ doc, filename: "-", fileIndex: 0, documentIndex: 0, format: "yaml" });
    const evaluator = new Evaluator(yaml, work);
    const children = t.mock.method(evaluator, "child");
    assert.equal((await evaluator.field(input, "id", false))[0]!.node.toJSON(), 1);
    assert.equal(children.mock.callCount(), 1);
    doc.set("id", 2);
    assert.equal((await evaluator.field(input, "id", false))[0]!.node.toJSON(), 2);
    doc.delete("id");
    assert.deepEqual(await evaluator.field(input, "id", false, true), []);
    assert.equal(children.mock.callCount(), 2);
    const [created] = await evaluator.field(input, "id", true);
    assert.ok(created && yaml.isScalar(created.node));
    created.node.value = 3;
    assert.equal((await evaluator.field(input, "id", false))[0]!.node.toJSON(), 3);
  } finally { await work.close(); await fs.destroy(); }
});

for (const mergeSpec of [false, true]) for (const [source, key] of [
  ['id: 1\nunrelated: 2\nid: 3\n', 'id'],
  ['é: 1\n😀: &value 2\nalias: *value\n', '😀'],
  ['é: 1\n😀: &value 2\nalias: *value\n', 'alias'],
  ['null: 1\nfalse: 2\n3: 4\n', 'false'],
  ['? [complex, key]\n: 1\nother: 2\n', 'missing'],
  ['base: &a {id: 1, a: 2}\n<<: *a\nid: 3\n', 'id'],
  ['base: &a {id: 1, a: 2}\nid: 3\n<<: *a\n', 'id'],
  ['a: &a {id: 1, a: 2}\nb: &b {id: 2, b: 3}\n<<: [*a, *b]\n', 'id'],
  ['a: &a {id: 1, a: 2}\nb: &b {id: 2, b: 3}\n<<: [*a, *b]\n', 'missing'],
  ['"<<": literal\nid: 1\n', 'id'],
] as const) test(`field preserves entry selection and exact charges: ${key}, mergeSpec=${mergeSpec}, ${source}`, async t => {
  const yaml = await loadYaml();
  const fs = createMemoryFuseFileSystem();
  const doc = yaml.parseDocument(source, { uniqueKeys: false });
  const input = root({ doc, filename: "-", fileIndex: 0, documentIndex: 0, format: "yaml" });
  const charges: unknown[][] = [];
  const selected = [];
  try {
    for (const field of [false, true]) {
      const work = new NativeWork({
        command: "yq", ...createCommandArguments([]), cwd: "/", env: {}, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write() {} }, stderr: { async write() {} },
      }, limitsFor());
      const trace: unknown[] = [];
      try {
        for (const method of ["tick", "node", "alias", "depth"] as const) {
          const original = work[method];
          t.mock.method(work, method, function(this: NativeWork, ...args: [number]) {
            trace.push([method, ...args]);
            return original.apply(this, args);
          });
        }
        const evaluator = new Evaluator(yaml, work, mergeSpec);
        selected.push(field ? (await evaluator.field(input, key, false, true))[0] : (await evaluator.entries(input)).get(key));
        charges.push(trace);
      } finally { await work.close(); }
    }
    assert.deepEqual(selected[1], selected[0]);
    assert.deepEqual(charges[1], charges[0]);
  } finally { await fs.destroy(); }
});

for (const [limit, boundary] of [["maxNodes", 3], ["maxSteps", 4]] as const) test(`field retains the exact ${limit} boundary after finding its key`, async () => {
  const yaml = await loadYaml();
  const fs = createMemoryFuseFileSystem();
  try {
    for (const budget of [boundary - 1, boundary]) {
      const work = new NativeWork({
        command: "yq", ...createCommandArguments([]), cwd: "/", env: {}, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write() {} }, stderr: { async write() {} },
      }, limitsFor({ [limit]: budget }));
      try {
        const doc = new yaml.Document({ id: 1, unrelated: 2, last: 3 });
        const pending = new Evaluator(yaml, work).field(root({ doc, filename: "-", fileIndex: 0, documentIndex: 0, format: "yaml" }), "id", false);
        if (budget < boundary) await assert.rejects(pending, { message: `yq limit exceeded: ${limit}` });
        else assert.equal((await pending)[0]!.node.toJSON(), 1);
      } finally { await work.close(); }
    }
  } finally { await fs.destroy(); }
});

test("field lookup yields and honors cancellation while scanning unrelated keys", async () => {
  const yaml = await loadYaml();
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel field lookup");
  const work = new NativeWork({
    command: "yq", ...createCommandArguments([]), cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  }, limitsFor());
  try {
    const doc = new yaml.Document(Object.fromEntries(Array.from({ length: 2048 }, (_, i) => [`field${i}`, i])));
    const pending = new Evaluator(yaml, work).field(root({ doc, filename: "-", fileIndex: 0, documentIndex: 0, format: "yaml" }), "field0", false);
    const rejected = assert.rejects(pending, error => error === reason);
    controller.abort(reason);
    await rejected;
  } finally { await work.close(); await fs.destroy(); }
});
