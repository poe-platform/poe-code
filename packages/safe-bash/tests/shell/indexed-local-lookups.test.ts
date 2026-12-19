import assert from "node:assert/strict";
import test from "node:test";
import { LocalVariables } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

for (const depth of [1, 40]) {
  test(`indexed writes bound empty local lookups at depth ${depth}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const get = Map.prototype.get;
    let lookups = 0;
    let scans = 0;
    const entries = LocalVariables.prototype[Symbol.iterator];
    Object.defineProperty(LocalVariables.prototype, Symbol.iterator, {
      configurable: true,
      value(this: LocalVariables) { scans++; return entries.call(this); },
    });
    Map.prototype.get = function (key) {
      if (key === "slot" && this.size === 0) lookups++;
      return get.call(this, key);
    };
    try {
      const result = await shell.exec(`f() { if (( $1 )); then f "$(($1-1))"; else for ((i=0;i<100;i++)); do slot[0]=$i; done; say "$slot"; fi; }; f ${depth}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "99\n");
    } finally {
      Map.prototype.get = get;
      Object.defineProperty(LocalVariables.prototype, Symbol.iterator, { configurable: true, writable: true, value: entries });
    }
    assert.ok(scans <= 4 * (depth + 1), `${scans} local-frame scans for 100 indexed writes`);
    assert.ok(lookups <= 300 + 6 * depth, `${lookups} empty-map lookups for 100 indexed writes`);
  });
}

for (const declaration of ["local slot=local", "local slot; slot=local", "local -a slot=(local)"]) {
  test(`indexed writes restore bindings after ${declaration}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`
      slot=global
      write() { slot[0]=$1; }
      inner() {
        slot[0]=before
        ${declaration}
        slot[0]=inner
        say "$slot"
        unset slot
        slot[0]=after_unset
        say "$slot"
      }
      outer() {
        write warm
        inner
        say "$slot"
        write after
      }
      outer
      say "$slot"
    `);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "inner\nafter_unset\nbefore\nafter\n");
  });
}

test("indexed writes restore function prefixes and unset prefixes", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    slot=global
    write() { slot[0]=$1; }
    inner() { write inner; say "$slot"; unset slot; slot[0]=after_unset; say "$slot"; }
    outer() { write warm; slot=prefix inner; say "$slot"; write after; }
    outer
    say "$slot"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "inner\nafter_unset\nafter_unset\nafter\n");
});

test("indexed writes preserve outer locals after removal and subshell changes", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    slot=global
    remove() { slot[0]=inner; unset slot; slot[0]=exposed; }
    outer() {
      slot[0]=warm
      local slot=local
      slot[0]=outer
      (slot[0]=child; local slot=nested; slot[0]=nested_write; say "$slot")
      say "$slot"
      remove
      say "$slot"
      local slot=again
      slot[0]=rewritten
      say "$slot"
    }
    outer
    say "$slot"
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "nested_write\nouter\nexposed\nrewritten\nexposed\n");
});
