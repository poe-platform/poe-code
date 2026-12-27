import assert from "node:assert/strict";
import test from "node:test";
import { getEventListeners } from "node:events";
import { setImmediate } from "node:timers/promises";
import type { CommandContext } from "safe-bash-contracts";
import { createUnaliasCommand } from "./index.js";

for (const args of [[], ["--help"], ["-x"], ["missing", "a"]]) {
  for (const fail of [false, true]) {
    test(`unalias preserves delayed output ${fail ? "failure" : "completion"} for ${JSON.stringify(args)}`, async () => {
      const aliases = new Map([["a", "old"]]);
      const controller = new AbortController();
      const pending = Promise.withResolvers<void>();
      const failure = new Error("sink failure");
      const sink = { write() { return pending.promise; } };
      const context = { args, signal: controller.signal, stdout: sink, stderr: sink } as CommandContext;
      const task = Promise.resolve(createUnaliasCommand({ aliases }).execute(context));
      if (fail) {
        const rejected = assert.rejects(task, error => error === failure);
        pending.reject(failure);
        await rejected;
        assert.deepEqual([...aliases], [["a", "old"]]);
      } else {
        pending.resolve();
        assert.equal((await task).exitCode, args[0] === "missing" ? 1 : 2);
        assert.deepEqual([...aliases], args[0] === "missing" ? [] : [["a", "old"]]);
      }
      assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    });
  }
}

for (const args of [[], ["--help"], ["-x"], ["missing"], ["missing", "a", "another"], ["x".repeat(32_768)]]) {
  for (const fail of [false, true]) {
    test(`unalias cancels pending output for ${JSON.stringify(args).slice(0, 80)} with late ${fail ? "failure" : "completion"}`, async () => {
      const aliases = new Map([["a", "old"], ["b", "keep"]]);
      const initial = [...aliases];
      const controller = new AbortController();
      const reason = { cancelled: true };
      const started = Promise.withResolvers<void>();
      const pending = Promise.withResolvers<void>();
      const chunks: Uint8Array[] = [];
      const sink = { write(bytes: Uint8Array) {
        chunks.push(bytes);
        started.resolve();
        return pending.promise;
      } };
      const context = { args, signal: controller.signal, stdout: sink, stderr: sink } as CommandContext;
      let outcome: unknown = "pending";
      const task = Promise.resolve(createUnaliasCommand({ aliases }).execute(context))
        .then(value => { outcome = value; }, error => { outcome = error; });
      await started.promise;
      const retained = chunks[0]!.slice();
      try {
        controller.abort(reason);
        await setImmediate();
        assert.equal(outcome, reason);
        assert.equal(chunks.length, 1);
        assert.deepEqual([...aliases], initial);
        assert.deepEqual(chunks[0], retained);
        assert.equal(getEventListeners(controller.signal, "abort").length, 0);
      } finally {
        if (fail) pending.reject(new Error("late sink failure"));
        else pending.resolve();
        await task;
        await setImmediate();
      }
      assert.equal(outcome, reason);
      assert.equal(chunks.length, 1);
      assert.deepEqual([...aliases], initial);
      assert.deepEqual(chunks[0], retained);
    });
  }

  test(`unalias rejects pre-aborted output for ${JSON.stringify(args).slice(0, 80)}`, async () => {
    const aliases = new Map([["a", "old"]]);
    const reason = { cancelled: true };
    const sink = { write() { assert.fail("unexpected output"); } };
    const context = { args, signal: AbortSignal.abort(reason), stdout: sink, stderr: sink } as CommandContext;
    await assert.rejects(async () => createUnaliasCommand({ aliases }).execute(context), error => error === reason);
    assert.deepEqual([...aliases], [["a", "old"]]);
  });
}

for (const args of [["-a"], ["a"], [], ["--help"], ["-x"], ["missing", "a"]]) {
  test(`unalias checks the owning budget before effects for ${JSON.stringify(args)}`, async () => {
    const aliases = new Map([["a", "old"], ["b", "keep"]]);
    const initial = [...aliases];
    const reason = { budget: true };
    let stdoutCalls = 0;
    let stderrCalls = 0;
    const context = { args, signal: new AbortController().signal,
      checkBudget() { throw reason; },
      stdout: { write() { stdoutCalls++; } },
      stderr: { write() { stderrCalls++; } },
    } as CommandContext;
    await assert.rejects(async () => createUnaliasCommand({ aliases }).execute(context), error => error === reason);
    assert.equal(stdoutCalls, 0);
    assert.equal(stderrCalls, 0);
    assert.deepEqual([...aliases], initial);
  });

  test(`unalias preserves admitted execution for ${JSON.stringify(args)}`, async () => {
    const aliases = new Map([["a", "old"], ["b", "keep"]]);
    let stdout = "";
    let stderr = "";
    const context = { args, signal: new AbortController().signal,
      checkBudget() {},
      stdout: { write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as CommandContext;
    const result = await createUnaliasCommand({ aliases }).execute(context);
    const controlAliases = new Map([["a", "old"], ["b", "keep"]]);
    let controlStdout = "";
    let controlStderr = "";
    const { checkBudget: ignoredCheckBudget, ...withoutBudget } = context;
    const controlResult = await createUnaliasCommand({ aliases: controlAliases }).execute({ ...withoutBudget,
      stdout: { write(bytes: Uint8Array) { controlStdout += new TextDecoder().decode(bytes); } },
      stderr: { write(bytes: Uint8Array) { controlStderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual(result, controlResult);
    assert.equal(stdout, controlStdout);
    assert.equal(stderr, controlStderr);
    assert.deepEqual([...aliases], [...controlAliases]);
  });
}

for (const populated of [false, true]) {
  test(`unalias with no arguments preserves usage with ${populated ? "a populated" : "an empty"} alias map`, async () => {
    const aliases = new Map(populated ? [["a", "old"]] : []);
    const initial = [...aliases];
    let stdout = "";
    let stderr = "";
    const context = { args: [], signal: new AbortController().signal,
      stdout: { write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as CommandContext;
    assert.equal((await createUnaliasCommand({ aliases }).execute(context)).exitCode, 2);
    assert.equal(stdout, "");
    assert.equal(stderr, "unalias: usage: unalias [-a] name [name ...]\n");
    assert.deepEqual([...aliases], initial);
  });

  test(`unalias with no arguments rejects cancellation before output with ${populated ? "a populated" : "an empty"} alias map`, async () => {
    const aliases = new Map(populated ? [["a", "old"]] : []);
    const initial = [...aliases];
    const reason = { cancelled: true };
    let stdoutCalls = 0;
    let stderrCalls = 0;
    const context = { args: [], signal: AbortSignal.abort(reason),
      stdout: { write() { stdoutCalls++; } },
      stderr: { write() { stderrCalls++; } },
    } as CommandContext;
    await assert.rejects(async () => createUnaliasCommand({ aliases }).execute(context), error => error === reason);
    assert.equal(stdoutCalls, 0);
    assert.equal(stderrCalls, 0);
    assert.deepEqual([...aliases], initial);
  });
}

// GNU Bash 5.2.21, without the shell's invocation/location prefix.
for (const args of [["-x"], ["-ax"], ["-xa"], ["-a", "-x"], ["-axy"], ["--bad"]]) {
  test(`unalias diagnoses the first invalid flag in ${args.join(" ")}`, async () => {
    let stdout = "";
    let stderr = "";
    const aliases = new Map([["a", "old"], ["b", "keep"]]);
    const command = createUnaliasCommand({ aliases });
    const context = { args, signal: new AbortController().signal,
      stdout: { write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as CommandContext;
    assert.equal((await command.execute(context)).exitCode, 2);
    assert.equal(stdout, "");
    assert.equal(stderr, `unalias: -${args[0] === "--bad" ? "-" : "x"}: invalid option\nunalias: usage: unalias [-a] name [name ...]\n`);
    assert.deepEqual([...aliases], [["a", "old"], ["b", "keep"]]);
  });
}

for (const args of [["-a"], ["-aa"], ["-a", "-a"]]) {
  test(`unalias clears aliases with ${args.join(" ")}`, async () => {
    let stderr = "";
    const aliases = new Map([["a", "old"]]);
    const command = createUnaliasCommand({ aliases });
    const context = { args, signal: new AbortController().signal,
      stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as CommandContext;
    assert.equal((await command.execute(context)).exitCode, 0);
    assert.equal(stderr, "");
    assert.equal(aliases.size, 0);
  });
}

test("unalias treats flags after -- as alias names", async () => {
  let stderr = "";
  const aliases = new Map([["-x", "old"], ["a", "keep"]]);
  const command = createUnaliasCommand({ aliases });
  const context = { args: ["--", "-x"], signal: new AbortController().signal,
    stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
  } as CommandContext;
  assert.equal((await command.execute(context)).exitCode, 0);
  assert.equal(stderr, "");
  assert.deepEqual([...aliases], [["a", "keep"]]);
});

test("unalias checks argument admission before clearing the table", async () => {
  const aliases = new Map([["a", "old"]]);
  const command = createUnaliasCommand({ aliases, limits: { maxArgumentBytes: 1 } });
  const context = { args: ["-a"], signal: new AbortController().signal } as CommandContext;
  await assert.rejects(async () => command.execute(context), /argument limit/);
  assert.deepEqual([...aliases], [["a", "old"]]);
});

test("unalias removes requested definitions and diagnoses missing ones", async () => {
  let stderr = "";
  const aliases = new Map([["a", "old"], ["b", "keep"]]);
  const command = createUnaliasCommand({ aliases });
  const context = { args: ["missing", "a"], signal: new AbortController().signal,
    stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
  } as CommandContext;
  assert.equal((await command.execute(context)).exitCode, 1);
  assert.equal(stderr, "unalias: missing: not found\n");
  assert.deepEqual([...aliases], [["b", "keep"]]);
});

// Recorded from GNU Bash 5.2.21: help goes to stdout and returns status 2.
for (const args of [["--help"], ["-a", "--help"]]) {
  test(`unalias ${args.join(" ")} prints builtin help without removing aliases`, async () => {
    const aliases = new Map([["a", "old"], ["--help", "keep"]]);
    let stdout = "";
    let stderr = "";
    const context = { args, signal: new AbortController().signal,
      stdout: { write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as CommandContext;
    assert.equal((await createUnaliasCommand({ aliases }).execute(context)).exitCode, 2);
    assert.equal(stdout, "unalias: unalias [-a] name [name ...]\n"
      + "    Remove each NAME from the list of defined aliases.\n    \n"
      + "    Options:\n      -a\tremove all alias definitions\n    \n"
      + "    Return success unless a NAME is not an existing alias.\n");
    assert.equal(stderr, "");
    assert.deepEqual([...aliases], [["a", "old"], ["--help", "keep"]]);
  });
}

for (const args of [["--", "--help"], ["a", "--help"], ["-a"]]) {
  test(`unalias ${args.join(" ")} still removes aliases`, async () => {
    const aliases = new Map([["a", "old"], ["--help", "keep"]]);
    let stdout = "";
    let stderr = "";
    const context = { args, signal: new AbortController().signal,
      stdout: { write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    } as CommandContext;
    assert.equal((await createUnaliasCommand({ aliases }).execute(context)).exitCode, 0);
    assert.equal(stdout, "");
    assert.equal(stderr, "");
    assert.deepEqual([...aliases], args[0] === "--" ? [["a", "old"]] : []);
  });
}

test("unalias help respects argument limits and cancellation", async () => {
  const aliases = new Map([["a", "old"]]);
  const context = { args: ["--help"], signal: new AbortController().signal } as CommandContext;
  await assert.rejects(async () => createUnaliasCommand({ aliases, limits: { maxArgumentBytes: 5 } }).execute(context), /argument limit/);
  const reason = new Error("cancelled");
  await assert.rejects(async () => createUnaliasCommand({ aliases }).execute({ ...context, signal: AbortSignal.abort(reason) }), reason);
  assert.deepEqual([...aliases], [["a", "old"]]);
});
