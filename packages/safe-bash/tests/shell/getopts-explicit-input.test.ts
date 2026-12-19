import { setup } from "./helpers.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { StateMonitor, stateMonitor } from "../../src/shell/arrays/state.js";
import { Runtime } from "../../src/shell/runtime.js";
import { runtimeSetup } from "./getopts/runtime/helpers.js";

for (const count of [40, 80]) {
  test(`explicit getopts does not copy or validate the full input per option (${count})`, async t => {
    const slice = Array.prototype.slice;
    const includes = String.prototype.includes;
    let copied = 0;
    let admissions = 0;
    Array.prototype.slice = function (this: unknown[], ...args: Parameters<typeof slice>) {
      const result = slice.apply(this, args);
      if (result.length === count && result[0] === "-a") copied += result.length;
      return result;
    };
    String.prototype.includes = function (this: string, ...args: Parameters<typeof includes>) {
      if (String(this) === "-a" && args[0] === "\0") admissions++;
      return includes.apply(this, args);
    };
    t.after(() => { Array.prototype.slice = slice; String.prototype.includes = includes; });
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(`while getopts a flag ${"-a ".repeat(count)}; do :; done; say "$OPTIND"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `${count + 1}\n`);
    assert.ok(copied <= count, `${copied} copied argument slots for ${count} flags`);
    assert.ok(admissions <= count, `${admissions} argument admissions for ${count} flags`);
  });
}

test("explicit getopts re-expands changed operands and honors resets and delimiters", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`operand=-a
for iteration in 1 2 3; do
  OPTIND=1
  getopts -- ab: flag "$operand" value
  say "$?:$flag:\${OPTARG-unset}:$OPTIND"
  operand=-b
done
getopts -- ab: flag "$operand" value
say "$?:$flag:\${OPTARG-unset}:$OPTIND"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "0:a:unset:2\n0:b:value:3\n0:b:value:3\n1:?:unset:3\n");
});

test("explicit getopts preserves byte operands after a string input", async t => {
  const { shell } = runtimeSetup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`operand=text
for iteration in 1 2; do
  OPTIND=1
  getopts a: flag -a "$operand"
  echo -n "$OPTARG"
  operand=$'\\xff\\x80'
done`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual([...result.stdoutBytes], [116, 101, 120, 116, 255, 128]);
});

for (const maxExpansionBytes of [64, 4096]) {
  test(`explicit input preserves changed clusters and errors with ${maxExpansionBytes} bytes`, async t => {
    const { shell } = setup({ limits: { maxExpansionBytes } });
    t.after(() => shell.dispose());
    const result = await shell.exec(`operand=-ab
for iteration in 1 2; do
  getopts abc flag "$operand"
  say "$?:$flag:$OPTIND"
  operand=-ac
done
OPTIND=1; getopts a flag -z; say "$?:$flag:$OPTIND"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "0:a:1\n0:c:2\n0:?:2\n");
    assert.ok(result.stderr.includes("illegal option -- z"));
  });
}

for (const cancel of [false, true]) {
  test(`explicit input releases cached values after ${cancel ? "cancellation" : "completion"}`, async t => {
    const { shell, commands } = setup();
    t.after(() => shell.dispose());
    const controller = new AbortController();
    const reason = new Error("cancel after explicit input was cached");
    let monitor: StateMonitor | undefined;
    const builtin = Runtime.prototype.builtin;
    t.mock.method(Runtime.prototype, "builtin", async function (this: Runtime, ...args: Parameters<Runtime["builtin"]>) {
      const result = await builtin.apply(this, args);
      if (args[0].command === "getopts") {
        monitor = stateMonitor(args[1]);
        assert.ok(monitor?.explicitGetoptsInput);
      }
      return result;
    });
    commands.register({ name: "stop", execute() { if (cancel) controller.abort(reason); return { exitCode: 0 }; } });
    const execution = shell.exec("getopts a: flag -a payload; stop", { signal: controller.signal });
    if (cancel) await assert.rejects(execution, error => error === reason);
    else assert.equal((await execution).exitCode, 0);
    assert.ok(monitor);
    assert.equal(monitor.explicitGetoptsInput, undefined);
    assert.deepEqual(monitor.session.values.usage, { bytes: 0, slots: 0 });
  });
}

test("a malformed changed explicit operand is rejected before advancing the cursor", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  let calls = 0;
  shell.use(async (context, next) => {
    if (context.command === "getopts" && ++calls === 2) {
      Object.assign(context, { args: ["ab", "flag", "-ab", "late\0bad"] });
    }
    return next();
  });
  const result = await shell.exec('getopts ab flag -ab tail; getopts ab flag -ab tail; say "$?:$flag:$OPTIND"; getopts ab flag -ab tail; say "$?:$flag:$OPTIND"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "2:a:1\n0:b:2\n");
  assert.ok(result.stderr.includes("arguments must be strings without NUL"));
});

test("explicit input caching leaves a tight value budget available for a Unicode OPTARG", async t => {
  const { shell } = setup({ limits: { maxExpansionBytes: 768 } });
  t.after(() => shell.dispose());
  const token = `-ab${"é".repeat(40)}`;
  const result = await shell.exec(`getopts ab: flag ${token}; getopts ab: flag ${token}; say "$flag:$OPTIND"`);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "b:2\n");
});
