import { expect, it, vi } from "vitest";
import { GOOSE_INSTALL_DEFINITION } from "./goose.js";
import { runServiceInstall } from "../services/service-install.js";

it.each(["linux", "darwin"] as const)(
  "installs the Goose script fallback into the npm prefix on %s",
  async (platform) => {
    const runCommand = vi.fn()
      .mockResolvedValueOnce({ stdout: "", stderr: "spawn goose ENOENT", exitCode: 1 })
      .mockResolvedValueOnce({ stdout: "", stderr: "", exitCode: 0 })
      .mockResolvedValueOnce({ stdout: "1.64.0", stderr: "", exitCode: 0 });
    await expect(runServiceInstall(GOOSE_INSTALL_DEFINITION, {
      isDryRun: false, runCommand, logger: vi.fn(), platform
    })).resolves.toBe(true);
    expect(runCommand).toHaveBeenNthCalledWith(2, "sh", [
      "-c", expect.stringContaining('prefix=$(npm prefix -g) &&')
    ]);
    expect(runCommand).toHaveBeenNthCalledWith(2, "sh", [
      "-c", expect.stringContaining('GOOSE_BIN_DIR="${GOOSE_BIN_DIR:-$prefix/bin}" CONFIGURE=false bash')
    ]);
    expect(runCommand).toHaveBeenLastCalledWith("goose", ["--version"]);
  }
);
