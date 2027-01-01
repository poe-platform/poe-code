import { readFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { predicateCommands } from "../../src/commands/predicates.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/shell.js";
import { fixture, run } from "./helpers.js";

function parentheses(depth: number, operands: readonly string[] = ["value", "=", "value"]): string[] {
  return [...Array<string>(depth).fill("("), ...operands, ...Array<string>(depth).fill(")")];
}

const expressions = {
  parentheses,
  negation: (depth: number) => [...Array<string>(depth).fill("!"), "value"],
  mixed: (depth: number) => [...Array<string>(128).fill("!"), ...parentheses(depth - 128)],
};

for (const command of ["test", "["]) {
  const suffix = command === "[" ? ["]"] : [];
  for (const [kind, expression] of Object.entries(expressions)) {
    test(`${command} accepts exactly 256 levels of ${kind}`, async () => {
      const result = await run(command, [...expression(256), ...suffix]);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
    });

    test(`${command} accepts level 257 of ${kind}`, async () => {
      const result = await run(command, [...expression(257), ...suffix]);
      assert.equal(result.exitCode, kind === "negation" ? 1 : 0);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
    });
  }

  test(`${command} keeps sibling nesting independent and string operands literal`, async () => {
    for (const operands of [["x", "=", "x"], ["x", "!=", "y"], ["!", "=", "!"]]) {
      const result = await run(command, [...parentheses(256, operands), ...suffix]);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
    }
    const result = await run(command, [...parentheses(256, ["", "=", "x"]), "-o", ...parentheses(256), ...suffix]);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
  });

  test(`${command} parses unbalanced operand parentheses as operators in nested expressions`, async () => {
    const result = await run(command, [...parentheses(256, ["(", "=", "("]), ...suffix]);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /missing '\)'/u);
  });

  test(`${command} evaluates bounded filesystem predicates and negation in every logical term`, async () => {
    const fs = await fixture({ file: "data" });
    let probes = 0;
    const core = fs;
    const lookup = core.lookup;
    core.lookup = async (parent, name, options) => {
      if (["file", "missing"].includes(new TextDecoder().decode(name))) probes++;
      return lookup(parent, name, options);
    };
    for (const [operands, expected] of [
      [parentheses(256, ["-f", "file"]), 0],
      [parentheses(256, ["-f", "missing"]), 1],
      [["!", ...parentheses(255, ["-f", "file"])], 1],
    ] as const) {
      const result = await run(command, [...operands, ...suffix], { fs });
      assert.equal(result.exitCode, expected);
      assert.equal(result.stderr, "");
    }
    assert.equal(probes, 3);
    const disjunction = await run(command, ["value", "-o", ...parentheses(256, ["-f", "file"]), ...suffix], { fs });
    assert.equal(disjunction.exitCode, 0);
    assert.equal(disjunction.stderr, "");
    assert.equal(probes, 4);
    const deeper = await run(command, [...parentheses(257, ["-f", "file"]), ...suffix], { fs });
    assert.equal(deeper.exitCode, 0);
    assert.equal(deeper.stderr, "");
    assert.equal(probes, 5);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/file")), "data");
  });

  test(`${command} reports 3000 parentheses through Shell without a host stack diagnostic`, async () => {
    const shell = new Shell({ fs: (await fixture()), commands: new CommandRegistry([...basicCommands(), ...predicateCommands()]) });
    try {
      const result = await shell.exec(`${command} ${"\\( ".repeat(3000)}value = value${" \\)".repeat(3000)}${suffix.length ? " ]" : ""}; echo rc=$?`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, "rc=0\n");
      assert.equal(result.stderr, "");
    } finally { await shell.dispose(); }
  });
}

test("predicate depth checks preserve missing parentheses and bracket diagnostics", async () => {
  const parenthesis = await run("test", ["(", "value"]);
  assert.equal(parenthesis.exitCode, 2);
  assert.equal(parenthesis.stderr, "test: missing ')'\n");
  const bracket = await run("[", ["value"]);
  assert.equal(bracket.exitCode, 2);
  assert.equal(bracket.stderr, "[: missing ']'\n");
});
