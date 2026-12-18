import assert from "node:assert/strict";
import { test } from "node:test";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

test("stdin compound parsing work grows linearly with completed body lines", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const admit = ParseBudget.prototype.admit;
  let work = 0;
  context.mock.method(ParseBudget.prototype, "admit", function (this: ParseBudget, units = 1) {
    work += units;
    return admit.call(this, units);
  });
  const counts: number[] = [];
  for (const lines of [64, 128, 256]) {
    work = 0;
    const result = await shell.exec("bash -s", { stdin: `if true; then\n${":\n".repeat(lines)}say OK\nfi\n` });
    assert.equal(result.stdout, "OK\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    counts.push(work);
  }
  assert.ok(counts[1]! <= counts[0]! * 2.2, `parse work: ${counts.join(", ")}`);
  assert.ok(counts[2]! <= counts[1]! * 2.2, `parse work: ${counts.join(", ")}`);
});

for (const [name, source, stdout] of [
  ["nested lists", "if true; then\nfor x in one two; do\n{\nsay $x\n}\ndone\nelse\nsay wrong\nfi\n", "one\ntwo\n"],
  ["completed branches", "if false; then\nsay wrong\nelif true; then\nsay right\nelse\nsay wrong\nfi\n", "right\n"],
  ["case clauses", "case x in\na)\nsay wrong\n;;\nx)\nsay right\n;;\nesac\n", "right\n"],
  ["function and heredoc", "f() {\nsay before\npass <<END\none\ntwo\nEND\nsay after\n}\nf\n", "before\none\ntwo\nafter\n"],
  ["multiline words and substitutions", "if true; then\nsay before\nsay 'one\ntwo'\nsay \"$(say three\nsay four)\"\nsay after\nfi\n", "before\none\ntwo\nthree\nfour\nafter\n"],
  ["continued pipelines", "if true; then\nsay before\nfalse ||\nsay yes |\npass\nsay after\nfi\n", "before\nyes\nafter\n"],
  ["blank and comment lines", "if true; then\n\n# before\nsay yes\n\n# after\nfi\n", "yes\n"],
  ["unterminated final line", "if true; then\nsay yes\nfi", "yes\n"],
] as const) {
  test(`stdin checkpoints preserve ${name}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec("bash -s", { stdin: source });
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

test("stdin executes each complete unit before reading again and shares input with read", async context => {
  const { shell, commands } = setup();
  context.after(() => shell.dispose());
  let completed = 0;
  commands.register({ name: "mark", execute() { completed++; return { exitCode: 0 }; } });
  const encoder = new TextEncoder();
  async function* input(): AsyncGenerator<Uint8Array> {
    yield encoder.encode("mark\n");
    assert.equal(completed, 1);
    yield encoder.encode("if true; then\nmark\nread -r value\nsay \"$value\"\n");
    assert.equal(completed, 1, "unfinished units must not execute");
    yield encoder.encode("fi\n");
    assert.equal(completed, 2, "read must own the next line");
    yield encoder.encode("payload\n");
    yield encoder.encode("say after\n");
  }
  const result = await shell.exec("bash -s", { stdin: input() });
  assert.equal(result.stdout, "payload\nafter\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

for (const ending of [")\nfi\n", ""]) {
  test(`stdin rejects incomplete or invalid units without running cached commands: ${JSON.stringify(ending)}`, async context => {
    const { shell, commands } = setup();
    context.after(() => shell.dispose());
    let completed = 0;
    commands.register({ name: "mark", execute() { completed++; return { exitCode: 0 }; } });
    const result = await shell.exec("bash -s", { stdin: `mark\nif true; then\nmark\n${ending}` });
    assert.equal(completed, 1);
    assert.equal(result.exitCode, 2);
    assert.ok(result.stderr.includes("line 4:"), result.stderr);
  });
}

test("stdin checkpoints retain alias expansion and reset between units", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec("bash -s", { stdin: [
    "shopt -s expand_aliases",
    "alias mark='say first'",
    "if true; then", "mark", "mark", "fi",
    "alias mark='say second'",
    "if true; then", "mark", "fi",
    "alias begin='if true; then'",
    "begin", "mark", "fi", "",
  ].join("\n") });
  assert.equal(result.stdout, "first\nfirst\nsecond\nsecond\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("stdin checkpoints preserve function printing and line numbers", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const source = 'if true; then\nf() {\nsay "$LINENO"\npass <<END\nvalue\nEND\n}\nfi\ndeclare -f f\nf\n';
  const direct = await shell.exec(source);
  const streamed = await shell.exec("bash -s", { stdin: source });
  assert.equal(streamed.stdout, direct.stdout);
  assert.equal(streamed.stderr, "");
  assert.equal(streamed.exitCode, 0);
});


test("stdin checkpoints retain parsing limits and cancellation", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const source = `if true; then\n${":\n".repeat(32)}say unreachable\nfi\n`;
  await assert.rejects(shell.exec("bash -s", { stdin: source, limits: { maxParseUnits: 256 } }),
    error => error instanceof ShellLimitError && error.limit === "maxParseUnits");
  const controller = new AbortController();
  const reason = new Error("stop pending unit");
  async function* input(): AsyncGenerator<Uint8Array> {
    yield new TextEncoder().encode("if true; then\n:\n:\n");
    controller.abort(reason);
    yield new TextEncoder().encode("fi\n");
  }
  await assert.rejects(shell.exec("bash -s", { stdin: input(), signal: controller.signal }), error => error === reason);
});
