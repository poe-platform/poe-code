import { randomUUID } from "node:crypto";
import { defineCommand, S, UserError } from "toolcraft";
import { resolveFuseParent, removeFusePath } from "@poe-code/safe-fs/runtime-core";
import { BytePath } from "@poe-code/safe-fs/contracts";
import { hasOwnErrorCode } from "../errors.js";
import type { TerminalPilotCommandServices } from "./runtime.js";
import {
  DEFAULT_INSTALL_AGENT,
  getSkillFolderWithHome,
  installableAgents,
  resolveInstallableAgent,
  resolveInstallerServices,
  TERMINAL_PILOT_SKILL_NAME
} from "./installer.js";

const params = S.Object({
  agent: S.Enum(installableAgents as [string, ...string[]], {
    description: "Agent to uninstall terminal-pilot from",
    default: DEFAULT_INSTALL_AGENT
  })
});

export const uninstall = defineCommand<
  TerminalPilotCommandServices,
  "uninstall",
  typeof params,
  undefined,
  {
    agent: string;
    removedSkillPaths: string[];
  },
  readonly ["cli"]
>({
  name: "uninstall",
  description: "Remove the terminal-pilot CLI skill.",
  scope: ["cli"],
  positional: ["agent"],
  params,
  handler: async ({ params, terminalPilotInstaller }) => {
    const agent = resolveInstallableAgent(params.agent);
    const services = await resolveInstallerServices(terminalPilotInstaller);
    let result: { agent: string; removedSkillPaths: string[] };
    let cleanupFailure: PromiseRejectedResult | undefined;
    const parents: Awaited<ReturnType<typeof resolveFuseParent>>[] = [];
    try {
      const localSkill = getSkillFolderWithHome(
        agent,
        "local",
        services.cwd,
        services.homeDir
      );
      const globalSkill = getSkillFolderWithHome(
        agent,
        "global",
        services.cwd,
        services.homeDir
      );
      const skills = [localSkill, globalSkill];
      const staged: Array<{ parent: Awaited<ReturnType<typeof resolveFuseParent>>; stagingName: Uint8Array; displayPath: string }> = [];

      try {
        for (const skill of skills) {
          let parent: Awaited<ReturnType<typeof resolveFuseParent>>;
          try {
            parent = await resolveFuseParent(services.fs, skill.fullPath, { maxSymlinks: 0 });
            parents.push(parent);
            const entry = await services.fs.lookup(parent.ino, parent.name);
            let refused = false;
            try {
              if (entry.attr.type === "symlink") {
                refused = true;
                throw new UserError(`Refusing terminal-pilot skill operation through symbolic link: ${skill.fullPath}`);
              }
            } finally { await services.fs.forget(entry.ino, 1).catch(error => { if (!refused) throw error; }); }
          } catch (error) {
            if (hasOwnErrorCode(error, "ENOENT")) continue;
            if (hasOwnErrorCode(error, "ELOOP")) throw new UserError(`Refusing terminal-pilot skill operation through symbolic link: ${skill.fullPath}`);
            throw error;
          }
          if (!services.fs.rename) throw new UserError("The configured filesystem does not support renaming directories.");
          const stagingName = new TextEncoder().encode(`${TERMINAL_PILOT_SKILL_NAME}.removing-${randomUUID()}`);
          await services.fs.rename(parent.ino, parent.name, parent.ino, stagingName, { noReplace: true });
          staged.push({ parent, stagingName, displayPath: skill.displayPath });
        }
      } catch (error) {
        for (const skill of [...staged].reverse()) {
          await services.fs.rename!(skill.parent.ino, skill.stagingName, skill.parent.ino, skill.parent.name, { noReplace: true }).catch(() => undefined);
        }
        throw error;
      }

      await Promise.allSettled(staged.map(skill => removeFusePath(services.fs, new BytePath(skill.stagingName), {
        root: skill.parent.ino, recursive: true, force: true
      })));

      result = {
        agent,
        removedSkillPaths: staged.map((skill) => skill.displayPath)
      };
    } finally {
      const cleanup = await Promise.allSettled(parents.map(parent => parent.forget()));
      cleanupFailure = cleanup.find(result => result.status === "rejected");
      if (!terminalPilotInstaller?.fs) {
        try { await services.fs.destroy(); }
        catch (reason) { cleanupFailure ??= { status: "rejected", reason }; }
      }
    }
    if (cleanupFailure) throw cleanupFailure.reason;
    return result;
  }
});

