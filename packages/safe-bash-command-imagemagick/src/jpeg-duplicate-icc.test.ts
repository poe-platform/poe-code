import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

// Pillow 9990410f002fe8e8667511e53f7454d71cb8fbda, Tests/images/icc-after-SOF.jpg.
// SHA256 0b283de7ed4b18f1830a6593e7b95471468cec47323804f7554eab2a346227ae.
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/4gAXSUNDX1BST0ZJTEUAAQFwcm9maWxl/9sAQwAIBgYHBgUIBwcHCQkICgwUDQwLCwwZEhMPFB0aHx4dGhwcICQuJyAiLCMcHCg3KSwwMTQ0NB8nOT04MjwuMzQy/8AACwgACgAKAQERAP/EABUAAQEAAAAAAAAAAAAAAAAAAAAI/+IAF0lDQ19QUk9GSUxFAAEBcHJvZmlsZf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8An8B//9k=", "base64");

for (const route of ["command", "async", "sync"] as const) {
  it(`inspects and recovers pixels despite duplicate JPEG ICC segments (${route})`, async () => {
    const files = new Map<string, Uint8Array>([["/in.jpg", new Uint8Array(jpeg)]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.jpg", jpeg);
    async function run(args: string[]) {
      if (route === "async") return runMagickCli(args, files);
      if (route === "sync") return runMagickCliSync(args, files);
      let stdout = "", stderr = "";
      const result = await createMagickCommand().execute({
        command: "magick", args: createCommandArguments(args).args, fs:fs, cwd: "/", env: {},
        stdin: (async function* () {})(), signal: new AbortController().signal,
        stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
        stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } }
      });
      return { ...result, stdout, stderr };
    }
    for (const ping of ["-ping", "+ping"]) {
      expect(await run(["identify", ping, "-format", "%m|%w|%h|%z|%[colorspace]", "/in.jpg"]))
        .toMatchObject({ exitCode: 0, stdout: "JPEG|10|10|8|Gray" });
    }
    expect(await run(["identify", "-verbose", "/in.jpg"])).toMatchObject({ exitCode: 0 });
    for (const operations of [[], ["-strip"], ["-strip", "-resize", "40x30!", "-rotate", "90"]]) {
      const result = await run(["/in.jpg", ...operations, "/out.png"]);
      expect(result.exitCode, result.stderr).toBe(0);
      const output = route === "command" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")!;
      const image = decodeImage(output);
      const width = operations.length > 1 ? 30 : 10, height = operations.length > 1 ? 40 : 10;
      expect([image.width, image.height]).toEqual([width, height]);
      expect(image.data).toEqual(Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : 0));
      expect(image.icc).toBeUndefined();
    }
    expect(route === "command" ? await readFuseFile(fs, "/in.jpg") : files.get("/in.jpg")).toEqual(new Uint8Array(jpeg));
    // Corrupt image data must still fail without replacing an existing destination.
    const broken = new Uint8Array(jpeg);
    broken[49] = 1; // Frame references table 0, but only table 1 exists.
    files.set("/broken.jpg", broken);
    await writeFuseFile(fs, "/broken.jpg", broken);
    const previous = route === "command" ? await readFuseFile(fs, "/out.png") : files.get("/out.png");
    expect((await run(["/broken.jpg", "-strip", "/out.png"])).exitCode).toBe(1);
    expect(route === "command" ? await readFuseFile(fs, "/out.png") : files.get("/out.png")).toEqual(previous);
  });
}
