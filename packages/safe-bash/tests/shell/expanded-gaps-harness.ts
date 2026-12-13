import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import { dirname } from "node:path";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";
import type { GapCase } from "./expanded-gaps-cases.js";
export interface Observation { stdout: string; stderr: string; status: number | null }
export async function virtual(fixture: GapCase, cwd: string, env: Record<string, string>): Promise<Observation> {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, `${cwd}/child`, { recursive: true });
  for (const [name, text] of Object.entries(fixture.files ?? {})) {
    await mkdirFusePath(fs, dirname(`${cwd}/${name}`), { recursive: true });
    await writeFuseFile(fs, `${cwd}/${name}`, Buffer.from(text), { mode: fixture.modes?.[name] ?? 0o755 });
  }
  const shell = new Shell({ fs: fs, cwd, env }).use(agentCommands());
  try {
    const result = await shell.exec(fixture.source, { stdin: fixture.stdin ?? "" });
    return { stdout: Buffer.from(result.stdoutBytes).toString("base64"), stderr: Buffer.from(result.stderrBytes).toString("base64"), status: result.exitCode };
  } finally { await shell.dispose(); }
}
