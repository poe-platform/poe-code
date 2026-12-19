import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const invocation of ["f", ". /noop argument"]) {
  test(`positional reads stay at most one proxy deep after repeated ${invocation}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const get = Reflect.get;
    let depth = 0;
    let peak = 0;
    let reads = 0;
    const mock = context.mock.method(Reflect, "get", (target: object, key: PropertyKey, receiver: unknown) => {
      if (key !== "0" || !Array.isArray(target)) return get(target, key, receiver);
      peak = Math.max(peak, ++depth);
      try {
        const value = get(target, key, receiver);
        if (value === "sentinel") reads++;
        return value;
      } finally { depth--; }
    });
    const result = await shell.exec(`
      f() { :; }
      : >/noop
      set -- sentinel
      for i in {1..64}; do ${invocation}; done
      for j in {1..8}; do v=$1; done
      say "$v"
    `);
    mock.mock.restore();
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "sentinel\n");
    assert.ok(peak <= 1, `${peak} nested proxies`);
    assert.ok(reads <= 8, `${reads} proxy reads for eight arguments`);
  });
}

test("nested functions restore shifted arguments after set, shift and return", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    inner() {
      args "$@"
      set -- discard inner-set inner-tail
      shift
      args "$@"
      return 7
    }
    outer() {
      shift
      inner nested ""
      args "$?" "$@"
      set -- discard outer-set ""
      shift
      inner again last
      args "$?" "$@"
    }
    set -- discard root ""
    shift
    outer discard outer tail
    args "$@"
    shift
    args "$@"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout,
    '["nested",""]["inner-set","inner-tail"]["7","outer","tail"]' +
    '["again","last"]["inner-set","inner-tail"]["7","outer-set",""]' +
    '["root",""][""]');
});
