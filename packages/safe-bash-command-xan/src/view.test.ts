import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { widthOf } from "safe-bash-command-column/display";
import { createXanCommand, type XanLimits } from "./index.js";

async function run(args: string[], input: string | ByteSource, env: Record<string, string> = {}, limits: Partial<XanLimits> = {}, context: Partial<CommandContext> = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createXanCommand({ limits }).execute({
    command: "xan", args: values.args, argumentValues: values, cwd: "/", env,
    fs: createMemoryFuseFileSystem(), stdin: typeof input === "string" ? toByteSource(input) : input,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal, ...context,
  });
  return { ...result, stdout, stderr };
}

// Contract and table characters from medialab/xan 807eac771c03d94fb27811d6bd9837e5dc69543e.
const input = "name,score\njohn,1\nmary,2\n";
const table = "\nDisplaying 2 cols from 2 rows of <stdin>\n┌───┬──────┬───────┐\n│ - │ name │ score │\n├───┼──────┼───────┤\n│ 0 │ john │     1 │\n│ 1 │ mary │     2 │\n└───┴──────┴───────┘\n\n";
test("view renders a framed, indexed preview and keeps table unchanged", async () => {
  assert.deepEqual(await run(["view", "--repeat-headers", "never"], input), { exitCode: 0, stdout: table, stderr: "" });
  assert.deepEqual(await run(["table"], "a,b\n漢,x\né,z\n"), { exitCode: 0, stdout: "a   b\n--  -\n漢  x\né   z\n", stderr: "" });
});

test("view stops at 100 rows, reads one lookahead, and preserves borrowed stdin", async () => {
  let read = 0, closed = false;
  const source = (async function* () {
    try {
      yield new TextEncoder().encode("name\n");
      for (let i = 0; i < 105; i++) { read++; yield new TextEncoder().encode(`row${i}\n`); }
    } finally { closed = true; }
  })();
  const result = await run(["view"], source);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes("100 first rows"));
  assert.ok(result.stdout.includes("row99"));
  assert.ok(!result.stdout.includes("row100"));
  assert.equal(read, 101);
  assert.equal(closed, false);
  await source.return();
  assert.equal(closed, true);
  for (const flags of [["--all"], ["--limit", "0"]]) {
    const all = await run(["view", ...flags], "n\n" + Array.from({ length: 102 }, (_, i) => `row${i}\n`).join(""));
    assert.equal(all.exitCode, 0, all.stderr);
    assert.ok(all.stdout.includes("102 rows"));
    assert.ok(all.stdout.includes("row101"));
  }
});

test("view bounds display columns, including wide and combining text", async () => {
  for (const cols of ["0", "1", "5", "12", "30", "45%", "0.5"]) {
    const result = await run(["view", "-M", "--cols", cols], "long header,other,third\n" + "漢é".repeat(60) + ",value,last\n");
    assert.equal(result.exitCode, 0, result.stderr);
    const width = cols === "45%" ? 36 : cols === "0.5" ? 40 : Number(cols);
    for (const line of result.stdout.split("\n")) assert.ok([...line].reduce((sum, c) => sum + widthOf(c.codePointAt(0)!), 0) <= width, line);
  }
  const expanded = await run(["view", "-e", "-M"], "name\n" + "x".repeat(100) + "\n");
  assert.ok(expanded.stdout.includes("x".repeat(100)));
});

test("view themes and environment defaults respect explicit overrides and ignore-env", async () => {
  const env = { XAN_VIEW_ARGS: "-t 'compact' -IM -l 1 --repeat-headers never --color never" };
  assert.deepEqual(await run(["view"], input, env), { exitCode: 0, stdout: "\n          \nname score\njohn     1\n…        …\n          \n\n", stderr: "" });
  const overridden = await run(["view", "-t", "rounded", "-l", "2"], input, env);
  assert.equal(overridden.exitCode, 0, overridden.stderr);
  assert.ok(overridden.stdout.includes("╭"));
  assert.ok(overridden.stdout.includes("mary"));
  assert.deepEqual(await run(["view", "--ignore-env", "--repeat-headers", "never"], input, env), { exitCode: 0, stdout: table, stderr: "" });
  for (const theme of ["table", "borderless", "compact", "rounded", "slim", "striped"]) {
    const result = await run(["view", "-t", theme], input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.includes("john"));
  }
});

test("view colors are opt-in for byte sinks and input escapes stay inert", async () => {
  const unsafe = "name\n\u001b[31mred\n";
  const plain = await run(["view"], unsafe);
  assert.equal(plain.exitCode, 0, plain.stderr);
  assert.ok(!plain.stdout.includes("\u001b"));
  const colored = await run(["view", "--color=always", "-R"], input);
  assert.equal(colored.exitCode, 0, colored.stderr);
  assert.ok(colored.stdout.includes("\u001b["));
  assert.ok(!(await run(["view", "--color=never"], input)).stdout.includes("\u001b"));
});

test("aliases and help describe their own command without reading input", async () => {
  for (const [alias, command] of [["c", "count"], ["t", "transpose"], ["v", "view"]]) {
    assert.deepEqual(await run([alias!], input), await run([command!], input));
    const help = await run([alias!, "--help"], { [Symbol.asyncIterator]() { throw new Error("help read stdin"); } });
    assert.equal(help.exitCode, 0, help.stderr);
    assert.ok(help.stdout.includes(`xan ${command} [options]`));
    assert.ok(!help.stdout.includes("Commands:"));
  }
  const help = await run(["view", "--help"], "");
  for (const flag of ["--limit", "--cols", "--theme", "--color", "XAN_VIEW_ARGS"]) assert.ok(help.stdout.includes(flag));
});

test("view headerless selection, failures and resource limits", async () => {
  const result = await run(["view", "-n", "-s", "1", "-IM", "-t", "compact", "--repeat-headers=never"], "john,1\nmary,2\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes("1\n2\n"));
  for (const flags of [["--theme", "wrong"], ["--color", "wrong"], ["--cols", "NaN"], ["--limit", "-1"]]) {
    const failed = await run(["view", ...flags], input);
    assert.equal(failed.exitCode, 1);
    assert.equal(failed.stdout, "");
    assert.notEqual(failed.stderr, "");
  }
  for (const limits of [{ maxWork: 40 }, { maxOutputBytes: 20 }, { maxRetainedBytes: 100 }]) assert.equal((await run(["view"], input, {}, limits)).exitCode, 1);
});


test("view honors terminal color/size and ignores pager requests for byte sinks", async () => {
  const shellPredicates = { variable: () => false, reference: () => false, option: () => false, terminal: () => true };
  const terminal = await run(["view", "-M"], input, { COLUMNS: "25", LINES: "30" }, {}, { shellPredicates });
  assert.equal(terminal.exitCode, 0, terminal.stderr);
  assert.ok(terminal.stdout.includes("\u001b["));
  const plain = await run(["view", "-M"], input, { COLUMNS: "25", LINES: "30", NO_COLOR: "1" }, {}, { shellPredicates });
  assert.ok(!plain.stdout.includes("\u001b"));
  assert.equal(plain.stdout.split("name").length, 2);
  assert.deepEqual(await run(["view", "-p"], input), await run(["view"], input));
  const blocked = await run(["view", "-p"], input, {}, {}, { shellPredicates });
  assert.equal(blocked.exitCode, 1);
  assert.equal(blocked.stdout, "");
});

test("view closes owned files at its limit and publishes only successful output", async () => {
  const memory = createMemoryFuseFileSystem();
  const encoder = new TextEncoder();
  await writeFuseFile(memory, "/input.csv", encoder.encode(input));
  await writeFuseFile(memory, "/output.txt", encoder.encode("original"));
  let closed = 0;
  const fs = { ...memory, async release(...args: Parameters<typeof memory.release>) { closed++; await memory.release(...args); } };
  const preview = await run(["view", "-l", "1", "/input.csv"], "", {}, {}, { fs });
  assert.equal(preview.exitCode, 0, preview.stderr);
  assert.equal(closed, 1);
  assert.ok(preview.stdout.includes("1 first rows"));
  const failed = await run(["view", "--theme", "invalid", "-o", "/output.txt", "/input.csv"], input, {}, {}, { fs });
  assert.equal(failed.exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/output.txt")), "original");
  assert.deepEqual(await run(["view", "--repeat-headers=never", "-o", "/output.txt", "/input.csv"], input, {}, {}, { fs }), { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/output.txt")), table.replace("<stdin>", "/input.csv"));
});

test("view formats selected numbers and can ignore invalid environment defaults", async () => {
  const formatted = await run(["view", "-IM", "-t", "compact", "-S", "3", "-k", ",", "--repeat-headers=never"], "n\n1234.56\n");
  assert.equal(formatted.exitCode, 0, formatted.stderr);
  assert.ok(formatted.stdout.includes("1,230"));
  const env = { XAN_VIEW_ARGS: "--theme invalid" };
  assert.equal((await run(["view"], input, env)).exitCode, 1);
  assert.deepEqual(await run(["view", "--ignore-env"], input, env), await run(["view"], input));
  for (const command of ["head", "tail", "select", "search", "plot", "from", "agg"]) {
    const help = await run([command, "--help"], "");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.ok(help.stdout.includes(`xan ${command} [options]`));
  }
});
