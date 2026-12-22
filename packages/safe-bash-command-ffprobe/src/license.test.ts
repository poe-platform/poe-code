import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { createFfprobeCommand, evalSyncFfprobe, formatIntrospectionOutput } from "./media.js";

it("reports the portable package MIT license and preserves third-party notices", () => {
  const license = readFileSync(new URL("../LICENSE", import.meta.url), "utf8");
  for (const command of ["ffmpeg", "ffprobe"] as const) {
    const output = formatIntrospectionOutput("-L", [], command);
    expect(output).toContain(`safe-bash-command-${command} (portable ${command} implementation)`);
    expect(output).toContain(license.trim());
    expect(output).toContain("Third-party components retain their own licenses");
    expect(output).toContain("package LICENSE and dependency notices");
  }
});

for (const maxOutputBytes of [4096, 1]) it(`reports -L without input within a ${maxOutputBytes}-byte output limit`, async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createFfprobeCommand({ limits: { maxOutputBytes } }).execute({
      command: "ffprobe", args: ["-hide_banner", "-L"], fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () { yield new Uint8Array(); throw new Error("license consumed stdin"); })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode).toBe(maxOutputBytes === 1 ? 1 : 0);
    if (maxOutputBytes === 1) {
      expect(stdout).toBe("");
      expect(stderr).toContain("maxOutputBytes");
    } else {
      expect(stdout).toContain("MIT License");
      expect(stderr).toBe("");
      expect(evalSyncFfprobe(undefined, ["-hide_banner", "-L"], () => { throw new Error("license read input"); })).toBe(stdout);
    }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { await fs.destroy(); }
});
