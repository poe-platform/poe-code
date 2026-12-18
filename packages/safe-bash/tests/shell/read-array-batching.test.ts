import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { IndexedBinding } from "../../src/shell/arrays/bindings.js";
import { ArrayFailure } from "../../src/shell/arrays/ledger.js";
import { setup } from "./helpers.js";

test("read -a batches synchronous fields without per-field promises", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const counts: number[] = [];
  for (const fields of [256, 2048]) {
    let promises = 0;
    const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
    try {
      hook.enable();
      const result = await shell.exec('read -r -a rows; say "$? ${#rows[@]} ${rows[0]} ${rows[-1]}"', { stdin: "x ".repeat(fields) + "\n" });
      hook.disable();
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `0 ${fields} x x\n`);
      counts.push(promises);
    } finally { hook.disable(); }
  }
  context.diagnostic(`promise counts for 256 and 2048 fields: ${counts.join(", ")}`);
  assert.ok(counts[1]! - counts[0]! < 2048, `per-field promises: ${counts.join(", ")}`);
});

test("read -a publishes earlier fields before an insertion failure", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const insert = IndexedBinding.prototype.insert;
  context.mock.method(IndexedBinding.prototype, "insert", function(this: IndexedBinding, ...args: Parameters<typeof insert>) {
    if (args[1]?.value === "fail") throw new ArrayFailure("insertion failed");
    return insert.apply(this, args);
  });
  const result = await shell.exec('rows=(old); read -r -a rows; say "${#rows[@]} ${rows[*]}"', { stdin: "first second fail last\n" });
  assert.equal(result.exitCode, 0);
  assert.match(result.stderr, /insertion failed/u);
  assert.equal(result.stdout, "2 first second\n");
});

for (const { name, script, stdin, values } of [
  { name: "mixed short and long fields", script: "read -r -a rows", stdin: `first ${"é".repeat(513)} last\n`, values: ["first", "é".repeat(513), "last"] },
  { name: "non-whitespace IFS", script: "IFS=:; read -r -a rows", stdin: ":first::last:\n", values: ["", "first", "", "last"] },
  { name: "integer attributes", script: "declare -ai rows; read -r -a rows", stdin: "1+2 4*5\n", values: ["3", "20"] },
  { name: "case attributes", script: "declare -au rows; read -r -a rows", stdin: "first last\n", values: ["FIRST", "LAST"] },
]) test(`read -a retains field semantics for ${name}`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`${script}; args "\${rows[@]}"`, { stdin });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), values);
});

test("read -a preserves a snapshot retained between field insertions", async context => {
  const { shell } = setup();
  const insert = IndexedBinding.prototype.insert;
  let snapshot: IndexedBinding | undefined;
  let inspected = false;
  shell.register({ name: "inspect", execute() {
    assert.ok(snapshot);
    assert.equal(snapshot.get(0), "first");
    assert.equal(snapshot.get(1), undefined);
    assert.equal(snapshot.values.size, 1);
    inspected = true;
    return { exitCode: 0 };
  } });
  context.mock.method(IndexedBinding.prototype, "insert", function(this: IndexedBinding, ...args: Parameters<typeof insert>) {
    insert.apply(this, args);
    if (!snapshot && args[1]?.value === "first") snapshot = this.retain();
  });
  try {
    const result = await shell.exec('read -r -a rows; inspect; args "${rows[@]}"', { stdin: "first second third\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '["first","second","third"]');
    assert.equal(inspected, true);
  } finally { await snapshot?.release(); await shell.dispose(); }
});

for (const empty of [false, true]) test(`read -a yields during field insertion and preserves cancellation (empty=${empty})`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = Object.freeze({ cancelled: "array insertion" });
  let inserted = 0;
  let abort: NodeJS.Immediate | undefined;
  const insert = IndexedBinding.prototype.insert;
  context.mock.method(IndexedBinding.prototype, "insert", function(this: IndexedBinding, ...args: Parameters<typeof insert>) {
    if (++inserted === 1) abort = setImmediate(() => controller.abort(reason));
    return insert.apply(this, args);
  });
  try {
    await assert.rejects(shell.exec(`${empty ? "IFS=:; " : ""}read -r -a rows`, { stdin: (empty ? ":" : "x ").repeat(2048) + "\n", signal: controller.signal }), error => error === reason);
    assert.ok(inserted > 0 && inserted < 2048, `inserted ${inserted} fields before cancellation`);
  } finally { clearImmediate(abort); }
});
