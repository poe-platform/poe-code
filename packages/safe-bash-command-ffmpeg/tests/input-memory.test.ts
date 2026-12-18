import { afterEach, expect, it, vi } from "vitest";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfmpegCommand } from "../src/index.js";

afterEach(() => vi.restoreAllMocks());

for (const failure of [undefined, "output", "cancel"] as const) {
  it(`releases buffered source ownership after ${failure ?? "successful stream copy"}`, async () => {
    const budgets: MediaBudgetTracker[] = [];
    const check = MediaBudgetTracker.prototype.checkInputBytes;
    vi.spyOn(MediaBudgetTracker.prototype, "checkInputBytes").mockImplementation(function (this: MediaBudgetTracker, bytes) {
      budgets.push(this);
      check.call(this, bytes);
    });
    const controller = new AbortController();
    let output = "", diagnostic = "";
    const result = createFfmpegCommand().execute({
      command: "ffmpeg", ...createCommandArguments([
        "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "-", "-c:a", "copy", "-f", "s16le", "pipe:1"
      ]), cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: controller.signal,
      stdin: (async function* () { yield Uint8Array.of(1, 2, 3, 4); })(),
      stdout: { async write(bytes) {
        if (failure === "cancel") { controller.abort(new Error("cancel output")); controller.signal.throwIfAborted(); }
        if (failure === "output") throw new Error("output failure");
        output += Buffer.from(bytes).toString("hex");
      } },
      stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
    });
    if (failure === "cancel") await expect(result).rejects.toThrow("cancel output");
    else {
      expect((await result).exitCode, diagnostic).toBe(failure ? 1 : 0);
      expect(output).toBe(failure ? "" : "01020304");
    }
    expect(budgets[0]?.getStats()).toMatchObject({ currentMemoryBytes: 0, peakMemoryBytes: 8 });
  });
}
