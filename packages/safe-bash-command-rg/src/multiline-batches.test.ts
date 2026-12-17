import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createRgCommand } from "./index.js";
import { Matcher } from "./matcher.js";
import { Printer } from "./output.js";
import type { Line } from "./shared.js";

async function search(flags: readonly string[], input: string, options: Parameters<typeof createRgCommand>[0] = {}, signal = new AbortController().signal) {
  const values = createCommandArguments(["-U", ...flags, "-"]);
  let stdout = "", stderr = "";
  const result = await createRgCommand(options).execute({
    command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { stdout, stderr, exitCode: result.exitCode };
}

for (const [tail, flags] of [["b\na\n", ["-r", "z"]], ["b\na\n", []], ["a\na\n", []], ["a\na\n", ["-r", "z"]]] as const) {
  test(`large multiline record scanning can cancel before splitting the entire input: ${JSON.stringify(tail)}, ${flags.join(" ")}`, async t => {
    const input = "a\n".repeat(32768) + tail;
    const controller = new AbortController();
    const reason = new Error("stop record scanning");
    let matchingComplete = false, scans = 0, checkpoints = 0;
    const matchBuffer = Matcher.prototype.matchBuffer;
    t.mock.method(Matcher.prototype, "matchBuffer", function (this: Matcher, ...args: Parameters<typeof matchBuffer>) {
      const matches = matchBuffer.apply(this, args);
      matchingComplete = true;
      return matches;
    });
    const indexOf = Uint8Array.prototype.indexOf;
    t.mock.method(Uint8Array.prototype, "indexOf", function (this: Uint8Array, value: number, offset?: number) {
      if (matchingComplete && value === 10 && this.length === input.length) scans++;
      return indexOf.call(this, value, offset);
    });
    registerYieldCheckpoint(controller.signal, () => {
      if (matchingComplete && ++checkpoints === 8) controller.abort(reason);
    });
    await assert.rejects(search(["--text", ...flags, "b\\na"], input, {}, controller.signal), error => error === reason);
    assert.ok(scans > 0 && scans <= 256, `expected one bounded batch before cancellation, scanned ${scans} records`);
  });
}

for (const [delimiter, flags, pattern, output] of [
  ["\n", [], "b\\na", "32769:65536:b\n32770:65538:a\n"],
  ["\r\n", ["--crlf"], "b\\r\\na", "32769:98304:b\r\n32770:98307:a\r\n"],
] as const) {
  test(`large multiline search preserves late record numbers and offsets: ${JSON.stringify(delimiter)}`, async () => {
    const input = (`a${delimiter}`).repeat(32768) + `b${delimiter}a${delimiter}`;
    assert.deepEqual(await search(["-nb", ...flags, pattern], input), { stdout: output, stderr: "", exitCode: 0 });
  });
}

test("large multiline search preserves context across batch boundaries", async () => {
  const input = "x\n".repeat(32895) + "b\na\nz\n";
  assert.deepEqual(await search(["-n", "-C", "1", "b\\na"], input), {
    stdout: "32895-x\n32896:b\n32897:a\n32898-z\n", stderr: "", exitCode: 0,
  });
});

test("large multiline JSON keeps match and searched-byte totals", async () => {
  const input = "x\n".repeat(32768) + "b\na\n";
  const result = await search(["--json", "b\\na"], input);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  const events = result.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(events.filter(event => event.type === "match").map(event => [event.data.line_number, event.data.absolute_offset, event.data.lines.text]), [
    [32769, 65536, "b\n"], [32770, 65538, "a\n"],
  ]);
  for (const event of events.filter(event => event.type === "end" || event.type === "summary")) {
    assert.equal(event.data.stats.matches, 1);
    assert.equal(event.data.stats.matched_lines, 2);
    assert.equal(event.data.stats.bytes_searched, input.length);
  }
});

test("large multiline search reports stats and empty matches", async () => {
  const input = "x\n".repeat(32768) + "b\na\n";
  const result = await search(["--stats", "b\\na"], input);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.startsWith("b\na\n"));
  assert.ok(result.stdout.includes("1 matches\n2 matched lines\n"));
  assert.ok(result.stdout.includes(`${input.length} bytes searched\n`));
  assert.deepEqual(await search(["z\\nz"], input), { stdout: "", stderr: "", exitCode: 1 });
});

test("large multiline search detects a binary byte past an early match", async () => {
  const input = "b\na\n" + "x\n".repeat(32768) + "\0";
  assert.deepEqual(await search(["b\\na"], input), {
    stdout: 'binary file matches (found "\\0" byte around offset 65540)\n', stderr: "", exitCode: 0,
  });
  assert.deepEqual(await search(["--text", "b\\na"], input), { stdout: "b\na\n", stderr: "", exitCode: 0 });
});

for (const flags of [["-q"], ["-m", "1"]]) {
  test(`large multiline early exit preserves input and line limits: ${flags.join(" ")}`, async () => {
    const input = "b\na\n" + "x\n".repeat(32768) + "long\n";
    assert.deepEqual(await search([...flags, "b\\na"], input), { stdout: flags[0] === "-q" ? "" : "b\n", stderr: "", exitCode: 0 });
    for (const options of [{ maxFileBytes: 65536 }, { maxLineBytes: 3 }]) {
      const result = await search([...flags, "b\\na"], input, options);
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("maxFileBytes" in options ? "maxBytes" : "line byte limit exceeded"), result.stderr);
    }
  });
}

test("large multiline replacement keeps cross-record groups", async () => {
  assert.deepEqual(await search(["-r", "X", "b\\na"], "x\n".repeat(32768) + "b\na\n"), {
    stdout: "X\n", stderr: "", exitCode: 0,
  });
});

test("large multiline search preserves NUL-delimited records", async () => {
  assert.deepEqual(await search(["--null-data", "-nb", "b\\na"], "x\0".repeat(32768) + "b\na\0"), {
    stdout: "32769:65536:b\na\0", stderr: "", exitCode: 0,
  });
});

for (const [delimiter, flags, pattern] of [
  ["\n", [], "b\\na"],
  ["\r\n", ["--crlf"], "b\\r\\na"],
  ["\0", ["--null-data"], "b\\x00a"],
] as const) {
  test(`replacement groups merge across input and output batches: ${JSON.stringify(delimiter)}`, async () => {
    // The first matching record ends the input batch; the next matching block
    // also needs to merge with the retained output batch's final group.
    const prefix = (`x${delimiter}`).repeat(32895);
    const tail = `b${delimiter}a${delimiter}b${delimiter}a${delimiter}z${delimiter}`;
    for (const mode of [[], ["-C", "1"], ["-m", "1"], ["-q"]]) {
      const args = [...flags, ...mode, "-r", "X", pattern];
      assert.deepEqual(await search(args, prefix + tail), await search(args, `x${delimiter}` + tail));
    }
    assert.deepEqual(await search([...flags, "-r", "Y", pattern], prefix), {
      stdout: "", stderr: "", exitCode: 1,
    });
  });
}

test("ordinary multiline output reuses consumed lines after delayed printing", async t => {
  const lines = new Set<Line>();
  const original = Printer.prototype.record;
  t.mock.method(Printer.prototype, "record", async function (this: Printer, ...args: Parameters<typeof original>) {
    const line = args[1];
    lines.add(line);
    const before = [line.number, line.offset, ...line.content];
    await new Promise<void>(resolve => setImmediate(resolve));
    await original.apply(this, args);
    assert.deepEqual([line.number, line.offset, ...line.content], before);
  });
  const input = "x\n".repeat(32768) + "b\na\n".repeat(256);
  const expected = Array.from({ length: 512 }, (_, i) => `${32769 + i}:${65536 + 2 * i}:${i % 2 ? "a" : "b"}\n`).join("");
  assert.deepEqual(await search(["-nb", "b\\na"], input), { stdout: expected, stderr: "", exitCode: 0 });
  assert.equal(lines.size, 128, "keep one batch of line objects for all output records");
  const previous = new Set(lines);
  lines.clear();
  assert.deepEqual(await search(["-nb", "b\\na"], input), { stdout: expected, stderr: "", exitCode: 0 });
  assert.equal(lines.size, 128);
  for (const line of lines) assert.ok(!previous.has(line), "do not share input between invocations");
});

test("multiline before-context can retain more than one consumed batch", async () => {
  const prefix = "x\n".repeat(32768);
  const context = Array.from({ length: 257 }, (_, i) => `context-${i}\n`).join("");
  assert.deepEqual(await search(["-B", "257", "b\\na"], prefix + context + "b\na\n"), {
    stdout: context + "b\na\n", stderr: "", exitCode: 0,
  });
});


test("reused batches preserve overlapping and empty match spans", async t => {
  const prefix = "x\n".repeat(32895);
  const start = prefix.length;
  t.mock.method(Matcher.prototype, "matchBuffer", () => [
    { start, end: start + 9 },
    { start: start + 1, end: start + 1 },
    { start: start + 2, end: start + 3 },
    { start: start + 4, end: start + 5 },
    { start: start + 9, end: start + 9 },
  ]);
  const result = await search(["--json", "a\\nb"], prefix + "a\nb\nc\nd\nz");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  const events = result.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(events.filter(event => event.type === "match").map(event => [
    event.data.line_number, event.data.absolute_offset, event.data.lines.text,
    event.data.submatches.map((match: { start: number; end: number }) => [match.start, match.end]),
  ]), [
    [32896, start, "a\n", [[0, 1], [1, 1]]],
    [32897, start + 2, "b\n", [[0, 1], [0, 1]]],
    [32898, start + 4, "c\n", [[0, 1], [0, 1]]],
    [32899, start + 6, "d\n", [[0, 1]]],
    [32900, start + 8, "z", [[0, 1], [1, 1]]],
  ]);
});
