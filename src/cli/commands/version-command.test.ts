import { createFs } from "../../../packages/config-mutations/testing/native.js";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { describe, expect, it, vi } from "vitest";
import { Command } from "commander";
import { createCliContainer } from "../container.js";
import { registerVersionCommand } from "./version.js";
import { VersionExit } from "../exit-signals.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import type { HttpClient } from "../http.js";

const cwd = "/repo";
const homeDir = "/home/test";

async function createMemFs(): Promise<FuseFileSystem> {
  const fs = await createFs({}, homeDir);
  await mkdirFusePath(fs, homeDir, { recursive: true });
  await mkdirFusePath(fs, cwd, { recursive: true });
  return fs;
}

function createHttpClient(latestVersion: string): HttpClient {
  return vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ "dist-tags": { latest: latestVersion } })
  }));
}

async function runVersion(options: {
  currentVersion: string;
  httpClient: HttpClient;
  variables?: Record<string, string | undefined>;
  args?: string[];
}): Promise<string[]> {
  const logs: string[] = [];
  const container = createCliContainer({
    fs: await createMemFs(),
    prompts: async () => ({}),
    env: { cwd, homeDir, variables: options.variables ?? {} },
    logger: (message) => logs.push(message),
    httpClient: options.httpClient
  });

  const program = new Command();
  program.exitOverride();
  program.configureOutput({ writeOut: () => {}, writeErr: () => {} });
  program.option("--dry-run", "Simulate commands without writing changes.");
  program.action(() => {});
  registerVersionCommand(program, container, options.currentVersion);

  await program
    .parseAsync(["node", "cli", ...(options.args ?? ["--version"])])
    .catch((error: unknown) => {
      if (!(error instanceof VersionExit)) {
        throw error;
      }
    });

  return logs;
}

describe("version option", () => {
  it("does not nag a local dev build about published releases", async () => {
    const httpClient = createHttpClient("4.0.0");

    const logs = await runVersion({ currentVersion: "0.0.0-dev", httpClient });

    expect(logs.join("\n")).not.toContain("Update available");
    expect(logs.join("\n")).not.toContain("poe-code@latest");
    expect(httpClient).not.toHaveBeenCalled();
  });

  it("suggests the upgrade command matching the detected install", async () => {
    const logs = await runVersion({
      currentVersion: "3.9.0",
      httpClient: createHttpClient("4.0.0"),
      variables: { npm_config_user_agent: "pnpm/9.0.0 npm/? node/v22" }
    });

    expect(logs.join("\n")).toContain("Update available: 3.9.0 -> 4.0.0");
    expect(logs.join("\n")).toContain("pnpm add -g poe-code@latest");
  });
});

describe("version command", () => {
  it("reports the version for the `version` subcommand, like -V does", async () => {
    const logs = await runVersion({
      currentVersion: "3.9.0",
      httpClient: createHttpClient("4.0.0"),
      args: ["version"]
    });

    expect(logs.join("\n")).toContain("3.9.0");
    expect(logs.join("\n")).toContain("Update available: 3.9.0 -> 4.0.0");
  });

  it("skips the update check for the `version` subcommand under --dry-run", async () => {
    const httpClient = createHttpClient("4.0.0");

    const logs = await runVersion({
      currentVersion: "3.9.0",
      httpClient,
      args: ["--dry-run", "version"]
    });

    expect(logs.join("\n")).toContain("3.9.0");
    expect(httpClient).not.toHaveBeenCalled();
  });
});
