import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateConditional, type ConditionalExpression } from "../../src/shell/conditional.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { setup } from "./helpers.js";

for (const kind of ["and", "or"] as const) {
  for (const size of [64, 128]) {
    test(`tracing ${size} flat ${kind} terms visits a linear number of nodes`, async () => {
      let visits = 0;
      const value = kind === "and" ? "yes" : "";
      const leaf: ConditionalExpression = {
        kind: "unary", operator: "-n",
        operand: { parts: [{ kind: "text", value, quoted: false }], offset: 0 },
      };
      let expression: ConditionalExpression = leaf;
      for (let index = 1; index < size; index++) {
        expression = {
          get kind() { visits++; return kind; },
          left: expression, right: leaf,
        };
      }
      const signal = new AbortController().signal;
      const traces: string[] = [];
      const result = await evaluateConditional({ kind: "not", operand: expression }, {
        fs: createMemoryFuseFileSystem(), cwd: "/", signal, locale: "C",
        work: { remaining: 100_000, signal, exhausted: () => assert.fail("work exhausted") },
        expand: async () => value,
        arithmetic: () => assert.fail("unexpected arithmetic"),
        present: () => assert.fail("unexpected variable lookup"),
        option: () => assert.fail("unexpected option lookup"),
        reference: () => assert.fail("unexpected reference lookup"),
        trace: async line => { traces.push(line); },
      });
      assert.equal(result, kind === "and" ? 1 : 0);
      assert.deepEqual(traces, Array(size).fill(`! -n ${value || "''"}`));
      assert.ok(visits <= 10 * size, `${visits} node visits for ${size} terms`);
    });
  }
}

for (const [expression, exitCode, traces] of [
  ["! ! ! -n yes", 1, ["! -n yes"]],
  ["! ! -n yes", 0, ["-n yes"]],
  ["! ( ! ( -n first && ! ( -z second ) ) ) && -n after", 0, ["-n first", "! -z second", "-n after"]],
  ["! ( -n first && -z stop && ! -n skipped ) && -n after", 0, ["! -n first", "! -z stop", "-n after"]],
  ["! ( -z first || -n second || ! -n skipped ) || ! ! -n after", 0, ["! -z first", "! -n second", "-n after"]],
  ["! ( ! abc =~ a.c ) && -n after", 0, ["abc =~ a.c", "-n after"]],
  ["! ( ! yes ) && a == a", 0, ["-n yes", "a == a"]],
] as const) {
  for (const trace of [false, true]) {
    test(`conditional negation and short circuiting (trace=${trace}): ${expression}`, async context => {
      const { shell } = setup();
      context.after(() => shell.dispose());
      const result = await shell.exec(`${trace ? "set -x; " : ""}[[ ${expression} ]]`);
      assert.equal(result.exitCode, exitCode);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, trace ? traces.map(line => `+ [[ ${line} ]]\n`).join("") : "");
    });
  }
}
