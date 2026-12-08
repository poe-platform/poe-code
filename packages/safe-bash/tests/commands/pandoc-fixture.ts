import {Shell} from "../../src/shell/index.js";
import {MemoryFileSystem} from "../../src/fs/memory/index.js";
import {agentCommands} from "../../src/plugins/index.js";

export async function fixture() {
  const volume = new MemoryFileSystem();
  await volume.mkdir("/work");
  for (const [name, content] of Object.entries({"a b.md": "Alpha", "b.md": "Beta", "-name.md": "Dash", out: "Keep"})) {
    await volume.writeFile(`/work/${name}`, new TextEncoder().encode(content));
  }
  const fs = {...volume.fuse!};
  const shell = new Shell({fs, cwd: "/work"}).use(agentCommands());
  return {volume, fs, shell};
}
