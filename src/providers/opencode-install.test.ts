import { expect, it, vi } from "vitest";
import { OPEN_CODE_INSTALL_DEFINITION } from "./opencode.js";
import { runServiceInstall } from "../services/service-install.js";

it("repairs OpenCode when npm skipped its required postinstall script", async () => {
  const runCommand = vi.fn()
    .mockResolvedValueOnce({ stdout: "", stderr: "postinstall script was not run", exitCode: 1 })
    .mockResolvedValueOnce({ stdout: "", stderr: "", exitCode: 0 })
    .mockResolvedValueOnce({ stdout: "1.19.6", stderr: "", exitCode: 0 });
  await expect(runServiceInstall(OPEN_CODE_INSTALL_DEFINITION, {
    isDryRun: false, runCommand, logger: vi.fn(), platform: "linux"
  })).resolves.toBe(true);
  expect(runCommand).toHaveBeenNthCalledWith(2, "npm", [
    "install", "-g", "opencode-ai", "--allow-scripts=opencode-ai"
  ]);
  expect(runCommand).toHaveBeenLastCalledWith("opencode", ["--version"]);
});
