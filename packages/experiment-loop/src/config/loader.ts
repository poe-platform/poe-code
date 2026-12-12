import { readFuseFile, statFusePath } from "@poe-platform/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import { path } from "../portable-path.js";
import { defaultRunYaml, defaultInstructions } from "./defaults.js";
import { resolveDocuments } from "@poe-code/config-extends";
import { parse } from "yaml";
import { hasOwnErrorCode } from "../errors.js";
import type { RunConfig } from "../types.js";
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
async function readOptionalFile(fs: FuseFileSystem, filePath: string): Promise<string | null> {
  try {
    return await readFuseFile(fs, filePath).then((bytes) =>
      new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
    );
  } catch (error) {
    if (hasOwnErrorCode(error, "ENOENT")) {
      return null;
    }
    throw error;
  }
}
async function assertNoSymbolicLinks(fs: FuseFileSystem, filePath: string): Promise<void> {
  const absolutePath = path.resolve(filePath);
  const rootPath = "/";
  let currentPath = rootPath;
  for (const segment of absolutePath.slice(rootPath.length).split(path.sep).filter(Boolean)) {
    currentPath = path.join(currentPath, segment);
    try {
      if ((await statFusePath(fs, currentPath, { followFinal: false })).type === "symlink") {
        throw new Error("Experiment run config must not contain symbolic links.");
      }
    } catch (error) {
      if (isMissingPath(error)) {
        return;
      }
      throw error;
    }
  }
}
function isMissingPath(error: unknown): boolean {
  return hasOwnErrorCode(error, "ENOENT");
}
function isPathInside(rootPath: string, filePath: string): boolean {
  const relativePath = path.relative(path.resolve(rootPath), path.resolve(filePath));
  return (
    relativePath === "" ||
    (!relativePath.startsWith(`..${path.sep}`) &&
      relativePath !== ".." &&
      !path.isAbsolute(relativePath))
  );
}
function parseRunConfigYaml(filePath: string, content: string): unknown {
  try {
    return parse(content);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid experiment run config YAML in "${filePath}": ${message}`);
  }
}
function parseRunConfigData(filePath: string, document: unknown): RunConfig | null {
  if (document === null || document === undefined) {
    return null;
  }
  if (!isRecord(document)) {
    throw new Error(`Invalid experiment run config in "${filePath}": expected a top-level object.`);
  }
  const prompt = document.prompt;
  if (prompt === undefined) {
    throw new Error(`Missing "prompt" field in "${filePath}".`);
  }
  if (typeof prompt !== "string" || prompt.trim().length === 0) {
    throw new Error(`"prompt" must be a non-empty string in "${filePath}".`);
  }
  return { prompt };
}
function parseRunConfigDocument(filePath: string, content: string): RunConfig | null {
  return parseRunConfigData(filePath, parseRunConfigYaml(filePath, content));
}
async function readDefaultRunConfig(): Promise<RunConfig> {
  const content = defaultRunYaml;
  const config = parseRunConfigDocument("default-run.yaml", content);
  if (!config) {
    throw new Error("default-run.yaml is empty or invalid.");
  }
  return config;
}
function createRunConfigReader(
  fs: FuseFileSystem,
  globalConfigDir: string
): (filePath: string) => Promise<string> {
  const bundledRunPath = "/poe-code-builtin/experiments/run.yaml";
  return async (filePath) => {
    if (filePath === bundledRunPath) {
      return defaultRunYaml;
    }
    if (isPathInside(globalConfigDir, filePath)) {
      await assertNoSymbolicLinks(fs, filePath);
    }
    return readFuseFile(fs, filePath).then((bytes) =>
      new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)
    );
  };
}
export async function loadInstructions(): Promise<string> {
  return defaultInstructions;
}
export async function loadRunConfig(options: {
  cwd: string;
  homeDir: string;
  fs: FuseFileSystem;
}): Promise<RunConfig> {
  const projectPath = path.join(options.cwd, ".poe-code", "experiments", "run.yaml");
  await assertNoSymbolicLinks(options.fs, projectPath);
  const projectContent = await readOptionalFile(options.fs, projectPath);
  if (projectContent == null) {
    return readDefaultRunConfig();
  }
  const projectDocument = parseRunConfigYaml(projectPath, projectContent);
  if (projectDocument === null || projectDocument === undefined) {
    return readDefaultRunConfig();
  }
  const bundledConfigDir = "/poe-code-builtin/experiments";
  const globalConfigDir = path.resolve(path.join(options.homeDir, ".poe-code", "experiments"));
  const resolved = await resolveDocuments(
    [
      { source: "document", filePath: projectPath, content: projectContent },
      { source: "base", path: globalConfigDir },
      { source: "base", path: bundledConfigDir }
    ],
    { readDocument: createRunConfigReader(options.fs, globalConfigDir) }
  );
  const config = parseRunConfigData(projectPath, resolved.data);
  if (!config) {
    throw new Error(
      `Invalid experiment run config in "${projectPath}": expected a top-level object.`
    );
  }
  return config;
}
