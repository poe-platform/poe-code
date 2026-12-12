import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { readFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { openDefaultFileSystem } from "#superintendent-filesystem";
import type { SuperintendentCommandRuntime } from "../filesystem.js";
import { posixPath as path } from "@poe-platform/safe-fs";
import { host } from "#superintendent-command-platform";
import { S, UserError, defineCommand, defineGroup } from "toolcraft/runtime";
import { text } from "#superintendent-command-platform";
import { hasOwnErrorCode } from "../error-codes.js";
import { resolveSuperintendentDoc } from "../document/parse.js";
import { runBuilder, type BuilderResult } from "../runtime/run-builder.js";

export type BuilderGroupRunners = {
  runBuilder?: typeof runBuilder;
};

const builderRunParams = S.Object({
  path: S.String({ description: "Path to the superintendent markdown document" }),
  dryRun: S.Optional(
    S.Boolean({
      description: "Preview the builder run without launching an agent",
      scope: ["cli", "sdk"],
      global: true
    })
  )
});

export function createBuilderRunCommand(
  runners?: BuilderGroupRunners,
  runtime?: SuperintendentCommandRuntime
) {
  const runBuilderImpl = runners?.runBuilder ?? runBuilder;

  return defineCommand({
    name: "run",
    description: "Run the configured builder agent.",
    positional: ["path"],
    params: builderRunParams,
    scope: ["cli", "mcp", "sdk"],
    handler: async ({ params }) => {
      const fs = runtime?.fs ?? (await openDefaultFileSystem("/"));
      let failed = false;
      try {
        const docPath = path.resolve(runtime?.cwd ?? host.cwd(), params.path);

        const content = await readDocument(docPath, fs);
        const { document } = await resolveSuperintendentDoc(docPath, content, fs);

        if (params.dryRun === true) {
          return {
            summary: `Would run builder agent ${document.frontmatter.builder.agent}.`,
            log: document.frontmatter.builder.prompt,
            log_path: ""
          };
        }

        return await runBuilderImpl(document, {}, { defaultCwd: runtime?.cwd ?? host.cwd() });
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
        logger.success("Builder run completed.");
        logger.message(text.section("Summary:"));
        logger.message(result.summary);
        logger.message(text.section("Log:"));
        logger.message(result.log || "(no output)");
      },
      markdown: (result) => renderBuilderMarkdown(result),
      json: (result) => result
    }
  });
}

export const builderRunCommand = createBuilderRunCommand();

export function createBuilderGroup(
  runners?: BuilderGroupRunners,
  runtime?: SuperintendentCommandRuntime
) {
  return defineGroup({
    name: "builder",
    description: "Builder commands.",
    scope: ["cli", "mcp", "sdk"],
    children: [createBuilderRunCommand(runners, runtime)]
  });
}

export const builderGroup = createBuilderGroup();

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

function renderBuilderMarkdown(result: BuilderResult): string {
  const lines = [
    "## Builder result",
    "",
    "### Summary",
    "",
    result.summary,
    "",
    "### Log",
    "",
    "```text",
    result.log,
    "```"
  ];

  return lines.join("\n");
}

function hasCode(error: unknown, code: string): error is { code: string } {
  return hasOwnErrorCode(error, code);
}
