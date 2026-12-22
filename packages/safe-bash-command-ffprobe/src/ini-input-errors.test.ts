import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

function fixture(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  let stdout = "", stderr = "";
  const context: CommandContext = {
    command: "ffprobe", ...createCommandArguments(["-v", "error", "-of", "ini", ...args]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  };
  return { context, get stdout() { return stdout; }, get stderr() { return stderr; } };
}

// Recorded FFprobe 7.0.2-static stdout/status. Keep the command's existing diagnostics.
it.each([
  { args: ["/in"], diagnostic: "ffprobe: /in: Invalid data found when processing input or format AST not registered\n" },
  { args: ["/missing"], diagnostic: "ffprobe: ENOENT: no such file or directory, lookup '/missing'\n" },
  { args: [], diagnostic: "ffprobe: must specify an input file\n" },
  { args: ["-show_error"], diagnostic: "ffprobe: must specify an input file\n" }
])("retains the INI header after input failure: $args", async ({ args, diagnostic }) => {
  const f = fixture(args);
  await writeFuseFile(f.context.fs, "/in", new Uint8Array(0));
  expect(await createFfprobeCommand().execute(f.context)).toEqual({ exitCode: 1 });
  expect(f.stdout).toBe("# ffprobe output\n\n");
  expect(f.stderr).toBe(diagnostic);
  expect(evalSyncFfprobe(undefined, f.context.args, () => new Uint8Array(0))).toBeUndefined();
});

it.each(["maxInputBytes", "maxOutputBytes", "maxMemoryBytes"] as const)("does not publish an INI header after %s denial", async limit => {
  const f = fixture(["/in"]);
  await writeFuseFile(f.context.fs, "/in", new Uint8Array(32));
  expect(await createFfprobeCommand({ limits: { [limit]: 1 } }).execute(f.context)).toEqual({ exitCode: 1 });
  expect(f.stdout).toBe("");
  expect(f.stderr).toContain(limit);
});

it.each(["cancellation", "parent budget"])("preserves %s while completing an INI error report", async failure => {
  const f = fixture(["/missing"]), reason = new Error(failure);
  const controller = new AbortController();
  let checks = 0;
  await expect(createFfprobeCommand().execute({ ...f.context, signal: controller.signal,
    checkBudget() {
      if (++checks !== 2) return;
      if (failure === "cancellation") controller.abort(reason);
      else throw reason;
    }
  })).rejects.toBe(reason);
  expect(checks).toBeGreaterThanOrEqual(2);
  expect(f.stdout).toBe("");
  expect(f.stderr).toBe("");
});

it("does not retry a failed INI output sink", async () => {
  const f = fixture(["/missing"]);
  const write = vi.fn(async () => { throw new Error("writer failed"); });
  expect(await createFfprobeCommand().execute({ ...f.context, stdout: { write } })).toEqual({ exitCode: 1 });
  expect(write).toHaveBeenCalledTimes(1);
  expect(f.stdout).toBe("");
  expect(f.stderr).toBe("ffprobe: writer failed\n");
});

it("does not initialize an invalid INI writer", async () => {
  const f = fixture(["-of", "ini:hierarchical=invalid"]);
  expect(await createFfprobeCommand().execute(f.context)).toEqual({ exitCode: 1 });
  expect(f.stdout).toBe("");
  expect(f.stderr).not.toBe("");
});

it("honors the allocation ceiling when input is omitted", async () => {
  const f = fixture(["-max_alloc", "1"]);
  expect(await createFfprobeCommand().execute(f.context)).toEqual({ exitCode: 1 });
  expect(f.stdout).toBe("");
  expect(f.stderr).toContain("-max_alloc exceeded");
});
