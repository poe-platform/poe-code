import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, setEnvironmentValue, shellValueFromBytes } from "safe-bash-contracts";
import { createEnvsubstCommand } from "./index.js";

for (const value of ["x".repeat(64), "é".repeat(32), "😀".repeat(16), Uint8Array.from({ length: 64 }, (_, i) => i % 2 ? 255 : 0)]) {
  for (const { chunks, prefix, references, rejectedCopies, limit } of [
    { chunks: ["$A"], prefix: "", references: 1, rejectedCopies: 0, limit: 1 },
    { chunks: ["x", "${A}"], prefix: "x", references: 1, rejectedCopies: 0, limit: 64 },
    { chunks: ["${A}", "$A"], prefix: "", references: 2, rejectedCopies: 1, limit: 127 },
  ]) {
    const bytes = typeof value === "string" ? Buffer.from(value) : value;
    const expected = Buffer.concat([Buffer.from(prefix), ...Array.from({ length: references }, () => bytes)]);
    for (const maxOutputBytes of [limit, expected.byteLength, Infinity]) {
      test(`envsubst admits ${typeof value === "string" ? value[0] : "binary"} replacements for ${chunks.join("|")} with ${maxOutputBytes} output bytes`, async t => {
        const env: Record<string, string> = {};
        setEnvironmentValue(env, "A", typeof value === "string" ? value : shellValueFromBytes(value));
        const input = chunks.map(chunk => Buffer.from(chunk));
        const stdout: Uint8Array[] = [];
        const stderr: Uint8Array[] = [];
        const args = createCommandArguments([]).args;
        const fs = createMemoryFuseFileSystem();
        let closed = false;
        let conversions = 0;
        const encode = TextEncoder.prototype.encode;
        t.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, text: string) {
          if (typeof value === "string" && text === value) conversions++;
          return encode.call(this, text);
        });
        const array = Uint8Array;
        t.mock.method(globalThis, "Uint8Array", new Proxy(array, {
          construct(target, args) {
            if (typeof value !== "string" && args[0] instanceof array && args[0].byteLength === bytes.byteLength) conversions++;
            return Reflect.construct(target, args);
          },
        }));
        const result = await createEnvsubstCommand({ maxOutputBytes }).execute({
          command: "envsubst", args, cwd: "/", env, fs,
          stdin: { async *[Symbol.asyncIterator]() {
            try { yield* input; } finally { closed = true; }
          } },
          stdout: { async write(chunk) { stdout.push(chunk); } },
          stderr: { async write(chunk) { stderr.push(chunk); } },
          signal: new AbortController().signal,
        });
        const rejected = maxOutputBytes < expected.byteLength;
        assert.equal(result.exitCode, rejected ? 1 : 0);
        assert.equal(conversions, rejected ? rejectedCopies : references, "only replacements fitting the remaining budget may be encoded or copied");
        assert.equal(closed, true);
        assert.deepEqual(Buffer.concat(stdout), rejected ? expected.subarray(0, prefix.length + rejectedCopies * bytes.byteLength) : expected);
        assert.equal(Buffer.concat(stderr).toString(), rejected ? "envsubst: output byte budget exceeded\n" : "");
      });
    }
  }
}
