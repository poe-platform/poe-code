import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.test-support.js";
import { evalSyncDiff } from "./sync.js";

// Recorded GNU diffutils 3.12 behavior, LC_ALL=C.UTF-8. 3.10 differs here.
for (const [prefix, column] of [
  ["\u0007", 0], ["\f", 0], ["\v", 0],
  ["a\u0007", 1], ["a\f", 1], ["a\v", 1],
  ["a", 1], ["a\b", 0], ["a\r", 0],
] as const) {
  for (const tabsize of [4, 8]) for (const equal of [true, false]) {
    const left = `${prefix}\tX\n`;
    const right = `${prefix}${" ".repeat(tabsize - column - Number(!equal))}X\n`;
    const args = ["-E", `--tabsize=${tabsize}`, "--label=left", "--label=right"];
    const name = `${JSON.stringify(prefix)}, tabsize=${tabsize}, equal=${equal}`;
    for (const buffered of [false, true]) {
      test(`tab comparison controls ${name}, buffered=${buffered}`, async () => {
        const result = await run("diff", ["-I", "NEVER_MATCH", ...args, "left", "right"], {
          buffered, files: { left, right }, env: { LC_ALL: "C.UTF-8" },
        });
        try {
          assert.equal(result.exitCode, equal ? 0 : 1, result.stderr);
          assert.equal(result.stdout, equal ? "" : `1c1\n< ${left}---\n> ${right}`);
          assert.equal(result.stderr, "");
        } finally { await result.fs.destroy(); }
      });
    }
    test(`sync tab comparison controls ${name}`, () => {
      assert.equal(evalSyncDiff(undefined, [...args, "left", "right"], path =>
        Buffer.from(path === "left" ? left : right)), equal ? "" : undefined);
    });
  }
}

for (const control of ["\u0007", "\f", "\v"]) {
  for (const buffered of [false, true]) {
    test(`output tab expansion retains zero-width ${JSON.stringify(control)}, buffered=${buffered}`, async () => {
      const result = await run("diff", ["-I", "NEVER_MATCH", "-t", "left", "right"], {
        buffered, files: { left: `a${control}\tX\n`, right: `a${control}\tY\n` },
        env: { LC_ALL: "C.UTF-8" },
      });
      try {
        assert.equal(result.exitCode, 1, result.stderr);
        assert.equal(result.stdout, `1c1\n< a${control}       X\n---\n> a${control}       Y\n`);
        assert.equal(result.stderr, "");
      } finally { await result.fs.destroy(); }
    });

    test(`tab comparison retains ${JSON.stringify(control)}, buffered=${buffered}`, async () => {
      const left = `${control}\tX\n`, right = "        X\n";
      const result = await run("diff", ["-I", "NEVER_MATCH", "-E", "left", "right"], {
        buffered, files: { left, right }, env: { LC_ALL: "C.UTF-8" },
      });
      try {
        assert.equal(result.exitCode, 1, result.stderr);
        assert.equal(result.stdout, `1c1\n< ${left}---\n> ${right}`);
        assert.equal(result.stderr, "");
        assert.equal(evalSyncDiff(undefined, ["-E", "left", "right"], path =>
          Buffer.from(path === "left" ? left : right)), undefined);
      } finally { await result.fs.destroy(); }
    });
  }

  for (const equal of [true, false]) {
    test(`tab comparison with reused seven-byte input ${JSON.stringify(control)}, equal=${equal}`, async () => {
      const left = `aaaaaaa${control}\tX\n`;
      const right = `aaaaaaa${control}${" ".repeat(equal ? 1 : 8)}X\n`;
      const input = Buffer.from(left), chunk = new Uint8Array(7);
      const result = await run("diff", ["-E", "--label=left", "--label=right", "-", "right"], {
        files: { right }, env: { LC_ALL: "C.UTF-8" },
        input: (async function* () {
          for (let offset = 0; offset < input.length; offset += chunk.length) {
            const part = input.subarray(offset, offset + chunk.length);
            chunk.set(part);
            yield chunk.subarray(0, part.length);
          }
        })(),
      });
      try {
        assert.equal(result.exitCode, equal ? 0 : 1, result.stderr);
        assert.equal(result.stdout, equal ? "" : `1c1\n< ${left}---\n> ${right}`);
        assert.equal(result.stderr, "");
      } finally { await result.fs.destroy(); }
    });
  }
}
