import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { Shell, ShellLimitError } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/portable.js";

const header = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" shape-rendering="crispEdges">\n';
const svg = new TextEncoder().encode(header + '<rect x="0" y="0" width="1" height="1" fill="rgb(255,0,0)"/>\n</svg>\n');

for (const mode of ["reject", "exact", "earlier-write"] as const) {
  test(`bundled ImageMagick streams fallback SVG with the invocation budget: ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const original = Uint8Array.of(9);
    await writeFuseFile(fs, "/out.svg", original);
    const chunks: number[] = [];
    const filesystem = new Proxy(fs, { get(target, key) {
      if (key === "publish") return (parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) => target.publish!(parent, name, (async function* () {
        for await (const chunk of source) { chunks.push(chunk.length); yield chunk; }
      })(), options);
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const shell = new Shell({ fs: filesystem, cwd: "/", limits: { maxOutputBytes: mode === "reject" ? header.length : svg.length } }).use(imagemagickCommands());
    try {
      const run = shell.exec(`magick -size 1x1 xc:red ${mode === "earlier-write" ? "-write first.svg " : ""}out.svg`);
      if (mode === "exact") {
        assert.equal((await run).exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, "/out.svg"), svg);
        assert.equal(chunks.reduce((sum, length) => sum + length, 0), svg.length);
        assert.ok(chunks.length > 1);
      } else {
        await assert.rejects(run, error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
        assert.deepEqual(await readFuseFile(fs, "/out.svg"), original);
        if (mode === "reject") assert.deepEqual(chunks, [header.length]);
        else assert.deepEqual(await readFuseFile(fs, "/first.svg"), svg);
      }
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), mode === "earlier-write" ? ["first.svg", "out.svg"] : ["out.svg"]);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
