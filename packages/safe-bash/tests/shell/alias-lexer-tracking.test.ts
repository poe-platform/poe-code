import assert from "node:assert/strict";
import { test } from "node:test";
import { captureShellSyntax, parseShellUnit } from "../../src/shell/parser.js";
import { ParseBudget } from "../../src/shell/parse-budget.js";
import { setup } from "./helpers.js";

for (const expand of [false, true]) {
  test(`unused aliases do not record a lexer per word before expansion (expand=${expand})`, context => {
    const source = "false && : " + "arg ".repeat(128) + (expand ? "; spare ok" : "");
    const original = WeakMap.prototype.set;
    let stores = 0;
    context.mock.method(WeakMap.prototype, "set", function (this: WeakMap<object, unknown>, key: object, value: unknown) {
      if ("kind" in key && key.kind === "word" && "value" in key && key.value === "arg"
        && value && typeof value === "object" && "source" in value && value.source === source) stores++;
      return original.call(this, key, value);
    });
    const { script } = parseShellUnit(source, 0, false, new ParseBudget(10000), undefined, undefined, false, undefined,
      new Map([["spare", "echo active"]]));
    assert.equal(stores, 0);
    if (expand) {
      const command = script.lists.at(-1)!.pipelines[0]!.commands[0]!;
      assert.equal(command.kind, "simple");
      if (command.kind === "simple") assert.deepEqual(command.words.map(word => word.plain), ["echo", "active", "ok"]);
    }
  });
}

test("a skipped conditional still expands the final alias", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec("shopt -s expand_aliases\nalias spare='say active'\nfalse && : " + "arg ".repeat(128) + "; spare ok");
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["active ok\n", "", 0]);
});

test("alias frame lookahead preserves invocation and following command line numbers", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec([
    "shopt -s expand_aliases",
    "alias outer='inner' inner='missing_alias_command'",
    "false && : arg; outer '(literal)'",
    "missing_source_command",
  ].join("\n"));
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["",
    "shell: line 3: missing_alias_command: command not found\nshell: line 4: missing_source_command: command not found\n", 127]);
});

for (const source of ["coproc spare arg; echo after", "coproc spare >output; echo after"]) {
  test(`first alias expansion retains pre-expansion lookahead: ${source}`, () => {
    const syntax = captureShellSyntax({ listTerminators: [{ operator: "&" }] });
    const aliases = new Map([["spare", "echo"]]);
    const { script } = parseShellUnit(source, 0, false, new ParseBudget(10000), undefined, undefined, false, syntax, aliases);
    const coprocess = script.lists[0]!.pipelines[0]!.commands[0]!;
    assert.equal(coprocess.kind, "coproc");
    if (coprocess.kind === "coproc") {
      assert.equal(coprocess.body.kind, "simple");
      if (coprocess.body.kind === "simple") {
        assert.deepEqual(coprocess.body.words.map(word => word.plain), source.includes(">") ? ["echo"] : ["echo", "arg"]);
        assert.deepEqual(coprocess.body.redirects.map(redirect => redirect.target.plain), source.includes(">") ? ["output"] : []);
      }
    }
    const following = script.lists[1]!.pipelines[0]!.commands[0]!;
    assert.equal(following.kind, "simple");
    if (following.kind === "simple") assert.deepEqual(following.words.map(word => word.plain), ["echo", "after"]);
  });
}
