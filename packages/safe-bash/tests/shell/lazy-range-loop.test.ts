import assert from "node:assert/strict";
import { test } from "node:test";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

for (const range of ["log{1..20000}.txt", "log{20000..1}.txt"]) {
  test(`breaking ${range} retains only consumed terms`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`for f in ${range}; do read -r x; say "$f $x"; break; done`, {
      stdin: "ok\n",
      limits: { maxExpansionBytes: 256 * 1024 },
    });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, range.includes("{1..") ? "log1.txt ok\n" : "log20000.txt ok\n", ""]);
  });
}

for (const descending of [false, true]) test(`numeric loops consume every term, descending=${descending}`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const start = descending ? 129 : -1;
  const end = descending ? -1 : 129;
  const result = await shell.exec(`for f in é{${start}..${end}..-1}尾; do say "$f"; continue; say unreachable; done`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0,
    Array.from({ length: 131 }, (_, index) => `é${start + (descending ? -index : index)}尾\n`).join(""), ""]);
});

for (const [limits, limit] of [
  [{ maxExpansionFields: 19999 }, "maxExpansionFields"],
  [{ maxExpansionBytes: 239999 }, "maxExpansionBytes"],
] as const) test(`numeric loop preflights ${limit} before its first body`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  let calls = 0;
  shell.register({ name: "observe", execute() { calls++; return { exitCode: 0 }; } });
  await assert.rejects(shell.exec("for f in log{1..20000}.txt; do observe; break; done", { limits }),
    error => error instanceof ShellLimitError && error.limit === limit);
  assert.equal(calls, 0);
});

test("loop word substitutions finish before the first iteration", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('for f in {1..3}$(err expanded; say x); do say "$f"; break; done');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "1x\n", "expanded\nexpanded\nexpanded\n"]);
});

for (const [source, expected] of [
  ['set +B; for f in log{1..3}.txt; do say "$f"; done', "log{1..3}.txt\n"],
  ['for f in "log{1..3}.txt"; do say "$f"; done', "log{1..3}.txt\n"],
  ['for f in {03..01}; do say "$f"; done', "03\n02\n01\n"],
  ['for f in {5..1..2}; do say "$f"; done', "5\n3\n1\n"],
  ['for f in before {1..3} after; do say "$f"; done', "before\n1\n2\n3\nafter\n"],
] as const) test(`range loop preserves expansion semantics: ${source}`, async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(source);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
});

test("numeric loop traces keep the original range spelling", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('set -x; for f in log{1..2}.txt; do say "$f"; done');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "log1.txt\nlog2.txt\n",
    '+ for f in log{1..2}.txt\n+ say log1.txt\n+ for f in log{1..2}.txt\n+ say log2.txt\n']);
});

test("numeric loop cancellation preserves the caller's reason", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = new Error("stop range loop");
  let calls = 0;
  shell.register({ name: "observe", execute() { if (++calls === 2) controller.abort(reason); return { exitCode: 0 }; } });
  await assert.rejects(shell.exec("for f in {1..20000}; do observe; done", { signal: controller.signal }), error => error === reason);
  assert.equal(calls, 2);
});

test("numeric loop extension events precede assignment and retain original spelling", async context => {
  const observed: string[] = [];
  const { shell } = setup({ extensions: [{
    name: "observe-range",
    create: () => ({
      builtins: [],
      event(event, command) {
        if (event === "command" && command.command.startsWith("for ")) {
          observed.push(`${command.command}: ${command.variable("f")}`);
        }
      },
    }),
  }] });
  context.after(() => shell.dispose());
  const result = await shell.exec('for f in log{2..1}.txt; do say "$f"; done');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "log2.txt\nlog1.txt\n", ""]);
  assert.deepEqual(observed, ["for f in log{2..1}.txt: undefined", "for f in log{2..1}.txt: log2.txt"]);
});

test("numeric ranges with pathname patterns finish globbing before loop effects", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(': > log1-a; : > log2-a; for f in log{1..2}-*; do : > log2-b; say "$f"; done');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "log1-a\nlog2-a\n", ""]);
});
