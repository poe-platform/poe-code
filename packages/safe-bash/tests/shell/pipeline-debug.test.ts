import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { basicCommands } from "../../src/commands/basic.js";

// Recorded GNU Bash output; reference commands are not run by these tests.
for (const [name, source, stdout] of [
  ["functrace keeps producer DEBUG output outside the pipe",
    `set -T; trap 'echo trace' DEBUG; echo data | { read x; echo "saw:$x"; }`,
    "trace\ntrace\ntrace\nsaw:data\n"],
  ["parent receives each simple stage event without functrace",
    `n=0; trap '((n+=1))' DEBUG; true | true; trap - DEBUG; echo "$n"`,
    "3\n"],
  ["lastpipe receives the producer's state after its own parent event",
    `shopt -s lastpipe; n=0; trap '((n+=1))' DEBUG; echo "$n" | read x; trap - DEBUG; echo "$x:$n"`,
    "1:3\n"],
  ["arithmetic and conditional stages retain child-only DEBUG dispatch",
    `trap 'echo trace' DEBUG; ((x=1)) | [[ a = a ]]; trap - DEBUG; echo "$x"`,
    "trace\n\n"],
  ["extdebug skips a producer without leaking its output",
    `shopt -s extdebug; trap 'trap - DEBUG; false' DEBUG; echo bad | { read x; echo "saw:$x"; }; echo "status:$?"`,
    "saw:\nstatus:0\n"],
] as const) {
  test(name, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

test("pipeline DEBUG runs before redirection and preserves the received file bytes", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec(`set -T; trap 'echo trace' DEBUG; echo data | { read x; echo "$x" > /received; }`);
  assert.equal(result.stdout, "trace\ntrace\ntrace\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/received")), "data\n");
});

test("each pipeline stage inherits state after its own parent DEBUG event", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec(`n=0; trap '((n+=1))' DEBUG; echo "$n" > /first | echo "$n" > /second; trap - DEBUG; echo "$n"`);
  assert.equal(result.stdout, "3\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/first")), "1\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/second")), "2\n");
});

test("a parent DEBUG exit stops pipeline preparation", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec(`trap 'exit 7' DEBUG; echo bad | true`);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 7);
});
