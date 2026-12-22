import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { createFfmpegCommand, evalSyncFfmpeg } from "../src/index.js";
import { parseColorRgba } from "../src/ffmpeg-colors.js";

for (const maxOutputBytes of [8192, 1]) it(`lists supported colors within ${maxOutputBytes} output bytes`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createFfmpegCommand({ limits: { maxOutputBytes } }).execute({
      command: "ffmpeg", args: ["-hide_banner", "-colors"], fs, cwd: "/", env: {},
      signal: new AbortController().signal,
      stdin: (async function* () { yield new Uint8Array(); throw new Error("colors consumed stdin"); })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode, stderr).toBe(maxOutputBytes === 1 ? 1 : 0);
    if (maxOutputBytes === 1) {
      expect(stdout).toBe("");
      expect(stderr).toContain("maxOutputBytes");
    } else {
      expect(stderr).toBe("");
      const rows = stdout.trim().toLowerCase().split("\n").slice(1)
        .map(line => line.split(" ").filter(Boolean));
      expect(rows).toHaveLength(140);
      expect(rows).toContainEqual(["red", "#ff0000"]);
      expect(rows).toContainEqual(["blue", "#0000ff"]);
      for (const [name, hex] of rows) expect(parseColorRgba(name!)).toEqual(parseColorRgba(hex!));
      expect(evalSyncFfmpeg(["-hide_banner", "-colors"], undefined,
        () => { throw new Error("colors read input"); },
        () => { throw new Error("colors wrote output"); }
      )).toBe(stdout);
    }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { await fs.destroy(); }
});
