import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

for (const restored of [false, true]) {
  test(`unrelated session turns reuse function spelling (JSON restored=${restored})`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const session = shell.createSession();
    context.after(() => session.dispose());
    const map = Array.prototype.map;
    let visits = 0;
    Array.prototype.map = new Proxy(map, { apply(target, receiver, args) {
      if (receiver[1]?.plain === "session_function_marker") visits++;
      return Reflect.apply(target, receiver, args);
    } });
    try {
      for (const commands of [8, 128]) {
        visits = 0;
        const defined = await session.exec(`f(){ ${": session_function_marker; ".repeat(commands)}say good; }`);
        assert.deepEqual([defined.stdout, defined.stderr, defined.exitCode], ["", "", 0]);
        assert.equal(visits, commands, "the first capture renders the body once");
        if (restored) {
          session.state = JSON.parse(JSON.stringify(session.state));
          assert.equal((await session.exec(":")).exitCode, 0);
        }
        const saved = session.state!.functions!.f;
        visits = 0;
        for (let turn = 0; turn < 3; turn++) {
          const result = await session.exec(":");
          assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", 0]);
        }
        assert.equal(visits, 0, "idle turns must not render unchanged command words");
        assert.equal(session.state!.functions!.f, saved);
        const invoked = await session.exec("f");
        assert.deepEqual([invoked.stdout, invoked.stderr, invoked.exitCode], ["good\n", "", 0]);
      }
    } finally { Array.prototype.map = map; }
  });
}

test("function spelling follows redefinition and removal without changing prior snapshots", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const session = shell.createSession();
  context.after(() => session.dispose());
  assert.equal((await session.exec("f(){ say original; }")).exitCode, 0);
  const saved = session.state!;
  const savedJSON = JSON.stringify(saved);
  assert.equal((await session.exec("f(){ say replacement; }; f")).stdout, "replacement\n");
  assert.notEqual(session.state!.functions!.f, saved.functions!.f);
  const replacement = JSON.parse(JSON.stringify(session.state));
  assert.equal((await shell.exec("f", { state: replacement })).stdout, "replacement\n");
  assert.equal((await session.exec("unset -f f")).exitCode, 0);
  assert.deepEqual(session.state!.functions, {});
  assert.equal((await session.exec("declare -F f")).exitCode, 1);
  assert.equal((await session.exec("f(){ say recreated; }; f")).stdout, "recreated\n");
  assert.equal(JSON.stringify(saved), savedJSON);
  for (const state of [saved, JSON.parse(savedJSON)]) {
    const result = await shell.exec("f", { state });
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["original\n", "", 0]);
  }
});

test("initial JSON function state is captured with the current function name", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const initial = { cwd: "/", functions: { renamed: "original(){ say loaded; }" } };
  const session = shell.createSession(JSON.parse(JSON.stringify(initial)));
  context.after(() => session.dispose());
  for (let turn = 0; turn < 2; turn++) {
    const result = await session.exec("renamed");
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["loaded\n", "", 0]);
    assert.ok(session.state!.functions!.renamed!.startsWith("function renamed ()"));
  }
  const result = await shell.exec("renamed", { state: JSON.parse(JSON.stringify(session.state)) });
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["loaded\n", "", 0]);
  assert.deepEqual(initial.functions, { renamed: "original(){ say loaded; }" });
});
