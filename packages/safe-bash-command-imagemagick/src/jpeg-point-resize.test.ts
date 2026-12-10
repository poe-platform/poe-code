import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";

for (const mode of ["sync", "async", "filesystem", "command"]) {
  it.each([["-filter", "Point"], ["-set", "option:filter", "Point"]])(`${mode}: JPEG Point resize with %j samples full-resolution pixels regardless of filter position or repage`, async (...filter) => {
    const data = new Uint8Array(128 * 96 * 4);
    for (let y = 0; y < 96; y++) for (let x = 0; x < 128; x++) {
      data.set([(x * 71 + y * 13) % 256, (x * 17 + y * 83) % 256, (x * 43 + y * 29) % 256, 255], (y * 128 + x) * 4);
    }
    const jpeg = encodeImage({ width: 128, height: 96, data, format: "raw", space: "srgb", channels: 3,
      depth: "uchar", density: 72, hasAlpha: false }, { format: "jpeg", quality: 95 }).data;
    const decoded = decodeImage(jpeg);
    const png = encodeImage(decoded, { format: "png" }).data;
    const expected = new Uint8Array(32 * 24 * 4);
    for (let y = 0; y < 24; y++) for (let x = 0; x < 32; x++) {
      const offset = ((4 * y + 2) * 128 + 4 * x + 2) * 4;
      expected.set(decoded.data.subarray(offset, offset + 4), (y * 32 + x) * 4);
    }
    for (const input of ["/input.png", "/input.jpg"]) for (const before of [false, true]) for (const repage of [false, true]) for (const inline of before ? [false, true] : [false]) {
      const files = new Map([["/input.jpg", jpeg], ["/input.png", png]]), filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
      const args = [...(before ? filter : []), input + (inline ? "[32x24!]" : ""), ...(repage ? ["+repage"] : []),
        ...(!before ? filter : []), ...(inline ? [] : ["-resize", "32x24!"]), "/output.png"];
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
      expect([output.width, output.height]).toEqual([32, 24]);
      expect(output.data, args.join(" ")).toEqual(expected);
    }
  });
}
