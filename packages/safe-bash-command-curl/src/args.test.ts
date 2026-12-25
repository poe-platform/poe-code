import assert from "node:assert/strict";
import test from "node:test";
import { limitsFor } from "safe-bash-network-engine/shared";
import { parseArguments } from "./args.js";

test("path-as-is is reversible and resets between operations", () => {
  const url = "https://example.test/a/../echo";
  assert.equal(parseArguments(["--path-as-is", url], limitsFor()).pathAsIs, true);
  assert.equal(parseArguments(["--path-as-is", "--no-path-as-is", url], limitsFor()).pathAsIs, false);
  const parsed = parseArguments(["--path-as-is", url, "--next", url], limitsFor());
  assert.equal(parsed.pathAsIs, true);
  assert.ok(!parsed.operations![0]!.pathAsIs);
});

for (const [option, property, multiplier] of [
  ["retry", "retries", 1], ["retry-delay", "retryDelayMs", 1000],
  ["retry-max-time", "retryMaxTimeMs", 1000], ["continue-at", "continueAt", 1],
] as const) {
  test(`${option} accepts a positive sign and leading ASCII whitespace`, () => {
    for (const prefix of ["", "+", " ", "\t", "\n", "\r", "\v", "\f", " \t\n\r\v\f+"]) {
      for (const amount of [0, 1]) {
        const value = `${prefix}${amount}`;
        const parsed = parseArguments([`--${option}`, value, "https://example.test"], limitsFor());
        assert.equal(parsed[property], option === "retry-max-time" && amount === 0 ? Infinity : amount * multiplier, value);
      }
    }
  });

  test(`${option} rejects negative, incomplete, trailing, and unsafe operands`, () => {
    for (const value of ["", " ", "+", " +", "-1", " -1", "-0", "+-1", "++1", "+ 1",
      "1 ", "1\t", "1\n", "1\r", "1\v", "1\f", "1x", "1e2", "0x10", "\u00a01", "1\u00a0",
      "+9007199254740992", " 9007199254740992"]) {
      assert.throws(() => parseArguments([`--${option}`, value, "https://example.test"], limitsFor()), { exitCode: 2 }, value);
    }
  });
}

test("signed numeric options retain host caps and safe resume offsets", () => {
  const parsed = parseArguments(["--retry", " +9007199254740991", "--retry-delay", "+9007199254740991",
    "--max-filesize", " +9007199254740991", "--continue-at", " +9007199254740991", "https://example.test"],
  limitsFor({ maxRetries: 2, maxTimeMs: 50, maxDownloadBytes: 10 }));
  assert.equal(parsed.retries, 2);
  assert.equal(parsed.retryDelayMs, 50);
  assert.equal(parsed.maxFileSize, 10);
  assert.equal(parsed.continueAt, Number.MAX_SAFE_INTEGER);
  assert.equal(parseArguments(["-C", "-", "https://example.test"], limitsFor()).continueAt, "auto");
});

test("the last user-agent option replaces previous values, including an empty value", () => {
  for (const agent of ["Agent2", ""]) {
    const parsed = parseArguments(["-A", "Agent1", "-A", agent, "https://example.test"], limitsFor());
    assert.equal(parsed.agent, agent);
    assert.deepEqual(parsed.headers, []);
  }
});

test("curl accepts Host, Connection, and empty Expect header overrides", () => {
  const parsed = parseArguments(["-H", "Host: example.test", "-H", "Connection: close", "-H", "Expect:", "https://example.test"], limitsFor());
  assert.deepEqual(parsed.headers, [["Host", "example.test"], ["Connection", "close"], ["Expect", null]]);
});

for (const [suffix, multiplier] of [["", 1], ["B", 1], ["b", 1], ["K", 1024], ["k", 1024],
  ["M", 1024 ** 2], ["m", 1024 ** 2], ["G", 1024 ** 3], ["g", 1024 ** 3]] as const) {
  test(`max-filesize accepts ${JSON.stringify(suffix)} and checks its safe integer boundary`, () => {
    for (const amount of [0, 2, Math.floor(Number.MAX_SAFE_INTEGER / multiplier)]) {
      const parsed = parseArguments(["--max-filesize", `${amount}${suffix}`, "https://example.test"], limitsFor());
      assert.equal(parsed.maxFileSize, amount === 0 ? Infinity : amount * multiplier);
    }
    const overflow = `${Math.floor(Number.MAX_SAFE_INTEGER / multiplier) + 1}${suffix}`;
    assert.throws(() => parseArguments(["--max-filesize", overflow, "https://example.test"], limitsFor({ maxDownloadBytes: 2 })),
      { exitCode: 2 });
  });
}

test("max-filesize rejects malformed sizes", () => {
  for (const value of ["", "K", "B", "1KB", "1KiB", "1T", "1.5K", "-1K", "1e3", "1 K", "1K ", "9007199254740992", "999999999999999999999999G"]) {
    assert.throws(() => parseArguments(["--max-filesize", value, "https://example.test"], limitsFor()), { exitCode: 2 }, value);
  }
});

test("max-filesize suffixes cannot increase the host download cap", () => {
  const parsed = parseArguments(["--max-filesize", "1G", "https://example.test"], limitsFor({ maxDownloadBytes: 2 }));
  assert.equal(parsed.maxFileSize, 2);
});

test("curl argument parsing stops at help/version, including within short clusters", () => {
  for (const args of [["--help", "--version", "--not-real"], ["-hV?"], ["--version", "--help", "--not-real"], ["-Vh?"]]) {
    const parsed = parseArguments(args, limitsFor());
    const help = args[0] === "--help" || args[0] === "-hV?";
    assert.equal(parsed.help, help);
    assert.equal(parsed.version, !help);
  }
});
