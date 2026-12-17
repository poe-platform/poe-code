import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createXanCommand, type XanLimits } from "./index.js";

async function run(args: string[], input: string, limits: Partial<XanLimits> = {}, fs = createMemoryFuseFileSystem()) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createXanCommand({ limits }).execute({
    command: "xan", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs, stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout, stderr };
}

// Documented cases and formulas from medialab/xan 807eac771c03d94fb27811d6bd9837e5dc69543e.
const input = "name,a,b\njohn,3,6\nlucy,10,7\n";
for (const [args, stdout] of [
  [["agg", "sum(a+b) as total, sum(a) as a, count() as n"], "total,a,n\n26,13,2\n"],
  [["agg", 'round(mean(abs(a-b)), 2) as gap, first(upper(name)) as "First Name"'], "gap,First Name\n3,JOHN\n"],
  [["agg", "sum(a)/count() as average"], "average\n6.5\n"],
  [["agg", "-R", "a,b", "sum(_) as total, max(_) as largest"], "name,a,b,total,largest\njohn,3,6,9,6\nlucy,10,7,17,10\n"],
  [["agg", "--along-cols", "a,b", "sum(_)"], "a,b\n13,13\n"],
  [["agg", "-M", "a,b", "sum(_) as total"], "total\n26\n"],
  [["groupby", "name", "sum(a+b) as total"], "name,total\njohn,9\nlucy,17\n"],
  [["agg", "median(a) as median, first(name) as first, last(name) as last"], "median,first,last\n6.5,john,lucy\n"],
] as [string[], string][]) test(`aggregation: ${args.join(" ")}`, async () => {
  assert.deepEqual(await run(args, input), { exitCode: 0, stdout, stderr: "" });
});

test("stats selects quartiles, cardinality, and mode in upstream field order", async () => {
  const result = await run(["stats", "-A"], "n\n1\n2\n2\n4\n");
  assert.deepEqual(result, { exitCode: 0, stderr: "", stdout:
    "field,count,count_empty,type,types,sum,mean,q1,median,q3,log_dist,variance,stddev,min,max,cardinality,mode,tied_for_mode,lex_first,lex_last,min_length,max_length\n" +
    "n,4,0,int,int,9,2.25,1.75,2,2.5,▅▇▅,1.1875,1.0897247358851685,1,4,3,2,1,1,4,1,1\n" });
});

test("grouped stats excludes group columns by default and handles noncontiguous groups", async () => {
  const result = await run(["stats", "-g", "kind", "-c"], "kind,n\na,2\nb,4\na,2\n");
  assert.equal(result.exitCode, 0, result.stderr);
  const lines = result.stdout.trimEnd().split("\n").map(line => line.split(","));
  assert.deepEqual(lines[0]!.slice(0, 4), ["kind", "field", "count", "count_empty"]);
  assert.deepEqual(lines.slice(1).map(line => line.slice(0, 7)), [["a", "n", "2", "0", "int", "int", "4"], ["b", "n", "1", "0", "int", "int", "4"]]);
});

test("approximate stats accepts streams and estimates cardinality and quartiles", async () => {
  const result = await run(["stats", "-a"], "n\n1\n2\n3\n4\n");
  assert.equal(result.exitCode, 0, result.stderr);
  const [header, row] = result.stdout.trimEnd().split("\n").map(line => line.split(","));
  const fields = Object.fromEntries(header!.map((name, index) => [name, row![index]]));
  assert.ok(Math.abs(Number(fields.approx_cardinality) - 4) < 1);
  assert.ok(Number(fields.approx_q1) >= 1 && Number(fields.approx_q1) <= 2);
  assert.ok(Number(fields.approx_median) >= 2 && Number(fields.approx_median) <= 3);
  assert.ok(Number(fields.approx_q3) >= 3 && Number(fields.approx_q3) <= 4);
});

test("stats reports readable summaries without CSV quoting or terminal control injection", async () => {
  const result = await run(["stats", "-R", "--color", "never"], "score\n1\n2\n3\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /score/);
  assert.match(result.stdout, /count\s+3/);
  assert.match(result.stdout, /mean\s+2/);
  assert.match(result.stdout, /median\s+2/);
  assert.ok(!result.stdout.startsWith("field,count"));
  assert.ok(!result.stdout.includes("\u001b"));
});

test("aggregation rejects incompatible modes, nested reducers, bad expressions and resource exhaustion", async () => {
  for (const args of [
    ["agg", "-R", "a", "-C", "b", "sum(_)"],
    ["agg", "sum(sum(a))"], ["agg", "sum(missing)"], ["agg", "sum(a/0)"],
    ["stats", "-g", "name", "-R"],
  ]) assert.equal((await run(args, input)).exitCode, 1, args.join(" "));
  for (const limits of [{ maxSelectorDepth: 2 }, { maxWork: 100 }, { maxRetainedBytes: 256 }]) {
    assert.equal((await run(["agg", "sum(abs(a+b))"], input, limits)).exitCode, 1);
  }
});

test("headerless column expressions and row aggregations retain the first record", async () => {
  assert.deepEqual(await run(["agg", "-n", "sum(col(0)+col(1)) as total"], "1,2\n3,4\n"),
    { exitCode: 0, stdout: "total\n10\n", stderr: "" });
  assert.deepEqual(await run(["agg", "-n", "-R", "0,1", "sum(_)"], "1,2\n3,4\n"),
    { exitCode: 0, stdout: "1,2,3\n3,4,7\n", stderr: "" });
});

test("row aggregation releases each row's reducer state", async () => {
  const result = await run(["agg", "-R", "a,b", "median(_) as middle"], "a,b\n" + "1,3\n".repeat(100), { maxRetainedBytes: 8000 });
  assert.deepEqual(result, { exitCode: 0, stdout: "a,b,middle\n" + "1,3,2\n".repeat(100), stderr: "" });
});

test("quartiles include nulls only when requested and cardinality ignores empty cells", async () => {
  const result = await run(["stats", "-A", "--nulls"], 'n\n2\n""\n2\n');
  assert.equal(result.exitCode, 0, result.stderr);
  const [header, row] = result.stdout.trimEnd().split("\n").map(line => line.split(","));
  const fields = Object.fromEntries(header!.map((name, index) => [name, row![index]]));
  assert.equal(fields.count, "2"); assert.equal(fields.count_empty, "1");
  assert.equal(fields.q1, "1"); assert.equal(fields.median, "2");
  assert.equal(fields.cardinality, "1"); assert.equal(fields.mode, "2");
});

test("approximation keeps bounded state beyond its numeric sample", async () => {
  const result = await run(["stats", "-a"], "n\n" + Array.from({ length: 6000 }, (_, i) => `${i + 1}\n`).join(""), { maxRetainedBytes: 80000 });
  assert.equal(result.exitCode, 0, result.stderr);
  const [header, row] = result.stdout.trimEnd().split("\n").map(line => line.split(","));
  const fields = Object.fromEntries(header!.map((name, index) => [name, Number(row![index])]));
  assert.ok(Math.abs(fields.approx_cardinality! - 6000) < 600);
  assert.ok(Math.abs(fields.approx_median! - 3000) < 200);
});

test("report escapes untrusted names and values", async () => {
  const result = await run(["stats", "-R"], '"bad\u001b[31m",value\n1,"\u001b[2J"\n');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(!result.stdout.includes("\u001b"));
});


test("aggregation reads expression files and writes only its requested output", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/expression.txt", new TextEncoder().encode("sum(a+b) as total"));
  await writeFuseFile(fs, "/input.csv", new TextEncoder().encode(input));
  const result = await run(["agg", "-f", "/expression.txt", "/input.csv", "-o", "/output.csv"], "", {}, fs);
  assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output.csv")), "total\n26\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.csv")), input);
});

test("aggregation composes with the shared list and logical expression language", async () => {
  assert.deepEqual(await run(["agg", "sum(len(split(name, ''))) as letters, count(a > b) as larger"], input),
    { exitCode: 0, stdout: "letters,larger\n8,1\n", stderr: "" });
});
