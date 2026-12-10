import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { readImageMetadata } from "@poe-code/image-ast";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync, runMagickCliSync } from "./index.js";

// WPT a785869af4629047f4ba3a2682c950f9cbb16d4c, css/CSS2/backgrounds/support/0000fe_color.png.
// Native ImageMagick 7.1.2-32 omits Software during ping but retains gamma and PLTE.
const original = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAA8AAAAPCAMAAAAMCGV4AAAABGdBTUEAALGPC/xhBQAAAwBQTFRFAAD+AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAXFDP7AAAABh0RVh0U29mdHdhcmUAUGFpbnQuTkVUIHYzLjMxN4N3hgAAAAxJREFUGFdjYBhZAAAA8AABrE5OwQAAAABJRU5ErkJggg==", "base64");
const textStart = original.indexOf("tEXt") - 4;
const textEnd = textStart + original.readUInt32BE(textStart) + 12;
const text = original.subarray(textStart, textEnd);
const withoutText = Buffer.concat([original.subarray(0, textStart), original.subarray(textEnd)]);
const afterIdat = Buffer.concat([withoutText.subarray(0, -12), text, withoutText.subarray(-12)]);

for (const mode of ["buffered", "retained", "sync", "identify", "magick"])
  for (const [name, bytes] of [["original", original], ["after IDAT", afterIdat], ["no text", withoutText]] as const)
    it.each([
      { options: ["-ping"], ping: true, regard: false },
      { options: ["-regard-warnings", "-ping"], ping: true, regard: true },
      { options: ["-ping", "+ping"], ping: false, regard: false },
      { options: ["-ping", "-verbose"], ping: false, regard: false }
    ])(`PNG text availability (${mode}, ${name}, $options)`, async ({ options, ping, regard }) => {
      const files = new Map([["/input.png", bytes]]), fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, "/input.png", bytes);
      const args = [...options, "-format", "%[Software]|%[gamma]|%[png:PLTE.number_colors]", "/input.png"];
      let result;
      if (mode === "sync") result = runIdentifyCliSync(args, files);
      else if (mode === "buffered" || mode === "retained") result = await runIdentifyCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
      else {
        const command = mode === "magick" ? createMagickCommand() : createIdentifyCommand();
        const argumentValues = createCommandArguments([...(mode === "magick" ? ["identify"] : []), ...args]);
        let stdout = "", stderr = "";
        const status = await command.execute({
          command: command.name, args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        result = { ...status, stdout, stderr };
      }
      const missing = ping || name === "no text";
      expect(result).toEqual({ exitCode: missing && regard ? 1 : 0,
        stdout: `${missing ? "" : "Paint.NET v3.31"}|0.45455|256`,
        stderr: missing ? "identify: unknown image property '%[Software]'\n" : "" });
    });

it.each([false, true])("conversion preserves PNG text unless stripped (%s)", strip => {
  const files = new Map([["/input.png", original]]);
  expect(runMagickCliSync(["/input.png", ...(strip ? ["-strip"] : []), "/output.png"], files).exitCode).toBe(0);
  expect(readImageMetadata(files.get("/output.png")!).properties?.Software).toBe(strip ? undefined : "Paint.NET v3.31");
});
