import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const [source, status] of [
  ["[[ -e <(say proc_ok) ]]", 0],
  ["[[ ! -e <(say proc_ok) ]]", 1],
  ["[[ -a <(say proc_ok) ]]", 0],
  ['[[ -e <(say proc_ok) && "$(pass < <(say proc_val))" == proc_val ]]', 0],
  ["[[ -e /dev/fd/3 ]] 3<<<word", 0],
  ["[[ ! -e /dev/fd/3 ]] 3<<<word", 1],
  ["[[ -e /dev/stdin && -e /dev/stdout && -e /dev/stderr ]]", 0],
  ["[[ -e /dev/fd/3 ]] 3>&1", 0],
  ["say data | [[ -e /dev/stdin ]]", 0],
  ["[[ -e /dev/fd/99 ]]", 1],
  ["[[ ! -e /dev/fd/99 ]]", 0],
  ["[[ -e /dev/stdin ]] 0<&-", 1],
  ["[[ ! -e /dev/stdout ]] 1>&-", 0],
  ["exec 3<<<word; exec 3<&-; [[ -e /dev/fd/3 ]]", 1],
  ["[[ -e /dev/fd/3 ]] 3<<<word; [[ ! -e /dev/fd/3 ]]", 0],
] as const) {
  test(`conditional descriptor existence: ${source}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [status, "", ""]);
  });
}

test("existence checks leave input available through retained and duplicated descriptors", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const result = await shell.exec(`
    exec 3< <(say first; say second)
    [[ -e /dev/fd/3 ]] || exit 9
    read -u 3 first
    exec 4<&3
    exec 3<&-
    [[ ! -e /dev/fd/3 && -e /dev/fd/4 ]] || exit 9
    read -u 4 second
    exec 4<&-
    [[ ! -e /dev/fd/4 ]] || exit 9
    say "$first:$second"
  `);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "first:second\n", ""]);
});

test("conditional existence does not await producer output and cleans up at command completion", async t => {
  const { shell, commands } = setup();
  t.after(() => shell.dispose());
  let cleaned = 0;
  let started!: () => void;
  const producerStarted = new Promise<void>(resolve => { started = resolve; });
  commands.register({ name: "produce", async execute(context) {
    context.registerCleanup!(() => { cleaned++; });
    started();
    if (!context.signal.aborted) await new Promise<void>(resolve => context.signal.addEventListener("abort", () => resolve(), { once: true }));
    context.signal.throwIfAborted();
    return { exitCode: 0 };
  } });
  commands.register({ name: "started", async execute({ stdout }) {
    await producerStarted;
    await stdout.write(new TextEncoder().encode("ready"));
    return { exitCode: 0 };
  } });
  const result = await shell.exec('[[ -e <(produce) && "$(started)" == ready ]]', { signal: AbortSignal.timeout(2000) });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.equal(cleaned, 1);
  const released = await shell.exec('check() { saved=$1; [[ -e "$saved" ]]; }; check <(say data); status=$?; [[ ! -e "$saved" ]] && say "$status"');
  assert.deepEqual([released.exitCode, released.stdout, released.stderr], [0, "0\n", ""]);
});

test("descriptor existence preserves regular paths and rejects filesystem impostors", async t => {
  const { fs, shell } = setup();
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/file", new Uint8Array([1]));
  await symlinkFusePath(fs, "/file", "/link");
  await symlinkFusePath(fs, "/missing", "/dangling");
  await mkdirFusePath(fs, "/dev/fd", { recursive: true });
  await writeFuseFile(fs, "/dev/fd/99", new Uint8Array([1]));
  const result = await shell.exec('[[ -e /file && -a /link && -e /dev/fd && ! -e /missing && ! -e /dangling && ! -e "" && ! -e /dev/fd/99 ]]');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
});

test("stream predicates still refuse unavailable metadata", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  for (const source of ["[[ -s <(say data) ]]", "[[ ! -s /dev/fd/3 ]] 3<<<word", "[[ -N /dev/stdin ]]", "[[ /dev/stdin -nt /dev/stdout ]]"]) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 2, source);
    assert.ok(result.stderr.includes("unsupported conditional profile"), source);
  }
});
