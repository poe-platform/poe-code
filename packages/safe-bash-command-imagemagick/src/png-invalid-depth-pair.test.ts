import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
  for (const write of [false, true]) {
    for (const regard of [false, true]) {
      it.each([[3, 16], [2, 1], [2, 2], [2, 4], [4, 1], [4, 2], [4, 4], [6, 1], [6, 2], [6, 4]])(`preserves output for color %i/depth %i (${mode}, write=${write}, regard=${regard})`, async (color, depth) => {
        const sentinel = Buffer.from("QA destination sentinel");
        const files = new Map<string, Uint8Array>([["/out.png", sentinel]]);
        const filesystem = new MemoryFileSystem();
        await filesystem.writeFile("/out.png", sentinel);
        const argv = ["xc:black", "xc:white", "+append", ...(regard ? ["-regard-warnings"] : []), "-define", `png:color-type=${color}`, "-define", `png:bit-depth=${depth}`, ...(write ? ["-write", "/out.png", "null:"] : ["/out.png"])];
        const errors: Uint8Array[] = [];
        const argumentValues = createCommandArguments(argv);
        const result = mode === "command" ? await createMagickCommand().execute({
          command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() {} }, stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        }) : mode === "sync" ? runMagickCliSync(argv, files)
          : await runMagickCli(argv, mode === "buffered" ? files : { filesystem, cwd: "/" });
        expect(result.exitCode).toBe(1);
        expect("stderr" in result ? result.stderr : Buffer.concat(errors).toString()).toContain("Invalid color type/bit depth combination in IHDR");
        const output = mode === "command" || mode === "retained" ? await filesystem.readFile("/out.png") : files.get("/out.png")!;
        expect(Buffer.from(output)).toEqual(sentinel);
      });
    }
  }
}

for (const mode of ["buffered", "retained", "sync"] as const) {
  it.each([[3, 2], [3, 4], [2, 8], [2, 16]])(`accepts color %i/depth %i (${mode})`, async (color, depth) => {
    const argv = ["xc:red", "xc:blue", "+append", "-regard-warnings", "-define", `png:color-type=${color}`, "-define", `png:bit-depth=${depth}`, "png:-"];
    const result = mode === "sync" ? runMagickCliSync(argv, new Map())
      : await runMagickCli(argv, mode === "buffered" ? new Map() : { filesystem: new MemoryFileSystem(), cwd: "/" });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(Array.from(result.stdoutBytes!.subarray(24, 26))).toEqual([depth, color]);
  });
}
