import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { planOperands } from "./files.js";
import { runOperand } from "./operand.js";
import { parseOptions } from "./options.js";
import { DecodedBudget } from "./stream.js";

// Zstandard 1.5.7: checksummed "hi\n", with and without its frame content size.
const input = Buffer.from("hi\n");
const known = Buffer.from("28b52ffd240319000068690a343d5092", "hex");
const unknown = Buffer.from("28b52ffd045819000068690a343d5092", "hex");

async function compress(args: string[], data = input) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", data);
  const output: Uint8Array[] = [];
  const context: CommandContext = {
    command: "zstd", args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () { yield data; })(),
    stdout: { async write(bytes) { output.push(bytes.slice()); } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
  };
  const options = parseOptions("zstd", args);
  const plans = await planOperands(context, options);
  for (const plan of plans) assert.equal(await runOperand(context, plan, options, new DecodedBudget()), false);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input")), data);
  return options.stdout || options.operands[0] === "-"
    ? Buffer.concat(output) : Buffer.from(await readFuseFile(fs, "/input.zst"));
}

for (const args of [["input"], ["-c", "input"], ["--stream-size=1", "input"], ["--content-size", "input"], ["--no-content-size", "--content-size", "input"]]) {
  test(`Zstd ${args.join(" ")} pledges the known file size`, async () => {
    assert.deepEqual(await compress(args), known);
  });
}
for (const args of [[], ["--content-size"], ["--stream-size=3"], ["--stream-size=3", "--no-content-size"]]) {
  test(`Zstd stdin ${args.join(" ")} preserves streaming size semantics`, async () => {
    const result = await compress(args);
    assert.equal(Boolean(result[4]! & 0xe0), args.includes("--stream-size=3") && !args.includes("--no-content-size"));
    if (!args.length) assert.deepEqual(result, unknown);
  });
}
for (const args of [["--no-content-size", "input"], ["-c", "--no-content-size", "input"], ["--content-size", "--no-content-size", "input"]]) {
  test(`Zstd ${args.join(" ")} omits the known frame content size`, async () => {
    const result = await compress(args);
    assert.equal(result[4]! & 0xe0, 0);
  });
}
test("Zstd empty named files pledge zero bytes", async () => {
  const result = await compress(["input"], Buffer.alloc(0));
  assert.equal(result[4]! & 0x20, 0x20);
  assert.equal(result[5], 0);
});
test("Zstd explicit stream sizes remain enforced when content size is hidden", async () => {
  await assert.rejects(compress(["--no-content-size", "--stream-size=1"]), /codec|size|corrupt/i);
});
