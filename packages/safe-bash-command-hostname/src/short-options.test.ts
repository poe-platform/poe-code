import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, type CommandContext } from "safe-bash-contracts";
import { createHostnameCommand } from "./index.js";

function invocation(args: string[]) {
  const output = { stdout: "", stderr: "" };
  const context: CommandContext = {
    command: "hostname", args, cwd: "/", env: {},
    fs: new Proxy(createMemoryFuseFileSystem(), {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver);
        if (typeof value === "function") return () => assert.fail("informational options must not call the filesystem");
        return value;
      },
    }),
    signal: new AbortController().signal,
    stdin: createBytePipe().readable,
    stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, output };
}

for (const flag of ["V", "h", "?"]) {
  test(`hostname recognizes clustered -${flag} before filesystem access or mutation`, async () => {
    const command = createHostnameCommand({ allowSet: true });
    const standalone = invocation([`-${flag}`]);
    assert.deepEqual(await command.execute(standalone.context), { exitCode: 0 });
    assert.ok(standalone.output.stdout.startsWith(flag === "V" ? "hostname (" : "Usage: hostname "));
    assert.equal(standalone.output.stderr, "");
    for (const args of [[`-s${flag}`], [`-s${flag}`, "changed"], ["-F", "/missing", `-s${flag}`], [`-y${flag}`, "changed"]]) {
      const { context, output } = invocation(args);
      assert.deepEqual(await command.execute(context), { exitCode: 0 });
      assert.deepEqual(output, standalone.output);
      // NIS state is stored in memory, so checking filesystem calls alone is insufficient.
      assert.deepEqual(await command.execute({ ...context, args: ["-y"] }), { exitCode: 0 });
      assert.equal(output.stdout, standalone.output.stdout + "(none)\n");
    }
  });

  test(`hostname admits all argument bytes before clustered -${flag}`, async () => {
    for (const args of [[`-s${flag}`], [`-s${flag}`, "changed"]]) {
      const { context, output } = invocation(args);
      assert.deepEqual(await createHostnameCommand({ limits: { maxArgumentBytes: args.join("").length - 1 } }).execute(context), { exitCode: 1 });
      assert.deepEqual(output, { stdout: "", stderr: "hostname: argument budget exceeded\n" });
    }
  });

  test(`hostname clustered -${flag} awaits output and propagates sink failure`, async () => {
    const { context } = invocation([`-s${flag}`, "changed"]);
    let enter!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    let rejectWrite!: (reason: Error) => void;
    const write = new Promise<void>((_resolve, reject) => { rejectWrite = reject; });
    let completed = false;
    const result = Promise.resolve(createHostnameCommand({ allowSet: true }).execute({ ...context,
      stdout: { async write() { enter(); await write; } },
    })).finally(() => { completed = true; });
    await entered;
    assert.equal(completed, false);
    const error = Object.assign(new Error("output budget exceeded"), { name: "BudgetExceededError" });
    rejectWrite(error);
    await assert.rejects(result, value => value === error);
  });
}

test("hostname retains ordinary clusters and rejects unknown letters", async () => {
  const { context, output } = invocation(["-sf"]);
  assert.deepEqual(await createHostnameCommand().execute({ ...context, fs: createMemoryFuseFileSystem() }), { exitCode: 0 });
  assert.deepEqual(output, { stdout: "sandbox.vfs.local\n", stderr: "" });
  for (const arg of ["-sZ", "-sZh"]) {
    const rejected = invocation([arg]);
    assert.deepEqual(await createHostnameCommand().execute(rejected.context), { exitCode: 1 });
    assert.deepEqual(rejected.output, { stdout: "", stderr: "hostname: invalid option -- 'Z'\n" });
  }
});
