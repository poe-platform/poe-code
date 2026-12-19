import assert from "node:assert/strict";
import test from "node:test";
import { exportedEnvironment, RootShellState } from "../../src/shell/runtime.js";
import { cloneScalarVariables } from "../../src/shell/scalar-variables.js";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

test("repeated child environments skip unset export declarations", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const iterator = Set.prototype[Symbol.iterator];
  let scans = 0;
  Set.prototype[Symbol.iterator] = function (this: Set<unknown>) {
    if (this.has("opt1") && this.has("opt20000")) scans++;
    return iterator.call(this);
  };
  try {
    const result = await shell.exec(`export opt{1..20000}; export READY=ok
      for ((i=0;i<16;i++)); do bash -c '[[ $READY == ok && ! -v opt1 ]]' || break; done
      opt1=set; bash -c 'envget READY opt1'; say ":$i"`);
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["ok|set:16\n", "", 0]);
    assert.ok(scans <= 3, `unset export declarations scanned ${scans} times`);
  } finally { Set.prototype[Symbol.iterator] = iterator; }
});

test("environment assembly never enumerates unrelated unexported variables", () => {
  let scans = 0;
  const variables = new Proxy(Object.assign(Object.create(null), { ready: "ok" }), {
    ownKeys(target) { scans++; return Reflect.ownKeys(target); },
  });
  for (let i = 0; i < 20000; i++) variables[`unused${i}`] = "value";
  const state = new RootShellState("/", variables, new Set(["ready"]), undefined);
  for (let i = 0; i < 16; i++) {
    state.variables.ready = String(i);
    assert.deepEqual(Object.entries(exportedEnvironment(state)), [["ready", String(i)]]);
  }
  assert.equal(scans, 0);
});

test("export declarations retain order through assignment, removal, and empty values", async t => {
  const { shell, commands } = setup();
  t.after(() => shell.dispose());
  const environments: [string, string][][] = [];
  commands.register({ name: "capture", execute({ env }) {
    environments.push(Object.entries(env).filter(([name]) => ["first", "second", "third"].includes(name)));
    return { exitCode: 0 };
  } });
  const result = await shell.exec(`export first second third
    third=3; second=2; capture
    first=''; capture
    export -n second; capture
    export second; capture
    unset first; first=hidden; capture
    export first; capture`);
  assert.deepEqual([result.stderr, result.exitCode], ["", 0]);
  assert.deepEqual(environments, [
    [["second", "2"], ["third", "3"]],
    [["first", ""], ["second", "2"], ["third", "3"]],
    [["first", ""], ["third", "3"]],
    [["first", ""], ["third", "3"], ["second", "2"]],
    [["third", "3"], ["second", "2"]],
    [["third", "3"], ["second", "2"], ["first", "hidden"]],
  ]);
});

test("cached export names preserve changing bytes and local restoration", async t => {
  const { shell, commands } = setup();
  for (const command of basicCommands()) commands.register(command);
  t.after(() => shell.dispose());
  const result = await shell.exec(`export value
    value=$'\\xff'; bash -c 'printf %s "$value"'
    value=$'\\xfe'; bash -c 'printf %s "$value"'
    f() { local +x value=hidden; bash -c 'printf %s "$value"'; local -x value=$'\\x80'; bash -c 'printf %s "$value"'; }
    f
    bash -c 'printf %s "$value"'`);
  assert.deepEqual([result.stderr, result.exitCode], ["", 0]);
  assert.deepEqual(result.stdoutBytes, Uint8Array.of(255, 254, 254, 128, 254));
});

test("export candidates follow forks, replacement, clear, and live accessors", () => {
  const state = new RootShellState("/", Object.assign(Object.create(null), { value: "parent" }), new Set(["value", "live"]), undefined);
  assert.deepEqual(Object.entries(exportedEnvironment(state)), [["value", "parent"]]);
  const parent = state.variables;
  state.variables = cloneScalarVariables(parent);
  delete state.variables.value;
  assert.deepEqual(Object.entries(exportedEnvironment(state)), []);
  state.variables.value = "child";
  assert.deepEqual(Object.entries(exportedEnvironment(state)), [["value", "child"]]);
  state.variables = parent;
  assert.deepEqual(Object.entries(exportedEnvironment(state)), [["value", "parent"]]);
  let live: string | undefined = undefined;
  Object.defineProperty(state.variables, "live", { configurable: true, get: () => live });
  assert.deepEqual(Object.entries(exportedEnvironment(state)), [["value", "parent"]]);
  live = "changed";
  assert.deepEqual(Object.entries(exportedEnvironment(state)), [["value", "parent"], ["live", "changed"]]);
  state.exported.clear();
  assert.deepEqual(Object.entries(exportedEnvironment(state)), []);
  state.exported = new Set(["live", "value"]);
  assert.deepEqual(Object.entries(exportedEnvironment(state)), [["live", "changed"], ["value", "parent"]]);
});
