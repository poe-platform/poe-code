import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Native ImageMagick: 1x1 red/blue GIF, delays 20/30, Background/Previous disposal.
const gif = Buffer.from("R0lGODlhAQABAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQIFAAAACwAAAAAAQABAAACAkQBACH5BAweAAAALAAAAAABAAEAgAAA/wAAAAICRAEAOw==", "base64");

for (const route of ["sync", "buffered", "retained", "identify", "magick"] as const) {
  it(`${route}: reports stored GIF disposal for each selected frame`, async () => {
    const files = new Map([["/frames.gif", gif]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/frames.gif", gif);
    for (const [path, expected] of [
      ["/frames.gif", "0:20:Background;1:30:Previous;"],
      ["/frames.gif[1]", "1:30:Previous;"],
      ["/frames.gif[0]", "0:20:Background;"]
    ] as const) {
      for (const ping of [[], ["-ping"]]) {
        const args = [...ping, "-format", "%s:%T:%D;", path];
        let result;
        if (route === "magick" || route === "identify") {
          const command = route === "magick" ? createMagickCommand() : createIdentifyCommand();
          const argumentValues = createCommandArguments(route === "magick" ? ["identify", ...args] : args);
          let stdout = "", stderr = "";
          const status = await command.execute({
            command: command.name, args: argumentValues.args, argumentValues, fs: filesystem, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          });
          result = { ...status, stdout, stderr };
        } else {
          result = route === "sync" ? runIdentifyCliSync(args, files)
            : await runIdentifyCli(args, route === "buffered" ? files : { filesystem:filesystem, cwd: "/" });
        }
        expect(result).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
      }
    }
  });
}
