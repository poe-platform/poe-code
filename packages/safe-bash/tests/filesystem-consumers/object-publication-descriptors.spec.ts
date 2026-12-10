import { expect, it } from "vitest";
import { writeFuseFile, statFusePath } from "@poe-code/safe-fs";
import { createS3FuseFileSystem } from "@poe-code/safe-fs";
import { MockS3Client } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/shell.js";
import { createArchiveCommands } from "../../src/commands/archive/index.js";

const bytes = (text: string) => new TextEncoder().encode(text);


it("supports zip and tar creation through the native object backend", async () => {
  const fs = createS3FuseFileSystem({ bucket: "objects", transport: new MockS3Client({ buckets: ["objects"] }) });
  await writeFuseFile(fs, "/hello.txt", bytes("archive payload"));
  const errors: unknown[] = [], shell = new Shell({ fs, onInternalError: error => { errors.push(error); } });
  for (const command of createArchiveCommands()) shell.commands.register(command);
  try {
    const result = await shell.exec("zip /archive.zip hello.txt && tar -cf /archive.tar hello.txt");
    expect(errors).toEqual([]); expect(result.stderr).toBe(""); expect(result.exitCode).toBe(0);
    expect((await statFusePath(fs, "/archive.zip")).size).toBeGreaterThan(0n);
    expect((await statFusePath(fs, "/archive.tar")).size).toBeGreaterThan(0n);
  } finally { await shell.dispose(); await fs.destroy(); }
});
