import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { FsError } from "safe-bash-contracts/errors";
import type { CommandContext } from "safe-bash-contracts/command";
import { registerYieldCheckpoint, runYieldCheckpoint } from "safe-bash-contracts/yield";
import { expect, onTestFinished, test, vi } from "vitest";
import { createCompareCommand, createMagickCommand, createMontageCommand, createCompositeCommand, createMogrifyCommand, runConvertCli } from "./index.js";

async function invocation(command: string, args: string[]) {
  const files = new Map<string, Uint8Array>();
  await runConvertCli(["-size", "64x64", "gradient:red-blue", "in.png"], files);
  const png = files.get("in.png")!;
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.png", png);
  await writeFuseFile(fs, "/out.png", new TextEncoder().encode("original"));
  const stdout = vi.fn(async (_bytes: Uint8Array) => {});
  const stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const context: CommandContext = {
    command, args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { write: stdout }, stderr: { write: stderr },
  };
  return { context, stdout, stderr, png };
}

const cases = [
  { command: createMagickCommand(), args: ["in.png", "-resize", "32x24", "-flop", "out.png"], output: "/out.png", dimensions: [24, 24] },
  { command: createMontageCommand(), args: ["in.png", "in.png", "-tile", "2x1", "-geometry", "+0+0", "out.png"], output: "/out.png", dimensions: [128, 64] },
  { command: createCompositeCommand(), args: ["in.png", "in.png", "out.png"], output: "/out.png", dimensions: [64, 64] },
  { command: createMogrifyCommand(), args: ["-negate", "in.png"], output: "/in.png", dimensions: [64, 64] },
  { command: createMagickCommand(), args: ["in.png", "-sharpen", "1x1", "-depth", "16", "out.png"], output: "/out.png", dimensions: [64, 64] },
];

for (const magick of [false, true]) {
  test(`${magick ? "magick compare" : "compare"} preserves AE results and owner refusals`, async () => {
    const command = magick ? createMagickCommand() : createCompareCommand();
    const args = [...(magick ? ["compare"] : []), "-metric", "AE", "in.png", "second.png", "null:"];
    const run = await invocation(command.name, args);
    await writeFuseFile(run.context.fs, "/second.png", run.png);
    const checkBudget = vi.fn(), inputBudget = { maxBytes: run.png.length * 2, check: vi.fn() };
    expect(await command.execute({ ...run.context, checkBudget, inputBudget })).toEqual({ exitCode: 0 });
    expect(checkBudget.mock.calls.length).toBeGreaterThan(20);
    expect(inputBudget.check).toHaveBeenLastCalledWith(run.png.length * 2);
    expect(run.stdout).not.toHaveBeenCalled();
    expect(run.stderr).toHaveBeenCalledTimes(1);
    expect(new TextDecoder().decode(run.stderr.mock.calls[0]![0])).toBe("0 (0)");
    const checkpoints = checkBudget.mock.calls.length;
    for (const refusal of [1, Math.floor(checkpoints / 2), checkpoints]) {
      run.stderr.mockClear();
      let checks = 0;
      const reason = new FsError("ENOENT", { message: "execution owner refused comparison" });
      await expect(command.execute({ ...run.context, checkBudget() {
        if (++checks === refusal) throw reason;
      } })).rejects.toBe(reason);
      expect(checks).toBe(refusal);
      expect(run.stdout).not.toHaveBeenCalled();
      expect(run.stderr).not.toHaveBeenCalled();
      expect(await readFuseFile(run.context.fs, "/in.png")).toEqual(run.png);
      expect(await readFuseFile(run.context.fs, "/second.png")).toEqual(run.png);
      expect(new TextDecoder().decode(await readFuseFile(run.context.fs, "/out.png"))).toBe("original");
    }
    const reason = new Error("input budget refused comparison");
    await expect(command.execute({ ...run.context, inputBudget: { maxBytes: run.png.length - 1, check(bytes) {
      expect(bytes).toBe(run.png.length);
      throw reason;
    } } })).rejects.toBe(reason);
    expect(run.stdout).not.toHaveBeenCalled();
    expect(run.stderr).not.toHaveBeenCalled();
  });
}

for (const { command, args, output, dimensions } of cases) {
  for (const refusal of [1, 20]) test(`${command.name} propagates owner refusal ${refusal} without publishing`, async () => {
    const run = await invocation(command.name, args);
    const original = await readFuseFile(run.context.fs, output);
    const sentinel = new Error("owner refused execution");
    let checks = 0;
    await expect(command.execute({ ...run.context, checkBudget() {
      if (++checks === refusal) throw sentinel;
    } })).rejects.toBe(sentinel);
    expect(checks).toBe(refusal);
    expect(await readFuseFile(run.context.fs, output)).toEqual(original);
    expect(run.stdout).not.toHaveBeenCalled();
    expect(run.stderr).not.toHaveBeenCalled();
  });

  test(`${command.name} checks an accepting owner and preserves output`, async () => {
    const run = await invocation(command.name, args);
    const checkBudget = vi.fn();
    let publicationCheckpoint = 0;
    const publish = run.context.fs.publish!.bind(run.context.fs);
    vi.spyOn(run.context.fs, "publish").mockImplementation((...args) => {
      publicationCheckpoint = checkBudget.mock.calls.length;
      return publish(...args);
    });
    expect(await command.execute({ ...run.context, checkBudget })).toEqual({ exitCode: 0 });
    expect(checkBudget.mock.calls.length).toBeGreaterThan(20);
    const image = decodeImage(await readFuseFile(run.context.fs, output));
    expect([image.width, image.height]).toEqual(dimensions);
    expect(run.stderr).not.toHaveBeenCalled();
    expect(publicationCheckpoint).toBeGreaterThan(20);
    // Refuse during pixel processing, before publication, and at the end of encoding.
    for (const refusal of [Math.floor(publicationCheckpoint / 2), publicationCheckpoint, checkBudget.mock.calls.length]) {
      const rejected = await invocation(command.name, args);
      const original = await readFuseFile(rejected.context.fs, output);
      const sentinel = new FsError("ENOENT", { message: "owner refusal is not an image diagnostic" });
      let checks = 0;
      await expect(command.execute({ ...rejected.context, checkBudget() {
        if (++checks === refusal) throw sentinel;
      } })).rejects.toBe(sentinel);
      expect(checks).toBe(refusal);
      expect(await readFuseFile(rejected.context.fs, output)).toEqual(original);
      expect(rejected.stdout).not.toHaveBeenCalled();
      expect(rejected.stderr).not.toHaveBeenCalled();
    }
  });
}

test("retains the caller signal checkpoint without changing it", async () => {
  const run = await invocation("magick", cases[0]!.args);
  const inherited = vi.fn();
  const owner = vi.fn();
  registerYieldCheckpoint(run.context.signal, inherited);
  expect(await createMagickCommand().execute({ ...run.context, checkBudget: owner })).toEqual({ exitCode: 0 });
  expect(inherited).toHaveBeenCalled();
  const calls = owner.mock.calls.length;
  runYieldCheckpoint(run.context.signal);
  expect(owner).toHaveBeenCalledTimes(calls);
});

for (const args of [cases[0]!.args, ["in.png", "-resize", "32x24", "-flop", "png:-"]]) {
  test(`preserves a refusal inherited from the caller signal for ${args.at(-1)}`, async () => {
    const run = await invocation("magick", args);
    const sentinel = new Error("inherited execution owner refused");
    registerYieldCheckpoint(run.context.signal, () => { throw sentinel; });
    await expect(createMagickCommand().execute(run.context)).rejects.toBe(sentinel);
    expect(run.stdout).not.toHaveBeenCalled();
    expect(run.stderr).not.toHaveBeenCalled();
    expect(new TextDecoder().decode(await readFuseFile(run.context.fs, "/out.png"))).toBe("original");
  });
}
