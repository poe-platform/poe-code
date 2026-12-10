import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";

for (const depth of [8, 10, 12]) {
  for (const mode of ["command", "sync", "buffered", "retained"] as const) {
    it(`identifies ${depth}-bit HEIC precision (${mode})`, async () => {
      const bytes = readFileSync(new URL(`../../image-ast/src/fixtures/heif/depth${depth}.heic`, import.meta.url));
      const files = new Map([["/input.heic", bytes]]), filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/input.heic", bytes);
      for (const options of [[], ["-ping"], ["-ping", "-format", "%z"]]) {
        const formatted = options.includes("-format");
        const args = [...options, "/input.heic"];
        const argumentValues = createCommandArguments(args);
        let stdout = "", stderr = "";
        const result = mode === "command" ? { ...await createIdentifyCommand().execute({
          command: "identify", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs: filesystem,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        }), stdout, stderr } : mode === "sync" ? runIdentifyCliSync(args, files)
          : await runIdentifyCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        if (formatted) expect(result.stdout).toBe(String(depth));
        else expect(result.stdout).toContain(`/input.heic HEIC 64x64 64x64+0+0 ${depth}-bit sRGB`);
      }
    });
  }
}
