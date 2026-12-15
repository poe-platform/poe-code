import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { CompressedDataError } from "./errors.js";
import { planOperands } from "./files.js";
import { runOperand } from "./operand.js";
import { createOptionsParser, formats, profiles } from "./options.js";
import { DecodedBudget } from "./stream.js";

// bzip2 1.0.8 -f copies unrecognized input when decompressing, including
// file output and implicit stdin/stdout. Test mode still validates the stream.
const parseOptions = createOptionsParser([...profiles, { ...formats.xz, format: "xz", names: ["xz", "unxz", "xzcat"] }]);
const plain = Buffer.from("plain input\0\xff\n", "latin1");

for (const args of [["-df", "/plain"], ["-dfk", "/plain.bz2"], ["-df"], ["-df", "-"], ["-dfc", "/plain"]]) {
  test(`bzip2 copies unrecognized input: ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const source = args.at(-1)!.startsWith("/") ? args.at(-1)! : undefined;
    if (source) await writeFuseFile(fs, source, plain);
    const stdout: Uint8Array[] = [];
    const context: CommandContext = {
      command: "bzip2", args, cwd: "/", env: {}, fs, stdin: toByteSource(plain),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write() {} }, signal: new AbortController().signal,
    };
    const options = parseOptions("bzip2", args);
    const plans = await planOperands(context, options);
    const plan = plans[0]!;
    assert.equal(await runOperand(context, plan, options, new DecodedBudget()), false);
    assert.deepEqual(Buffer.concat(stdout), plan.destination ? Buffer.alloc(0) : plain);
    if (plan.destination) assert.deepEqual(Buffer.from(await readFuseFile(fs, plan.destination)), plain);
    if (source) {
      if (options.keep || options.stdout) assert.deepEqual(Buffer.from(await readFuseFile(fs, source)), plain);
      else await assert.rejects(statFusePath(fs, source), { code: "ENOENT" });
    }
  });
}

for (const [command, args, input, error] of [
  ["bzip2", ["-d", "/plain.bz2"], plain, CompressedDataError],
  ["bzip2", ["-tf", "/plain.bz2"], plain, CompressedDataError],
  ["bzip2", ["-df", "/plain.bz2"], Buffer.from("BZh9broken"), CompressedDataError],
  ["gzip", ["-df", "/plain.gz"], plain, Error],
  ["xz", ["-df", "/plain.xz"], plain, Error],
] as const) {
  test(`${command} ${args.join(" ")} still rejects invalid compressed data`, async () => {
    const fs = createMemoryFuseFileSystem();
    const source = args[1];
    await writeFuseFile(fs, source, input);
    const context: CommandContext = {
      command, args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write() {} }, signal: new AbortController().signal,
    };
    const options = parseOptions(command, args);
    const [plan] = await planOperands(context, options);
    await assert.rejects(runOperand(context, plan!, options, new DecodedBudget()), error);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, source)), input);
    await assert.rejects(statFusePath(fs, "/plain"), { code: "ENOENT" });
  });
}

for (const args of [["-df", "/plain.bz2"], ["-df"]]) {
  test(`bzip2 passthrough respects decoded byte limits: ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/plain.bz2", plain);
    await writeFuseFile(fs, "/plain", Buffer.from("existing destination"));
    const stdout: Uint8Array[] = [];
    const context: CommandContext = {
      command: "bzip2", args, cwd: "/", env: {}, fs, stdin: toByteSource(plain),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write() {} }, signal: new AbortController().signal,
    };
    const options = parseOptions("bzip2", args);
    const [plan] = await planOperands(context, options);
    const budget = new DecodedBudget(plain.length - 1);
    await assert.rejects(runOperand(context, plan!, options, budget), { code: "EFBIG" });
    assert.equal(budget.exceeded, true);
    const output = Buffer.concat(stdout);
    assert.ok(output.length <= budget.limit);
    assert.deepEqual(output, plain.subarray(0, output.length));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/plain.bz2")), plain);
    assert.equal(Buffer.from(await readFuseFile(fs, "/plain")).toString(), "existing destination");
  });
}
