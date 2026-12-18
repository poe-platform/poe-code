import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const [name, prefix] of [
  ["text", ""],
  ["raw value", "value=$'\\xff'$value;"],
  ["raw IFS", "IFS=$' \\t\\n\\xff';"],
] as const) {
  test(`IFS whitespace runs bound asynchronous work for ${name}`, async context => {
    const counts: number[] = [];
    for (const [length, runs] of [[64, 1], [8192, 1], [65536, 1], [64, 32]] as const) {
      const { shell } = setup({ env: { value: "a" + (" \t\n".repeat(length) + "b").repeat(runs) } });
      context.after(() => shell.dispose());
      let promises = 0;
      const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
      hook.enable();
      try {
        const result = await shell.exec(`${prefix} set -- $value; args "$#" "$2"`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, JSON.stringify([String(runs + 1), "b"]));
      } finally { hook.disable(); }
      counts.push(promises);
    }
    context.diagnostic(`promise initializations: ${counts.join(", ")}`);
    // Scanning still yields at checkpoints; each separator must not create promises.
    assert.ok(counts[2]! - counts[0]! < 2048, `per-character async work: ${counts}`);
    assert.ok(counts[3]! - counts[0]! < 2048, `unbounded work across runs: ${counts}`);
  });
}

for (const ifs of ["IFS=$' \\t\\n:'", "IFS=$' \\t\\n:\\xff'"]) {
  for (const [value, word, expected] of [
    [" \t\n a \t\n b \t\n ", "$value", ["a", "b"]],
    [" \t\n: \t\n: a \t\n: \t\n b: \t\n", "$value", ["", "", "a", "b"]],
    [" \t\n a \t\n ", '"prefix"$value"suffix"', ["prefix", "a", "suffix"]],
    [" \t\n ", '""$value""', ["", ""]],
    [" \t\n ", '"$value"', [" \t\n "]],
  ] as const) {
    test(`IFS runs preserve fields for ${ifs}; ${JSON.stringify(value)}; ${word}`, async context => {
      const { shell } = setup({ env: { value } });
      context.after(() => shell.dispose());
      const result = await shell.exec(`${ifs}; args ${word}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), expected);
    });
  }
}

for (const ifs of ["IFS=$' é'", "IFS=$' é\\xff'"]) {
  test(`IFS leaves excluded whitespace intact and retains Unicode delimiters for ${ifs}`, async context => {
    const { shell } = setup({ env: { value: "a \t\n béé c" } });
    context.after(() => shell.dispose());
    const result = await shell.exec(`${ifs}; args $value`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), ["a", "\t\n", "b", "", "c"]);
  });
}
