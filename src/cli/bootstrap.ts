import { createWindowsHost } from "./windows-host.js";
import { openRealFuseFileSystem } from "@poe-code/safe-fs/fs/real";
import * as nodeFsSync from "node:fs";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { log } from "toolcraft-design";
import { isUserError } from "@poe-code/user-error";
import chalk from "chalk";
import type { Command } from "commander";
import { ErrorLogger } from "./error-logger.js";
import { isReportedError, isSilentError, isUserFacingError } from "./errors.js";
import type { CliDependencies } from "./program.js";
import { createPromptRunner } from "./prompt-runner.js";

const REDACTED_ARG_VALUE = "[redacted]";

export function createCliMain(
  programFactory: (dependencies: CliDependencies) => Command
): () => Promise<void> {
  return async function runCli(): Promise<void> {
    const homeDir = homedir();
    const logDir = join(homeDir, ".poe-code", "logs");
    const promptRunner = createPromptRunner();

    // Create global error logger for bootstrapping errors
    const shouldLogToStderr =
      process.env.POE_CODE_STDERR_LOGS === "1" ||
      process.env.POE_CODE_STDERR_LOGS === "true";

    const errorLogger = new ErrorLogger({
      fs: nodeFsSync as any,
      logDir,
      logToStderr: shouldLogToStderr
    });

    const fs = process.platform === "win32" ? createWindowsHost(homeDir) : await openRealFuseFileSystem("/");
    let failed = false;
    try {
    const program = programFactory({
      fs,
      prompts: promptRunner,
      env: {
        cwd: process.cwd(),
        homeDir,
        platform: process.platform,
        variables: process.env
      },
      exitOverride: false
    });

    try {
      await program.parseAsync(process.argv);
    } catch (error) {
      failed = true;
      if (isSilentError(error)) {
        return;
      }
      if (isReportedError(error)) {
        process.exitCode = 1;
        return;
      }
      const normalizedError = normalizeThrownError(error);
      if (normalizedError !== undefined) {
        const isDryRun = Boolean(program.optsWithGlobals().dryRun);
        const isExpectedMistake =
          isUserFacingError(normalizedError) || isUserError(normalizedError);
        // A user error is bad input, not a failure to diagnose: no stack trace,
        // no log file, no log pointer - just the message and its recovery hint.
        if (!isDryRun && !isExpectedMistake) {
          errorLogger.logErrorWithStackTrace(normalizedError, "CLI execution", {
            component: "main",
            argv: redactSensitiveArgv(process.argv)
          });
        }

        // Display user-friendly message
        const displayMessage = formatTerminalError(normalizedError.message);
        if (isExpectedMistake) {
          log.error(displayMessage);
        } else {
          log.error(`Error: ${displayMessage}`);
          if (!isDryRun) {
            log.message(
              `See logs at ${join(logDir, "errors.log")} for more details.`,
              { symbol: chalk.magenta("●") }
            );
          }
        }

        process.exitCode = 1;
        return;
      }
      throw error;
    }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      await fs.destroy().catch(error => { if (!failed) throw error; });
    }
  };
}

function formatTerminalError(value: string): string {
  let sanitized = "";
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (character === "\n") {
      sanitized += "\n";
      continue;
    }
    sanitized += code >= 32 && code !== 127 ? character : " ";
  }
  const compact = sanitized
    .split("\n")
    .map((line) => line.split(" ").filter((part) => part.length > 0).join(" "))
    .join("\n")
    .trim();
  return compact.length > 1200 ? `${compact.slice(0, 1199)}…` : compact;
}

function normalizeThrownError(value: unknown): Error | undefined {
  if (value instanceof Error) {
    return value;
  }
  if (typeof value !== "object" || value === null || !("message" in value)) {
    return undefined;
  }
  const message = typeof value.message === "string" ? value.message : String(value.message);
  const error = new Error(message.length > 0 ? message : "Unknown error");
  if ("name" in value && typeof value.name === "string" && value.name.length > 0) {
    error.name = value.name;
  }
  if ("stack" in value && typeof value.stack === "string" && value.stack.length > 0) {
    error.stack = value.stack;
  }
  if ("cause" in value) {
    error.cause = value.cause;
  }
  return error;
}

export function redactSensitiveArgv(argv: readonly string[]): string[] {
  const redacted: string[] = [];
  let shouldRedactNext = false;

  for (const argument of argv) {
    if (shouldRedactNext) {
      redacted.push(REDACTED_ARG_VALUE);
      shouldRedactNext = false;
      continue;
    }

    const equalsIndex = argument.indexOf("=");
    if (equalsIndex > 0) {
      const name = argument.slice(0, equalsIndex);
      if (isSensitiveArgumentName(name)) {
        redacted.push(`${name}=${REDACTED_ARG_VALUE}`);
        continue;
      }
    }

    redacted.push(argument);
    shouldRedactNext = isSensitiveArgumentName(argument);
  }

  return redacted;
}

function isSensitiveArgumentName(argument: string): boolean {
  if (!argument.startsWith("-")) {
    return false;
  }

  const normalized = argument.replace(/^-+/, "").toLowerCase();
  return /(?:api[-_]?key|token|secret|password|passwd|pwd)/u.test(normalized);
}

export function isCliInvocation(
  argv: string[],
  moduleUrl: string,
  realpath: (path: string) => string = realpathSync
): boolean {
  const entry = argv.at(1);
  if (typeof entry !== "string") {
    return false;
  }

  const candidates = [pathToFileURL(entry).href];

  try {
    candidates.push(pathToFileURL(realpath(entry)).href);
  } catch {
    // Ignore resolution errors; fall back to direct comparison.
  }

  return candidates.includes(moduleUrl);
}
