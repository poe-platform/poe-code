import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, runConvertCli, runConvertCliSync } from "./index.js";

// Native ImageMagick 7 Q16-HDRI: -seed 7 -size 24x16 plasma:fractal
// -depth 8 +dither -colors 3/8; only PNG image chunks retained.
const fixtures = [
  { depth: 2, png: "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQAgMAAABxSlcGAAAACVBMVEVoi2ZQQUIfFxzcF/8DAAAASklEQVQI12NgwAZCgVhAgCE0xIWBgYVhVmZIAFBo1aoQAdZQhqxVSwNEQbyVoVAqFIlaNTUMpATIXcUQGrVq1SwgBeSuAlJhIAoA1t8hQWoym78AAAAASUVORK5CYII=", colors: "1F171C 504142 688B66" },
  { depth: 4, png: "iVBORw0KGgoAAAANSUhEUgAAABgAAAAQBAMAAAD+CqKmAAAAGFBMVEVHqlFrlntfmmNeYlqNRlM9PUIfFxxXFh+jCRGiAAAAiklEQVQI1yXM0Q3CMAxFUa/gdIHGWYD2wQIEiQEqlwnqLkDx+jjJ+zu6TohS5jwVft6T0DxL4iS5IieKsWQptQoT6EayLEDBQqrbCqxlAkB67GEw8ABZLLBO0I32LgU21QG/4ipgP7PTtXZ4C+6jnN6Tq7bS4H6p2hH4tEs7otPr+27N2q+BeG5jfye0OC9yynxzAAAAAElFTkSuQmCC", colors: "1F171C 57161F 3D3D42 5E625A 8D4653 47AA51 5F9A63 6B967B" },
];

for (const mode of ["sync", "buffered", "retained", "command"] as const) {
  it.each(fixtures)(`prints palette samples independently of $depth-bit PNG indices through ${mode}`, async ({ depth, png, colors }) => {
    const source = Uint8Array.from(atob(png), c => c.charCodeAt(0));
    const files = new Map([["/in.png", source]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.png", source);
    const run = async (options: string[], output = "txt:-") => {
      const argv = ["/in.png", ...options, output];
      if (mode !== "command") {
        const result = mode === "sync" ? runConvertCliSync(argv, files)
          : await runConvertCli(argv, mode === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        return output.endsWith(".txt") ? new TextDecoder().decode(mode === "retained" ? await readFuseFile(fs, output) : files.get(output)) : result.stdout;
      }
      let stdout = "", stderr = "";
      const args = createCommandArguments(argv);
      const result = await createMagickCommand().execute({
        command: "magick", args: args.args, argumentValues: args, cwd: "/", env: {}, fs:fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      return output.endsWith(".txt") ? new TextDecoder().decode(await readFuseFile(fs, output)) : stdout;
    };
    const palette = colors.split(" ");
    const expected = `# ImageMagick pixel enumeration: ${palette.length},1,0,255,srgb\n`
      + palette.map((hex, x) => {
        const channels = [0, 2, 4].map(offset => parseInt(hex.slice(offset, offset + 2), 16)).join(",");
        return `${x},0: (${channels})  #${hex}  srgb(${channels})\n`;
      }).join("");
    expect(await run(["-format", "%z"], "info:")).toBe(String(depth));
    expect(await run(["-unique-colors"])).toBe(expected);
    expect(await run(["-unique-colors"], "/palette.txt")).toBe(expected);
    expect(await run(["-unique-colors", "-depth", "8"])).toBe(expected);
    expect(await run(["-unique-colors", "-write", "txt:/copy.txt"])).toBe(expected);
    expect(new TextDecoder().decode(mode === "command" || mode === "retained" ? await readFuseFile(fs, "/copy.txt") : files.get("/copy.txt"))).toBe(expected);
    for (const operations of [[], ["-crop", "2x1+0+0", "+repage"], ["-negate"]]) {
      expect(await run(operations)).toBe(await run([...operations, "-depth", "8"]));
    }
    expect(await run(["-unique-colors", "-depth", "4"])).toContain("(34,17,34)  #221122  srgb(34,17,34)");
  });
}
