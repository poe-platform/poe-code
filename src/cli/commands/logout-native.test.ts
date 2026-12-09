import { expect, it, onTestFinished } from "vitest";
import { createMockFs } from "@poe-code/config-mutations/testing";
import { mkdirFusePath, symlinkFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { createCliContainer } from "../container.js";
import { createTestProgram } from "../../../tests/test-helpers.js";
import { executeLogout } from "./logout.js";

it.each([false, true])("inspects native logout state without following dangling config links (link=%s)", async link => {
  const fs = await createMockFs({}, "/home/test");
  onTestFinished(() => fs.destroy());
  const lines: string[] = [];
  const container = createCliContainer({
    fs,
    env: { cwd: "/repo", homeDir: "/home/test", variables: {} },
    logger: line => lines.push(line)
  });
  if (link) {
    await mkdirFusePath(fs, "/home/test/.poe-code", { recursive: true });
    await symlinkFusePath(fs, "/missing", container.env.configPath);
  }
  const result = executeLogout(createTestProgram(["node", "cli", "--yes", "--dry-run"]), container);
  if (link) {
    await expect(result).rejects.toThrow("Refusing configuration access through symbolic link");
    expect((await statFusePath(fs, container.env.configPath, { followFinal: false })).type).toBe("symlink");
  } else {
    await result;
    expect(lines.join("\n")).toContain("Already logged out.");
  }
});
