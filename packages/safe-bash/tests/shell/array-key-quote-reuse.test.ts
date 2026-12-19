import assert from "node:assert/strict";
import test from "node:test";
import { getCommandArguments, writeText } from "../../src/contracts/index.js";
import { Runtime } from "../../src/shell/runtime.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { setup } from "./helpers.js";

test("array @K quotes each adjacent run once and retains only the last value", async t => {
  const { shell } = setup({ env: { payload: 'batch "quoted" $pending \\ ' } });
  t.after(() => shell.dispose());
  const transform = t.mock.method(Runtime.prototype, "transformValue");
  const result = await shell.exec('a=([2]="" [3]="" [5]="$payload" [6]="$payload" [8]=next [9]=next [11]="$payload" [12]="$payload"); say "${a[@]@K}"');
  const quote = String.raw`"batch \"quoted\" \$pending \\ "`;
  assert.deepEqual([result.exitCode, result.stdout, result.stderr],
    [0, `2 "" 3 "" 5 ${quote} 6 ${quote} 8 "next" 9 "next" 11 ${quote} 12 ${quote}\n`, ""]);
  assert.deepEqual(transform.mock.calls.map(call => [call.arguments[0], call.arguments[4]]),
    [["", "double"], ['batch "quoted" $pending \\ ', "double"], ["next", "double"], ['batch "quoted" $pending \\ ', "double"]]);
});

test("array @K keeps associative key quoting separate from repeated values", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const transform = t.mock.method(Runtime.prototype, "transformValue");
  const result = await shell.exec('declare -A a=([same]=same [other]=same); say "${a[@]@K}"');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr],
    [0, 'same "same" other "same" \n', ""]);
  assert.equal(transform.mock.calls.filter(call => call.arguments[4] === "double").length, 1);
  assert.equal(transform.mock.calls.filter(call => call.arguments[4] === "key").length, 2);
});

test("array @K reuse ends at the expansion and observes session mutations", async t => {
  const { shell } = setup();
  const session = shell.createSession();
  t.after(async () => { await session.dispose(); await shell.dispose(); });
  const transform = t.mock.method(Runtime.prototype, "transformValue");
  const first = await session.exec('a=(before before); say "${a[@]@K}"');
  const second = await session.exec('a[0]=after; say "${a[@]@K}"; a[1]=after; say "${a[*]@K}"');
  assert.deepEqual([first.exitCode, first.stdout, first.stderr], [0, '0 "before" 1 "before"\n', ""]);
  assert.deepEqual([second.exitCode, second.stdout, second.stderr],
    [0, '0 "after" 1 "before"\n0 "after" 1 "after"\n', ""]);
  assert.deepEqual(transform.mock.calls.map(call => call.arguments[0]), ["before", "after", "before", "after"]);
});

test("array @K preserves byte-backed repeats and distinguishes invalid bytes", async t => {
  const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
  t.after(() => shell.dispose());
  shell.register({ name: "rawargs", async execute(context) {
    const args = getCommandArguments(context);
    await writeText(context.stdout, JSON.stringify(args.values.map((_, index) => Buffer.from(args.bytes(index)!).toString("hex"))));
    return { exitCode: 0 };
  } });
  const result = await shell.exec(String.raw`x=$'\377'; y=$'\376'; a=("$x" "$x" "$y" "$y" "$x"); dump="${"$"}{a[@]@K}"; eval "rawargs $dump"`);
  assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
  assert.deepEqual(JSON.parse(result.stdout), ["30", "ff", "31", "ff", "32", "fe", "33", "fe", "34", "ff"]);
});

test("array @K still charges the full expansion for repeated values", async t => {
  const { shell } = setup();
  const session = shell.createSession();
  t.after(async () => { await session.dispose(); await shell.dispose(); });
  await session.exec(`a=(${Array(32).fill('"repeated value"').join(" ")})`);
  await assert.rejects(session.exec('say "${a[@]@K}"', { limits: { maxExpansionBytes: 512 } }),
    error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
});

test("array @K observes cancellation before reusing a successful quote", async t => {
  const { shell } = setup();
  t.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = new Error("stop array quoting");
  const transform = Runtime.prototype["transformValue"];
  let calls = 0;
  t.mock.method(Runtime.prototype, "transformValue", async function(this: Runtime, ...args: Parameters<typeof transform>) {
    const result = await transform.apply(this, args);
    if (args[4] === "double") { calls++; controller.abort(reason); }
    return result;
  });
  await assert.rejects(shell.exec('a=(repeat repeat repeat); say "${a[@]@K}"', { signal: controller.signal }), error => error === reason);
  assert.equal(calls, 1);
});
