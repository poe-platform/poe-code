import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import test from "node:test";

import { Shell } from "../../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { basicCommands } from "../../../src/commands/basic.js";
import { ArrayLedger, ArrayOwner } from "../../../src/shell/arrays/ledger.js";
import { BindingStore } from "../../../src/shell/arrays/bindings.js";
import { arrayStore, requireArrays, snapshotState, stateMonitor, trackState } from "../../../src/shell/arrays/state.js";
import { InvocationScope } from "../../../src/shell/cleanup.js";
import { RootShellState, Runtime, type State } from "../../../src/shell/runtime.js";
import { ShellLimitError } from "../../../src/shell/types.js";

let publicExecs = 0;
class AuthorShell extends Shell {
  override exec(...args: Parameters<Shell["exec"]>): ReturnType<Shell["exec"]> {
    publicExecs++;
    return super.exec(...args);
  }
}
test.after(() => { process.stdout.write(`AUTHOR_FLOW_COUNTS ${JSON.stringify({ publicExecs })}\n`); });

function shell(): Shell {
  const result = new AuthorShell({ fs: (createMemoryFuseFileSystem()) });
  for (const command of basicCommands()) if (command.name === "printf" || command.name === "echo") result.register(command);
  return result;
}

async function output(source: string, expected: string, status = 0): Promise<void> {
  const instance = shell();
  try {
    const result = await instance.exec(source);
    assert.equal(result.stdout, expected, source + "\n" + result.stderr);
    assert.equal(result.exitCode, status, source + "\n" + result.stderr);
    if (status === 0 && !source.includes("||")) assert.equal(result.stderr, "", source);
  } finally { await instance.dispose(); }
}

test("foundation: cold array assignment does not replay a loop prefix", { timeout: 5000 }, async () => {
  await output('for i in one; do echo marker; value=(x); done; printf "<%s>" "${value[@]}"', "marker\n<x>");
});

test("foundation: sparse assignment, append and distinct zero views", { timeout: 5000 }, async () => {
  await output('a=([9]=nine [0]="" [2147483647]=max); printf "<%s>" "${a[@]}"; printf "/%s/%s/%s" "${#a[@]}" "${a-absent}" "${a:-empty}"', "<><nine><max>/3//empty");
  await output('a=(A B); a+=([5]=F G); a[0]+=Z; a+=([1]=Q); printf "<%s>" "${a[@]}"', "<AZ><Q><F><G>");
  await output('a=scalar; a[3]=three; printf "<%s>" "${a[@]}"; a=(); printf "/%s/%s" "${#a[@]}" "${a-missing}"', "<scalar><three>/0/missing");
});

test("foundation: repeated aggregate splice, quotes, IFS and empty fragments", { timeout: 5000 }, async () => {
  await output('a=(A B); b=(C D); printf "<%s>" "${a[@]}:${b[@]}"', "<A><B:C><D>");
  await output('a=(); printf "<%s>" pre"${a[@]}"post; printf "/%s" "${#a[@]}"', "<prepost>/0");
  await output('a=(A B); IFS="💡x"; printf "<%s>" "${a[*]}"; IFS=; printf "<%s>" "${a[*]}"', "<A💡B><AB>");
  await output('a=("A B" "" C); printf "<%s>" ${a[@]}', "<A><B><C>");
});

test("foundation: supported lazy bare operators preserve scalar behavior", { timeout: 5000 }, async () => {
  for (const initial of ['a=([4]=four)', 'unset a']) {
    await output(`${initial}; printf "<%s>" "${'${a:=zero}'}" "${'${a:+yes}'}" "${'${a:-no}'}" "${'${a#z}'}" "${'${a/er/X}'}" "${'${#a}'}"`, "<zero><yes><zero><ero><zXo><4>");
  }
  await output('a=(yes); printf "%s" "${a:-${side:=bad}}" "${side-unset}"', "yesunset");
  for (const initial of ['a=(abcabc tail)', 'a=abcabc']) {
    await output(`${initial}; printf "<%s>" "${'${a:1:3}'}" "${'${a##a*}'}" "${'${a%%*c}'}" "${'${a//b/X}'}" "${'${a%bc}'}" "${'${a#abc}'}" "${'${a?${side:=bad}}'}" "${'${side-unset}'}"`, "<bca><><><aXcaXc><abca><abc><abcabc><unset>");
  }
});

test("foundation: exact sixteen controls refuse conversion before RHS effects", { timeout: 5000 }, async () => {
  const names = ["PATH", "PWD", "OLDPWD", "HOME", "CDPATH", "IFS", "OPTIND", "OPTERR", "REPLY", "LANG", "LC_ALL", "LC_CTYPE", "RANDOM", "SECONDS", "LINENO", "BASH_ARGV0"];
  const instance = shell();
  try {
    for (const name of names) {
      const result = await instance.exec(`${name}=(${'${side:=bad}'}) ; printf "%s/%s" "$?" "${'${side-unset}'}"`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, "1/unset", name);
      assert.equal(result.stderr, "shell: line 1: indexed array: control binding cannot be indexed\n", name);
    }
  } finally { await instance.dispose(); }
  // Native Bash keeps the current working directory as DIRSTACK's first entry.
  await output('DIRSTACK=(ordinary); printf "%s" "$DIRSTACK"', "/");
});

test("foundation: OPTARG supports array conversion and evaluates its RHS", async () => {
  await output('OPTARG=(${side:=value}); printf "%s/%s/%s" "$?" "${side-unset}" "${OPTARG[0]}"', "0/value/value");
});

test("foundation: read, getopts and for update indexed zero only", { timeout: 5000 }, async () => {
  await output('a=([2]=tail); read a <<< first; printf "%s/" "$a"; getopts x a -x; printf "%s/" "$a"; for a in loop; do :; done; printf "<%s>" "${a[@]}"', "first/x/<loop><tail>");
});

test("foundation: script-file preserves completed command effects before malformed indexed syntax", { timeout: 5000 }, async () => {
  const fs = createMemoryFuseFileSystem();
  const instance = new AuthorShell({ fs: fs });
  let effects = 0;
  instance.register({ name: "effect", execute() { effects++; return { exitCode: 0 }; } });
  await writeFuseFile(fs, "/invalid", new TextEncoder().encode("effect\na[0=bad\n"));
  try {
    const result = await instance.exec("a=(outer); bash /invalid");
    assert.equal(result.exitCode, 2);
    assert.equal(effects, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /syntax error/u);
  } finally { await instance.dispose(); }
});

test("foundation: script-file syntax validation precedes current-unit effects", { timeout: 5000 }, async () => {
  for (const [separator, expectedEffects, errorLine] of [["\n", 1, 2], ["; ", 0, 1]] as const) {
    const fs = createMemoryFuseFileSystem();
    const instance = new AuthorShell({ fs: fs });
    let effects = 0;
    instance.register({ name: "effect", execute() { effects++; return { exitCode: 0 }; } });
    await writeFuseFile(fs, "/invalid", new TextEncoder().encode(`effect${separator}a=(bad))\neffect\n`));
    try {
      const result = await instance.exec("a=(outer); bash /invalid");
      assert.equal(result.exitCode, 2);
      assert.equal(effects, expectedEffects);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `/invalid: line ${errorLine}: syntax error: Expected command\n`);
    } finally { await instance.dispose(); }
  }
});

test("foundation: exported host environment stays scalar with null prototype", { timeout: 5000 }, async () => {
  const instance = shell();
  instance.register({ name: "environment", execute(context) {
    assert.equal(Object.getPrototypeOf(context.env), null);
    assert.equal(Object.hasOwn(context.env, "a"), false);
    assert.equal(Object.hasOwn(context.env, "__proto__"), true);
    assert.equal(context.env.__proto__, "scalar");
    assert(Object.values(context.env).every(value => typeof value === "string"));
    return { exitCode: 0 };
  } });
  try {
    const result = await instance.exec("a=(private); environment", { env: Object.assign(Object.create(null) as Record<string, string>, { ["__proto__"]: "scalar" }) });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
  } finally { await instance.dispose(); }
});

test("foundation: static overflow suppresses RHS, dynamic zero arity does not consume", { timeout: 5000 }, async () => {
  await output('a=([9223372036854775807]=max); a+=(${side:=bad} literal) || printf "failed:"; printf "%s/%s" "${side-unset}" "${a[9223372036854775807]}"', "failed:bad/max");
  await output('a=([9223372036854775807]=${side:=bad} next) || printf "failed:"; printf "%s" "${side-unset}"', "failed:unset");
  await output('a=([9223372036854775807]=max); a+=($missing); printf "%s/%s" "${#a[@]}" "${a[9223372036854775807]}"', "1/max");
});

test("foundation: syntax validation preserves literal argv and indexed element defaults", { timeout: 5000 }, async () => {
  await output('false && a[0=bad', "", 2);
  await output('a=(x) echo nope', "", 2);
  await output('printf "%s" "a[1]=x"', "a[1]=x");
  await output('printf "%s" a[01]=x', "a[01]=x");
  await output('printf "%s" "${a[0]:-x}"', "x");
  await output('a=([0]=present); printf "%s/%s" "${a[0]:-${side:=bad}}" "${side-unset}"', "present/unset");
});

test("foundation: element/aggregate unset retains kind; whole unset removes it", { timeout: 5000 }, async () => {
  await output('a=([1]=x [2147483647]=y); unset "a[2147483647]"; a+=(z); printf "<%s>" "${a[@]}"; unset "a[@]"; a=zero; printf "/%s/%s" "${#a[@]}" "$a"', "<x><z>/1/zero");
  await output('a=(x); unset a; a=scalar; printf "%s" "$a"', "scalar");
});

test("foundation: readonly, export phases and typed local restoration", { timeout: 5000 }, async () => {
  await output('a=([3]=outer); f() { local a=inner; a[8]=tail; printf "<%s>" "${a[@]}"; readonly a; }; f; printf "<%s>" "${a[@]}"', "<inner><tail><outer>");
  await output('a=(x y); readonly a=zero; a[0]=bad || printf "refused:"; printf "<%s>" "${a[@]}"', "", 1);
  await output('export a=scalar; a=(${side:=bad}) || printf "refused:"; printf "%s/%s" "$a" "${side-unset}"', "bad/bad");
  await output('a=(x); export a=bad || printf "refused:"; printf "%s" "$a"', "bad");
  await output('a=outer; f() { local a=inner; a=(typed tail); }; f; printf "%s/%s" "$a" "${#a[@]}"', "outer/1");
});

test("foundation: clones, functions, eval and fresh public exec", { timeout: 5000 }, async () => {
  await output('a=(outer tail); (a[0]=child; printf "%s/" "$a"); printf "%s/" "$a"; eval "a[1]=changed"; printf "%s" "${a[1]}"', "child/outer/changed");
  await output('a=(outer tail); f() { local a=local; (local a=child; printf "%s/" "$a"); printf "%s/" "$a"; }; f; printf "<%s>" "${a[@]}"', "child/local/<outer><tail>");
  const instance = shell();
  try {
    assert.equal((await instance.exec('a=(first); printf "%s" "$a"')).stdout, "first");
    assert.equal((await instance.exec('printf "%s" "${a-unset}"')).stdout, "unset");
  } finally { await instance.dispose(); }
});

test("private ledger: seven formulas, atomic refusal and cumulative nonrefund", () => {
  const ledger = new ArrayLedger(100, 10);
  const admitted = ledger.reserve({ wrappers: 1, slots: 1, payload: 10, metadata: 32, generation: true, version: true, epoch: true, work: 8 });
  assert.deepEqual(ledger.snapshot().caps, [10, 10, 100, 1280, 5920, 80, 5760]);
  assert.deepEqual([admitted.generation, admitted.version, admitted.epoch], [1, 2, 3]);
  const before = ledger.snapshot();
  assert.throws(() => ledger.reserve({ wrappers: 11, payload: 101, epoch: true }), /private wrapper limit/u);
  assert.deepEqual(ledger.snapshot(), before);
  admitted.release();
  assert.deepEqual(ledger.snapshot().used.slice(0, 4), [0, 0, 0, 0]);
  assert.deepEqual(ledger.snapshot().used.slice(4), before.used.slice(4));
  assert.equal(ledger.snapshot().lastIssued, 3);
});

test("private ledger: shared near-end ticket cursor commits atomically", () => {
  const ledger = new ArrayLedger(100, 10, Number.MAX_SAFE_INTEGER - 2);
  const before = ledger.snapshot();
  assert.throws(() => ledger.reserve({ generation: true, version: true, epoch: true }), /private epoch capacity exhausted/u);
  assert.deepEqual(ledger.snapshot(), before);
  const admitted = ledger.reserve({ generation: true, version: true });
  assert.equal(admitted.generation, Number.MAX_SAFE_INTEGER - 1);
  assert.equal(admitted.version, Number.MAX_SAFE_INTEGER);
  assert.throws(() => ledger.reserve({ epoch: true }), /private epoch capacity exhausted/u);
});

test("foundation: typed middleware shadows and scalar restoration remain distinct", { timeout: 5000 }, async () => {
  for (const write of [false, true]) {
    const instance = shell();
    instance.use(async (context, next) => {
      if (context.command === "f") context.env.a = "overlay";
      return next();
    });
    try {
      const result = await instance.exec(`a=([3]=outer); f() { printf "%s/" "$a"; ${write ? "a=overlay;" : ""} }; f; printf "%s/%s" "$a" "${'${a[3]-missing}'}"`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, write ? "overlay/overlay/missing" : "overlay//outer");
      const valid = await instance.exec(`a=([3]=outer); f() { printf "%s/" "$a"; ${write ? "a=overlay;" : ""} }; f; printf "%s/%s" "$a" "${'${a[3]}'}"`);
      assert.equal(valid.stderr, "");
      assert.equal(valid.stdout, write ? "overlay/overlay/" : "overlay//outer");
    } finally { await instance.dispose(); }
  }
  const instance = shell();
  instance.use(async (context, next) => { if (context.command === "f") context.env.a = "B"; return next(); });
  try { assert.equal((await instance.exec('a=A; f() { a=B; }; f; printf "%s" "$a"')).stdout, "A"); }
  finally { await instance.dispose(); }
});

test("foundation: internal invoke keeps arrays unless explicit scalar env shadows them", { timeout: 5000 }, async () => {
  const instance = shell();
  instance.register({ name: "nested", async execute(context) {
    await context.invoke!("eval", ['printf "<%s>" "${a[@]}"']);
    await context.invoke!("eval", ['printf "<%s>" "$a"'], { env: { a: "shadow" }, replaceEnv: true });
    return { exitCode: 0 };
  } });
  try {
    const result = await instance.exec('a=(outer tail); nested; printf "<%s>" "${a[@]}"');
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "<outer><tail><shadow><outer><tail>");
  } finally { await instance.dispose(); }
});

test("private state: lazy function reads preserve epoch while function mutations invalidate snapshots", { timeout: 2000 }, async () => {
  const scope = new InvocationScope();
  const raw = new RootShellState("/", Object.assign(Object.create(null) as Record<string, string>, { long: "x".repeat(300) }), new Set(), undefined);
  const state = trackState(raw, { limits: { maxExpansionBytes: 10000, maxExpansionFields: 1000 } }, scope);
  try {
    requireArrays(state);
    const before = stateMonitor(state)!.epoch;
    assert.equal(raw._functions, undefined);
    assert.equal(state.functions.size, 0);
    assert.equal(state.functions, state.functions);
    assert.equal(stateMonitor(state)!.epoch, before);
    const pending = snapshotState(state, () => ({ ...state, variables: { ...state.variables } }), new AbortController().signal);
    state.functions.set("fn", { kind: "simple", words: [], redirects: [] });
    assert.notEqual(stateMonitor(state)!.epoch, before);
    await assert.rejects(pending, /stale state snapshot/u);
    const populatedEpoch = stateMonitor(state)!.epoch;
    state.functions = new Map();
    assert.notEqual(stateMonitor(state)!.epoch, populatedEpoch);
  } finally { await scope.close(); }
  assert.deepEqual(scope.failures, []);
});

test("private state: whole-state epoch rejects interleaved dotglob snapshot", { timeout: 2000 }, async () => {
  const scope = new InvocationScope();
  const raw: State = { cwd: "/", variables: Object.assign(Object.create(null) as Record<string, string>, { long: "x".repeat(300) }), exported: new Set(), functions: new Map(), positional: [], status: 0, substitutionStatus: 0, depth: 0, loopDepth: 0, functionDepth: 0, locals: [], pipefail: false };
  const state = trackState(raw, { limits: { maxExpansionBytes: 10000, maxExpansionFields: 1000 } }, scope);
  requireArrays(state);
  const before = arrayStore(state)!.epoch;
  const pending = snapshotState(state, () => ({ ...state, variables: { ...state.variables } }), new AbortController().signal);
  state.dotglob = true;
  assert.notEqual(arrayStore(state)!.epoch, before);
  await assert.rejects(pending, /stale state snapshot/u);
  await scope.close();
  assert.deepEqual(scope.failures, []);
});

test("foundation: staged RHS mutation publishes after expansion and retains overflow preflight", { timeout: 5000 }, async () => {
  await output('a=([2]=old); a=(${a:=side}) || printf "stale:"; printf "<%s>" "${a[@]}"', "<side>");
  await output('a=([9223372036854775807]=${side:=bad} "$missing") || printf "overflow:"; printf "%s" "${side-unset}"', "overflow:unset");
});

test("foundation: scalar overlay is permanently superseded only by successful typed publication", { timeout: 5000 }, async () => {
  const instance = shell();
  instance.use(async (context, next) => { if (context.command === "f") context.env.a = "B"; return next(); });
  try {
    const result = await instance.exec('a=A; f() { unset a; a=(new); unset a; a=B; }; f; printf "%s" "$a"');
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "B");
  } finally { await instance.dispose(); }
});

test("private ownership: root close drains admitted cooperative work before resources", { timeout: 2000 }, async () => {
  const ledger = new ArrayLedger(1000, 100);
  const owner = ArrayOwner.create(ledger);
  const holding = owner.hold();
  const payload = owner.reserve({ payload: 25, metadata: 32, work: 4 });
  let settled = false;
  const pending = owner.close().then(() => { settled = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  assert.equal(payload.released, false);
  holding.release();
  await pending;
  assert.equal(payload.released, true);
  assert.deepEqual(ledger.snapshot().used.slice(0, 4), [0, 0, 0, 0]);
});

test("foundation: actual public zero B/F limits retain scalar-only execution", { timeout: 5000 }, async () => {
  const instance = shell();
  try {
    assert.equal((await instance.exec("scalar=", { limits: { maxExpansionBytes: 0, maxExpansionFields: 1 } })).exitCode, 0);
    const bytes = await instance.exec("a=()", { limits: { maxExpansionBytes: 0 } });
    assert.equal(bytes.exitCode, 1);
    assert.match(bytes.stderr, /private payload limit/u);
    const fields = await instance.exec("a=()", { limits: { maxExpansionFields: 1 } });
    assert.equal(fields.exitCode, 1);
    assert.match(fields.stderr, /private Map slot limit/u);
  } finally { await instance.dispose(); }
});

test("foundation: automatic PIPESTATUS does not spend guest array budgets", { timeout: 5000 }, async context => {
  const instance = shell();
  try {
    for (const source of ["scalar=", "scalar=; scalar=", "f() { true; }; f", "(true)"]) {
      const result = await instance.exec(source, { limits: { maxExpansionBytes: source.includes("scalar") ? 0 : 5, maxExpansionFields: 1 } });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
    }
    // Pipe references use the value arena; inspect the separate guest ledger after publication.
    const observed: { active: boolean; used: readonly number[] }[] = [];
    const pipeline = Runtime.prototype.pipeline;
    const probe = context.mock.method(Runtime.prototype, "pipeline", async function (this: Runtime, ...args: Parameters<Runtime["pipeline"]>) {
      const status = await pipeline.apply(this, args);
      const ledger = stateMonitor(args[1])!.session.ledger;
      observed.push({ active: ledger.active, used: ledger.snapshot().used });
      return status;
    });
    try {
      const result = await instance.exec("true | false");
      assert.equal(result.exitCode, 1, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(observed, [{ active: false, used: [0, 0, 0, 0, 0, 0, 0] }]);
    } finally { probe.mock.restore(); }
    const result = await instance.exec('false | true; printf "%s" "${PIPESTATUS[@]}"');
    assert.equal(result.stdout, "10");
    assert.equal(result.stderr, "");
    const guest = await instance.exec("scalar=; a=()", { limits: { maxExpansionBytes: 0 } });
    assert.equal(guest.exitCode, 1);
    assert.match(guest.stderr, /private payload limit/u);
  } finally { await instance.dispose(); }
});

test("private ledger: automatic status has finite separate counters and shared tickets", () => {
  const guest = new ArrayLedger(0, 1), internal = guest.internal(2);
  const status = internal.reserve({ payload: 6, generation: true });
  assert.equal(guest.active, false);
  assert.deepEqual(guest.snapshot().used, [0, 0, 0, 0, 0, 0, 0]);
  const beforeGuest = guest.snapshot(), beforeInternal = internal.snapshot();
  assert.throws(() => guest.reserve({ payload: 1 }), /private payload limit/u);
  assert.throws(() => internal.reserve({ payload: 97 }), /private payload limit/u);
  assert.deepEqual(guest.snapshot(), beforeGuest);
  assert.deepEqual(internal.snapshot(), beforeInternal);
  const user = guest.reserve({ generation: true });
  assert.ok(user.generation > status.generation);
  const next = internal.reserve({ generation: true });
  assert.ok(next.generation > user.generation);
  status.release(); user.release(); next.release();
  assert.deepEqual(internal.snapshot().used.slice(0, 4), [0, 0, 0, 0]);
  assert.ok(internal.snapshot().used[4]! > 0);
  const maximum = guest.internal(Number.MAX_SAFE_INTEGER);
  maximum.reserve().release();
  assert.ok(maximum.snapshot().caps!.every(Number.isSafeInteger));
});

for (const [prefix, maxCommands] of [["", 4], ["seed=; ", 5], ["seed=; ", 8], ["seed=; ", 32]] as const) {
  test(`foundation: scalar function argv does not spend automatic status capacity: ${prefix}/${maxCommands}`, async context => {
    const instance = shell();
    const observed: { fields: number; guestActive: boolean }[] = [];
    const script = Runtime.prototype.script;
    context.mock.method(Runtime.prototype, "script", function (this: Runtime, ...args: Parameters<Runtime["script"]>) {
      if (args[1].functionDepth) observed.push({ fields: args[1].positional.length, guestActive: stateMonitor(args[1])!.session.ledger.active });
      return script.apply(this, args);
    });
    try {
      // Each retained positional owns two UTF-16 bytes; automatic status adds none.
      const result = await instance.exec(`${prefix}f() { :; }; f ${Array(3000).fill("x").join(" ")}`, { limits: { maxCommands, maxExpansionFields: 3001, maxExpansionBytes: 6000 } });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.deepEqual(observed, [{ fields: 3000, guestActive: false }]);
    } finally { await instance.dispose(); }
  });
}

test("foundation: scalar function argv retains exact public field byte and command limits", async () => {
  const instance = shell();
  const source = `seed=; f() { :; }; f ${Array(3000).fill("x").join(" ")}`;
  try {
    for (const [limit, limits, script] of [
      ["maxExpansionFields", { maxCommands: 8, maxExpansionFields: 3000, maxExpansionBytes: 6000 }, source],
      ["maxExpansionBytes", { maxCommands: 8, maxExpansionFields: 3001, maxExpansionBytes: 5999 }, source],
      ["maxExpansionBytes", { maxCommands: 8, maxExpansionFields: 3001, maxExpansionBytes: 6000 }, `${source}x`],
      ["maxCommands", { maxCommands: 4, maxExpansionFields: 3001, maxExpansionBytes: 6000 }, source],
    ] as const) await assert.rejects(instance.exec(script, { limits }), error => error instanceof ShellLimitError && error.limit === limit);
  } finally { await instance.dispose(); }
});

for (const [source, maxExpansionBytes, maxExpansionFields] of [
  ["seed=; V=x true", 4, 1],
  ["seed=; f() { local x=; }; f", 5, 2],
  // The child retains BASH_ARGV0="bash" as eight UTF-16 bytes.
  ["seed=; bash -c true", 8, 3],
  ["seed=; call", 4, 1],
] as const) test(`foundation: automatic status leaves scalar scope budgets lazy: ${source}`, async () => {
  const instance = shell();
  instance.register({ name: "call", execute: context => context.invoke!("true", []) });
  try {
    const result = await instance.exec(source, { limits: { maxExpansionBytes, maxExpansionFields } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
  } finally { await instance.dispose(); }
});

test("foundation: child BASH_ARGV0 retains its exact scalar byte budget", async () => {
  const instance = shell();
  try {
    await assert.rejects(instance.exec("seed=; bash -c true", {
      limits: { maxExpansionBytes: 7, maxExpansionFields: 3 },
    }), error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
  } finally { await instance.dispose(); }
});

for (const [source, expected] of [
  ['false | true; printf "<%s>" "${PIPESTATUS[@]}"', "<1><0>"],
  ['PIPESTATUS=scalar; false; printf "%s" "$PIPESTATUS"', "scalar"],
  ['true; readonly PIPESTATUS; false; printf "%s" "${PIPESTATUS[0]}"', "1"],
  ['true; f() { local PIPESTATUS=local; false; printf "%s/" "$PIPESTATUS"; }; f; printf "%s" "${PIPESTATUS[0]}"', "local/0"],
  ['true; f() { local -a PIPESTATUS; false; printf "%s/" "${PIPESTATUS[0]}"; }; f; printf "%s" "${PIPESTATUS[0]}"', "1/0"],
  ['readonly PIPESTATUS; false; printf "<%s>" "${PIPESTATUS[@]}"', "<>"],
  ['true; unset PIPESTATUS; false; printf "%s" "${PIPESTATUS[0]}"', "1"],
  ['false | true; (printf "<%s>" "${PIPESTATUS[@]}"); printf "/%s" "${PIPESTATUS[0]}"', "<1><0>/0"],
] as const) test(`foundation: PIPESTATUS retains typed scope behavior: ${source}`, async () => {
  await output(source, expected);
});

test("foundation: public expansion enforces configured byte and field boundaries", { timeout: 5000 }, async () => {
  const instance = shell();
  try {
    const fieldSource = `values='${"x ".repeat(10001)}'; a=($values)`;
    await assert.rejects(instance.exec(fieldSource, { limits: { maxExpansionFields: 10_000 } }), (error: unknown) => error instanceof Error && "limit" in error && error.limit === "maxExpansionFields");
    await output(`${fieldSource}; printf "%s" "\${#a[@]}"`, "10001");
    const byteSource = `value='${"x".repeat(16)}'; a[0]="${"$value".repeat(5)}"`;
    await assert.rejects(instance.exec(byteSource, { limits: { maxExpansionBytes: 64 } }), (error: unknown) => error instanceof Error && "limit" in error && error.limit === "maxExpansionBytes");
    await output(`${byteSource}; printf "%s" "\${#a[0]}"`, "80");
  } finally { await instance.dispose(); }
});

test("foundation: caller identity wins without waiting for opaque registered work", { timeout: 2000 }, async () => {
  for (const reason of [0, new Error("array caller")]) {
    const instance = shell();
    let entered!: () => void;
    const entry = new Promise<void>(resolve => { entered = resolve; });
    instance.register({ name: "opaque", execute() { entered(); return new Promise<never>(() => undefined); } });
    const controller = new AbortController();
    const pending = instance.exec('a=(owned); opaque "${a[@]}"', { signal: controller.signal });
    const rejected = assert.rejects(pending, error => Object.is(error, reason));
    await entry;
    controller.abort(reason);
    await rejected;
    await instance.dispose();
  }
});

test("foundation: awaited backpressure and reused byte ownership survive array argv", { timeout: 2000 }, async () => {
  const instance = shell();
  instance.register({ name: "binary", async execute(context) {
    const bytes = new Uint8Array([0, 255]);
    await context.stdout.write(bytes);
    bytes.fill(7);
    await context.stdout.write(bytes);
    return { exitCode: 0 };
  } });
  let writes = 0;
  try {
    const result = await instance.exec('a=(x); binary "${a[@]}"', { stdout: { async write() { await new Promise<void>(resolve => setImmediate(resolve)); writes++; } } });
    assert.deepEqual(result.stdoutBytes, new Uint8Array([0, 255, 7, 7]));
    assert.equal(writes, 2);
  } finally { await instance.dispose(); }
});

test("foundation: function inline-input snapshots preserve typed reads and zero writes", { timeout: 5000 }, async () => {
  await output('a=([1]=one); f() { read line; printf "%s/%s" "$line" "${a[1]}"; }; x=prefix f <<< "${a[@]}"', "one/one");
  await output('a=([1]=one); f() { read line; printf "%s/%s" "$line" "$a"; }; x=prefix f <<< "${a:=zero}"', "zero/zero");
});

test("foundation: retained scalar LET, CD, STACK and DOTGLOB workflows", { timeout: 5000 }, async () => {
  const instance = shell();
  instance.register({ name: "setup", async execute(context) {
    await mkdirFusePath(context.fs, "/work");
    await mkdirFusePath(context.fs, "/other");
    await writeFuseFile(context.fs, "/work/.hidden", new Uint8Array());
    await writeFuseFile(context.fs, "/work/visible", new Uint8Array());
    return { exitCode: 0 };
  } });
  try {
    const result = await instance.exec('setup; a=(start); let "scalar=2+3"; cd /work; shopt -s dotglob; a=(*); printf "<%s>" "${a[@]}"; pushd /other > /stack-output; popd > /stack-output; printf "/%s/%s" "$PWD" "$scalar"');
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "<.hidden><visible>//work/5");
  } finally { await instance.dispose(); }
});

test("foundation: private refusal preserves escaping diagnostic sink error", { timeout: 2000 }, async () => {
  const instance = shell();
  const failure = new Error("array diagnostic sink");
  try {
    await assert.rejects(instance.exec("a=([9223372036854775807]=last); a+=(bad)", { stderr: { write() { throw failure; } } }), error => error === failure);
  } finally { await instance.dispose(); }
});

test("private ledger: last observer retires, ABA gets fresh tickets, overlapping close single-flights", { timeout: 2000 }, async () => {
  const ledger = new ArrayLedger(1000, 100);
  const owner = ArrayOwner.create(ledger);
  const store = BindingStore.create(owner);
  const operation = ArrayOwner.create(ledger, owner);
  const signal = new AbortController().signal;
  const first = await store.watch("absent", operation, signal);
  const second = await store.watch("absent", operation, signal);
  assert.equal(store.watches.size, 1);
  first.close();
  assert.equal(store.watches.size, 1);
  second.close();
  assert.equal(store.watches.size, 0);
  const third = await store.watch("absent", operation, signal);
  assert.notEqual(third.generation, first.generation);
  const closing = owner.close();
  assert.equal(owner.close(), closing);
  await closing;
  assert.deepEqual(ledger.snapshot().used.slice(0, 4), [0, 0, 0, 0]);
});
