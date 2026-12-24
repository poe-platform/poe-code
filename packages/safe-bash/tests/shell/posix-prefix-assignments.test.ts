import assert from "node:assert/strict";
import test from "node:test";
import "../../src/shell/sync-extra-evaluators.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/shell.js";

// Recorded GNU Bash 5.2.21, LC_ALL=C. Prefixes persist only for direct
// special builtins in POSIX mode; ordinary commands retain their temporary scope.
for (const [source, value] of [
  ['set -o posix; x=old; x=new :', "new"],
  ['set -o posix; x=old; x=new eval ":"', "new"],
  ['set -o posix; x=old; x=new eval "x=changed"', "changed"],
  ['set -o posix; unset x; x=new :', "new"],
  ['set -o posix; x=old; x=new export y=yes', "new"],
  ['set -o posix; x=old; x=new readonly y=yes', "new"],
  ['set -o posix; x=old; set -- arg; x=new shift', "new"],
  ['set -o posix; x=old; x=new true', "old"],
  ['set -o posix; x=old; x=new command :', "old"],
  ['set -o posix; x=old; x=new builtin :', "old"],
  ['set -o posix; x=old; x=new command eval "x=changed"', "old"],
  ['set -o posix; x=old; x=new unset x', "old"],
  ['set -o posix; x=old; x=new eval "unset x"', "old"],
  ['set -o posix; x=old; x=new set +o posix', "old"],
  ['x=old; x=new set -o posix', "old"],
  ['x=old; x=new :', "old"],
  ['x=old; x=new eval "x=changed"', "old"],
  ['set -o posix; set +o posix; x=old; x=new :', "old"],
] as const) {
  test(`prefix assignment: ${source}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    t.after(() => shell.dispose());

    const result = await shell.exec(`${source}; echo "$x"`, { onState() {} });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [`${value}\n`, "", 0]);
    assert.ok(result?.state?.variables);
    assert.equal(result.state?.variables?.x, value);
  });
}

test("POSIX colon assignments persist through middleware dispatch and restored state", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  shell.use(async (_context, next) => next());
  t.after(() => shell.dispose());

  const result = await shell.exec("set -o posix; x=old; x=new :", { onState() {} });
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", 0]);
  assert.ok(result?.state?.variables);
  assert.equal(result.state?.variables?.x, "new");
  const restored = await shell.exec('echo "$x"', { state: result.state });
  assert.deepEqual([restored.stdout, restored.stderr, restored.exitCode], ["new\n", "", 0]);
});

test("a failing POSIX eval keeps its prefix assignment and exit status", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
  t.after(() => shell.dispose());

  const result = await shell.exec('set -o posix; x=old; x=new eval "false"', { onState() {} });

  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", 1]);
  assert.ok(result?.state?.variables);
  assert.equal(result.state?.variables?.x, "new");
});

// Recorded GNU Bash 5.2.21, LC_ALL=C. Explicit builtin eval passes its
// prefixes to the first body command; command eval keeps its own scope.
for (const [mode, command, body, x, y, status] of [
  ["set -o posix;", "builtin eval", ":", "new", "before", 0],
  ["set -o posix;", "builtin eval", "x=final", "final", "before", 0],
  ["set -o posix;", "builtin eval", "false", "old", "before", 1],
  ["set -o posix;", "builtin eval", "true", "old", "before", 0],
  ["set -o posix;", "builtin eval", "", "old", "before", 0],
  ["set -o posix;", "builtin eval", ":; false", "new", "before", 1],
  ["set -o posix;", "builtin eval", "false; :", "old", "before", 0],
  ["set -o posix;", "builtin eval", "x=final; false", "final", "before", 1],
  ["set -o posix;", "builtin eval", "true; x=final", "final", "before", 0],
  ["set -o posix;", "builtin eval", 'x="$x-final"', "new-final", "before", 0],
  ["set -o posix;", "builtin eval", 'y="$x-after"; :', "old", "new-after", 0],
  ["set -o posix;", "builtin eval", ":; unset x", undefined, "before", 0],
  ["set -o posix;", "builtin eval", "unset x", "old", "before", 0],
  ["set -o posix;", "builtin eval", "set +o posix", "old", "before", 0],
  ["set -o posix;", "builtin eval", ":; set +o posix", "new", "before", 0],
  ["set -o posix;", "builtin eval", "command :", "old", "before", 0],
  ["set -o posix;", "builtin eval", "builtin :", "old", "before", 0],
  ["set -o posix;", "builtin eval", "x=body :", "body", "before", 0],
  ["set -o posix;", "builtin eval", "x=body true", "old", "before", 0],
  ["set -o posix;", "builtin eval", "((1)); :", "new", "before", 0],
  ["set -o posix;", "builtin eval", "[[ yes ]]; :", "new", "before", 0],
  ["set -o posix;", "builtin eval", "( : ); :", "new", "before", 0],
  ["set -o posix;", "builtin eval", ": | true; :", "old", "before", 0],
  ["set -o posix;", "command eval", ":", "old", "before", 0],
  ["set -o posix;", "command eval", "x=final", "old", "before", 0],
  ["", "builtin eval", ":", "old", "before", 0],
  ["", "builtin eval", "x=final", "final", "before", 0],
] as const) {
  test(`explicit eval prefix assignment: ${mode} ${command}: ${body}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    t.after(() => shell.dispose());

    const result = await shell.exec(`${mode} x=old; y=before; x=new ${command} '${body}'`, { onState() {} });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", status]);
    assert.ok(result.state?.variables);
    assert.equal(result.state.variables.x, x);
    assert.equal(result.state.variables.y, y);
    const restored = await shell.exec('echo "${x-missing}|$y"', { state: result.state });
    assert.deepEqual([restored.stdout, restored.stderr, restored.exitCode], [`${x ?? "missing"}|${y}\n`, "", 0]);
  });
}

test("POSIX builtin eval retains status and prefixes through middleware", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  shell.use(async (_context, next) => next());
  t.after(() => shell.dispose());

  const result = await shell.exec('set -o posix; x=old; x=new builtin eval \':; echo "$? | $x"; false\'', { onState() {} });

  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["0 | new\n", "", 1]);
  assert.equal(result.state?.variables?.x, "new");
  const restored = await shell.exec('echo "$? | $x"', { state: result.state });
  assert.deepEqual([restored.stdout, restored.stderr, restored.exitCode], ["1 | new\n", "", 0]);
});

// Recorded GNU Bash 5.2.21, LC_ALL=C, without POSIX mode. `builtin`
// retains explicit body assignments, including writes equal to the prefix.
for (const [command, body, x, y, status] of [
  ["builtin eval", "x=final", "final", "before", 0],
  ["builtin eval", "x=new", "new", "before", 0],
  ["builtin eval", "x+=more", "oldmore", "before", 0],
  ["builtin eval", "x=final; unset x", undefined, "before", 0],
  ["builtin eval", "true; x=$y", "before", "before", 0],
  ["builtin eval", "x=final; y=$y", "final", "before", 0],
  ["builtin eval", "x=final y=$y", "final", "second", 0],
  ["builtin eval", "y=final", "old", "final", 0],
  ["builtin eval", "x=$y; y=last", "second", "last", 0],
  ["builtin eval", "export x=updated", "updated", "before", 0],
  ["builtin eval", "x=final; false", "final", "before", 1],
  ["builtin eval", ":", "old", "before", 0],
  ["builtin eval", "unset x", "old", "before", 0],
  ["builtin eval", "x=inner eval \"x=last\"", "old", "before", 0],
  ["builtin eval", "f(){ local x=inner; x=last; }; f", "old", "before", 0],
  ["builtin eval", "f(){ x=last; }; f", "old", "before", 0],
  ["builtin eval", "(x=last)", "old", "before", 0],
  ["builtin eval", "read x <<< final", "old", "before", 0],
  ["builtin source", "x=final", "final", "before", 0],
  ["builtin source", "x=final; return 7", "final", "before", 7],
  ["builtin source", ":", "old", "before", 0],
  ["builtin .", "x=final", "final", "before", 0],
  ["eval", "x=final", "old", "before", 0],
  ["command eval", "x=final", "old", "before", 0],
  ["source", "x=final", "old", "before", 0],
  ["command source", "x=final", "old", "before", 0],
] as const) {
  test(`builtin body prefix assignment: ${command}: ${body}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new TextEncoder().encode(body));
    const shell = new Shell({ fs, env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    t.after(() => shell.dispose());
    const invocation = command.endsWith("eval") ? `${command} '${body}'` : `${command} ./file`;

    const result = await shell.exec(`x=old; y=before; x=new y=second ${invocation}; status=$?; echo "$x|$y"; exit "$status"`, { onState() {} });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [`${x ?? ""}|${y}\n`, "", status]);
    assert.equal(result.state?.variables?.x, x);
    assert.equal(result.state?.variables?.y, y);
    const restored = await shell.exec('echo "$x|$y"', { state: result.state });
    assert.deepEqual([restored.stdout, restored.stderr, restored.exitCode], [`${x ?? ""}|${y}\n`, "", 0]);
  });
}

for (const [initial, body, declaration] of [
  ["x=old", "x=final", 'declare -- x="final"\n'],
  ["declare -i x=4", "x+=2", 'declare -i x="6"\n'],
  ["x=(old kept)", "x=final", 'declare -a x=([0]="final" [1]="kept")\n'],
  ["x=old; export x", "x=final", 'declare -x x="final"\n'],
] as const) {
  test(`builtin eval preserves caller binding with middleware: ${initial}`, async t => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
    shell.use(async (_context, next) => next());
    t.after(() => shell.dispose());

    const result = await shell.exec(`${initial}; y=before; x=new y=second builtin eval '${body}'; declare -p x y`);

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [
      declaration + 'declare -- y="before"\n', "", 0,
    ]);
  });
}

// Recorded GNU Bash 5.2.21, LC_ALL=C. `builtin` retains source's POSIX
// assignment behavior, while `command` suppresses it.
for (const [mode, command, body, value, status] of [
  ["set -o posix;", "source", "x=final", "final", 0],
  ["set -o posix;", ".", "x=final", "final", 0],
  ["set -o posix;", "command source", "x=final", "old", 0],
  ["set -o posix;", "builtin source", "x=final", "final", 0],
  ["set -o posix;", "builtin .", "x=final", "final", 0],
  ["set -o posix;", "source", ":", "new", 0],
  ["set -o posix;", "builtin source", ":", "new", 0],
  ["set -o posix;", "source", "return 7", "new", 7],
  ["set -o posix;", "source", "unset x", "old", 0],
  ["", "source", "x=final", "old", 0],
] as const) {
  test(`source prefix assignment: ${mode} ${command}: ${body}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new TextEncoder().encode(body));
    const shell = new Shell({ fs, env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    t.after(() => shell.dispose());

    const result = await shell.exec(`${mode} x=old; x=new ${command} ./file; status=$?; echo "$x"; exit "$status"`, { onState() {} });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [`${value}\n`, "", status]);
    assert.ok(result?.state?.variables);
    assert.equal(result.state?.variables?.x, value);
  });
}

// Recorded GNU Bash 5.2.21, LC_ALL=C. A forced source retains explicit
// writes, but an ordinary first command consumes its untouched prefixes.
for (const [body, x, y, status] of [
  ["y=final", "old", "final", 0],
  ["false", "old", "before", 1],
  [":", "new", "temporary", 0],
  ["x=final", "final", "before", 0],
  ["x=new", "new", "before", 0],
  ["unset x", "old", "temporary", 0],
  ["", "old", "before", 0],
  [":; y=final", "new", "final", 0],
  ["y=final; :", "old", "final", 0],
  ["true; x=final", "final", "before", 0],
  ["x=final; return 7", "final", "before", 7],
] as const) {
  for (const command of ["builtin source", "builtin ."]) {
    test(`forced source prefix cleanup: ${command}: ${body}`, async t => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/file", new TextEncoder().encode(body));
      const shell = new Shell({ fs, env: { LC_ALL: "C" } });
      shell.register(basicCommands().find(command => command.name === "echo")!);
      t.after(() => shell.dispose());

      const result = await shell.exec(`set -o posix; x=old; y=before; x=new y=temporary ${command} ./file`, { onState() {} });

      assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", status]);
      assert.equal(result.state?.variables?.x, x);
      assert.equal(result.state?.variables?.y, y);
      const restored = await shell.exec('echo "$x|$y"', { state: result.state });
      assert.deepEqual([restored.stdout, restored.stderr, restored.exitCode], [`${x}|${y}\n`, "", 0]);
    });
  }
}

test("forced source restores a single untouched prefix before the next body command", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode('y=final; echo "$x|$y"'));
  const shell = new Shell({ fs, env: { LC_ALL: "C" } });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  shell.use(async (_context, next) => next());
  t.after(() => shell.dispose());

  const result = await shell.exec('set -o posix; x=old; y=before; x=new builtin source ./file; echo "$x|$y"', { onState() {} });

  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["old|final\nold|final\n", "", 0]);
  assert.equal(result.state?.variables?.x, "old");
  assert.equal(result.state?.variables?.y, "final");
  assert.ok(!result.state?.exported?.includes("x"));
});

// `command exec` retains descriptors but suppresses POSIX assignment
// persistence; `builtin exec` retains neither.
for (const [mode, command, value, retained] of [
  ["set -o posix;", "exec", "new", true],
  ["set -o posix;", "command exec", "old", true],
  ["set -o posix;", "builtin exec", "old", false],
  ["", "exec", "old", true],
] as const) {
  test(`redirection-only exec prefix assignment: ${mode} ${command}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    t.after(() => shell.dispose());

    const result = await shell.exec(`${mode} x=old; x=new ${command} 3>log; status=$?; echo "$status:$x"; echo retained >&3`, { onState() {} });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [
      `0:${value}\n`, retained ? "" : "shell: line 1: 3: Bad file descriptor\n", retained ? 0 : 1,
    ]);
    assert.ok(result?.state?.variables);
    assert.equal(result.state?.variables?.x, value);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/log")), retained ? "retained\n" : "");
  });
}
