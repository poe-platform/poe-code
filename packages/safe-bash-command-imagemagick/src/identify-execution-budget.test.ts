import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import sharp from "@poe-code/image-ast";
import { createCommandArguments } from "safe-bash-contracts";
import type { CommandContext } from "safe-bash-contracts/command";
import { expect, onTestFinished, test, vi } from "vitest";
import { createIdentifyCommand, createMagickCommand } from "./index.js";

for (const command of [createIdentifyCommand(), createMagickCommand()]) {
  test(`${command.name} preserves identify color-count budget refusals and cleans up`, async () => {
    const pixels = new Uint8Array(32 * 32 * 3);
    for (let pixel = 0; pixel < 32 * 32; pixel++) pixels.set([pixel % 256, Math.floor(pixel / 256), 0], pixel * 3);
    const png = await sharp(pixels, { raw: { width: 32, height: 32, channels: 3 } }).png().toBuffer();
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/a.png", png);
    await writeFuseFile(fs, "/b.png", png);
    const before = await readFuseDirectory(fs, "/");
    const stdout = vi.fn(async (_bytes: Uint8Array) => {});
    const stderr = vi.fn(async (_bytes: Uint8Array) => {});
    const inputCheck = vi.fn();
    const context: CommandContext = {
      command: command.name,
      args: createCommandArguments([...(command.name === "magick" ? ["identify"] : []), "-format", "%k", "/a.png"]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { write: stdout }, stderr: { write: stderr },
      inputBudget: { maxBytes: Number.MAX_SAFE_INTEGER, check: inputCheck },
    };
    const accepting = vi.fn();
    expect(await command.execute({ ...context, checkBudget: accepting })).toEqual({ exitCode: 0 });
    expect(stdout.mock.calls.map(([bytes]) => new TextDecoder().decode(bytes)).join("")).toBe("1024");
    expect(stderr).not.toHaveBeenCalled();
    expect(inputCheck).toHaveBeenLastCalledWith(png.length);
    expect(accepting.mock.calls.length).toBeGreaterThan(3);

    // Refuse before decoding, during pixel work, and immediately before output.
    for (const refusal of [1, Math.floor(accepting.mock.calls.length / 2), accepting.mock.calls.length]) {
      stdout.mockClear();
      stderr.mockClear();
      const sentinel = new Error("identify owner refused execution");
      let checks = 0;
      await expect(command.execute({ ...context, checkBudget() {
        if (++checks === refusal) throw sentinel;
      } })).rejects.toBe(sentinel);
      expect(checks).toBe(refusal);
      expect(stdout).not.toHaveBeenCalled();
      expect(stderr).not.toHaveBeenCalled();
      expect(await readFuseDirectory(fs, "/")).toEqual(before);
      expect(await readFuseFile(fs, "/a.png")).toEqual(new Uint8Array(png));
      expect(await readFuseFile(fs, "/b.png")).toEqual(new Uint8Array(png));
    }

    const sentinel = new Error("identify input bytes refused");
    await expect(command.execute({ ...context, inputBudget: { maxBytes: Number.MAX_SAFE_INTEGER, check(total) {
      if (total > png.length - 1) throw sentinel;
    } } })).rejects.toBe(sentinel);
    expect(stdout).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
    expect(await readFuseDirectory(fs, "/")).toEqual(before);
  });
}
