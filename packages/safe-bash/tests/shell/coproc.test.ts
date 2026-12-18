import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ShellLimitError } from "../../src/shell/index.js";
import { setup } from "./helpers.js";

// Recorded Bash behavior, using say/pass as the fixture equivalents of echo/cat.
for (const [declaration, name] of [["coproc worker", "worker"], ["coproc", "COPROC"]]) {
  test(`${declaration} exchanges records and publishes a waitable PID`, async context => {
    const { shell, fs } = setup({ backgroundJobs: true });
    context.after(() => shell.dispose());
    const result = await shell.exec(`
value=parent
${declaration} { read -r line; value=child; say "reply:$line"; say effect > /effect; exit 7; }
pid=$${name}_PID
[[ "$pid" == "$!" && "$pid" -gt 0 ]] && say pid
say request >&\${${name}[1]}
read -r -u \${${name}[0]} answer
say "$answer:$value"
wait "$pid"
say "wait:$?"
`);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "pid\nreply:request:parent\nwait:7\n");
    assert.equal(result.exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/effect")), "effect\n");
  });
}

test("unnamed simple coprocess supports descriptor duplication and EOF", async context => {
  const { shell } = setup({ backgroundJobs: true });
  context.after(() => shell.dispose());
  const result = await shell.exec(`
coproc pass
pid=$COPROC_PID
exec 3<&\${COPROC[0]} 4>&\${COPROC[1]}
writefd=\${COPROC[1]}
exec {writefd}>&-
say first >&4
say second >&4
exec 4>&-
pass <&3
wait "$pid"
say "wait:$?"
exec 3<&-
`);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "first\nsecond\nwait:0\n");
  assert.equal(result.exitCode, 0);
});

test("coprocesses require the existing background jobs opt-in", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec("coproc { say bad > /effect; }");
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  await assert.rejects(readFuseFile(fs, "/effect"), { code: "ENOENT" });
});

test("coprocess launch respects the shared background job limit before side effects", async context => {
  const { shell, fs } = setup({ backgroundJobs: true, limits: { maxBackgroundJobs: 0 } });
  context.after(() => shell.dispose());
  await assert.rejects(shell.exec("coproc { say bad > /effect; }"),
    error => error instanceof ShellLimitError && error.limit === "maxBackgroundJobs");
  await assert.rejects(readFuseFile(fs, "/effect"), { code: "ENOENT" });
});

test("wait retires coprocess variables and original descriptors while keeping duplicates", async context => {
  const { shell } = setup({ backgroundJobs: true });
  context.after(() => shell.dispose());
  const result = await shell.exec(`
coproc { read line; say "$line"; }
pid=$COPROC_PID
fd=$COPROC
exec 3<&$fd
say saved >&\${COPROC[1]}
wait "$pid"
[[ -v COPROC || -v COPROC_PID ]] || say unset
pass <&3
read -u "$fd" line 2>/dev/null
say "closed:$?"
exec 3<&-
`);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "unset\nsaved\nclosed:1\n");
  assert.equal(result.exitCode, 0);
});

test("coprocesses obey pipe backpressure and release job slots", async context => {
  const { shell } = setup({ backgroundJobs: true, limits: { maxBackgroundJobs: 1, pipeHighWaterMark: 1 } });
  context.after(() => shell.dispose());
  const result = await shell.exec(`
for value in first second; do
  coproc { read line; say "reply:$line"; }
  pid=$COPROC_PID
  exec 5<&\${COPROC[0]}
  say "$value" >&\${COPROC[1]}
  read -r -u5 answer
  say "$answer"
  exec 5<&-
  wait "$pid"
done
`);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "reply:first\nreply:second\n");
  assert.equal(result.exitCode, 0);
});

test("coprocess kill unblocks its reader and retains the wait status", async context => {
  const { shell } = setup({ backgroundJobs: true });
  context.after(() => shell.dispose());
  const result = await shell.exec('coproc pass; pid=$COPROC_PID; kill "$pid"; wait "$pid"; say "$?"');
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "143\n");
  assert.equal(result.exitCode, 0);
});

test("coprocess pipes preserve caller cancellation", async context => {
  const { shell } = setup({ backgroundJobs: true });
  context.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = new Error("stop coprocess");
  const execution = shell.exec('coproc pass; read -u "$COPROC" line', { signal: controller.signal });
  const rejected = assert.rejects(execution, error => error === reason);
  await new Promise<void>(resolve => setImmediate(resolve));
  controller.abort(reason);
  await rejected;
});

for (const limit of ["maxPipelineBytes", "maxOutputBytes"] as const) {
  test(`coprocess pipes share ${limit}`, async context => {
    const { shell } = setup({ backgroundJobs: true, limits: { [limit]: 3 } });
    context.after(() => shell.dispose());
    await assert.rejects(shell.exec('coproc pass; say lengthy >&${COPROC[1]}'),
      error => error instanceof ShellLimitError && error.limit === limit);
  });
}

test("coprocess redirections apply to the child", async context => {
  const { shell, fs } = setup({ backgroundJobs: true });
  context.after(() => shell.dispose());
  const result = await shell.exec(`
coproc { read line; say "$line"; } > /effect
pid=$COPROC_PID
say redirected >&\${COPROC[1]}
wait "$pid"
`);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "");
  assert.equal(result.exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/effect")), "redirected\n");
});

test("subshells inherit duplicated descriptors but not the original coprocess descriptors", async context => {
  const { shell } = setup({ backgroundJobs: true });
  context.after(() => shell.dispose());
  const result = await shell.exec(`
coproc { read line; say "$line"; }
pid=$COPROC_PID
exec 4>&\${COPROC[1]} 5<&\${COPROC[0]}
(say bad >&\${COPROC[1]}) 2>/dev/null
say "inherited:$?"
(say good >&4)
read -u5 answer
say "$answer"
wait "$pid"
exec 4>&- 5<&-
`);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "inherited:1\ngood\n");
  assert.equal(result.exitCode, 0);
});

for (const declaration of ["readonly COPROC", "readonly COPROC_PID"]) {
  test(`failed coprocess publication releases resources: ${declaration}`, async context => {
    const { shell, fs } = setup({ backgroundJobs: true, limits: { maxBackgroundJobs: 1 } });
    context.after(() => shell.dispose());
    const result = await shell.exec(`${declaration}; coproc { say bad > /effect; }`);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    await assert.rejects(readFuseFile(fs, "/effect"), { code: "ENOENT" });
    const next = await shell.exec("coproc { read line; }; pid=$COPROC_PID; say done >&${COPROC[1]}; wait $pid");
    assert.equal(next.stderr, "");
    assert.equal(next.exitCode, 0);
  });
}

test("function display preserves an unnamed simple coprocess", async context => {
  const { shell } = setup({ backgroundJobs: true });
  context.after(() => shell.dispose());
  const result = await shell.exec('f() { coproc pass; }; declare -f f');
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "f () \n{ \n    coproc pass\n}\n");
});
