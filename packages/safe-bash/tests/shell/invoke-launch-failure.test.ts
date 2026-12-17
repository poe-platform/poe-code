import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { ShellLimitError } from "../../src/shell/index.js";
import { setup } from "./helpers.js";

for (const [command, exitCode, reason] of [
  ["missing-command", 127, "No such file or directory"],
  ["/missing-command", 127, "No such file or directory"],
  ["/directory", 126, "Permission denied"],
  ["/not-executable", 126, "Permission denied"],
  ["not-executable", 126, "Permission denied"],
  ["/binary", 126, "Exec format error"],
  ["/unsupported", 126, "unsupported interpreter: /host/interpreter"],
] as const) test(`invoke reports only the launch reason for ${command}`, async t => {
  const { shell, fs, commands } = setup({ env: { PATH: "/" } });
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/directory");
  await writeFuseFile(fs, "/not-executable", new TextEncoder().encode("echo must-not-run\n"));
  await writeFuseFile(fs, "/binary", Uint8Array.of(0, 255), { mode: 0o755 });
  await writeFuseFile(fs, "/unsupported", new TextEncoder().encode("#!/host/interpreter\necho must-not-run\n"), { mode: 0o755 });
  const reasons: string[] = [];
  commands.register({ name: "wrapper", async execute(context) {
    const result = await context.invoke!(command, [], { externalInvocation: true, onLaunchFailure: reason => { reasons.push(reason); } });
    assert.deepEqual(result, { exitCode, launchFailure: true });
    return result;
  } });
  const result = await shell.exec("wrapper");
  assert.equal(result.exitCode, exitCode);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(reasons, [reason]);
});

test("launch reporting does not intercept a running script's own command failure", async t => {
  const { shell, fs, commands } = setup();
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/script", new TextEncoder().encode("missing-inside-script\n"), { mode: 0o755 });
  commands.register({ name: "wrapper", execute(context) {
    return context.invoke!("/script", [], { onLaunchFailure: () => assert.fail("the script was launched") });
  } });
  const result = await shell.exec("wrapper");
  assert.equal(result.exitCode, 127);
  assert.equal(result.stderr, "/script: line 1: missing-inside-script: command not found\n");
});

test("launch diagnostics remain subject to the output budget", async t => {
  const { shell, commands } = setup({ limits: { maxOutputBytes: 4 } });
  t.after(() => shell.dispose());
  commands.register({ name: "wrapper", execute(context) {
    return context.invoke!("missing", [], { onLaunchFailure: reason => context.stderr.write(new TextEncoder().encode(reason)) });
  } });
  await assert.rejects(shell.exec("wrapper"), ShellLimitError);
});

for (const script of ["/missing", "/binary", "/directory"]) test(`a launched interpreter owns its error for ${script}`, async t => {
  const { shell, fs, commands } = setup();
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/binary", Uint8Array.of(0, 255));
  await mkdirFusePath(fs, "/directory");
  const reasons: string[] = [];
  commands.register({ name: "wrapper", execute(context) {
    return context.invoke!("bash", [script], { externalInvocation: true, onLaunchFailure: reason => { reasons.push(reason); } });
  } });
  const result = await shell.exec("wrapper");
  assert.notEqual(result.exitCode, 0);
  assert.notEqual(result.stderr, "");
  assert.deepEqual(reasons, []);
});
