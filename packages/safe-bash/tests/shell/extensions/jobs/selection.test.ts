import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../../../src/shell/shell.js";
import { basicCommands } from "../../../../src/commands/basic.js";

function fixture(context: TestContext) {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true });
  for (const command of basicCommands()) shell.register(command);
  const session = shell.createSession();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  for (const name of ["alpha", "alpine", "beta"]) shell.register({ name, async execute(invocation) {
    let abort!: () => void;
    const aborted = new Promise<void>(resolve => { abort = resolve; });
    invocation.signal.addEventListener("abort", abort, { once: true });
    try {
      if (!invocation.signal.aborted) await Promise.race([gate, aborted]);
      invocation.signal.throwIfAborted();
    } finally { invocation.signal.removeEventListener("abort", abort); }
    return { exitCode: name === "beta" ? 7 : 0 };
  } });
  context.after(async () => {
    release();
    try { await session.exec("wait"); } finally { await shell.dispose(); }
  });
  return { shell, session, release };
}

// Bash 5.2 recorded behavior; native process IDs are replaced by virtual IDs.
test("jobs selects unique prefixes, substrings, numeric, current and previous jobs", async context => {
  const { session } = fixture(context);
  await session.exec("alpha first & beta second &");
  const result = await session.exec("jobs -p %al %?second %1 %% %+ %-");
  assert.equal(result.stdout, "1001\n1002\n1001\n1002\n1002\n1001\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal((await session.exec('printf "%s" "$(jobs -p %?second)"')).stdout, "1002");
});

test("jobs selects the sole job as both current and previous in the current shell", async context => {
  const { session } = fixture(context);
  await session.exec("alpha &");
  const result = await session.exec("jobs %-; jobs -p %- %+ %1 %al; { jobs -p %-; }");
  assert.equal(result.stdout, "[1]+  Running                 alpha &\n" + "1001\n".repeat(5));
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

for (const source of ["(jobs)", "(jobs -p)", "(jobs -l)", "(jobs -n)", 'jobs -p & wait "$!"', 'echo "$( (jobs -p) )"']) {
  test(`subshell jobs do not list parent jobs: ${source}`, async context => {
    const { session } = fixture(context);
    await session.exec("alpha &");
    const result = await session.exec(source);
    assert.equal(result.stdout, source.startsWith("echo") ? "\n" : "");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

test("subshells inherit the latest PID without acquiring the parent's jobs", async context => {
  const { session, release } = fixture(context);
  await session.exec("alpha &");
  const result = await session.exec('(echo "$!"; jobs -p); { jobs -p; }; echo "$!"');
  assert.equal(result.stdout, "1001\n1001\n1001\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  const selected = await session.exec("(jobs -p %1)");
  assert.equal(selected.stdout, "");
  assert.equal(selected.stderr, "shell: line 1: jobs: %1: no such job\n");
  assert.equal(selected.exitCode, 1);
  release();
  assert.equal((await session.exec('wait "$!"')).exitCode, 0);
});

for (const count of [1, 2]) test(`wait selects the previous job with ${count} listed jobs`, async context => {
  const { session, release } = fixture(context);
  await session.exec(count === 1 ? "beta &" : "alpha & beta &");
  release();
  const result = await session.exec("wait %-");
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, count === 1 ? 7 : 0);
  if (count === 2) {
    const remaining = await session.exec("jobs -p %- %+; wait %-");
    assert.equal(remaining.stdout, "1002\n1002\n");
    assert.equal(remaining.stderr, "");
    assert.equal(remaining.exitCode, 7);
  }
  const empty = await session.exec("jobs %-; wait %-");
  assert.equal(empty.stdout, "");
  assert.equal(empty.stderr, "shell: line 1: jobs: %-: no such job\nshell: line 1: wait: `%-': no such job\n");
  assert.equal(empty.exitCode, 127);
});

test("job listing combines format and state options with last-in-group precedence", async context => {
  const { session } = fixture(context);
  await session.exec("alpha &");
  const result = await session.exec("jobs -pr; jobs -r -p; jobs -ps; jobs -srp; jobs -rsp; jobs -lp; jobs -pl");
  assert.equal(result.stdout, "1001\n1001\n1001\n1001\n[1]+ 1001 Running                 alpha &\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("jobs -n reports changes once across turns without consuming wait status", async context => {
  const { session, release } = fixture(context);
  await session.exec("beta &");
  assert.equal((await session.exec("jobs -p; jobs -pn; jobs -n")).stdout,
    "1001\n[1]+  Running                 beta &\n");
  release();
  await new Promise<void>(resolve => setImmediate(resolve));
  const changed = await session.exec("jobs -n; jobs -n");
  assert.equal(changed.stdout, "[1]+  Done                    beta\n");
  assert.equal(changed.stderr, "");
  assert.equal(changed.exitCode, 0);
  assert.equal((await session.exec("wait %beta")).exitCode, 7);
});

test("ambiguous selections diagnose without signalling or disowning either job", async context => {
  const { session } = fixture(context);
  await session.exec("alpha & alpine &");
  for (const [command, exitCode, stderr] of [
    ["jobs -p %al", 1, "jobs: al: ambiguous job spec\nshell: line 1: jobs: %al: no such job"],
    ["wait %al", 127, "wait: al: ambiguous job spec"],
    ["wait -n %al", 127, "wait: al: ambiguous job spec"],
    ["kill -0 %al", 1, "kill: al: ambiguous job spec"],
    ["disown %al", 1, "disown: al: ambiguous job spec\nshell: line 1: disown: %al: no such job"],
  ] as const) {
    const result = await session.exec(command);
    assert.equal(result.exitCode, exitCode, command);
    assert.equal(result.stdout, "", command);
    assert.equal(result.stderr, `shell: line 1: ${stderr}\n`, command);
  }
  assert.equal((await session.exec("jobs -p")).stdout, "1001\n1002\n");
});

test("kill, wait and disown share textual job selection", async context => {
  const { session, release } = fixture(context);
  await session.exec("alpha first & beta second &");
  assert.equal((await session.exec("kill %?first")).exitCode, 0);
  assert.equal((await session.exec("wait %alpha")).exitCode, 143);
  release();
  assert.equal((await session.exec("wait -n %?second")).exitCode, 7);
  await session.exec("alpha third &");
  const result = await session.exec("disown %?third; jobs -p");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "");
});

test("jobs -x substitutes specs and preserves literal arguments, effects and status", async context => {
  const { session } = fixture(context);
  await session.exec("alpha &");
  const result = await session.exec("jobs -x printf '<%s>\\n' %al %missing 'a b' '' '$(echo unsafe)' \"a'b\"; jobs -x false");
  assert.equal(result.stdout, "<1001>\n<%missing>\n<a b>\n<>\n<$(echo unsafe)>\n<a'b>\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 1);
  const effects = await session.exec("change() { selected=$1; }; jobs -xn change %?alpha; printf '%s' \"$selected\"");
  assert.equal(effects.stdout, "1001");
  assert.equal(effects.stderr, "");
  assert.equal(effects.exitCode, 0);
  assert.equal((await session.exec("jobs -x")).exitCode, 0);
});

test("jobs -x leaves ambiguous specs literal and diagnoses them", async context => {
  const { session } = fixture(context);
  await session.exec("alpha & alpine &");
  const result = await session.exec("jobs -x printf '%s' %al");
  assert.equal(result.stdout, "%al");
  assert.equal(result.stderr, "shell: line 1: jobs: al: ambiguous job spec\n");
  assert.equal(result.exitCode, 0);
});

test("missing job and invalid option retain failure statuses", async context => {
  const { session } = fixture(context);
  const missing = await session.exec("jobs -p %missing");
  assert.equal(missing.stdout, "");
  assert.equal(missing.stderr, "shell: line 1: jobs: %missing: no such job\n");
  assert.equal(missing.exitCode, 1);
  assert.equal((await session.exec("jobs -z")).exitCode, 2);
});

test("jobs -n in a subshell does not list or notify the parent's jobs", async context => {
  const { session } = fixture(context);
  await session.exec("alpha &");
  assert.equal((await session.exec('(jobs -n); jobs -n; (jobs -n)')).stdout,
    "[1]+  Running                 alpha &\n");
});

test("jobs -x preserves non-UTF-8 argument bytes", async context => {
  const { session } = fixture(context);
  const result = await session.exec("jobs -x printf '%s' \"$(printf '\\377')\"");
  assert.deepEqual(result.stdoutBytes, new Uint8Array([255]));
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("jobs -x retains evaluator resource limits", async context => {
  const { shell } = fixture(context);
  await assert.rejects(shell.exec("jobs -x printf '%s' oversized", { limits: { maxOutputBytes: 2 } }),
    { name: "ShellLimitError", limit: "maxOutputBytes" });
});

for (const completed of [false, true]) test(`jobs traverses children once per listing of ${completed ? "completed" : "running"} jobs`, async context => {
  const { session, release } = fixture(context);
  const count = 32;
  const repetitions = 3;
  await session.exec(`for i in {1..${count}}; do alpha & done`);
  if (completed) {
    release();
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  let visited = 0;
  const iterate = Map.prototype[Symbol.iterator];
  Map.prototype[Symbol.iterator] = function* (this: Map<unknown, { jobId?: number }>) {
    const children = this.size === count && this.values().next().value?.jobId !== undefined;
    for (const entry of iterate.call(this)) {
      if (children) visited++;
      yield entry;
    }
    return undefined;
  };
  let result;
  try { result = await session.exec("jobs -p; ".repeat(repetitions)); }
  finally { Map.prototype[Symbol.iterator] = iterate; }
  assert.equal(result.stdout, Array.from({ length: count }, (_, index) => `${1001 + index}\n`).join("").repeat(repetitions));
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.ok(visited <= count * repetitions, `visited ${visited} child entries for ${count * repetitions} output lines`);
});

test("jobs preserves listing order, markers and repeated operands without subshell listings", async context => {
  const { session } = fixture(context);
  await session.exec("alpha first & beta second & alpha third &");
  const listing = "[1]  1001 Running                 alpha first &\n"
    + "[2]- 1002 Running                 beta second &\n"
    + "[3]+ 1003 Running                 alpha third &\n";
  const result = await session.exec("jobs -l; (jobs -l); jobs -l %3 %1 %3");
  assert.equal(result.stdout, listing
    + "[3]+ 1003 Running                 alpha third &\n"
    + "[1]  1001 Running                 alpha first &\n"
    + "[3]+ 1003 Running                 alpha third &\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});
