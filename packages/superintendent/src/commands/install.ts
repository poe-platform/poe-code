import { statFusePath, mkdirFusePath } from "@poe-platform/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { openDefaultFileSystem } from "#superintendent-filesystem";
import { type SuperintendentCommandRuntime } from "../filesystem.js";
import { host } from "#superintendent-command-platform";
import { posixPath as path } from "@poe-platform/safe-fs";
import { skillTemplate } from "#superintendent-template";
import { S, UserError, defineCommand } from "toolcraft/runtime";
import {
  planConfigScope,
  readMergedDocument,
  resolveConfigPath,
  resolveProjectConfigPath,
  resolveScope
} from "@poe-code/poe-code-config/workflow";
import {
  installSkill,
  resolveAgentSupport,
  type SkillScope
} from "@poe-code/agent-skill-config/runtime";
import { skillPlanConfigSection } from "@poe-code/agent-harness-tools";
import { hasOwnErrorCode } from "../error-codes.js";

export type InstallResult = {
  agent: string;
  scope: SkillScope;
  skillPath: string;
  planDirectory: string;
  planDirectoryCreated: boolean;
  dryRun?: true;
};

const installParams = S.Object({
  agent: S.String({
    default: "claude-code",
    description: "Agent to install the Superintendent skill for (claude-code, codex, opencode)"
  }),
  scope: S.Enum(["local", "global"] as const, {
    default: "local",
    description: "Install scope"
  }),
  force: S.Optional(
    S.Boolean({
      description: "Overwrite an existing Superintendent skill"
    })
  ),
  dryRun: S.Optional(
    S.Boolean({
      description: "Preview install without writing changes",
      scope: ["cli", "sdk"],
      global: true
    })
  )
});

export function createInstallCommand(runtime?: SuperintendentCommandRuntime) {
  return defineCommand({
    name: "install",
    description:
      "Install the Superintendent /superintendent skill and scaffold the shared plan directory.",
    positional: ["agent"],
    params: installParams,
    scope: ["cli", "sdk"],
    handler: async ({ params }) => {
      const fs = runtime?.fs ?? (await openDefaultFileSystem("/"));
      let failed = false;
      try {
        const cwd = runtime?.cwd ?? host.cwd();
        const homeDir = runtime?.homeDir ?? host.env.HOME ?? host.env.USERPROFILE ?? cwd;
        const env = runtime?.env ?? host.env;
        const scope = params.scope as SkillScope;

        const support = resolveAgentSupport(params.agent);
        if (support.status !== "supported" || !support.id) {
          throw new UserError(`Unsupported agent: ${params.agent}`);
        }

        const skillContent = params.dryRun === true ? "" : skillTemplate;
        const skillResult = await installSkill(
          support.id,
          {
            name: "poe-code-superintendent-plan",
            content: skillContent + "\n\n" + skillPlanConfigSection("superintendent")
          },
          {
            fs,
            cwd,
            homeDir,
            scope,
            ...(params.force === true ? { force: true } : {}),
            ...(params.dryRun === true ? { dryRun: true } : {})
          }
        );

        const planDirectory = await resolvePlanDirectory(cwd, homeDir, env, fs);
        const absolutePlanDirectory = resolveAbsoluteDirectory(planDirectory, cwd, homeDir);
        const planDirectoryCreated = await ensurePlanDirectory(
          absolutePlanDirectory,
          fs,
          params.dryRun === true
        );

        return {
          agent: support.id,
          scope,
          skillPath: skillResult.displayPath,
          planDirectory,
          planDirectoryCreated,
          ...(params.dryRun === true ? { dryRun: true as const } : {})
        } satisfies InstallResult;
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
      rich: (result, { logger }) => {
        logger.success(
          result.dryRun === true
            ? `Would install Superintendent skill for ${result.agent} (${result.scope}).`
            : `Installed Superintendent skill for ${result.agent} (${result.scope}).`
        );
        logger.message(`${result.dryRun === true ? "Would create" : "Skill"}: ${result.skillPath}`);
        if (result.planDirectoryCreated) {
          logger.message(
            `${result.dryRun === true ? "Would create" : "Created"}: ${result.planDirectory}`
          );
        }
      },
      markdown: (result) => {
        const lines = [
          "## Superintendent install",
          "",
          `- Agent: ${result.agent}`,
          `- Scope: ${result.scope}`,
          `- Skill: ${result.skillPath}`,
          ...(result.dryRun === true ? ["- Dry run: true"] : [])
        ];

        if (result.planDirectoryCreated) {
          lines.push(
            `- ${result.dryRun === true ? "Would create" : "Created"}: ${result.planDirectory}`
          );
        }

        return lines.join("\n");
      },
      json: (result) => result
    }
  });
}

export const installCommand = createInstallCommand();

async function resolvePlanDirectory(
  cwd: string,
  homeDir: string,
  env: Record<string, string | undefined>,
  fs: FuseFileSystem
): Promise<string> {
  const configPath = resolveConfigPath(homeDir);
  const projectConfigPath = resolveProjectConfigPath(cwd);
  const document = await readMergedDocument(fs, configPath, projectConfigPath);
  return resolveScope(planConfigScope.schema, document.plan, env).plan_directory;
}

function resolveAbsoluteDirectory(dir: string, cwd: string, homeDir: string): string {
  if (dir.startsWith("~/")) {
    return path.join(homeDir, dir.slice(2));
  }

  return path.isAbsolute(dir) ? dir : path.resolve(cwd, dir);
}

export async function ensurePlanDirectory(
  absolutePlanDirectory: string,
  fileSystem: FuseFileSystem,
  dryRun = false
): Promise<boolean> {
  const missingAncestors: string[] = [];
  let currentPath = absolutePlanDirectory;

  while (true) {
    try {
      if (
        (await statFusePath(fileSystem, currentPath, { followFinal: false })).type === "symlink"
      ) {
        throw new UserError(
          `Refusing to create superintendent plan directory through symbolic link: ${currentPath}`
        );
      }
      break;
    } catch (error) {
      if (!hasOwnErrorCode(error, "ENOENT")) {
        throw error;
      }
      missingAncestors.push(currentPath);
    }

    const parentPath = path.dirname(currentPath);
    if (parentPath === currentPath) {
      break;
    }
    currentPath = parentPath;
  }

  if (missingAncestors.length === 0) {
    return false;
  }
  if (!dryRun) {
    await mkdirFusePath(fileSystem, absolutePlanDirectory, { recursive: true });
  }
  return true;
}
