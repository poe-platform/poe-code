import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { standardCommands } from "../../src/commands/index.js";
import { optionalCommands, qrencodeCommands } from "../../src/lazy-optional.js";

test("QR pipelines, virtual script files and binary redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs })
    .use(standardCommands())
    .use(optionalCommands({ commands: ["qrencode"] }));
  try {
    const result = await shell.exec(
      "printf 'HELLO WORLD' | qrencode -t SVG -o /qr.svg; cat /qr.svg"
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.includes("<svg"));
    const xpm = await shell.exec("printf '12345' | qrencode -t XPM --micro -s 1 -m 1 -o -");
    assert.equal(xpm.exitCode, 0, xpm.stderr);
    assert.equal(xpm.stderr, "");
    assert.equal(createHash("sha256").update(xpm.stdout).digest("hex"),
      "8254b6e8858c661bbc57bfe77963c11397333461e079358440fe34cfc1922465");
    const structured = await shell.exec("qrencode -t XPM -S -v 1 -8 -s 1 -m 1 -o /qr.xpm 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'");
    assert.equal(structured.exitCode, 0, structured.stderr);
    assert.equal(structured.stdout, "");
    assert.equal(structured.stderr, "");
    assert.equal(createHash("sha256").update(await readFuseFile(fs, "/qr-03.xpm")).digest("hex"),
      "a19c0271acebde8bda1a9fe59c7219251e5ea09334bfec095b36e31830396b54");
    await writeFuseFile(fs, "/generate.sh", new TextEncoder().encode("printf 'HELLO' | qrencode -t PNG32 > /qr.png\n"));
    const script = await shell.exec("sh /generate.sh");
    assert.equal(script.exitCode, 0, script.stderr);
    assert.equal(script.stdout, "");
    assert.equal(script.stderr, "");
    const png = Buffer.from(await readFuseFile(fs, "/qr.png"));
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    const chunks = new Map<string, Buffer>();
    for (let offset = 8; offset < png.length;) {
      const length = png.readUInt32BE(offset);
      chunks.set(png.toString("ascii", offset + 4, offset + 8), png.subarray(offset + 8, offset + 8 + length));
      offset += length + 12;
    }
    const phys = chunks.get("pHYs");
    assert.ok(phys, "bundled PNG32 must preserve default resolution through redirection");
    assert.equal(phys.readUInt32BE(0), 2834);
    assert.equal(phys.readUInt32BE(4), 2834);
    assert.equal(phys[8], 1);
    shell.use(qrencodeCommands());
    await assert.rejects(shell.exec("true"), /already registered/);
  } finally {
    await shell.dispose();
  }
});
