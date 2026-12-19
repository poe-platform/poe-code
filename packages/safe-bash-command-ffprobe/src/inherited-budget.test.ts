import { afterEach, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

afterEach(() => vi.restoreAllMocks());

for (const input of ["-", "/video"]) for (const section of ["frame", "packet"]) {
  for (const frames of [1, 8, 64]) it(`honors parent checkpoints for ${frames} ${section}s from ${input}`, async () => {
    for (const rejectAt of [1, 12, Infinity]) {
      const fs = createMemoryFuseFileSystem(), data = new Uint8Array(frames * 12).fill(42);
      if (input !== "-") await writeFuseFile(fs, input, data);
      const before = await readFuseDirectory(fs, "/");
      const reason = Object.assign(new Error("owner stopped"), { name: "BudgetExceededError" });
      let calls = 0, stdout = "", stderr = "";
      const context: CommandContext = {
        command: "ffprobe", ...createCommandArguments(["-v", "error", "-show_error", "-f", "rawvideo",
          "-video_size", "2x2", "-pixel_format", "rgb24", "-framerate", "25", "-show_entries",
          `${section}=pts:stream=time_base`, "-of", "json", input]),
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () { if (input === "-") yield data; })(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { if (++calls === rejectAt) throw reason; }
      };
      const append = vi.spyOn(PagedStorage.prototype, "append"), close = vi.spyOn(PagedStorage.prototype, "close");
      try {
        const result = createFfprobeCommand().execute(context);
        if (rejectAt === Infinity) {
          expect(await result).toEqual({ exitCode: 0 });
          expect(JSON.parse(stdout)).toMatchObject({ streams: [{ time_base: "1/25" }],
            [`${section}s`]: Array.from({ length: frames }, (_, pts) => ({ pts })) });
          expect(calls).toBeGreaterThan(12);
          expect(calls).toBeLessThan(100 + frames * 100);
        } else {
          await expect(result).rejects.toBe(reason);
          expect(stdout).toBe("");
          expect(calls).toBe(rejectAt);
          if (rejectAt === 1) expect(append).not.toHaveBeenCalled();
          else {
            expect(append).toHaveBeenCalled();
            for (const storage of new Set(append.mock.contexts)) expect(close.mock.contexts).toContain(storage);
          }
        }
        expect(stderr).toBe("");
        expect(await readFuseDirectory(fs, "/")).toEqual(before);
      } finally { append.mockRestore(); close.mockRestore(); await fs.destroy(); }
    }
  });
}

it.each([
  ["-show_program_version", "-of", "json"],
  ["-show_error", "-of", "json", "/missing"]
])("preserves an arbitrary parent rejection during %j reporting", async (...args) => {
  const fs = createMemoryFuseFileSystem(), reason = { stopped: true };
  let calls = 0;
  const write = vi.fn(async () => {});
  try {
    await expect(createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args),
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { write }, stderr: { write },
      checkBudget() { if (++calls === 3) throw reason; }
    })).rejects.toBe(reason);
    expect(write).not.toHaveBeenCalled();
  } finally { await fs.destroy(); }
});

it("stops publishing at the next bounded output chunk and retires storage", async () => {
  const fs = createMemoryFuseFileSystem(), reason = new Error("stop publication");
  const close = vi.spyOn(PagedStorage.prototype, "close");
  let writes = 0;
  try {
    await expect(createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(["-f", "rawvideo", "-video_size", "2x2",
        "-pixel_format", "rgb24", "-show_entries", "frame=pts", "-of", "json", "-"]),
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () { yield new Uint8Array(12000); })(),
      stdout: { async write(bytes) { expect(bytes.length).toBeLessThanOrEqual(16384); writes++; } },
      stderr: { async write() { throw new Error("unexpected diagnostic"); } },
      checkBudget() { if (writes) throw reason; }
    })).rejects.toBe(reason);
    expect(writes).toBe(1);
    expect(close).toHaveBeenCalled();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { await fs.destroy(); }
});
