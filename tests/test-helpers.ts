import { onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { Command } from "commander";
import { createSecretStore } from "auth-store";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";

export async function createHomeFs(homeDir: string): Promise<FuseFileSystem> {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, homeDir, { recursive: true });
  return fs;
}

export async function storeTestApiKey(fs: FuseFileSystem, homeDir: string, apiKey: string): Promise<void> {
  const { store } = createSecretStore({
    backendEnvVar: "POE_AUTH_BACKEND",
    fileStore: {
      fs,
      salt: "poe-code:encrypted-file-auth-store:v1",
      defaultDirectory: ".poe-code",
      defaultFileName: "credentials.enc",
      getHomeDirectory: () => homeDir
    }
  });
  await store.set(apiKey);
}

export function createTestProgram(argv: string[] = ["node", "cli"]): Command {
  const program = new Command();
  program.exitOverride();
  program
    .name("poe-code")
    .option("-y, --yes")
    .option("--dry-run");
  program.parse(argv);
  return program;
}
