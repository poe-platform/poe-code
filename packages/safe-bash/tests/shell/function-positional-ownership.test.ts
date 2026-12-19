import assert from "node:assert/strict";
import { test } from "node:test";
import { getCommandArguments } from "../../src/contracts/command.js";
import { shellValueBytes, shellValueFromBytes } from "../../src/contracts/value.js";
import { StateMonitor, stateMonitor, trackState } from "../../src/shell/arrays/state.js";
import { InvocationScope } from "../../src/shell/cleanup.js";
import type { State } from "../../src/shell/runtime.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { ValueArena, ValueStore } from "../../src/shell/value-state.js";
import { setup } from "./helpers.js";

for (const count of [20, 200]) {
  test(`empty function calls do not traverse ${count} untouched byte arguments`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const iterate = Map.prototype[Symbol.iterator];
    let passes = 0;
    Map.prototype[Symbol.iterator] = function () {
      if (this.size === count && this.has("0")) passes++;
      return iterate.call(this);
    };
    try {
      const result = await shell.exec(`f(){ :; }; set -- ${"$'\\xff' ".repeat(count)}; for ((i=0;i<10;i++)); do f; done; say "$# \${#1} $i"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `${count} 1 10\n`);
      assert.equal(passes, 1, "only initial argument publication traverses the caller store");
    } finally { Map.prototype[Symbol.iterator] = iterate; }
  });
}

for (const bounded of [false, true]) {
  test(`nested functions restore exact bytes after set, shift and return (${bounded})`, async t => {
    const { shell, commands } = setup(bounded ? { limits: { maxExpansionBytes: 16384 } } : {});
    t.after(() => shell.dispose());
    commands.register({ name: "emit", async execute(context) {
      const args = getCommandArguments(context);
      for (let index = 0; index < args.args.length; index++) await context.stdout.write(args.bytes(index)!);
      return { exitCode: 0 };
    } });
    const result = await shell.exec(`
BASH_ARGV0=$'\\xf7'
set -- skip $'\\xff' $'\\xfe' last; shift
inner(){ shift; emit "$0" "$@"; set -- $'\\xfa'; emit "$@"; return 7; }
outer(){
  emit "$0" "$@"
  set -- skip $'\\xfd' $'\\xfc' tail; shift
  inner $'\\xfb' $'\\xf9'
  say "$?"
  emit "$@"
  shift; emit "$@"
}
outer $'\\xf8'
emit "$0" "$@"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdoutBytes, Uint8Array.of(247, 248, 247, 249, 250, 55, 10, 253, 252, 116, 97, 105, 108, 252, 116, 97, 105, 108, 247, 255, 254, 108, 97, 115, 116));
  });
}

test("suspended caller values stay charged and restore without allocation after cancellation", async () => {
  const reason = new Error("cancelled while in function");
  let cancelled = false;
  const arena = new ValueArena(512, 64, () => { if (cancelled) throw reason; });
  const scope = new InvocationScope();
  const state = trackState({ variables: {}, positional: ["skip", "�"], positionalOffset: 1, locals: [] } as unknown as State,
    { values: arena, limits: { maxExpansionBytes: 512, maxExpansionFields: 64 } }, scope);
  const monitor = stateMonitor(state)!;
  const caller = monitor.positionals;
  const byte = shellValueFromBytes(Uint8Array.of(255));
  caller.publish("1", byte, () => true);
  const usage = arena.usage;
  const permit = monitor.restoration();
  try {
    const restore = monitor.suspendPositionals();
    assert.notEqual(monitor.positionals, caller);
    assert.deepEqual(arena.usage, usage, "suspension retains exactly the caller's existing reservation");
    monitor.positionals.replaceStrings([], () => { state.positional = []; });
    assert.deepEqual(arena.usage, usage);
    assert.throws(() => monitor.positionals.replaceStrings(["x".repeat(256)], () => {}), ShellLimitError);
    monitor.positionals.publish("0", shellValueFromBytes(Uint8Array.of(254)), () => true);
    assert.ok(arena.usage.bytes > usage.bytes);
    cancelled = true;
    permit.apply(restore);
    assert.equal(monitor.positionals, caller);
    assert.equal(caller.get("1", "�"), byte);
    assert.deepEqual(state.positional, ["skip", "�"]);
    assert.equal(state.positionalOffset, 1);
    assert.deepEqual(arena.usage, usage, "callee reservations are released before caller resumes");
    monitor.closeValues();
    assert.deepEqual(arena.usage, { bytes: 0, slots: 0 });
  } finally { permit.close(); await scope.close(); arena.close(); }
});

for (const failure of ["cancellation", "quota", "entry"] as const) {
  test(`function ${failure} unwinds to the same caller store and releases every reservation`, async t => {
    const abort = new AbortController();
    const reason = failure === "cancellation" ? new Error("cancel in function") : new ShellLimitError("maxExpansionBytes");
    const { shell, commands } = setup({ limits: { maxExpansionBytes: 4096 } });
    t.after(() => shell.dispose());
    let monitor: StateMonitor | undefined;
    let restored = 0;
    const suspend = StateMonitor.prototype.suspendPositionals;
    t.mock.method(StateMonitor.prototype, "suspendPositionals", function (this: StateMonitor) {
      monitor = stateMonitor(this.raw);
      const caller = this.positionals;
      const original = caller.get("0", "�");
      const restore = suspend.call(this);
      return () => {
        restore();
        assert.equal(this.positionals, caller);
        assert.equal(caller.get("0", "�"), original);
        assert.deepEqual(shellValueBytes(original), Uint8Array.of(255));
        restored++;
      };
    });
    if (failure === "entry") {
      const replace = ValueStore.prototype.replace;
      t.mock.method(ValueStore.prototype, "replace", function (this: ValueStore, ...args: Parameters<ValueStore["replace"]>) {
        if (monitor?.positionals === this) throw reason;
        return replace.apply(this, args);
      });
    }
    commands.register({ name: "cancel", execute() { abort.abort(reason); return { exitCode: 0 }; } });
    const body = failure === "quota" ? `value=${"x".repeat(2048)}` : "cancel";
    await assert.rejects(shell.exec(`set -- $'\\xff'; f(){ ${body}; }; f $'\\xfe'`, { signal: abort.signal }),
      error => failure === "quota" ? error instanceof ShellLimitError && error.limit === "maxExpansionBytes" : error === reason);
    assert.equal(restored, 1);
    assert.deepEqual(monitor!.session.values.usage, { bytes: 0, slots: 0 });
    t.mock.restoreAll();
    const healthy = await shell.exec("f(){ :; }; set -- next; f; say \"$1\"");
    assert.equal(healthy.stdout, "next\n");
    assert.equal(healthy.stderr, "");
  });
}
