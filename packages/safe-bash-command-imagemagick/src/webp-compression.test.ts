import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts";
import fixtures from "../../../tests/fixtures/media/webp-fixtures.json" with { type: "json" };
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const fixture of fixtures) {
  for (const mode of ["command", "buffered", "retained", "sync"] as const) {
    it.each([
      { args: ["identify", "-format", "%C|%[compression]", "/input.webp"], output: "Undefined|Undefined" },
      { args: ["identify", "-verbose", "/input.webp"], output: "  Compression: Undefined\n" },
      { args: ["/input.webp", "-format", "%C|%[compression]", "info:"], output: "Undefined|Undefined" },
      { args: ["/input.webp", "-compress", "None", "-format", "%C|%[compression]", "info:"], output: "None|None" },
      { args: ["-compress", "None", "/input.webp", "-format", "%C|%[compression]", "info:"], output: "None|None" }
    ])(`${fixture.name} WebP compression (${mode}): $args`, async ({ args, output }) => {
      const input = new Uint8Array(Buffer.from(fixture.webp, "base64"));
      const files = new Map([["/input.webp", input]]);
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/input.webp", input);
      let result;
      if (mode === "command") {
        const argumentValues = createCommandArguments(args);
        let stdout = "", stderr = "";
        const status = await createMagickCommand().execute({
          command: "magick", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs:fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        result = { ...status, stdout, stderr };
      } else {
        result = mode === "sync" ? runMagickCliSync(args, files)
          : await runMagickCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
      }
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      if (args.includes("-verbose")) expect(result.stdout).toContain(output);
      else expect(result.stdout).toBe(output);
      expect(files.get("/input.webp")).toEqual(input);
      expect(await readFuseFile(fs, "/input.webp")).toEqual(input);
    });
  }
}
