import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createRgCommand } from "./index.js";
import { Matcher } from "./matcher.js";

async function search(flags: readonly string[], input: string, signal = new AbortController().signal) {
  const values = createCommandArguments([...flags, "-"]);
  let stdout = "", stderr = "";
  const result = await createRgCommand().execute({
    command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { stdout, stderr, exitCode: result.exitCode };
}

for (const flags of [["-Unb", "--column"], ["-Unob", "--column"], ["-Uc"], ["-U", "--count-matches"], ["-U", "--json"]]) {
  test(`multiline bookkeeping scales with matches: ${flags.join(" ")}`, async t => {
    let visits = 0;
    const original = Matcher.prototype.matchBuffer;
    t.mock.method(Matcher.prototype, "matchBuffer", function (this: Matcher, ...args: Parameters<typeof original>) {
      // Run the real matcher; count subsequent span inspections by the command.
      return original.apply(this, args).map(match => new Proxy(match, {
        get(target, key, receiver) {
          if (key === "start" || key === "end") visits++;
          return Reflect.get(target, key, receiver);
        },
      }));
    });
    let previous = 0;
    for (const count of [128, 256, 512]) {
      visits = 0;
      const result = await search([...flags, "a\\nb"], "a\nb\n".repeat(count));
      const expected = flags.includes("-Uc") || flags.includes("--count-matches") ? `${count}\n`
        : Array.from({ length: count }, (_, i) => `${2 * i + 1}:1:${4 * i}:a\n${2 * i + 2}:1:${4 * i + (flags.includes("-Unob") ? 0 : 2)}:b\n`).join("");
      if (flags.includes("--json")) {
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        const events = result.stdout.trim().split("\n").map(line => JSON.parse(line));
        const matches = events.filter(event => event.type === "match");
        assert.equal(matches.length, 1);
        assert.equal(matches[0].data.lines.text, "a\nb\n".repeat(count));
        assert.deepEqual(matches[0].data.submatches, Array.from({ length: count }, (_, i) => ({
          match: { text: "a\nb" }, start: 4 * i, end: 4 * i + 3,
        })));
        assert.equal(events.at(-1).data.stats.matches, count);
        assert.equal(events.at(-1).data.stats.matched_lines, count * 2);
      } else {
        assert.deepEqual(result, { stdout: expected, stderr: "", exitCode: 0 });
      }
      t.diagnostic(`${count} matches: ${visits} span inspections`);
      assert.ok(visits <= count * 64, `expected linear work, got ${visits} inspections for ${count} matches`);
      if (previous) assert.ok(visits <= previous * 2.1, "doubling input should approximately double bookkeeping");
      previous = visits;
    }
  });
}

test("multiline JSON retains complete nested and zero-width spans at record boundaries", async t => {
  t.mock.method(Matcher.prototype, "matchBuffer", () => [
    { start: 0, end: 9 },
    { start: 1, end: 1 },
    { start: 2, end: 3 },
    { start: 4, end: 5 },
    { start: 9, end: 9 },
  ]);
  const result = await search(["-U", "--json", "a\\nb"], "a\nb\nc\nd\nz");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  const events = result.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(events.filter(event => event.type === "match").map(event => ({
    line: event.data.line_number,
    offset: event.data.absolute_offset,
    spans: event.data.submatches.map((match: { start: number; end: number }) => [match.start, match.end]),
  })), [
    { line: 1, offset: 0, spans: [[0, 9], [1, 1], [2, 3], [4, 5], [9, 9]] },
  ]);
  assert.equal(events.at(-1).data.stats.matches, 5);
  assert.equal(events.at(-1).data.stats.matched_lines, 5);
});

for (const [flags, input] of [
  [["-U", "--json", "a\\nb"], "a\nb\n".repeat(512)],
  [["-Uo", "a\\nb"], "a\nb\n".repeat(512)],
  [["-Uo", "a\\nb"], `${"x".repeat(8192)}a\nb\n`],
  [["-Uo", "a[^z]*\\nb"], `a${"x".repeat(8192)}\nb\n`],
  [["-U", "--count-matches", "a|\\n"], "a".repeat(8192)],
  [["-U", "-r", "X", "a|\\n"], "a".repeat(8192)],
] as const) {
  test(`multiline bookkeeping cooperatively cancels: ${flags.join(" ")} (${input.length} bytes)`, async t => {
    const controller = new AbortController();
    const reason = new Error("stop multiline bookkeeping");
    let matchingComplete = false, checkpoints = 0;
    const original = Matcher.prototype.matchBuffer;
    t.mock.method(Matcher.prototype, "matchBuffer", function (this: Matcher, ...args: Parameters<typeof original>) {
      const matches = original.apply(this, args);
      matchingComplete = true;
      return matches;
    });
    registerYieldCheckpoint(controller.signal, () => {
      if (matchingComplete && ++checkpoints === 64) controller.abort(reason);
    });
    await assert.rejects(search(flags, input, controller.signal), error => error === reason);
    assert.equal(checkpoints, 64);
  });
}
