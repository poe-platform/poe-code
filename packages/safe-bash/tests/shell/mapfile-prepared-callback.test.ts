import assert from "node:assert/strict";
import test from "node:test";
import { Runtime } from "../../src/shell/runtime.js";
import { setup } from "./helpers.js";

test("mapfile simple callbacks do not parse row data as shell source", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const run = Runtime.prototype.runCurrentText;
  let sourceBytes = 0;
  context.mock.method(Runtime.prototype, "runCurrentText", function(this: Runtime, ...args: Parameters<typeof run>) {
    if (args[0].startsWith("cb ")) sourceBytes += Buffer.byteLength(args[0]);
    return run.apply(this, args);
  });
  const rows = ["", "don't $(say WRONG) `say WRONG` \\ * ? [abc]", "é\t\r", "don't ".repeat(1365)];
  const result = await shell.exec('cb() { args "$1" "$2" "${#rows[@]}"; }; mapfile -t -C cb -c1 rows; args "${rows[@]}"', {
    stdin: rows.join("\n") + "\n",
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, rows.map((row, index) => JSON.stringify([String(index), row, String(index)])).join("") + JSON.stringify(rows));
  assert.ok(sourceBytes < 128, `parsed ${sourceBytes} bytes of generated callback source`);
});

test("prepared mapfile callbacks resolve redefined functions on every row", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('cb() { args first "$1" "$2"; cb() { args next "$1" "$2"; }; }; mapfile -t -C cb -c1 rows', { stdin: "a\nb\nc\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, '["first","0","a"]["next","1","b"]["next","2","c"]');
});

for (const [name, prefix, callback, suffix] of [
  ["callback expression", 'cb() { args "$@"; };', 'cb prefix', ''],
  ["aliases enabled by a callback", 'cb() { args original "$@"; shopt -s expand_aliases; alias cb="args aliased"; };', 'cb', ''],
  ["tracing enabled by a callback", 'PS4="+ "; cb() { args "$@"; set -x; };', 'cb', ''],
  ["verbose input enabled by a callback", 'cb() { args "$@"; set -v; };', 'cb', ''],
  ["removed function", 'cb() { args "$@"; unset -f cb; };', 'cb', ''],
  ["nested callbacks", 'inner() { args inner "$@"; }; cb() { readarray -t -C inner -c1 nested <<<nested; args outer "$@"; };', 'cb', ''],
  ["break from a callback", 'cb() { args "$@"; break; }; for attempt in 1 2; do', 'cb', 'args after; done; args "${rows[@]}"'],
  ["exit from a callback", 'cb() { exit 9; };', 'cb', 'args after'],
  ["return from a callback", 'cb() { args "$@"; return 7; };', 'cb', 'args "$?"'],
  ["reserved function name", 'function if() { args "$@"; };', 'if', ''],
  ["syntax-like function name", 'TIMEFORMAT=timed; function time() { args "$@"; };', 'time', ''],
] as const) test(`prepared mapfile callbacks preserve ${name}`, async context => {
  const source = `${prefix} mapfile -t -C '${callback}' -c1 rows; ${suffix}`;
  const outputs = [];
  for (const limits of [undefined, { maxSourceBytes: 1_000_000 }]) {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(source, { stdin: "don't\nsecond\n", ...(limits ? { limits } : {}) });
    outputs.push({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode });
  }
  assert.deepEqual(outputs[0], outputs[1]);
});
