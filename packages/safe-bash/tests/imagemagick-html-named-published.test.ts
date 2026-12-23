import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

const pixels = Buffer.from("ff0000ffffffffffffffffff" + "ff0000ffffff4080c04080c0" + "ff0000ffffff4080c04080c0", "hex");
const input = Buffer.concat([Buffer.from("P6\n4 3\n255\n"), pixels]);
// ImageMagick 7.1.2-35 Q16-HDRI reference, with the bundled coder's area indentation.
// PNG metadata is intentionally ignored; decoded pixels must match the independent input.
const document = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd">
<html>
<head>
<title>out</title>
</head>
<body style="text-align: center;">
<h1>out.html</h1><div>
<img usemap="#out" src="out.png" style="border: 0;" alt="Image map" />
<map id="out" name="out">
  <area href="out.html" shape="rect" coords="0,0,3,2" alt="" />
</map>
</div>
</body>
</html>
`;
const map = `<map id="out" name="out">
  <area href="out_map.shtml" shape="rect" coords="0,0,3,2" alt="" />
</map>
`;

for (const destination of ["HTML:out.html", "out.html"]) {
  test(`bundled ImageMagick writes the named HTML bundle for ${destination}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stdout: Uint8Array[] = [];
    let stderr = "";
    const command = createMagickCommand();
    const context = {
      command: "magick", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    };
    try {
      await writeFuseFile(fs, "/control.ppm", input);
      const result = await command.execute({ ...context, args: ["control.ppm", destination] });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(Buffer.concat(stdout).length, 0);
      assert.equal(Buffer.from(await readFuseFile(fs, "/out.html")).toString(), document);
      assert.equal(Buffer.from(await readFuseFile(fs, "/out_map.shtml")).toString(), map);
      const png = Buffer.from(await readFuseFile(fs, "/out.png"));
      assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
      assert.equal(png.readUInt32BE(16), 4);
      assert.equal(png.readUInt32BE(20), 3);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString()).sort(),
        ["control.ppm", "out.html", "out.png", "out_map.shtml"]);
      for (const path of ["out.png", "control.ppm"]) {
        stdout.length = 0;
        const decoded = await command.execute({ ...context, args: [path, "-depth", "8", "rgb:-"] });
        assert.equal(decoded.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.deepEqual(Buffer.concat(stdout), pixels);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/control.ppm")), input);
    } finally { await fs.destroy(); }
  });
}

for (const [resource, limits, message] of [
  ["memory", ["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0"], "cache resources exhausted"],
  ["time", ["-limit", "time", "0"], "time limit exceeded"]
] as const) {
  test(`bundled HTML output respects the ${resource} budget without replacing existing files`, async () => {
    const fs = createMemoryFuseFileSystem();
    const previous = Buffer.from("keep");
    let stderr = "";
    try {
      await writeFuseFile(fs, "/control.ppm", input);
      for (const path of ["/out.html", "/out.png", "/out_map.shtml"]) await writeFuseFile(fs, path, previous);
      const result = await createMagickCommand().execute({
        command: "magick", args: [...limits, "control.ppm", "HTML:out.html"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes(message), stderr);
      for (const path of ["/out.html", "/out.png", "/out_map.shtml"]) {
        assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), previous);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/control.ppm")), input);
    } finally { await fs.destroy(); }
  });
}
