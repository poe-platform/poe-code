import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";
import { parse, ParsedArguments, type SearchOptions } from "./options.js";
import { evalSyncRg } from "./sync.js";

async function run(args: string[], input = "before\nhit hit\nafter\n", options: SearchOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir");
  await writeFuseFile(fs, "/dir/a.txt", new TextEncoder().encode(input));
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createRgCommand(options).execute({
    command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/dir/a.txt")), input);
  return { ...result, stdout, stderr };
}

// Recorded ripgrep presentation output (also specified by the 14.1.1 guide).
const red = (text: string) => `\x1b[0m\x1b[1m\x1b[31m${text}\x1b[0m`;
const green = (text: string) => `\x1b[0m\x1b[32m${text}\x1b[0m`;
const purple = (text: string) => `\x1b[0m\x1b[35m${text}\x1b[0m`;
for (const [flags, expected] of [
  [["--color=never", "-nH"], "<stdin>:2:hit hit\n"],
  [["--color=auto", "-nH"], "<stdin>:2:hit hit\n"],
  [["--color=always", "-nH"], `${purple("<stdin>")}:${green("2")}:${red("hit")} ${red("hit")}\n`],
  [["--color=ansi"], `${red("hit")} ${red("hit")}\n`],
  [["-p", "-H"], `${purple("<stdin>")}\n${green("2")}:${red("hit")} ${red("hit")}\n`],
  [["--pretty", "--color=never", "--no-heading", "-H"], "<stdin>:2:hit hit\n"],
  [["--vimgrep"], "<stdin>:2:1:hit hit\n<stdin>:2:5:hit hit\n"],
  [["--vimgrep", "-o"], "<stdin>:2:1:hit\n<stdin>:2:5:hit\n"],
  [["--passthru", "-nH"], "<stdin>-1-before\n<stdin>:2:hit hit\n<stdin>-3-after\n"],
  [["--passthrough", "-n"], "1-before\n2:hit hit\n3-after\n"],
  [["--passthru", "--no-passthru", "-n"], "2:hit hit\n"],
  [["--field-match-separator=\\t", "--field-context-separator=\\x7c", "-Hn", "-C1"], "<stdin>|1|before\n<stdin>\t2\thit hit\n<stdin>|3|after\n"],
  [["--color=always", "--colors=match:none"], "hit hit\n"],
  [["--color=always", "--colors=match:fg:blue", "--colors=match:style:nobold"], "\x1b[0m\x1b[34mhit\x1b[0m \x1b[0m\x1b[34mhit\x1b[0m\n"],
] as const) {
  test(`presentation ${flags.join(" ")}`, async () => {
    assert.deepEqual(await run([...flags, "hit", "-"]), { exitCode: 0, stdout: expected, stderr: "" });
    assert.equal(evalSyncRg(new TextEncoder().encode("hit\n"), [...flags, "hit"]), undefined);
  });
}

test("path and field separators apply to records, headings, lists and counts", async () => {
  for (const [flags, expected] of [
    [["-Hn"], "|dir|a.txt::2::hit hit\n"],
    [["-Hn", "--heading"], "|dir|a.txt\n2::hit hit\n"],
    [["-Hc"], "|dir|a.txt::1\n"],
    [["-l"], "|dir|a.txt\n"],
    [["--files", "-0"], "|dir|a.txt\0"],
  ] as const) {
    assert.deepEqual(await run(["--path-separator=|", "--field-match-separator=::", ...flags, ...(flags.some(flag => flag === "--files") ? [] : ["hit"]), "/dir/a.txt"]), { exitCode: 0, stdout: expected, stderr: "" });
  }
});

test("passthru preserves no-match status and JSON context events", async () => {
  assert.deepEqual(await run(["--passthru", "absent", "-"]), { exitCode: 1, stdout: "before\nhit hit\nafter\n", stderr: "" });
  const result = await run(["--passthru", "--json", "--color=always", "--path-separator=|", "hit", "/dir/a.txt"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  const events = result.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(events.map(event => event.type), ["begin", "context", "match", "context", "end", "summary"]);
  assert.equal(events[1].data.path.text, "/dir/a.txt");
  assert.equal(events[2].data.lines.text, "hit hit\n");
});

test("presentation validates values and resets reused arguments", () => {
  for (const flag of ["--color=maybe", "--colors=missing:fg:red", "--colors=match:fg:256", "--colors=match:style:bad", "--path-separator=ab"]) {
    assert.throws(() => parse([flag, "hit"]));
  }
  const reused = new ParsedArguments();
  parse(["-p", "--vimgrep", "--passthru", "--colors=match:none", "--path-separator=|", "--field-match-separator=::", "--field-context-separator=~", "hit"], reused);
  const reset = parse(["hit"], reused);
  const fresh = parse(["hit"]);
  for (const key of ["color", "colors", "pretty", "vimgrep", "passthru", "fieldMatchSeparator", "fieldContextSeparator", "pathSeparator"] as const) assert.deepEqual(reset[key], fresh[key]);
});

test("ANSI bytes count toward the output limit", async () => {
  const result = await run(["--color=always", "hit", "-"], "hit\n", { maxOutputBytes: 8 });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /output.*limit/u);
  assert.ok(Buffer.byteLength(result.stdout) <= 8);
});

test("JSON and human statistics use measured elapsed time", async context => {
  let clock = 0;
  context.mock.method(performance, "now", () => (clock += 1250));
  const json = await run(["--json", "hit", "-"]);
  const events = json.stdout.trim().split("\n").map(line => JSON.parse(line));
  const end = events.find(event => event.type === "end").data.stats;
  const summary = events.find(event => event.type === "summary").data;
  assert.deepEqual(end.elapsed, { secs: 1, nanos: 250000000, human: "1.250000s" });
  assert.deepEqual(summary.stats.elapsed, end.elapsed);
  assert.deepEqual(summary.elapsed_total, { secs: 3, nanos: 750000000, human: "3.750000s" });
  const human = await run(["--stats", "hit", "-"]);
  assert.ok(human.stdout.endsWith("1.250000 seconds spent searching\n3.750000 seconds total\n"));
});

test("color styles support RGB, indexed colors, backgrounds and clearing", async () => {
  for (const [specs, prefix] of [
    [["match:fg:1,2,3"], "\x1b[1m\x1b[38;2;1;2;3m"],
    [["match:fg:0xff", "match:bg:4"], "\x1b[1m\x1b[38;5;255m\x1b[48;5;4m"],
    [["match:style:intense", "match:style:underline"], "\x1b[1m\x1b[4m\x1b[38;5;9m"],
    [["match:none", "match:fg:blue"], "\x1b[34m"],
  ] as const) {
    assert.deepEqual(await run(["--color=always", ...specs.map(spec => `--colors=${spec}`), "hit", "-"], "hit\n"), { exitCode: 0, stdout: `\x1b[0m${prefix}hit\x1b[0m\n`, stderr: "" });
  }
});

test("colored replacements and trimming preserve byte-based match locations", async () => {
  assert.deepEqual(await run(["--color=always", "--trim", "-r", "[$0]", "hit", "-"], "  é hit hit\n"), { exitCode: 0, stdout: `é ${red("[hit]")} ${red("[hit]")}\n`, stderr: "" });
  assert.deepEqual(await run(["--color=always", "--only-matching", "hit", "-"]), { exitCode: 0, stdout: `${red("hit")}\n${red("hit")}\n`, stderr: "" });
  assert.deepEqual(await run(["--color=always", "-M5", "--max-columns-preview", "hit", "-"], "hit longer\n"), { exitCode: 0, stdout: `${red("hit")} l [... omitted end of long line]\n`, stderr: "" });
});

test("vimgrep highlights only the match at the reported column", async () => {
  const path = purple("<stdin>");
  const line = green("2");
  assert.deepEqual(await run(["--vimgrep", "--color=always", "hit", "-"]), { exitCode: 0, stdout: `${path}:${line}:\x1b[0m1\x1b[0m:${red("hit")} hit\n${path}:${line}:\x1b[0m5\x1b[0m:hit ${red("hit")}\n`, stderr: "" });
});

test("passthru does not duplicate context and preserves quiet and count modes", async () => {
  assert.deepEqual(await run(["--passthru", "-C1", "hit", "-"]), { exitCode: 0, stdout: "before\nhit hit\nafter\n", stderr: "" });
  assert.deepEqual(await run(["--passthru", "-q", "hit", "-"]), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(await run(["--passthru", "-c", "hit", "-"]), { exitCode: 0, stdout: "1\n", stderr: "" });
});
