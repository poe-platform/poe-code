import { expect, it, vi } from "vitest";
import { CLAUDE_CODE_INSTALL_DEFINITION } from "./claude-code.js";
import { runServiceInstall } from "../services/service-install.js";

it.each(["linux", "darwin", "win32"] as const)(
  "installs Claude into the existing npm prefix on %s",
  async (platform) => {
    const runCommand = vi.fn()
      .mockResolvedValueOnce({ stdout: "", stderr: "spawn claude ENOENT", exitCode: 1 })
      .mockResolvedValueOnce({ stdout: "", stderr: "", exitCode: 0 })
      .mockResolvedValueOnce({ stdout: "2.1.355", stderr: "", exitCode: 0 });
    await expect(runServiceInstall(CLAUDE_CODE_INSTALL_DEFINITION, {
      isDryRun: false, runCommand, logger: vi.fn(), platform
    })).resolves.toBe(true);
    expect(runCommand).toHaveBeenNthCalledWith(2, "npm", [
      "install", "-g", "@anthropic-ai/claude-code", "--allow-scripts=@anthropic-ai/claude-code"
    ]);
    expect(runCommand).toHaveBeenLastCalledWith("claude", ["--version"]);
  }
);
