import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, readFuseDirectory, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createWgetCommand } from "./index.js";

// Recorded GNU Wget 1.21.4 behavior, replayed without a server or host files.
for (const modified of ["Wed, 01 Jan 2020 00:00:00 GMT", "Sun, 06 Nov 1994 08:49:37 GMT"]) {
  for (const body of ['<p>no links</p>', '<a href="/leaf.txt">leaf</a>', '<a href="leaf.txt">leaf</a>', '<img src="/leaf.txt">']) {
    for (const width of [1, 7, 65536]) test(`converted timestamps: ${modified}, ${body}, width ${width}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const html = `<html><head><meta charset="utf-8"></head><body>${body}</body></html>`;
      const converted = body.includes("leaf.txt");
      const requisite = body.startsWith("<img");
      let opened = 0, closed = 0;
      const before = BigInt(Date.now()) * 1_000_000n;
      try {
        const command = createWgetCommand({ authorize: () => true, transport: async request => {
          opened++;
          const pathname = new URL(request.url).pathname;
          const status = pathname === "/robots.txt" ? 404 : 200;
          const bytes = Buffer.from(status === 404 ? "" : pathname === "/page.html" ? html : "abcdef\n");
          let disposed = false;
          return { status, statusText: "OK",
            headers: [["Content-Type", pathname === "/page.html" ? "text/html" : "text/plain"], ["Last-Modified", modified], ["Content-Length", String(bytes.length)]],
            body: (async function* () { for (let i = 0; i < bytes.length; i += width) yield bytes.subarray(i, i + width); })(),
            async dispose() { assert.equal(disposed, false); disposed = true; closed++; },
          };
        } });
        const result = await command.execute({ command: "wget",
          args: ["-q", "--no-config", "-t", "1", ...(requisite ? ["-p"] : ["-r", "-l", "1"]), "-nH", "-k", "http://audit.test/page.html"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
          stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
          stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
        });
        assert.equal(result.exitCode, 0);
        assert.equal(opened, closed);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
          converted ? ["leaf.txt", "page.html"] : ["page.html"]);
        const actual = Buffer.from(await readFuseFile(fs, "/page.html")).toString();
        // The existing serializer adds a charset declaration; compare body bytes.
        assert.equal(actual.slice(actual.indexOf("<body>")), `<body>${body.replace("/leaf.txt", "leaf.txt")}</body></html>`);
        const serverTime = BigInt(Date.parse(modified)) * 1_000_000n;
        const mtime = (await statFusePath(fs, "/page.html")).mtimeNs;
        if (converted) {
          assert(mtime !== undefined && mtime >= before && mtime <= BigInt(Date.now()) * 1_000_000n,
            `converted page needs local modification time, got ${mtime}`);
          assert.equal(Buffer.from(await readFuseFile(fs, "/leaf.txt")).toString(), "abcdef\n");
          assert.equal((await statFusePath(fs, "/leaf.txt")).mtimeNs, serverTime);
        } else assert.equal(mtime, serverTime, "untouched page retains server time");
      } finally { await fs.destroy(); }
    });
  }
}
