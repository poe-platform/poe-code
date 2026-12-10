import { expect, it } from "vitest";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createS3FuseFileSystem } from "@poe-code/safe-fs";
import { MockS3Client } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/shell.js";
import { streamCommands } from "../../src/commands/streams.js";
import { PythonFileSystem } from "@poe-code/safe-fs";


it("native object Shell and Python writes preserve payloads beyond one read page", async () => {
  const fs = createS3FuseFileSystem({ bucket: "objects", transport: new MockS3Client({ buckets: ["objects"] }) });
  const input = new Uint8Array(2 * 65536 + 7).fill(173); await writeFuseFile(fs, "/input", input);
  const shell = new Shell({ fs }); shell.commands.register(streamCommands().find(command => command.name === "cat")!);
  const python = new PythonFileSystem(fs, { cwd: "/" });
  try {
    const result = await shell.exec("cat /input > /copied"); expect(result.exitCode, result.stderr).toBe(0); expect(await readFuseFile(fs, "/copied")).toEqual(input);
    const file = await python.dispatch({ op: "open", args: ["/python", 1 | 64 | 512] }), chunk = new Uint8Array(65536).fill(255);
    for (let index = 0; index < 3; index++) expect(await python.dispatch({ op: "write", args: [file, chunk, null] })).toBe(chunk.length);
    await python.dispatch({ op: "close", args: [file] }); expect(await readFuseFile(fs, "/python")).toEqual(new Uint8Array(3 * chunk.length).fill(255));
  } finally { await python.close(); await shell.dispose(); await fs.destroy(); }
});
