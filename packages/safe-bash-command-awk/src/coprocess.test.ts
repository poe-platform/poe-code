import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createAwkCommand, type AwkCommandsOptions } from "./index.js";

async function run(program: string, limits: AwkCommandsOptions = {}, flags: string[] = []) {
  const fs = createMemoryFuseFileSystem();
  const argumentValues = createCommandArguments([...flags, program]);
  const calls: string[] = [], input: string[] = [];
  let stdout = "", stderr = "", live = 0;
  const result = await createAwkCommand(limits).execute({
    command: "awk", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    async invoke(command, args, options) {
      assert.equal(command, "sh");
      assert.equal(args[0], "-c");
      const child = args[1]!;
      calls.push(child);
      live++;
      try {
        if (child === "producer") await options!.stdout!.write(new TextEncoder().encode("ready\n"));
        else {
          let pending = "";
          for await (const chunk of options!.stdin!) {
            const text = new TextDecoder().decode(chunk);
            input.push(text);
            if (child === "sort") pending += text;
            else await options!.stdout!.write(chunk);
          }
          if (child === "sort") await options!.stdout!.write(new TextEncoder().encode(pending.trimEnd().split("\n").sort().join("\n") + "\n"));
        }
        return { exitCode: child === "status" ? 7 : 0 };
      } finally { live--; }
    },
  } satisfies CommandContext);
  assert.equal(live, 0);
  return { stdout, stderr, exitCode: result.exitCode, calls, input, fs };
}

// Recorded GNU awk 5.2.1 results. Children run through the virtual invocation
// contract above; no native processes are needed by these tests.
test("coprocess exchanges share one child and directional close preserves EOF", async () => {
  const result = await run('BEGIN { c="cat"; print "one" |& c; print (c |& getline x),x; printf "%s\\n", "two" |& c; c |& getline; print $0,NR,FNR; print fflush(c); print close(c,"to"),close(c,"to"); print (c |& getline x),x; print close(c,"from"),close(c) }');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "1 one\ntwo 0 0\n0\n0 0\n0 one\n0 -1\n");
  assert.deepEqual(result.calls, ["cat"]);
  assert.deepEqual(result.input, ["one\n", "two\n"]);
});

test("closing coprocess input lets a child finish and retains all output", async () => {
  const result = await run('BEGIN { c="sort"; print "b" |& c; print "a" |& c; close(c,"to"); while ((c |& getline x)>0) print x; print close(c,"from") }');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "a\nb\n0\n");
  assert.deepEqual(result.calls, ["sort"]);
});

test("coprocess opens from getline and can reopen after full close", async () => {
  const result = await run('BEGIN { c="producer"; for(i=0;i<2;i++) { print (c |& getline x),x; print close(c,"from"),close(c,"to") } }');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "1 ready\n0 0\n1 ready\n0 0\n");
  assert.deepEqual(result.calls, ["producer", "producer"]);
});

test("ordinary pipes keep their output and child exit status", async () => {
  const result = await run('BEGIN { print "one" | "status"; print close("status"); print ("producer" | getline x),x; print close("producer") }');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "one\n7\n1 ready\n0\n");
});

test("coprocess close returns child status and command completion closes input", async () => {
  const result = await run('BEGIN { c="status"; print "one" |& c; c |& getline x; print close(c); print "two" |& "cat" }');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "7\n");
  assert.deepEqual(result.input, ["one\n", "two\n"]);
});

for (const direction of ["bad", ""]) test(`close rejects invalid direction ${JSON.stringify(direction)}`, async () => {
  const result = await run(`BEGIN { close("missing", "${direction}") }`);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /second argument.*to.*from/);
  assert.deepEqual(result.calls, []);
});

test("writing a half-closed coprocess fails without starting another child", async () => {
  const result = await run('BEGIN { c="cat"; print "one" |& c; c |& getline x; close(c,"to"); print "two" |& c }');
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /closed write end/);
  assert.deepEqual(result.calls, ["cat"]);
  assert.deepEqual(result.input, ["one\n"]);
});

test("coprocess counts once toward the shared open-pipe limit", async () => {
  const result = await run('BEGIN { c="cat"; print "one" |& c; c |& getline x; print x; print "two" |& "other" }', { maxGetlineFiles: 1 });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /open-pipe limit/);
  assert.equal(result.stdout, "one\n");
  assert.deepEqual(result.calls, ["cat"]);
});

test("pretty printing preserves both coprocess directions", async () => {
  const result = await run('BEGIN { c="cat"; print "one" |& c; c |& getline x; close(c) }', {}, ["--pretty-print=/program.awk"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const program = new TextDecoder().decode(await readFuseFile(result.fs, "/program.awk"));
  assert.equal(program.split("|&").length, 3);
  const replay = await run(program);
  assert.equal(replay.exitCode, 0, replay.stderr);
  assert.deepEqual(replay.input, ["one\n"]);
});

test("coprocess and ordinary pipes with the same command remain separate", async () => {
  const result = await run('BEGIN { c="producer"; c | getline x; c |& getline y; print x,y; close(c) }');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "ready ready\n");
  assert.deepEqual(result.calls, ["producer", "producer"]);
});

test("a closed coprocess read end rejects getline", async () => {
  const result = await run('BEGIN { c="producer"; c |& getline x; close(c,"from"); c |& getline x }');
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /closed read end/);
  assert.deepEqual(result.calls, ["producer"]);
});
