import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createEnvsubstCommand } from "./index.js";

for (const operand of ["x".repeat(64), "é", "€", "😀", "\ud800", "\udc00", "\ud800x", "\udc00\ud800"]) {
  for (const prefix of [[], ["--"]]) {
    const args = [...prefix, operand];
    const size = args.reduce((total, arg) => total + Buffer.byteLength(arg), 0);
    for (const maxArgumentBytes of new Set([1, size - 1, size, Infinity])) {
      test(`envsubst admits ${JSON.stringify(args)} within ${maxArgumentBytes} argument bytes`, async t => {
        const commandArgs = createCommandArguments(args).args;
        const fs = createMemoryFuseFileSystem();
        const stdout: Uint8Array[] = [];
        const stderr: Uint8Array[] = [];
        let readStdin = false;
        let operandEncodings = 0;
        const encode = TextEncoder.prototype.encode;
        t.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, text: string) {
          if (text === operand) operandEncodings++;
          return encode.call(this, text);
        });

        const result = await createEnvsubstCommand({ limits: { maxArgumentBytes } }).execute({
          command: "envsubst", args: commandArgs, cwd: "/", env: {}, fs,
          stdin: { async *[Symbol.asyncIterator]() { readStdin = true; yield* []; } },
          stdout: { async write(chunk) { stdout.push(chunk); } },
          stderr: { async write(chunk) { stderr.push(chunk); } },
          signal: new AbortController().signal,
        });

        const rejected = maxArgumentBytes < size;
        assert.equal(result.exitCode, rejected ? 1 : 0);
        assert.equal(Buffer.concat(stderr).toString(), rejected ? "envsubst: argument budget exceeded\n" : "");
        assert.equal(Buffer.concat(stdout).byteLength, 0);
        assert.equal(readStdin, !rejected);
        assert.equal(operandEncodings, rejected ? 0 : 1, "only encode the format after its arguments fit the budget");
      });
    }
  }
}
