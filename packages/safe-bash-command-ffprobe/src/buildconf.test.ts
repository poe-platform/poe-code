import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfprobeCommand, evalSyncFfprobe, formatIntrospectionOutput } from "./media.js";

const report = "\n  configuration:\n    pure-AST; no native FFmpeg libraries\n";

it("reports the portable version configuration without native build flags", () => {
  expect(formatIntrospectionOutput("-buildconf", [], "ffprobe")).toBe(report);
  expect(formatIntrospectionOutput("-version", [], "ffprobe")).toContain(report.split("\n")[2]!.trim());
  expect(evalSyncFfprobe(undefined, ["-hide_banner", "-buildconf"], () => { throw new Error("read input"); })).toBe(report);
});

for (const maxOutputBytes of [report.length, report.length - 1]) {
  it(`prints build configuration without input within a ${maxOutputBytes}-byte output budget`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    try {
      const result = await createFfprobeCommand({ limits: { maxOutputBytes, maxInputBytes: 1 } }).execute({
        command: "ffprobe", args: ["-hide_banner", "-buildconf"], fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () { throw new Error("read stdin"); yield new Uint8Array(); })(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      if (maxOutputBytes === report.length) {
        expect(result.exitCode, stderr).toBe(0);
        expect(stdout).toBe(report);
        expect(stderr).toBe("");
      } else {
        expect(result.exitCode).toBe(1);
        expect(stdout).toBe("");
        expect(stderr).toContain("maxOutputBytes");
      }
    } finally { await fs.destroy(); }
  });
}
