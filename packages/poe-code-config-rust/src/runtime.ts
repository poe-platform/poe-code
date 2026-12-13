import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import type { ResolvedConfig, SchemaField, ScopeDefinition } from "./types.js";

export interface RunnerScope {
  detach: boolean;
  upload_max_file_mb: number;
  download_conflict: "refuse" | "overwrite";
  sync: "both" | "upload" | "none";
  workspace?: {
    exclude?: string[];
  };
}

export interface HostRuntime {
  type: "host";
}

export type RuntimeConfig = HostRuntime;

export type RuntimeRunner = RuntimeConfig["type"];

const defaultWorkspaceExclude = [
  ".git",
  "node_modules",
  "dist",
  ".turbo",
  ".next",
  ".poe-code/state.json"
];

export interface RuntimeResolveResult {
  runtime: RuntimeConfig;
  runner: RuntimeRunner;
}

export const runtimeConfigScope = deepFreeze({
  scope: "runtime",
  schema: {
    type: { type: "string", default: "host", doc: "Run commands on the host" },
    runner: {
      type: "json",
      default: createDefaultRunnerScope(),
      parse: parseRunner,
      doc: "Runner process and workspace transfer settings"
    }
  }
} satisfies ScopeDefinition<Record<string, SchemaField>>);

export function parseRuntime(raw: unknown): RuntimeConfig {
  if (raw === undefined) return { type: "host" };
  const record = asRecord(raw);
  if (!record) throw new Error("runtime: expected an object.");
  const type = getOwnEntry(record, "type");
  if (type !== undefined && type !== "host") throw new Error('runtime.type: expected "host".');
  return { type: "host" };
}

export async function resolveRuntime({
  config
}: {
  cwd: string;
  config: Pick<ResolvedConfig, "runtime">;
  fs?: FuseFileSystem;
}): Promise<RuntimeResolveResult> {
  const runtime = getOwnEntry(config as unknown as Record<string, unknown>, "runtime");
  if (!asRecord(runtime)) throw new Error("runtime config is required.");
  return { runtime: parseRuntime(runtime), runner: "host" };
}

export function parseRunner(raw: unknown): RunnerScope {
  if (raw === undefined) {
    return createDefaultRunnerScope();
  }
  const record = asRecord(raw);
  if (record === undefined) {
    throw new Error("runner: expected an object.");
  }

  const uploadMaxFileMb =
    parseOptionalNumber(getOwnEntry(record, "upload_max_file_mb"), "runner.upload_max_file_mb") ??
    100;
  if (uploadMaxFileMb <= 0) {
    throw new Error("runner.upload_max_file_mb: expected a positive finite number.");
  }

  return omitUndefined({
    detach: parseOptionalBoolean(getOwnEntry(record, "detach"), "runner.detach") ?? false,
    upload_max_file_mb: uploadMaxFileMb,
    download_conflict: parseDownloadConflict(getOwnEntry(record, "download_conflict")),
    sync: parseRunnerSync(getOwnEntry(record, "sync")),
    workspace: parseRunnerWorkspace(getOwnEntry(record, "workspace"))
  });
}

function createDefaultRunnerScope(): RunnerScope {
  return {
    detach: false,
    upload_max_file_mb: 100,
    download_conflict: "refuse",
    sync: "both",
    workspace: {
      exclude: [...defaultWorkspaceExclude]
    }
  };
}

function parseRunnerWorkspace(value: unknown): RunnerScope["workspace"] {
  if (value === undefined) {
    return {
      exclude: [...defaultWorkspaceExclude]
    };
  }
  const record = asRecord(value);
  if (record === undefined) {
    throw new Error("runner.workspace: expected an object.");
  }

  return {
    exclude: parseOptionalStringArray(
      getOwnEntry(record, "exclude"),
      "runner.workspace.exclude"
    ) ?? [...defaultWorkspaceExclude]
  };
}

function parseDownloadConflict(value: unknown): RunnerScope["download_conflict"] {
  if (value === undefined) {
    return "refuse";
  }
  if (value === "refuse" || value === "overwrite") {
    return value;
  }
  throw new Error('runner.download_conflict: expected "refuse" or "overwrite".');
}

function parseRunnerSync(value: unknown): RunnerScope["sync"] {
  if (value === undefined) {
    return "both";
  }
  if (value === "both" || value === "upload" || value === "none") {
    return value;
  }
  throw new Error('runner.sync: expected "both", "upload", or "none".');
}

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }

  for (const entry of Object.values(value)) {
    deepFreeze(entry);
  }

  return Object.freeze(value);
}

function parseOptionalStringArray(value: unknown, key = ""): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new Error(`${key ? `${key}: ` : ""}expected an array.`);
  }
  return value.map((entry, index) => {
    if (typeof entry !== "string") {
      throw new Error(`${key}[${index}]: expected a string.`);
    }
    return entry;
  });
}

function parseOptionalNumber(value: unknown, key = ""): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${key ? `${key}: ` : ""}expected a finite number.`);
  }
  return value;
}

function parseOptionalBoolean(value: unknown, key: string): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new Error(`${key}: expected a boolean.`);
  }
  return value;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function getOwnEntry(record: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

function omitUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T;
}


export function resolveRuntimeSync({
  config
}: {
  cwd: string;
  config: Pick<ResolvedConfig, "runtime">;
}): RuntimeResolveResult {
  const runtime = getOwnEntry(config as unknown as Record<string, unknown>, "runtime");
  if (!asRecord(runtime)) throw new Error("runtime config is required.");
  return { runtime: parseRuntime(runtime), runner: "host" };
}
