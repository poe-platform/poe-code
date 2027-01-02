import { Shell, standardCommands, vegaCommands } from "@poe-platform/safe-bash";
import { createVegaCommands } from "@poe-platform/safe-bash/commands/vega";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-platform/safe-fs/core";

export const verification = (async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs });
  try {
    const names = createVegaCommands().map(command => command.name).join(",");
    if (names !== "vega,vg2svg,vg2png,vg2pdf") throw new Error("Published Vega aliases differ");
    shell.use(standardCommands()).use(vegaCommands());
    await writeFuseFile(fs, "/chart.json", new TextEncoder().encode('{"width":23,"height":17,"padding":0}'));
    const result = await shell.exec("cat /chart.json | vg2svg");
    if (result.exitCode !== 0 || !result.stdout.includes('width="23"') || result.stderr !== "") {
      throw new Error("Published lazy Vega pipeline failed: " + JSON.stringify(result));
    }
  } finally { await shell.dispose(); }
})();
