import { expect, it, vi } from "vitest";
import { GOOSE_INSTALL_DEFINITION } from "./goose.js";
import { runServiceInstall } from "../services/service-install.js";

it("installs Goose noninteractively from its Windows installer into the npm prefix", async () => {
  const runCommand = vi.fn()
    .mockResolvedValueOnce({ stdout: "", stderr: "spawn goose ENOENT", exitCode: 1 })
    .mockResolvedValueOnce({ stdout: "", stderr: "", exitCode: 0 })
    .mockResolvedValueOnce({ stdout: "1.64.0", stderr: "", exitCode: 0 });
  await expect(runServiceInstall(GOOSE_INSTALL_DEFINITION, {
    isDryRun: false, runCommand, logger: vi.fn(), platform: "win32"
  })).resolves.toBe(true);
  expect(runCommand).toHaveBeenNthCalledWith(2, "powershell", [
    "-NoProfile", "-NonInteractive", "-Command",
    expect.stringContaining("https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1")
  ]);
  const command = runCommand.mock.calls[1][1].at(-1);
  expect(command).toContain("if (-not $env:GOOSE_BIN_DIR)");
  expect(command).toContain("$env:GOOSE_BIN_DIR = npm prefix -g");
  expect(command).toContain("if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }");
  expect(command).toContain("$env:CONFIGURE = 'false'");
  expect(runCommand).toHaveBeenLastCalledWith("goose", ["--version"]);
});
