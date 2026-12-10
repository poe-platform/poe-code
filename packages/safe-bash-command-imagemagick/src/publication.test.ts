import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, statFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, test } from "vitest";

import { createOverlayFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createMagickCommand, createConvertCommand, createMogrifyCommand, runConvertCli } from "./index.js";

for (const overlay of [false, true]) {
  for (const command of [createMagickCommand(), createConvertCommand(), createMogrifyCommand()]) {
    for (const parent of ["missing", "file", "directory"] as const) {
      test(`${command.name} output parent ${parent} on ${overlay ? "overlay" : "memory"}`, async () => {
        const files = new Map<string, Uint8Array>();
        await runConvertCli(["-size", "1x1", "xc:red", "in.png"], files);
        const png = files.get("in.png")!;
        const lower = createMemoryFuseFileSystem();
        onTestFinished(() => lower.destroy());
        await writeFuseFile(lower, "/in.png", png);
        if (parent === "directory") await mkdirFusePath(lower, "/output");
        if (parent === "file") await writeFuseFile(lower, "/output", new Uint8Array([1]));
        const fixtureFs1 = createMemoryFuseFileSystem();
        onTestFinished(() => fixtureFs1.destroy());
        const fs = overlay ? createOverlayFuseFileSystem({ lower, upper: fixtureFs1 }) : lower;
        if (overlay) onTestFinished(() => fs.destroy());
        const argv = command.name === "mogrify" ? ["-path", "/output", "in.png"] : ["in.png", "/output/in.png"];
        let stderr = "";
        const context: CommandContext = {
          command: command.name, args: createCommandArguments(argv).args, cwd: "/", env: {}, fs:fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { write: async () => {} }, stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
        };
        if (parent === "directory") {
          expect((await command.execute(context)).exitCode).toBe(0);
          expect((await readFuseFile(fs, "/output/in.png")).byteLength).toBeGreaterThan(0);
        } else {
          expect((await command.execute(context)).exitCode).toBe(1);
          expect(stderr).toContain("/output/in.png");
          expect(stderr).toContain(parent === "missing" ? "ENOENT" : "ENOTDIR");
          if (parent === "missing") await expect(statFusePath(fs, "/output")).rejects.toThrow(/ENOENT/);
          else expect(await readFuseFile(fs, "/output")).toEqual(new Uint8Array([1]));
        }
        expect(await readFuseFile(fs, "/in.png")).toEqual(png);
      });
    }
  }
}

for (const args of [
  ["in.png", "missing/out.png"],
  ["in.png", "-write", "missing/dir/mid.png", "-negate", "out.png"],
]) {
  test(`missing output parent returns a diagnostic: ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const files = new Map<string, Uint8Array>();
    await runConvertCli(["-size", "1x1", "xc:red", "in.png"], files);
    await writeFuseFile(fs, "/in.png", files.get("in.png")!);
    let stderr = "", stdout = "";
    const filesystem = fs;
    const context: CommandContext = {
      command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: filesystem,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
      stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
    };
    expect(await createMagickCommand().execute(context)).toEqual({ exitCode: 1 });
    expect(stderr).toContain(args.find(arg => arg.startsWith("missing/")));
    expect(stdout).toBe("");
    await expect(statFusePath(fs, "/missing")).rejects.toThrow("ENOENT");
    await expect(statFusePath(fs, "/out.png")).rejects.toThrow("ENOENT");
  });
}
