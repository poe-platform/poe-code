import assert from "node:assert/strict";
import {
  createMemoryFuseFileSystem, FsError, mkdirFusePath, readFuseFile, writeFuseFile
} from "@poe-platform/safe-fs/core";
import { createMemoryFs } from "toolcraft/testing";
import { defineGroup } from "toolcraft";
import { install, uninstall, type TerminalPilotCommandServices } from "terminal-pilot/commands";

const installerCommands = defineGroup({ name: "terminal-pilot", children: [install, uninstall] });
assert.deepEqual(installerCommands.children.map(command => command.name), ["install", "uninstall"]);

export { install, uninstall };
export const fs = createMemoryFuseFileSystem();
const handlerFs = createMemoryFs();
export const services: TerminalPilotCommandServices = {
  terminalPilotInstaller: { fs, cwd: "/project", homeDir: "/home/consumer" }
};
const context = {
  ...services,
  fetch: globalThis.fetch,
  fs: handlerFs,
  env: { get() { return undefined; } },
  progress() {},
  diagnostics: { level: "silent", emit() {} } as const,
  secrets: {}
};
try {
  await mkdirFusePath(fs, "/project", { recursive: true });
  await mkdirFusePath(fs, "/home/consumer", { recursive: true });
  for (const scope of ["local", "global"] as const) {
    const result = await install.handler({ ...context, params: { agent: "claude-code", [scope]: true } });
    assert.equal(result.scope, scope);
    const base = scope === "local" ? "/project" : "/home/consumer";
    const contents = await readFuseFile(fs, base + "/.claude/skills/terminal-pilot/SKILL.md");
    assert.ok(new TextDecoder().decode(contents).includes("name: terminal-pilot"));
  }
  const removed = await uninstall.handler({ ...context, params: { agent: "claude-code" } });
  assert.deepEqual(removed.removedSkillPaths, [".claude/skills/terminal-pilot", "~/.claude/skills/terminal-pilot"]);
  for (const base of ["/project", "/home/consumer"]) {
    await assert.rejects(readFuseFile(fs, base + "/.claude/skills/terminal-pilot/SKILL.md"),
      error => error instanceof FsError && error.code === "ENOENT");
  }
  // The installer must leave its caller-owned filesystem alive.
  await writeFuseFile(fs, "/still-owned", new TextEncoder().encode("usable"));
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/still-owned")), "usable");
} finally {
  await fs.destroy();
}
