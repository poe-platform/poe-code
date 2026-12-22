import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

for (const elapsed of [0, 1, 2]) {
  it(`checks the filters listing CPU budget before stdout at ${elapsed} ms`, async () => {
    const fs = createMemoryFuseFileSystem();
    const command = createFfprobeCommand({ limits: { maxCpuMs: 1 } });
    let stdout = "", stderr = "", calls = 0;
    // Keep construction and the entry check within budget; expire before publication.
    const clock = vi.spyOn(Date, "now").mockImplementation(() => 10000 + (calls++ < 2 ? 0 : elapsed));
    try {
      const result = await command.execute({
        command: "ffprobe", ...createCommandArguments(["-hide_banner", "-filters"]),
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { [Symbol.asyncIterator]() { throw new Error("filter listing consumed stdin"); } },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      expect(result.exitCode, stderr).toBe(elapsed > 1 ? 1 : 0);
      if (elapsed > 1) {
        expect(stdout).toBe("");
        expect(stderr).toContain("maxCpuMs");
      } else {
        expect(stdout.startsWith("Filters:\n")).toBe(true);
        expect(stdout).toContain("scale");
        expect(stdout).toContain("volume");
        expect(stderr).toBe("");
      }
    } finally {
      clock.mockRestore();
      await fs.destroy();
    }
  });
}
