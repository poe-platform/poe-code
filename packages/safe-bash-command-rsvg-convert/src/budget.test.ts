import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { decodePng } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { registerInternalYieldCheckpoint, registerYieldCheckpoint, runYieldCheckpoint } from "safe-bash-contracts/yield";
import { expect, test, vi } from "vitest";
import { createRsvgConvertCommand } from "./index.js";

async function fixture(size = 32, output = "out.png") {
  const fs = createMemoryFuseFileSystem();
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" fill="red"/></svg>`;
  await writeFuseFile(fs, "/in.svg", new TextEncoder().encode(source));
  await writeFuseFile(fs, "/out.png", new TextEncoder().encode("original"));
  const stdout = vi.fn();
  const stderr = vi.fn();
  const context: CommandContext = {
    command: "rsvg-convert", args: createCommandArguments(["in.svg", "-o", output]).args,
    fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { write: stdout }, stderr: { write: stderr },
  };
  return { fs, source, stdout, stderr, context };
}

test.each([32, 64])("refuses %i-pixel input before reading or replacing output", async size => {
  const { fs, context, stdout, stderr } = await fixture(size);
  const read = vi.spyOn(fs, "read");
  const reason = new Error("owner budget refused");
  const checkBudget = vi.fn(() => { throw reason; });
  await expect(createRsvgConvertCommand().execute({ ...context, checkBudget })).rejects.toBe(reason);
  expect(checkBudget).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalled();
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(await readFuseFile(fs, "/out.png"))).toBe("original");
});

test.each(["out.png", "in.svg", "-"])("preserves %s when the owner refuses during rendering", async output => {
  const { fs, source, context, stdout, stderr } = await fixture(64, output);
  const reason = new Error("owner budget exhausted");
  let checks = 0;
  await expect(createRsvgConvertCommand().execute({ ...context, checkBudget() {
    if (++checks === 20) throw reason;
  } })).rejects.toBe(reason);
  expect(checks).toBe(20);
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(await readFuseFile(fs, "/out.png"))).toBe("original");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/in.svg"))).toBe(source);
});

test("accepting checks cover rasterization and the final publication boundary", async () => {
  const small = await fixture();
  let smallChecks = 0;
  expect(await createRsvgConvertCommand().execute({ ...small.context, checkBudget() { smallChecks++; } })).toEqual({ exitCode: 0 });
  const large = await fixture(128);
  let largeChecks = 0;
  expect(await createRsvgConvertCommand().execute({ ...large.context, checkBudget() { largeChecks++; } })).toEqual({ exitCode: 0 });
  expect(largeChecks).toBeGreaterThan(smallChecks);
  const image = decodePng(await readFuseFile(large.fs, "/out.png"));
  expect([image.width, image.height, ...image.data.slice(0, 4)]).toEqual([128, 128, 255, 0, 0, 255]);
  expect(large.stderr).not.toHaveBeenCalled();
  const stopped = await fixture(128);
  const reason = new Error("refused before publication");
  let checks = 0;
  await expect(createRsvgConvertCommand().execute({ ...stopped.context, checkBudget() {
    if (++checks === largeChecks) throw reason;
  } })).rejects.toBe(reason);
  expect(new TextDecoder().decode(await readFuseFile(stopped.fs, "/out.png"))).toBe("original");
  expect(stopped.stdout).not.toHaveBeenCalled();
  expect(stopped.stderr).not.toHaveBeenCalled();
});

test("retains parent checkpoints without modifying the caller's signal", async () => {
  const { context } = await fixture();
  const internal = vi.fn();
  const external = vi.fn();
  const checkBudget = vi.fn();
  registerInternalYieldCheckpoint(context.signal, internal);
  registerYieldCheckpoint(context.signal, external);
  expect(await createRsvgConvertCommand().execute({ ...context, checkBudget })).toEqual({ exitCode: 0 });
  expect(internal).toHaveBeenCalled();
  expect(external).toHaveBeenCalledTimes(internal.mock.calls.length);
  expect(checkBudget).toHaveBeenCalled();
  const calls = checkBudget.mock.calls.length;
  await runYieldCheckpoint(context.signal);
  expect(checkBudget).toHaveBeenCalledTimes(calls);
  expect(context.signal.aborted).toBe(false);
});

test.each([{ maxInputBytes: 1 }, { maxElementBytes: 1 }, { maxNodes: 0 }, { maxPixels: 1 }])("keeps the local limit %j with an accepting owner", async limits => {
  const { fs, context, stdout, stderr } = await fixture();
  const checkBudget = vi.fn();
  expect(await createRsvgConvertCommand({ limits }).execute({ ...context, checkBudget })).toEqual({ exitCode: 1 });
  expect(checkBudget).toHaveBeenCalled();
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr).toHaveBeenCalled();
  expect(new TextDecoder().decode(await readFuseFile(fs, "/out.png"))).toBe("original");
});

test("checks the owner while collecting streamed input", async () => {
  const { fs, context, stdout, stderr } = await fixture();
  let reads = 0;
  let checkedDuringInput = false;
  const reason = new Error("stream budget exhausted");
  await expect(createRsvgConvertCommand().execute({
    ...context, args: createCommandArguments(["-o", "out.png"]).args,
    stdin: { async *[Symbol.asyncIterator]() {
      for (let index = 0; index < 256; index++) { reads++; yield new TextEncoder().encode(" "); }
    } },
    checkBudget() {
      if (reads > 0) { checkedDuringInput = true; throw reason; }
    },
  })).rejects.toBe(reason);
  expect(checkedDuringInput).toBe(true);
  expect(reads).toBeLessThan(256);
  expect(stdout).not.toHaveBeenCalled();
  expect(stderr).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(await readFuseFile(fs, "/out.png"))).toBe("original");
});

test("preserves an undefined refusal during rendering without diagnosing it", async () => {
  const { context, stderr } = await fixture(64);
  let checks = 0;
  await expect(createRsvgConvertCommand().execute({ ...context, checkBudget() {
    if (++checks === 20) throw undefined;
  } })).rejects.toBeUndefined();
  expect(checks).toBe(20);
  expect(stderr).not.toHaveBeenCalled();
});
