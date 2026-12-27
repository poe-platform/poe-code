import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { syncCommandEvaluators } from "safe-bash-contracts/runtime-control";
import { createPrCommand, evalSyncPr } from "./index.js";
import { nativeCases } from "./fixtures.js";

for (const name of ["merge-repeated-stdin", "sequential-repeated-stdin"]) {
  test(`pr synchronous evaluator matches recorded ${name}`, () => {
    const fixture = nativeCases.find(fixture => fixture.name === name)!;
    const input = Buffer.from(fixture.inputHex!, "hex");
    const original = Uint8Array.from(input);
    assert.equal(syncCommandEvaluators.evalSyncPr, evalSyncPr);
    const output = syncCommandEvaluators.evalSyncPr(input, fixture.args, () => {
      assert.fail("stdin operands must not read files");
    });
    assert.notEqual(output, undefined);
    assert.equal(Buffer.from(output!).toString("hex"), fixture.stdoutHex);
    assert.deepEqual(Uint8Array.from(input), original);
  });
}

for (const args of [["-t"], ["-T"], ["-t", "-n"]]) {
  for (const bomFirst of [false, true]) {
    const line = bomFirst ? "beta\n" : "alpha\n";
    const inputs = [Buffer.from(line), Buffer.from(`\ufeff${line}`)];
    if (bomFirst) inputs.reverse();
    const sequence = [...inputs, ...inputs];
    const prefix = args.includes("-n") ? "    1\t" : "";
    const name = `${args.join(" ")}, BOM ${bomFirst ? "first" : "second"}`;

    test(`pr synchronous cache preserves BOM bytes: ${name}`, () => {
      for (const input of sequence) {
        const output = evalSyncPr(input, args);
        assert.notEqual(output, undefined);
        assert.deepEqual(Buffer.from(output!, "latin1"), Buffer.concat([Buffer.from(prefix), input]));
      }
    });

    test(`pr asynchronous output preserves BOM bytes: ${name}`, async () => {
      for (const chunkSize of [1, 17]) {
        for (const input of sequence) {
          const values = createCommandArguments(args);
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          const result = await createPrCommand().execute({
            command: "pr", args: values.args, argumentValues: values, cwd: "/",
            env: { LC_ALL: "C", TZ: "UTC0" }, fs: createMemoryFuseFileSystem(),
            stdin: { async *[Symbol.asyncIterator]() {
              for (let offset = 0; offset < input.length; offset += chunkSize) {
                yield input.subarray(offset, offset + chunkSize);
              }
            } },
            stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
            stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
            signal: new AbortController().signal,
          });
          assert.equal(result.exitCode, 0);
          assert.equal(Buffer.concat(stderr).length, 0);
          assert.deepEqual(Buffer.concat(stdout), Buffer.concat([Buffer.from(prefix), input]));
        }
      }
    });
  }
}

test("pr synchronous evaluator still falls back for invalid UTF-8", () => {
  for (const input of [Buffer.from([0xff]), Buffer.from([0xef, 0xbb]), Buffer.from([0xef, 0xbb, 0xbf, 0xff])]) {
    assert.equal(evalSyncPr(input, ["-t"]), undefined);
  }
});
