import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts/command";
import type { CsvLimits } from "safe-bash-csv-engine";
import { csvgrep, type CsvgrepOptions } from "./command.js";
import { nativeSource } from "./test-filesystem.js";

const encoder = new TextEncoder();
async function names(chunks: readonly Uint8Array[], args: string[] = ["-n", "-z1"],
  limits: Partial<CsvLimits> = {}, options?: CsvgrepOptions) {
  let pulls = 0, closes = 0, output = "", error = "";
  const context: CommandContext = {
    command: "csvgrep", args, cwd: "/vfs", env: {},
    signal: new AbortController().signal,
    fs: await nativeSource([], async function* () {}),
    stdin: {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            const value = chunks[pulls++];
            return value === undefined ? { done: true as const, value: undefined }
              : { done: false as const, value };
          },
          async return() {
            closes++;
            return { done: true as const, value: undefined };
          }
        };
      }
    },
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { error += new TextDecoder().decode(bytes); } }
  };
  return { ...await csvgrep(context, options, { limits }), output, error, pulls, closes };
}

for (const chunks of [["x\nlong\n"], ["x\n", "long\n"]]) {
  test(`names ignores oversized body fields with ${chunks.length} source chunk(s)`, async () => {
    const result = await names(chunks.map(chunk => encoder.encode(chunk)));
    assert.equal(result.exitCode, 0, result.error);
    assert.equal(result.output, "  1: x\n");
    assert.equal(result.error, "");
    assert.equal(result.accounting.cells, 1);
    assert.equal(result.accounting.inputBytes, 2);
    assert.equal(result.pulls, 1);
    assert.equal(result.closes, 1);
  });
}

test("names stops at a logical multiline header, including split encodings and EOF", async () => {
  for (const [header, expected] of [["\"x\ny\",z\n", "  1: x\ny\n  2: z\n"],
    ["\"x\ny\",z", "  1: x\ny\n  2: z\n"], ["x", "  1: x\n"]] as const) {
    for (const encoding of ["utf-8", "utf-16-le"]) {
      const bytes = encoding === "utf-8" ? encoder.encode(header) : Buffer.from(header, "utf16le");
      for (const split of [false, true]) {
        const chunks = split ? [...bytes].map(byte => Uint8Array.of(byte)) : [bytes];
        if (header.endsWith("\n")) {
          const last = chunks.pop()!;
          chunks.push(Uint8Array.of(...last, 255));
          chunks.push(encoder.encode("unread body"));
        }
        const result = await names(chunks, ["-n", "-z3", "-e", encoding]);
        assert.equal(result.exitCode, 0, result.error);
        assert.equal(result.output, expected);
        assert.equal(result.error, "");
        assert.equal(result.accounting.inputBytes, bytes.length);
        assert.equal(result.pulls, header.endsWith("\n") ? chunks.length - 1 : chunks.length + 1);
        assert.equal(result.closes, header.endsWith("\n") ? 1 : 0);
      }
    }
  }
});

test("names rejects header errors and finite resource exhaustion", async () => {
  for (const limits of [{ inputBytes: 1 }, { decodedBytes: 1 }, { fieldBytes: 1 },
    { cells: 0 }, { outputBytes: 0 }, { work: 0 }, { retainedBytes: 0 }]) {
    const result = await names([encoder.encode("x\n")], undefined, limits);
    assert.equal(result.exitCode, 1, JSON.stringify(limits));
    assert.equal(result.output, "");
    assert.equal(result.accounting.retainedBytes, 0);
  }
  const oversized = await names([encoder.encode("long\nx\n")]);
  assert.equal(oversized.exitCode, 1);
  assert.equal(oversized.output, "");
  assert.equal(oversized.error, "error: Field character limit exceeded\n");
  assert.equal(oversized.closes, 1);
  const malformed = await names([encoder.encode('"x')], [], {},
    { names: true, dialect: { profile: "utf8-sig-strict-v1" } });
  assert.equal(malformed.exitCode, 1);
  assert.equal(malformed.output, "");
});

test("names uses the same finite budgets for a tiny header with a large same-chunk body", async () => {
  const limits = { inputBytes: 2 * 1024 * 1024, decodedBytes: 4, fieldBytes: 2,
    cells: 1, outputBytes: 7, work: 100, retainedBytes: 2048 };
  const header = await names([encoder.encode("x\n")], undefined, limits);
  const large = await names([encoder.encode("x\n" + "long\n".repeat(200_000))], undefined, limits);
  assert.equal(header.exitCode, 0, header.error);
  assert.equal(large.exitCode, 0, large.error);
  assert.equal(large.output, "  1: x\n");
  assert.equal(large.error, "");
  assert.deepEqual(large.accounting, header.accounting);
  assert.equal(large.pulls, 1);
  assert.equal(large.closes, 1);
});
