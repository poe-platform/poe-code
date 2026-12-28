import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { Evaluator } from "./evaluate.js";
import { NativeWork, limitsFor } from "./native-work.js";
import { loadYaml, root } from "./nodes.js";

test("expansion allocates retained descendants and owns partial results", async t => {
  const yaml = await loadYaml();
  const fs = createMemoryFuseFileSystem();
  const context = {
    command: "yq", ...createCommandArguments([]), cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  try {
    for (const depth of [2, 8, 32]) await t.test(`each scalar is cloned once at depth ${depth}`, async t => {
      const work = new NativeWork(context, limitsFor());
      try {
        const doc = yaml.parseDocument("{a: ".repeat(depth) + "1" + "}".repeat(depth));
        const source = doc.toString();
        const copies = t.mock.method(yaml.Scalar.prototype, "clone");
        const result = await new Evaluator(yaml, work).explode(root({doc, filename: "-", fileIndex: 0, documentIndex: 0, format: "yaml"}));
        assert.deepEqual(result.toJSON(), doc.contents!.toJSON());
        assert.equal(copies.mock.callCount(), depth + 1);
        assert.equal(new Set(copies.mock.calls.map(call => call.this)).size, depth + 1);
        assert.ok(yaml.isMap(result));
        result.set("a", 99);
        assert.equal(doc.toString(), source);
      } finally { await work.close(); }
    });
    for (const cancel of [false, true]) await t.test(`source survives partial ${cancel ? "cancellation" : "failure"}`, async t => {
      const controller = new AbortController(), reason = new Error("cancel partial expansion");
      const work = new NativeWork({...context, signal: controller.signal}, limitsFor(cancel ? {} : {maxNodes: 17}));
      try {
        const doc = yaml.parseDocument('# head\nfirst: {x: "one"} # first\nsecond: {y: 2}\n# footer\n', {keepSourceTokens: true});
        const source = doc.toString();
        const descriptors: [object, PropertyDescriptorMap][] = [];
        yaml.visit(doc, {
          Node(_key, node) { descriptors.push([node, Object.getOwnPropertyDescriptors(node)]); },
          Pair(_key, pair) { descriptors.push([pair, Object.getOwnPropertyDescriptors(pair)]); },
        });
        const edits = {line_comment: "kept"};
        work.commentEdits.set(doc.contents!, edits);
        const evaluator = new Evaluator(yaml, work);
        if (cancel) {
          const explode = evaluator.explode;
          t.mock.method(evaluator, "explode", function(this: Evaluator, ...args: Parameters<Evaluator["explode"]>) {
            if (args[1] === 1 && yaml.isScalar(args[0].node) && args[0].node.value === "second") controller.abort(reason);
            return explode.apply(this, args);
          });
        }
        await assert.rejects(evaluator.explode(root({doc, filename: "-", fileIndex: 0, documentIndex: 0, format: "yaml"})),
          error => cancel ? error === reason : error instanceof Error && error.message === "yq limit exceeded: maxNodes");
        assert.equal(doc.toString(), source);
        for (const [value, before] of descriptors) {
          const after = Object.getOwnPropertyDescriptors(value);
          assert.deepEqual(after, before);
          for (const key of Reflect.ownKeys(before)) assert.equal(after[key as string]!.value, before[key as string]!.value);
        }
        assert.equal(work.commentEdits.get(doc.contents!), edits);
      } finally { await work.close(); }
    });
    for (const tag of ["!!pairs", "!!omap"]) await t.test(`${tag} retains independent pair descendants`, async () => {
      const work = new NativeWork(context, limitsFor());
      try {
        const doc = yaml.parseDocument(`${tag} [a: {v: 1}]`);
        const source = doc.toString();
        const result = await new Evaluator(yaml, work).explode(root({doc, filename: "-", fileIndex: 0, documentIndex: 0, format: "yaml"}));
        assert.ok(yaml.isSeq(result) && yaml.isSeq(doc.contents));
        const pair = result.items[0], original = doc.contents.items[0];
        assert.ok(yaml.isPair(pair) && yaml.isPair(original) && yaml.isMap(pair.value));
        assert.notEqual(pair, original);
        assert.notEqual(pair.key, original.key);
        assert.notEqual(pair.value, original.value);
        pair.value.set("v", 9);
        assert.equal(doc.toString(), source);
      } finally { await work.close(); }
    });
  } finally { await fs.destroy(); }
});
