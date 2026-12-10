import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const axis of ["horizontal", "vertical"]) for (const mode of ["sync", "async", "filesystem", "command"]) {
  it(`${mode}: quarter-size JPEG retains ${axis} variation without stripes`, async () => {
    const data = new Uint8Array(32 * 32 * 4);
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
      const value = 32 + 6 * (axis === "horizontal" ? x : y);
      data.set([value, value, value, 255], (y * 32 + x) * 4);
    }
    const input = encodeImage({ width: 32, height: 32, data, format: "raw", space: "srgb", channels: 3,
      depth: "uchar", density: 72, hasAlpha: false }, { format: "jpeg", quality: 95 }).data;
    const files = new Map([["/input.jpg", input]]), filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/input.jpg", input);
    const args = ["/input.jpg", "-resize", "8x8!", "/output.png"];
    let stderr = "";
    const result = mode === "command" ? await createMagickCommand().execute({
      command: "magick", args: createCommandArguments(args).args, cwd: "/", env: {}, fs: filesystem,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    }) : mode === "sync" ? runMagickCliSync(args, files)
      : await runMagickCli(args, mode === "async" ? files : { filesystem:filesystem, cwd: "/" });
    expect(result.exitCode).toBe(0);
    expect("stderr" in result ? result.stderr : stderr).toBe("");
    const output = decodeImage(mode === "sync" || mode === "async" ? files.get("/output.png")! : await readFuseFile(filesystem, "/output.png"));
    expect([output.width, output.height]).toEqual([8, 8]);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      const expected = 41 + 24 * (axis === "horizontal" ? x : y);
      for (let channel = 0; channel < 3; channel++) expect(Math.abs(output.data[(y * 8 + x) * 4 + channel]! - expected)).toBeLessThanOrEqual(2);
    }
  });
}
