import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { openDefaultFileSystem } from "#superintendent-filesystem";
import { type SuperintendentCommandRuntime } from "../filesystem.js";
import { host } from "#superintendent-command-platform";
import { posixPath as path } from "@poe-code/safe-fs";
import { S, defineCommand } from "toolcraft/runtime";
import {
  planConfigScope,
  readMergedDocumentReadonly,
  resolveConfigPath,
  resolveProjectConfigPath,
  resolveScope
} from "@poe-code/poe-code-config/workflow";

export function createPlanPathCommand(runtime?: SuperintendentCommandRuntime) {
  return defineCommand({
    name: "plan-path",
    description: "Print the directory where superintendent plan files should be placed.",
    params: S.Object({}),
    scope: ["cli", "sdk"],
    handler: async () => {
      const fs = runtime?.fs ?? (await openDefaultFileSystem("/"));
      let failed = false;
      try {
        const cwd = runtime?.cwd ?? host.cwd();
        const homeDir = runtime?.homeDir ?? host.env.HOME ?? host.env.USERPROFILE ?? cwd;
        const env = runtime?.env ?? host.env;

        const configPath = resolveConfigPath(homeDir);
        const projectConfigPath = resolveProjectConfigPath(cwd);
        const document = await readMergedDocumentReadonly(fs, configPath, projectConfigPath);
        const planDirectory = resolveScope(
          planConfigScope.schema,
          document.plan,
          env
        ).plan_directory;

        return { planDirectory: resolveAbsoluteDirectory(planDirectory, cwd, homeDir) };
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        if (!runtime)
          await fs.destroy().catch((error) => {
            if (!failed) throw error;
          });
      }
    },
    render: {
      rich: (result) => {
        host.stdout.write(`${result.planDirectory}\n`);
      },
      markdown: (result) => result.planDirectory,
      json: (result) => result
    }
  });
}

export const planPathCommand = createPlanPathCommand();

function resolveAbsoluteDirectory(dir: string, cwd: string, homeDir: string): string {
  if (dir.startsWith("~/")) {
    return path.join(homeDir, dir.slice(2));
  }

  return path.isAbsolute(dir) ? dir : path.resolve(cwd, dir);
}
