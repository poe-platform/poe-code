import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

for (const count of [8, 64]) {
  test(`background list display visits ${count} skipped words once across repeated launches`, async context => {
    const { shell } = setup({ backgroundJobs: true });
    context.after(() => shell.dispose());
    const list = `true || : ${"skip ".repeat(count)}&`;
    const map = Array.prototype.map;
    let visits = 0;
    Array.prototype.map = new Proxy(map, { apply(target, receiver, args) {
      if (receiver.length === count + 1 && receiver[1]?.plain === "skip") visits += count;
      return Reflect.apply(target, receiver, args);
    } });
    let result;
    try {
      result = await shell.exec(`for i in {1..8}; do ${list} jobs; wait "$!" || break; done; say "$i"`);
    } finally {
      Array.prototype.map = map;
    }
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, (`[1]+  Running                 ${list}\n`).repeat(8) + "8\n");
    assert.equal(visits, count);
  });
}

test("reused background list display keeps each launch's arguments, status and process identity", async context => {
  const { shell } = setup({ backgroundJobs: true });
  context.after(() => shell.dispose());
  const result = await shell.exec(`
    previous=
    for i in 3 7; do
      status "$i" &
      pid=$!
      jobs
      wait "$pid"
      say "$?:$i"
      case "$pid" in "$previous") exit 99;; esac
      previous=$pid
    done
  `);
  const listing = '[1]+  Running                 status "$i" &\n';
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, listing + "3:3\n" + listing + "7:7\n");
});

test("background list display follows function redefinition across session turns", async context => {
  const { shell } = setup({ backgroundJobs: true });
  context.after(() => shell.dispose());
  const session = shell.createSession();
  for (const word of ["old", "new"]) {
    const defined = await session.exec(`f() { true || : ${word} & jobs; wait "$!"; }`);
    assert.equal(defined.exitCode, 0);
    assert.equal(defined.stderr, "");
    for (let call = 0; call < 2; call++) {
      const result = await session.exec("f");
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `[1]+  Running                 true || : ${word} &\n`);
    }
  }
});
