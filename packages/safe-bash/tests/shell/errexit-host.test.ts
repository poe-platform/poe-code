import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn, setTimeout as delay } from "node:timers/promises";
import { Shell, ShellLimitError, agentCommands, createMemoryFuseFileSystem, writeText } from "../../src/index.js";
import { ArrayOwner, type Admission } from "../../src/shell/arrays/ledger.js";
import { StateMonitor, type Restoration } from "../../src/shell/arrays/state.js";

function setup() {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(agentCommands());
  const calls: string[] = [];
  shell.use(async (context, next) => { calls.push(context.command); return next(); });
  return { shell, fs, calls };
}

test("literal invoke returns nonzero to its custom caller", async () => {
  const { shell, calls } = setup();
  shell.register({ name: "choose", async execute(context) {
    assert.equal((await context.invoke!("false", [])).exitCode, 1);
    await writeText(context.stdout, "chosen");
    return { exitCode: 0 };
  } });
  const result = await shell.exec("set -e; choose; printf after");
  assert.equal(result.stdout, "chosenafter"); assert.equal(result.exitCode, 0);
  assert.deepEqual(calls, ["set", "choose", "false", "printf"]);
});

test("literal invoke child interpreter honors its own option in tested parent", async () => {
  const { shell } = setup();
  shell.register({ name: "choose", async execute(context) {
    const result = await context.invoke!("bash", ["-ec", "false; printf BAD", "child"]);
    assert.equal(result.exitCode, 1); await writeText(context.stdout, "chosen"); return { exitCode: 0 };
  } });
  const result = await shell.exec("set -e; choose || true; printf after");
  assert.equal(result.stdout, "chosenafter"); assert.equal(result.exitCode, 0);
});

test("e presence only, state isolation across exec and nested child", async () => {
  const { shell } = setup();
  assert.equal((await shell.exec('printf "[%s]" "$-"; set -e; printf "[%s]" "${-}"; bash -c \'printf "[%s]" "$-"\'; printf "[%s]" "$-"')).stdout, "[hB][ehB][hB][ehB]");
  assert.equal((await shell.exec('printf "[%s]" "$-"')).stdout, "[hB]");
});

for (const [name, source, limits] of [
  ["commands", "set -e; eval 'true; true; true'", { maxCommands: 3 }],
  ["source", "set -e; eval 'true'", { maxSourceBytes: 22 }],
  ["depth", "set -e; f() { f; }; f", { maxSubstitutionDepth: 3 }],
  ["loops", "set -e; while true; do :; done", { maxLoopIterations: 3 }],
  ["expansion", "set -e; VALUE=abcdef; printf '%s' \"$VALUE\"", { maxExpansionBytes: 4 }],
  ["output", "set -e; env -i printf 1234 | cat", { maxOutputBytes: 7 }],
] as const) test(`errexit never swallows shared ${name} budget`, { timeout: 2000 }, async () => {
  const { shell } = setup();
  await assert.rejects(shell.exec(source, { limits }), error => error instanceof ShellLimitError);
});

test("pipeline succeeds at unchanged producer plus consumer byte budget", async () => {
  const { shell } = setup();
  const result = await shell.exec("set -e; env -i printf 1234 | cat", { limits: { maxOutputBytes: 8 } });
  assert.equal(result.stdout, "1234"); assert.equal(result.exitCode, 0);
});

for (const [source, maxSubstitutionDepth, arrayHold] of [
  ["f() { local value=x; f; }; f", 3, false],
  ["seed=; f() { eval f; }; f", 3, false],
  ["a=(owned); f() { local -a a; a[0]=nested; f; }; f", 3, true],
  ['code=\'eval "$code"\'; eval "$code"', 4, false],
] as const) test(`depth failure drains nested restoration: ${source}`, { timeout: 2000 }, async context => {
  const { shell } = setup();
  const holds: Admission[] = [], orderErrors: unknown[] = [];
  const activeRestorations = new Set<Restoration>();
  const restoration = StateMonitor.prototype.restoration, retire = StateMonitor.prototype.retire;
  let acquired = 0, retired = 0;
  const hold = ArrayOwner.prototype.hold, openOverlay = StateMonitor.prototype.openOverlay, closeOverlay = StateMonitor.prototype.closeOverlay;
  let opened = 0, closed = 0;
  context.mock.method(StateMonitor.prototype, "restoration", function (this: StateMonitor, ...args: Parameters<StateMonitor["restoration"]>) {
    const permit = restoration.apply(this, args);
    assert.equal(activeRestorations.has(permit), false, "restoration reused before retirement");
    activeRestorations.add(permit); acquired++;
    return permit;
  });
  context.mock.method(StateMonitor.prototype, "retire", function (this: StateMonitor, permit: Restoration) {
    retire.call(this, permit);
    assert.equal(activeRestorations.delete(permit), true, "unowned or duplicate restoration retirement");
    retired++;
  });
  context.mock.method(ArrayOwner.prototype, "hold", function (this: ArrayOwner) {
    const admission = hold.call(this); holds.push(admission); return admission;
  });
  context.mock.method(StateMonitor.prototype, "openOverlay", function (this: StateMonitor, ...args: Parameters<StateMonitor["openOverlay"]>) {
    openOverlay.apply(this, args); opened++;
  });
  context.mock.method(StateMonitor.prototype, "closeOverlay", function (this: StateMonitor, ...args: Parameters<StateMonitor["closeOverlay"]>) {
    try { closeOverlay.apply(this, args); closed++; }
    catch (error) { orderErrors.push(error); throw error; }
  });
  try {
    await assert.rejects(shell.exec(source, { limits: { maxSubstitutionDepth } }),
      error => error instanceof ShellLimitError && error.limit === "maxSubstitutionDepth");
    assert.equal(closed, opened);
    assert.deepEqual(orderErrors, []);
    assert.ok(acquired > 0);
    assert.equal(retired, acquired);
    assert.equal(activeRestorations.size, 0);
    if (arrayHold) assert.ok(holds.length > 0);
    assert.ok(holds.every(admission => admission.released));
    assert.equal((await shell.exec("true")).exitCode, 0);
  } finally { await shell.dispose(); }
});

for (const source of ["opaque", "a=(owned); opaque"]) for (const reason of [false, 0, "", null]) {
  test(`extension builtin cancellation drains registered cleanup without waiting opaque work: ${source}, ${String(reason)}`, { timeout: 2000 }, async () => {
    let enter!: () => void, startCleanup!: () => void, releaseCleanup!: () => void;
    let rejectHandler!: (reason: unknown) => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const cleaning = new Promise<void>(resolve => { startCleanup = resolve; });
    const cleanup = new Promise<void>(resolve => { releaseCleanup = resolve; });
    const opaque = new Promise<number>((_resolve, reject) => { rejectHandler = reject; });
    let cleaned = false, settled = false;
    const controller = new AbortController();
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()), extensions: [{ name: "opaque-cleanup", create: () => ({ builtins: [{
      name: "opaque", execute(context) {
        context.registerCleanup(async () => { startCleanup(); await cleanup; cleaned = true; });
        enter();
        return opaque;
      },
    }] }) }] });
    const execution = shell.exec(source, { signal: controller.signal }).then(
      () => { settled = true; assert.fail("expected caller cancellation"); },
      error => { settled = true; assert.ok(Object.is(error, reason)); },
    );
    try {
      await entered;
      controller.abort(reason);
      await cleaning;
      await turn();
      assert.equal(settled, false, "registered cleanup must finish before public settlement");
      releaseCleanup();
      await turn();
      assert.equal(cleaned, true);
      assert.equal(settled, true, "opaque builtin work must not delay caller cancellation");
      await execution;
    } finally {
      releaseCleanup();
      rejectHandler(new Error("late opaque builtin rejection"));
      await execution;
      await shell.dispose();
    }
  });
}

test("parent cancellation identity survives tested context", { timeout: 2000 }, async () => {
  const { shell } = setup(); const controller = new AbortController(); const reason = new Error("cancel-errexit");
  shell.register({ name: "cancel", execute() { controller.abort(reason); throw reason; } });
  await assert.rejects(shell.exec("set -e; cancel || printf BAD", { signal: controller.signal }), error => error === reason);
});

test("cancellation during delayed command observes late rejection", { timeout: 2000 }, async () => {
  const { shell } = setup(); const controller = new AbortController(); const reason = new Error("cancel-late");
  const late = new Error("late-command"); const unhandled: unknown[] = [];
  const listener = (error: unknown) => { unhandled.push(error); };
  process.on("unhandledRejection", listener);
  shell.register({ name: "later", async execute() { controller.abort(reason); await delay(15); throw late; } });
  try {
    await assert.rejects(shell.exec("set -e; later", { signal: controller.signal }), error => error === reason);
    await delay(30); assert.deepEqual(unhandled, []);
  } finally { process.off("unhandledRejection", listener); }
});

test("delayed pipeline consumer drains before aggregate exit", { timeout: 2000 }, async () => {
  const { shell, calls } = setup(); let received = "";
  shell.register({ name: "drain", async execute(context) {
    for await (const bytes of context.stdin) { await delay(2); received += Buffer.from(bytes).toString(); await context.stdout.write(bytes); }
    return { exitCode: 7 };
  } });
  const result = await shell.exec("set -e; printf data | drain; printf BAD");
  assert.equal(result.exitCode, 7); assert.equal(result.stdout, "data"); assert.equal(received, "data");
  assert.equal(calls.filter(name => name === "printf").length, 1);
});

test("failed redirected group stops but earlier file effect is retained", async () => {
  const { shell, fs } = setup();
  const result = await shell.exec("set -e; printf before > kept; { true; } > missing/out; printf BAD");
  assert.equal(result.exitCode, 1); assert.equal(result.stdout, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/kept")).toString(), "before");
});

test("source cleanup after errexit preserves parent literal caller", async () => {
  const { shell, fs } = setup(); await writeFuseFile(fs, "/body", Buffer.from("set -e; false; printf BAD\n"));
  shell.register({ name: "choose", async execute(context) {
    assert.equal((await context.invoke!("bash", ["-c", ". /body", "child"])).exitCode, 1);
    return { exitCode: 0 };
  } });
  assert.equal((await shell.exec("choose; printf after")).stdout, "after");
});

test("binary stdin and default origin survive nested literal invocation", async () => {
  const { shell } = setup(); const seen: boolean[] = [];
  shell.register({ name: "witness", async execute(context) { seen.push(context.stdinIsDefault === true); for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } });
  shell.register({ name: "bridge", execute: context => context.invoke!("witness", [], { stdout: context.stdout }) });
  const binary = Uint8Array.of(0, 255, 10, 128);
  const result = await shell.exec("set -e; bridge", { stdin: binary });
  assert.deepEqual(result.stdoutBytes, binary); assert.deepEqual(seen, [false]);
  await shell.exec("set -e; bridge"); assert.deepEqual(seen, [false, true]);
});

for (const header of ["#!/bin/bash -e", "#!/usr/bin/bash -ee"]) test(`single optional shebang argument ${header}`, async () => {
  const { shell, fs } = setup();
  await writeFuseFile(fs, "/script", Buffer.from(`${header}\nprintf '[%s][%s]' "$1" "$2"; false; printf BAD\n`), { mode: 0o755 });
  const result = await shell.exec("/script '' 'a b'; printf after");
  assert.equal(result.exitCode, 0); assert.equal(result.stdout, "[][a b]after"); assert.equal(result.stderr, "");
});

test("explicit interpreter does not apply file header option twice", async () => {
  const { shell, fs } = setup();
  await writeFuseFile(fs, "/script", Buffer.from("#!/bin/bash -e\nfalse; printf body\n"));
  assert.equal((await shell.exec("bash +e /script")).stdout, "body");
  const result = await shell.exec("bash -e /script"); assert.equal(result.exitCode, 1); assert.equal(result.stdout, "");
});

for (const [header, expected] of [
  ["#!/usr/bin/env bash -e", [127, "", "env: bash -e: command not found\n"]],
  ["#!/usr/bin/env -S bash -e", [0, "BAD", ""]],
] as const) test(`env shebang literal optional argument ${header}`, async () => {
  const { shell, fs } = setup(); await writeFuseFile(fs, "/script", Buffer.from(`${header}\nprintf BAD\n`), { mode: 0o755 });
  try {
    const result = await shell.exec("/script"); assert.deepEqual([result.exitCode, result.stdout, result.stderr], expected);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["script"]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/script")), Buffer.from(`${header}\nprintf BAD\n`));
  } finally { await shell.dispose(); }
});

for (const header of ["#!/bin/bash -e -e", "#!/bin/bash -c", "#!/bin/bash '-e'", "#!/unknown -e"]) test(`literal shebang refusal ${header}`, async () => {
  const { shell, fs } = setup(); await writeFuseFile(fs, "/script", Buffer.from(`${header}\nprintf BAD\n`), { mode: 0o755 });
  const result = await shell.exec("/script"); assert.equal(result.exitCode, 126); assert.equal(result.stdout, ""); assert.match(result.stderr, /unsupported interpreter/u);
});

test("direct permission and invalid UTF8 refusals remain", async () => {
  const { shell, fs } = setup(); await writeFuseFile(fs, "/script", Buffer.from("#!/bin/bash -e\ntrue\n"), { mode: 0o644 });
  assert.equal((await shell.exec("/script")).exitCode, 126);
  await writeFuseFile(fs, "/binary", Uint8Array.of(255), { mode: 0o755 }); assert.equal((await shell.exec("/binary")).exitCode, 126);
});

test("set -u enables nounset without a diagnostic", async () => {
  const { shell } = setup();
  const result = await shell.exec("set -u");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

test("set -o rejects inherit_errexit as an invalid option name", async () => {
  const { shell } = setup();
  const result = await shell.exec("set -o inherit_errexit");
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /inherit_errexit: invalid option name/u);
  assert.deepEqual(result.stderrBytes, new TextEncoder().encode("shell: line 1: set: inherit_errexit: invalid option name\n"));
});

for (const [option, name] of [["+o", "inherit_errexit"], ["-o", "not-a-shell-option"], ["+o", "not-a-shell-option"], ["-o", ""], ["+o", ""]]) {
  test(`set named option rejects invalid names with usage status: ${option}/${name}`, async () => {
    const { shell } = setup();
    try {
      const result = await shell.exec(`set ${option} '${name}'`);
      assert.equal(result.exitCode, 2);
      assert.deepEqual(result.stdoutBytes, new Uint8Array());
      assert.deepEqual(result.stderrBytes, new TextEncoder().encode(`shell: line 1: set: ${name}: invalid option name\n`));
    } finally { await shell.dispose(); }
  });
}

test("set named braceexpand option toggles B without changing errexit", async () => {
  const { shell } = setup();
  try {
    const result = await shell.exec('set -e; set +o braceexpand; printf "[%s]" "$-"; printf "<%s>" {a,b}; set -o braceexpand; printf "[%s]" "$-"; printf "<%s>" {a,b}');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "[eh]<{a,b}>[ehB]<a><b>");
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});

for (const name of ["emacs", "histexpand", "history", "ignoreeof", "interactive-comments", "keyword", "monitor", "nolog", "notify", "onecmd", "posix", "privileged", "verbose", "vi", "xtrace"]) {
  test(`set accepts standard named option: ${name}`, async () => {
    const { shell } = setup();
    try {
      for (const option of ["-o", "+o"]) {
        const result = await shell.exec(`set ${option} ${name}`);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stdout, "");
        assert.equal(result.stderr, "");
      }
    } finally { await shell.dispose(); }
  });
}

test("set named option omission requests listing rather than a missing-argument error", async () => {
  const { shell } = setup();
  try {
    for (const option of ["-o", "+o"]) {
      const result = await shell.exec(`set ${option}`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      for (const name of ["errexit", "nounset", "pipefail"]) assert.ok(result.stdout.split("\n").includes(option === "-o" ? `${name}\toff` : `set +o ${name}`));
    }
  } finally { await shell.dispose(); }
});

test("set named option failure retains preceding options and does not replace positionals", async () => {
  const { shell } = setup();
  try {
    const options = await shell.exec("set -o pipefail -o not-a-shell-option; false | true");
    assert.equal(options.exitCode, 1);
    assert.equal(options.stderr, "shell: line 1: set: not-a-shell-option: invalid option name\n");
    const positional = await shell.exec('set -- kept; set -o not-a-shell-option replaced; printf "<%s>" "$@"');
    assert.equal(positional.stdout, "<kept>");
    assert.equal(positional.stderr, "shell: line 1: set: not-a-shell-option: invalid option name\n");
  } finally { await shell.dispose(); }
});

for (const command of ["bash -Z -c true", "bash +c true"]) test(`unimplemented switch stays rejected ${command}`, async () => {
  const { shell } = setup(); const result = await shell.exec(command); assert.equal(result.exitCode, 2); assert.match(result.stderr, /unsupported/u);
});
