import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { decodePcm } from "@poe-code/audio-ast";
import type { CommandContext } from "safe-bash-contracts";

afterEach(() => {
  vi.doUnmock("./process.js");
  vi.doUnmock("./formats.js");
  vi.resetModules();
});

it.each([false, true])(
  "loads processing only for audio execution (abort during load: %s)",
  async (abort) => {
    vi.resetModules();
    const controller = new AbortController();
    const reason = new Error("Cancelled while loading audio processing");
    const processAudioCooperatively = vi.fn();
    const loadFormats = vi.fn(async () => vi.importActual("./formats.js"));
    const loadProcessing = vi.fn(async () => {
      const actual = await vi.importActual<typeof import("./process.js")>("./process.js");
      processAudioCooperatively.mockImplementation(actual.processAudioCooperatively);
      if (abort) controller.abort(reason);
      return { ...actual, processAudioCooperatively };
    });
    vi.doMock("./process.js", loadProcessing);
    vi.doMock("./formats.js", loadFormats);
    const { createSoxCommand, createSoxCommands, soxCommands } = await import("./index.js");
    const command = createSoxCommand();
    expect(createSoxCommands().map((command) => command.name)).toEqual(["sox"]);
    const register = vi.fn();
    soxCommands().setup({ commands: { register } } as never);
    expect(register).toHaveBeenCalledOnce();
    expect(loadProcessing).not.toHaveBeenCalled();
    expect(loadFormats).not.toHaveBeenCalled();
    const fs = createMemoryFuseFileSystem();
    try {
      const stdout = vi.fn(async (_bytes: Uint8Array) => {});
      const stderr = vi.fn(async (_bytes: Uint8Array) => {});
      const context = {
        args: ["--help"],
        cwd: "/",
        env: {},
        fs,
        signal: controller.signal,
        stdin: (async function* () {})(),
        stdout: { write: stdout },
        stderr: { write: stderr }
      } as unknown as CommandContext;
      expect(await command.execute(context)).toEqual({ exitCode: 0 });
      expect(Buffer.concat(stdout.mock.calls.map(([bytes]) => bytes)).toString()).toContain(
        "Usage: sox"
      );
      expect(Buffer.concat(stdout.mock.calls.map(([bytes]) => bytes)).toString()).toContain(" bass ");
      expect(await command.execute({ ...context, args: ["--version"] })).toEqual({ exitCode: 0 });
      for (const args of [
        ["--invalid"],
        ["-r", "bad", "-n", "out.wav"],
        ["-t", "bad", "-n", "out.wav"],
        []
      ]) {
        expect(await command.execute({ ...context, args })).toEqual({ exitCode: 1 });
      }
      expect(loadProcessing).not.toHaveBeenCalled();
      expect(loadFormats).not.toHaveBeenCalled();
      stdout.mockClear();
      stderr.mockClear();
      const execution = command.execute({
        ...context,
        args: ["-r", "8000", "-n", "out.wav", "synth", "0.01", "sine", "440"]
      });
      if (abort) {
        await expect(execution).rejects.toBe(reason);
        expect(processAudioCooperatively).not.toHaveBeenCalled();
        await expect(readFuseFile(fs, "/out.wav")).rejects.toThrow();
      } else {
        expect(await execution).toEqual({ exitCode: 0 });
        expect(processAudioCooperatively).toHaveBeenCalledOnce();
        expect(decodePcm(await readFuseFile(fs, "/out.wav")).channels[0]).toHaveLength(80);
      }
      expect(loadProcessing).toHaveBeenCalledOnce();
      expect(loadFormats).toHaveBeenCalledOnce();
      expect(stdout).not.toHaveBeenCalled();
      expect(stderr).not.toHaveBeenCalled();
    } finally {
      fs.destroy();
    }
  }
);
