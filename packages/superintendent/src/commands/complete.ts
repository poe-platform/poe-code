import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import {
  readFuseFile,
  statFusePath,
  writeFuseFile,
  renameFusePath,
  removeFusePath
} from "@poe-platform/safe-fs/runtime-core";
import { openDefaultFileSystem } from "#superintendent-filesystem";
import type { SuperintendentCommandRuntime } from "../filesystem.js";
import { host } from "#superintendent-command-platform";
import { posixPath as path } from "@poe-platform/safe-fs";
import { S, UserError, defineCommand } from "toolcraft/runtime";
import { hasOwnErrorCode } from "../error-codes.js";
import { setStatusReason, transitionState } from "../document/write.js";
import { withDocumentStatusLock } from "../document/status-lock.js";

const completeParams = S.Object({
  path: S.String({ description: "Path to the superintendent markdown document" }),
  reason: S.Optional(S.String({ description: "Why the loop was force-completed" })),
  dryRun: S.Optional(
    S.Boolean({
      description: "Preview completion without writing changes",
      scope: ["cli", "sdk"],
      global: true
    })
  )
});

export function createCompleteCommand(runtime?: SuperintendentCommandRuntime) {
  return defineCommand({
    name: "complete",
    description: "Manually mark the superintendent loop as completed.",
    positional: ["path"],
    params: completeParams,
    scope: ["cli", "mcp", "sdk"],
    handler: async ({ params }) => {
      const fs = runtime?.fs ?? (await openDefaultFileSystem("/"));
      let failed = false;
      try {
        const docPath = path.resolve(runtime?.cwd ?? host.cwd(), params.path);

        const stat = await lstatDocument(docPath, fs);
        if (stat.type === "symlink") {
          throw new UserError(
            `Refusing to complete superintendent document through symbolic link: ${params.path}`
          );
        }
        const complete = async () => {
          const content = await readDocument(docPath, fs);
          const completedContent = transitionState(params.path, content, "completed");
          const updatedContent = setStatusReason(params.path, completedContent, params.reason);

          if (params.dryRun !== true) {
            await writeDocumentAtomically(docPath, updatedContent, fs);
          }

          return {
            path: params.path,
            state: "completed" as const,
            reason: params.reason,
            ...(params.dryRun === true ? { dryRun: true as const } : {})
          };
        };
        return params.dryRun === true
          ? await complete()
          : await withDocumentStatusLock(docPath, fs, complete);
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
            ? `Would mark ${result.path} as completed.`
            : `Marked ${result.path} as completed.`
        );

        if (result.reason !== undefined) {
          logger.message(`Reason: ${result.reason}`);
        }
      },
      markdown: (result) =>
        [
          "## Superintendent completion",
          "",
          `- Path: ${result.path}`,
          `- State: ${result.state}`,
          ...(result.dryRun === true ? ["- Dry run: true"] : []),
          ...(result.reason === undefined ? [] : [`- Reason: ${result.reason}`])
        ].join("\n"),
      json: (result) => result
    }
  });
}

export const completeCommand = createCompleteCommand();

async function lstatDocument(filePath: string, fs: FuseFileSystem) {
  try {
    return await statFusePath(fs, filePath, { followFinal: false });
  } catch (error) {
    if (hasCode(error, "ENOENT")) {
      throw new UserError(`Superintendent document not found: ${filePath}`);
    }

    throw error;
  }
}

async function readDocument(filePath: string, fs: FuseFileSystem): Promise<string> {
  try {
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, filePath));
  } catch (error) {
    if (hasCode(error, "ENOENT")) {
      throw new UserError(`Superintendent document not found: ${filePath}`);
    }

    throw error;
  }
}

async function writeDocumentAtomically(
  filePath: string,
  content: string,
  fs: FuseFileSystem
): Promise<void> {
  const temporaryPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  let temporaryCreated = false;
  try {
    await writeFuseFile(fs, temporaryPath, new TextEncoder().encode(content), { flag: "wx" });
    temporaryCreated = true;
    await renameFusePath(fs, temporaryPath, filePath);
  } catch (error) {
    if (temporaryCreated || !hasCode(error, "EEXIST")) {
      await removeFusePath(fs, temporaryPath).catch(() => undefined);
    }
    throw error;
  }
}

function hasCode(error: unknown, code: string): error is { code: string } {
  return hasOwnErrorCode(error, code);
}
