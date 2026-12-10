import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import {Shell} from "../../src/shell/index.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {agentCommands} from "../../src/plugins/index.js";

export async function fixture() {
  const volume = createMemoryFuseFileSystem();
  await mkdirFusePath(volume, "/work");
  for (const [name, content] of Object.entries({"a b.md": "Alpha", "b.md": "Beta", "-name.md": "Dash", out: "Keep"})) {
    await writeFuseFile(volume, `/work/${name}`, new TextEncoder().encode(content));
  }
  const fs = {...volume};
  const shell = new Shell({fs, cwd: "/work"}).use(agentCommands());
  return {volume, fs, shell};
}
