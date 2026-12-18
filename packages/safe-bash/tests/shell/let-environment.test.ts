import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "../../src/contracts/index.js";
import { setup } from "./helpers.js";

for (const exported of [false, true]) {
  test(`let does not enumerate unrelated ${exported ? "exported" : "unexported"} variables`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const iterator = Set.prototype[Symbol.iterator];
    let enumerations = 0;
    Set.prototype[Symbol.iterator] = function (this: Set<unknown>) {
      if (this.has("unused0") && this.has("unused63")) enumerations++;
      return iterator.call(this);
    };
    try {
      const variables = Array.from({ length: 64 }, (_, index) => `unused${index}=ok`).join(" ");
      const result = await shell.exec(`${exported ? "export " : ""}${variables}
        for i in {1..32}; do let 'result=i+1'; done
        say "$result:$unused0:$unused63"`);
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["33:ok:ok\n", "", 0]);
      // Only the final registered command needs an environment snapshot.
      assert.equal(enumerations, exported ? 1 : 0);
    } finally { Set.prototype[Symbol.iterator] = iterator; }
  });
}

test("middleware retains independent let environment snapshots and prefix overlays", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const snapshots: CommandContext["env"][] = [];
  shell.use((context, next) => {
    if (context.command === "let") {
      snapshots.push(context.env);
      context.env.input = "10";
    }
    return next();
  });
  const result = await shell.exec(`export result=1
    input=2 let 'result+=input'
    input=3 let 'result+=input'
    say "$result:\${input-unset}"`);
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["21:unset\n", "", 0]);
  assert.deepEqual(snapshots.map(env => [env.result, env.input]), [["1", "10"], ["11", "10"]]);
  assert.notEqual(snapshots[0], snapshots[1]);
});

test("let keeps shadowed exports and prefix assignments visible to child commands", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`export value=7
    f() {
      local +x value=3
      let 'result=value+1'
      input=9 let 'result+=$(envget input)'
      say "$value:$result"
      envget value input
    }
    f
    say ":$value:\${input-unset}"
    value=11 bash -c 'envget value'`);
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["3:13\n7|<unset>:7:unset\n11", "", 0]);
});

test("disabled let dispatches a registered command with its environment", async t => {
  const { shell, commands } = setup();
  t.after(() => shell.dispose());
  let environment: CommandContext["env"] | undefined;
  commands.register({ name: "let", execute(context) { environment = context.env; return { exitCode: 7 }; } });
  const result = await shell.exec("export value=outer; enable -n let; value=prefix let expression");
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", 7]);
  assert.equal(environment?.value, "prefix");
});

test("a function named let retains normal function dispatch", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec('let() { envget value; }; value=prefix let ignored');
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["prefix", "", 0]);
});

test("extension replacement of let retains its prefix binding", async t => {
  let observed: string | undefined;
  const { shell } = setup({ extensions: [{
    name: "replace-let", create: () => ({ builtins: [{
      name: "let", replace: true,
      execute(context) { observed = context.variable("value"); return 7; },
    }] }),
  }] });
  t.after(() => shell.dispose());
  const result = await shell.exec("value=prefix let ignored");
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", 7]);
  assert.equal(observed, "prefix");
});

test("let preserves child cancellation and cleanup", async t => {
  const { shell, commands } = setup();
  t.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = { cancelled: "let operand" };
  let cleaned = false;
  commands.register({ name: "cancel", execute(context) {
    context.registerCleanup!(() => { cleaned = true; });
    controller.abort(reason);
    return { exitCode: 0 };
  } });
  await assert.rejects(shell.exec("let 'result=$(cancel)'", { signal: controller.signal }), error => error === reason);
  assert.equal(cleaned, true);
});
