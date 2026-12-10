import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createIdentifyCommand, createMagickCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Native ImageMagick: 3x3 red followed by 1x1 blue at +1+1.
const gif = Buffer.from("R0lGODlhAwADAPAAAP8AAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAwADAAACA4R/BQAh+QQAFAAAACwBAAEAAQABAIAAAP8AAAACAkQBADs=", "base64");

for (const route of ["sync", "map", "sdk", "identify", "magick"] as const) {
  it.each([
    { canvas: { width: 100, height: 80, x: 30, y: 20 }, geometry: "100x80+30+20" },
    { canvas: { width: 100, height: 80, x: -3, y: -2 }, geometry: "100x80-3-2" },
    { canvas: undefined, geometry: "50x40+0+0" }
  ])(`reports page geometry in default summaries (${route}, $geometry)`, async ({ canvas, geometry }) => {
    const png = encodeImage({
      width: 50, height: 40, data: new Uint8Array(50 * 40 * 4).fill(255),
      format: "png", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false,
      ...(canvas ? { virtualCanvas: canvas } : {})
    }, { format: "png" }).data;
    const files = new Map([["/page.png", png], ["/movie.gif", gif]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["/page.png", "/movie.gif"];
    let result;
    if (route === "identify" || route === "magick") {
      const command = route === "identify" ? createIdentifyCommand() : createMagickCommand();
      const argumentValues = createCommandArguments(route === "magick" ? ["identify", ...args] : args);
      let stdout = "", stderr = "";
      const status = await command.execute({
        command: command.name, args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      result = { ...status, stdout, stderr };
    } else result = route === "sync" ? runIdentifyCliSync(args, files)
      : await runIdentifyCli(args, route === "map" ? files : { filesystem: fs, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    expect(result.stdout.trimEnd().split("\n").map(line => line.split(" ").slice(0, 4).join(" "))).toEqual([
      `/page.png PNG 50x40 ${geometry}`,
      "/movie.gif[0] GIF 3x3 3x3+0+0",
      "/movie.gif[1] GIF 1x1 3x3+1+1"
    ]);
  });
}
