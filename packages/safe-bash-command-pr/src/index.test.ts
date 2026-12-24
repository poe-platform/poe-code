import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { builtInDirectContextExecutors } from "safe-bash-contracts/runtime-control";
import { createPrCommand, evalSyncPr } from "./index.js";

// Recorded GNU pr output with LC_ALL=C and TZ=UTC0.
for (const [input, extra, expected] of [
 ["", [], ""],
 ["x\n", [], "x\n\n"],
 ["x\ny\n", [], "x\n\ny\n\n"],
 ["", ["-2"], ""],
 ["x\ny\n", ["-2"], "x\t\t\t\t    y\n\n"],
] as const) {
 test(`pr double spacing on a one-line page: ${JSON.stringify([input, extra])}`, async () => {
  const args = ["-d", "-l", "1", ...extra];
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createPrCommand().execute({
   command: "pr", args: values.args, argumentValues: values, cwd: "/",
   env: { LC_ALL: "C", TZ: "UTC0" },
   fs: createMemoryFuseFileSystem(), stdin: toByteSource(input),
   stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
  assert.equal(evalSyncPr(new TextEncoder().encode(input), args), expected);
 });
}

test("pr registers its default handler with its own command runtime", () => {
 assert.ok(builtInDirectContextExecutors.has(createPrCommand().execute));
 assert.ok(!builtInDirectContextExecutors.has(createPrCommand({ limits: { maxInputBytes: 1 } }).execute));
});

test("pr help works through the standalone portable factory", async () => {
 const values = createCommandArguments(["--help"]);
 let output = "", errors = "";
 let reads = 0;
 const result = await createPrCommand().execute({
  command: "pr", args: values.args, argumentValues: values, cwd: "/", env: {},
  fs: createMemoryFuseFileSystem(),
  stdin: { async *[Symbol.asyncIterator]() { reads++; yield new Uint8Array(); } },
  stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { errors += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 0, output);
 assert.equal(errors, "");
 assert.equal(reads, 0, "help must not consume stdin");
 for (const option of [
  "+FIRST[:LAST]", "-COLUMNS", "--columns=COLUMNS", "--pages=FIRST[:LAST]",
  "-a, --across", "-b", "-c, --show-control-chars", "-d, --double-space",
  "-D, --date-format=FORMAT", "-e[CHAR[WIDTH]], --expand-tabs[=CHAR[WIDTH]]",
  "-f, -F, --form-feed", "-h, --header=HEADER",
  "-i[CHAR[WIDTH]], --output-tabs[=CHAR[WIDTH]]", "-J, --join-lines",
  "-l, --length=LINES", "-m, --merge", "-n[SEP[DIGITS]], --number-lines[=SEP[DIGITS]]",
  "-N, --first-line-number=NUMBER", "-o, --indent=MARGIN", "-r, --no-file-warnings",
  "-s[CHAR], --separator[=CHAR]", "-S[STRING], --sep-string[=STRING]",
  "-t, --omit-header", "-T, --omit-pagination", "-v, --show-nonprinting",
  "-w, --width=WIDTH", "-W, --page-width=WIDTH", "--help", "--version",
 ]) assert.ok(output.includes(option), `help missing ${option}`);
});

for (const [width, missing, line] of [[40, ["/missing"], "abcdefghijklmnopqrstuvwxyz"], [2, ["/missing1", "/missing2"], "ab"]] as const) {
 test(`pr merge matches GNU 9.12 missing-file behavior at width ${width}`, async () => {
  const values = createCommandArguments(["-t", "-w", String(width), "-m", ...missing, "-"]);
  let stdout = "", stderr = "";
  const result = await createPrCommand().execute({
   command: "pr", args: values.args, argumentValues: values, cwd: "/", env: {},
   fs: createMemoryFuseFileSystem(), stdin: toByteSource(line + "\n"),
   stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout, width === 40 ? line.slice(0, 19) + "\n" : "");
  assert.ok(stderr.includes(width === 40 ? "/missing" : "page width too narrow"));
 });
}
