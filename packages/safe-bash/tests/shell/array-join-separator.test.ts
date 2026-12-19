import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

test("text array joins do not add per-payload promises for multibyte separators", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  let promises = 0;
  const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
  context.after(() => hook.disable());
  shell.register({ name: "begin", execute() { promises = 0; hook.enable(); return { exitCode: 0 }; } });
  shell.register({ name: "end", execute() { hook.disable(); return { exitCode: 0 }; } });
  const counts: number[][] = [];
  for (const size of [256, 8192]) {
    const payload = "z".repeat(size);
    const row: number[] = [];
    for (const separator of [":", "é", "💡"]) {
      const result = await shell.exec(`LC_ALL=C.UTF-8; v='${payload}'; IFS='${separator}'; a=(${Array(8).fill('"$v"').join(" ")}); begin; for i in {1..10}; do x="\${a[*]}"; done; end; args "$x"`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, JSON.stringify([Array(8).fill(payload).join(separator)]));
      row.push(promises);
    }
    counts.push(row);
    assert.ok(row.every(count => count <= row[0]! + 100), `separator promise counts for ${size} characters: ${row}`);
  }
  context.diagnostic(`promise counts for [:, é, 💡]: ${JSON.stringify(counts)}`);
  assert.ok(counts[1]!.every((count, index) => count <= counts[0]![index]! + 100), `promise work grew with payload size: ${JSON.stringify(counts)}`);
});

for (const [source, expected] of [
  ["IFS='é:'", "oneéétwo"],
  ["IFS='💡:'", "one💡💡two"],
  ["IFS=''", "onetwo"],
  ["unset IFS", "one  two"],
  ["IFS='é:'; LC_ALL=C", "one\xc3\xc3two"],
  ["IFS='💡:'; LC_ALL=POSIX", "one\xf0\xf0two"],
  [String.raw`IFS=$'\xff:'`, "one\xff\xfftwo"],
] as const) {
  test(`array join preserves separator bytes: ${source}`, async context => {
    const { shell, commands } = setup();
    for (const command of basicCommands()) commands.register(command);
    context.after(() => shell.dispose());
    const result = await shell.exec(`LC_ALL=C.UTF-8; a=(one '' two); ${source}; x="\${a[*]}"; printf '%s' "$x"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const bytes = source.includes("LC_ALL=") || source.includes("\\xff") ? Buffer.from(expected, "latin1") : Buffer.from(expected);
    assert.deepEqual(result.stdoutBytes, new Uint8Array(bytes));
  });
}

test("array joins retain raw members with a text separator", async context => {
  const { shell, commands } = setup();
  for (const command of basicCommands()) commands.register(command);
  context.after(() => shell.dispose());
  const result = await shell.exec('LC_ALL=C.UTF-8; IFS="é:"; a=(one $\'\\xff\' two); x="${a[*]}"; printf "%s" "$x"');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdoutBytes, new Uint8Array([...Buffer.from("oneé"), 255, ...Buffer.from("étwo")]));
});

test("array joins observe IFS and locale changes between expansions", async context => {
  const { shell, commands } = setup();
  for (const command of basicCommands()) commands.register(command);
  context.after(() => shell.dispose());
  const result = await shell.exec("a=(a b); for LC_ALL in C.UTF-8 C C.UTF-8; do for IFS in é 💡 ''; do x=\"${a[*]}\"; printf '%s|' \"$x\"; done; done");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdoutBytes, new Uint8Array([...Buffer.from("aéb|a💡b|ab|"), ...Buffer.from("a\xc3b|a\xf0b|ab|", "latin1"), ...Buffer.from("aéb|a💡b|ab|")]));
});

test("multibyte array joins retain the array payload budget", async context => {
  const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  const members = Array(80).fill("''").join(" ");
  const result = await shell.exec(`IFS=:; a=(${members}); say "\${a[*]}"`, { limits: { maxExpansionBytes: 512 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, `${":".repeat(79)}\n`);
  const limited = await shell.exec(`IFS=💡; a=(${members}); say "\${a[*]}"`, { limits: { maxExpansionBytes: 512 } });
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdout, "");
  assert.ok(limited.stderr.includes("private payload limit exceeded"), limited.stderr);
});

test("repeated multibyte array joins remain cancellable", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = Object.freeze({ cancelled: "array join" });
  let timer: NodeJS.Immediate | undefined;
  shell.register({ name: "begin", execute() { timer = setImmediate(() => controller.abort(reason)); return { exitCode: 0 }; } });
  try {
    await assert.rejects(shell.exec('LC_ALL=C.UTF-8; IFS=é; a=(one two); begin; while :; do x="${a[*]}"; done', { signal: controller.signal }), error => error === reason);
    assert.equal((await shell.exec("say recovered")).stdout, "recovered\n");
  } finally { clearImmediate(timer); }
});
