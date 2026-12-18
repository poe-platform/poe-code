import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

const env = { JQ_COLORS: "31:32:33:34:35:36:37:90:91" };

test("forced color uses the invocation's JQ_COLORS", async () => {
  const result = await run(["-cC", "."], "null", {}, { env });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "\x1b[31mnull\x1b[0m\n");
});

for (const [palette, expected, diagnostic] of [
  ["", "\x1b[0;90mnull\x1b[0m\n", ""],
  ["31:", "\x1b[31mnull\x1b[0m\n", ""],
  [":32", "\x1b[mnull\x1b[0m\n", ""],
  ["38;5;196", "\x1b[38;5;196mnull\x1b[0m\n", ""],
  ["123456789012", "\x1b[123456789012mnull\x1b[0m\n", ""],
  ["1234567890123", "\x1b[0;90mnull\x1b[0m\n", "Failed to set $JQ_COLORS\n"],
  ["31:invalid", "\x1b[0;90mnull\x1b[0m\n", "Failed to set $JQ_COLORS\n"],
  ["31:\x1b[2J", "\x1b[0;90mnull\x1b[0m\n", "Failed to set $JQ_COLORS\n"],
]) {
  test(`JQ_COLORS accepts bounded SGR fields: ${JSON.stringify(palette)}`, async () => {
    const result = await run(["-cC", "."], "null", {}, { env: { JQ_COLORS: palette! } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, diagnostic);
  });
}

test("missing palette entries retain defaults and extra entries are ignored", async () => {
  const partial = await run(["-cC", "."], 'false true 1 "x" [] {}', {}, { env: { JQ_COLORS: "31::33" } });
  assert.equal(partial.exitCode, 0, partial.stderr);
  assert.equal(partial.stdout, '\x1b[mfalse\x1b[0m\n\x1b[33mtrue\x1b[0m\n\x1b[0;39m1\x1b[0m\n\x1b[0;32m"x"\x1b[0m\n\x1b[1;39m[]\x1b[0m\n\x1b[1;39m{}\x1b[0m\n');
  const extra = await run(["-cC", "."], "null", {}, { env: { JQ_COLORS: env.JQ_COLORS + ":invalid" } });
  assert.equal(extra.exitCode, 0, extra.stderr);
  assert.equal(extra.stderr, "");
  assert.equal(extra.stdout, "\x1b[31mnull\x1b[0m\n");
});

test("monochrome, raw strings and default output retain their behavior", async () => {
  for (const flags of ["-cCM", "-cMC", "-c"]) {
    const result = await run([flags, "."], "null", {}, { env });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "null\n");
  }
  const raw = await run(["-rC", "."], '"text"', {}, { env });
  assert.equal(raw.exitCode, 0, raw.stderr);
  assert.equal(raw.stdout, "text\n");
  const defaults = await run(["-cC", "."], "null");
  assert.equal(defaults.exitCode, 0, defaults.stderr);
  assert.equal(defaults.stdout, "\x1b[0;90mnull\x1b[0m\n");
});

for (const palette of ["31", ":", "123456789012"]) {
  test(`color escape bytes are admitted before writing: ${palette}`, async () => {
    const expected = `\x1b[${palette === ":" ? "" : palette}mnull\x1b[0m\n`;
    for (const maxOutputBytes of [Buffer.byteLength(expected) - 1, Buffer.byteLength(expected)]) {
      const result = await run(["-cC", "."], "null", { limits: { maxOutputBytes } }, { env: { JQ_COLORS: palette } });
      if (maxOutputBytes === Buffer.byteLength(expected)) {
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, expected);
      } else {
        assert.equal(result.exitCode, 5);
        assert.equal(result.stdout, "");
        assert.ok(result.stderr.includes("maxOutputBytes limit exceeded"), result.stderr);
      }
    }
  });
}

test("the palette is read once per invocation and never leaks into the next invocation", async () => {
  let reads = 0;
  const result = await run(["-cC", "."], "null null", {}, {
    env: { get JQ_COLORS() { reads++; return reads === 1 ? "31" : "32"; } },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(reads, 1);
  assert.equal(result.stdout, "\x1b[31mnull\x1b[0m\n".repeat(2));
  const next = await run(["-cC", "."], "null");
  assert.equal(next.stdout, "\x1b[0;90mnull\x1b[0m\n");
});

test("color output preserves cancellation and closes input", async () => {
  const controller = new AbortController();
  const reason = new Error("stop colored output");
  let closed = false;
  async function* input() {
    try {
      yield new TextEncoder().encode("null\n");
      assert.fail("read after cancellation");
    } finally { closed = true; }
  }
  await assert.rejects(run(["-cC", "."], input(), {}, {
    env, signal: controller.signal,
    stdout: { async write() { controller.abort(reason); } },
  }), error => error === reason);
  assert.equal(closed, true);
});
