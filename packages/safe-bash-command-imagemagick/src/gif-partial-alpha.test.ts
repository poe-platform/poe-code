import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import fixture from "./gif-partial-alpha-fixture.json" with { type: "json" };

for (const mode of ["command", "buffered", "retained", "sync"] as const) {
  it.each(["default", "floyd", "none", "threshold"] as const)(
    `preserves native partial-alpha GIF pixels through ${mode} (%s)`,
    async (control) => {
      const input = new Uint8Array(Buffer.from(fixture.input, "base64"));
      const files = new Map([["/in.png", input]]);
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/in.png", input);
      const args = ["/in.png", ...(control === "floyd" ? ["-dither", "FloydSteinberg"] : control === "none" ? ["+dither"] : control === "threshold" ? ["-channel", "A", "-threshold", "50%", "+channel"] : []), "/out.gif"];
      const result = mode === "command"
        ? await createMagickCommand().execute({
            command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {},
            fs: filesystem, stdin: (async function* () {})(), signal: new AbortController().signal,
            stdout: { async write() {} }, stderr: { async write() {} }
          })
        : mode === "sync" ? runMagickCliSync(args, files)
        : await runMagickCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
      expect(result.exitCode).toBe(0);
      const output = mode === "retained" || mode === "command" ? await readFuseFile(filesystem, "/out.gif") : files.get("/out.gif")!;
      const actual = decodeImage(output), expected = decodeImage(Buffer.from(fixture.expected, "base64"));
      expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
      expect(Array.from(actual.data).filter((_, i) => i % 4 === 3)).toEqual(Array.from(expected.data).filter((_, i) => i % 4 === 3));
      for (let i = 0; i < expected.data.length; i += 4) {
        if (control === "threshold" || expected.data[i + 3]) expect(actual.data.slice(i, i + 4)).toEqual(expected.data.slice(i, i + 4));
      }
      expect(mode === "retained" || mode === "command" ? await readFuseFile(filesystem, "/in.png") : files.get("/in.png")).toEqual(input);
    }
  );
}
