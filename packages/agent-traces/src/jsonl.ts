import { mkdirFusePath, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-platform/safe-fs/contracts";
import path from "node:path";
import { openRealFuseFileSystem } from "@poe-platform/safe-fs/fs/real";
import type { HumanPromptRecord } from "./types.js";

export async function writeHumanPromptJsonl(
  records: HumanPromptRecord[],
  filePath: string,
  injected?: FuseFileSystem
): Promise<void> {
  const fs = injected ?? (await openRealFuseFileSystem("/"));
  let failed = false;
  try {
    await mkdirFusePath(fs, path.dirname(filePath), { recursive: true });
    const content = records.map((record) => JSON.stringify(record)).join("\n");
    await writeFuseFile(
      fs,
      filePath,
      new TextEncoder().encode(content.length === 0 ? "" : `${content}\n`)
    );
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (!injected)
      await fs.destroy().catch((error) => {
        if (!failed) throw error;
      });
  }
}
