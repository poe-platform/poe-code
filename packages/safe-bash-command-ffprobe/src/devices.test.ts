import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFmpeg 7.0.2 heading; this portable implementation registers no devices.
const devices = "Devices:\n D. = Demuxing supported\n .E = Muxing supported\n --\n";

for (const maxOutputBytes of [devices.length, devices.length - 1]) {
  it(`lists portable devices within a ${maxOutputBytes}-byte output limit`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    try {
      const result = await createFfprobeCommand({ limits: { maxOutputBytes } }).execute({
        command: "ffprobe", args: ["-hide_banner", "-devices"], fs, cwd: "/", env: {},
        signal: new AbortController().signal,
        stdin: (async function* () { yield new Uint8Array(); throw new Error("devices consumed stdin"); })(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      if (maxOutputBytes === devices.length) {
        expect(result.exitCode, stderr).toBe(0);
        expect(stdout).toBe(devices);
        expect(stderr).toBe("");
      } else {
        expect(result.exitCode).toBe(1);
        expect(stdout).toBe("");
        expect(stderr).toContain("maxOutputBytes");
      }
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally { await fs.destroy(); }
  });
}

it("lists devices synchronously without reading input", () => {
  expect(evalSyncFfprobe(undefined, ["-hide_banner", "-devices"], () => {
    throw new Error("devices read input");
  })).toBe(devices);
});
