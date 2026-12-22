import { expect, it, vi } from "vitest";
import { CURSOR_INSTALL_DEFINITION } from "./cursor.js";
import { runServiceInstall } from "../services/service-install.js";

it.each(["linux", "darwin"] as const)(
  "makes the native Cursor launcher available in the npm prefix on %s",
  async (platform) => {
    const runCommand = vi.fn()
      .mockResolvedValueOnce({ stdout: "", stderr: "spawn cursor-agent ENOENT", exitCode: 1 })
      .mockResolvedValueOnce({ stdout: "", stderr: "", exitCode: 0 })
      .mockResolvedValueOnce({ stdout: "", stderr: "", exitCode: 0 })
      .mockResolvedValueOnce({ stdout: "2026.12.15-99da7c2", stderr: "", exitCode: 0 });
    await expect(runServiceInstall(CURSOR_INSTALL_DEFINITION, {
      isDryRun: false, runCommand, logger: vi.fn(), platform
    })).resolves.toBe(true);
    expect(runCommand).toHaveBeenNthCalledWith(3, "sh", [
      "-c",
      'prefix=$(npm prefix -g) && mkdir -p "$prefix/bin" && { [ "$HOME/.local/bin/cursor-agent" -ef "$prefix/bin/cursor-agent" ] || ln -sf "$HOME/.local/bin/cursor-agent" "$prefix/bin/cursor-agent"; }'
    ]);
    expect(runCommand).toHaveBeenNthCalledWith(4, "cursor-agent", ["--version"]);
  }
);

it("reports a launcher-link failure before claiming Cursor is installed", async () => {
  const runCommand = vi.fn()
    .mockResolvedValueOnce({ stdout: "", stderr: "spawn cursor-agent ENOENT", exitCode: 1 })
    .mockResolvedValueOnce({ stdout: "", stderr: "", exitCode: 0 })
    .mockResolvedValueOnce({ stdout: "", stderr: "Permission denied", exitCode: 1 });
  await expect(runServiceInstall(CURSOR_INSTALL_DEFINITION, {
    isDryRun: false, runCommand, logger: vi.fn(), platform: "linux"
  })).rejects.toThrow("link-cursor-cli");
  expect(runCommand).toHaveBeenCalledTimes(3);
});
