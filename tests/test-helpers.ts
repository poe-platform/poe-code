import { Volume, createFsFromVolume } from "memfs";
import { Command } from "commander";
import { createSecretStore } from "auth-store";
import type { FileSystem } from "../src/utils/file-system.js";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";

export function createHomeFs(homeDir: string): FileSystem {
  const vol = new Volume();
  vol.mkdirSync(homeDir, { recursive: true });
  return createFsFromVolume(vol).promises as unknown as FileSystem;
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
