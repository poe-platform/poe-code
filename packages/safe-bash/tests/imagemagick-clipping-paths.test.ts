import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { Shell } from "../src/shell/index.js";
import { createMagickCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";

// The upstream SVG rasterizer includes the path boundary at x=1; a four-pixel
// canvas leaves two black and two white pixels.
const path = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="1"><rect width="4" height="1" fill="white"/><path d="M0,0 L1,0 L1,1 L0,1 Z" fill="black"/></svg>';

// ClipImagePath negates the decoded path for the minus forms. White mask
// pixels protect the source; +clip-path keeps the opposite side protected.
// Remove the mask after editing so raw output contains image alpha, not mask alpha.
const cases = [
    { name: "default path", key: "#1", options: ["-clip"], expected: "ff0000ffff0000ff00ffffff00ffffff" },
    { name: "named path", key: "audit", options: ["-clip-path", "audit"], expected: "ff0000ffff0000ff00ffffff00ffffff" },
    { name: "outside path", key: "audit", options: ["+clip-path", "audit"], expected: "00ffffff00ffffffff0000ffff0000ff" },
    { name: "removed default path", key: "#1", options: ["-clip", "+clip"], expected: "00ffffff00ffffff00ffffff00ffffff" },
    { name: "removed named path", key: "audit", options: ["-clip-path", "audit", "+clip"], expected: "00ffffff00ffffff00ffffff00ffffff" },
    { name: "protected alpha", key: "audit", options: ["-clip-path", "audit", "-channel", "A"], input: "rgba(255,0,0,0.25)", expected: "ff000040ff000040ff0000bfff0000bf" },
];

test("bundled ImageMagick SDK selects clipping paths and preserves protected pixels", async () => {
    const fs = createMemoryFuseFileSystem();
    const command = createMagickCommand();
    try {
        const decoded: Uint8Array[] = [], diagnostics: Uint8Array[] = [];
        const control = await command.execute({ command: "magick", fs, cwd: "/", env: {},
            args: ["svg:-", "-depth", "8", "rgba:-"], stdin: toByteSource(path), signal: AbortSignal.timeout(10000),
            stdout: { async write(bytes) { decoded.push(bytes.slice()); } },
            stderr: { async write(bytes) { diagnostics.push(bytes.slice()); } },
        });
        assert.equal(control.exitCode, 0, Buffer.concat(diagnostics).toString());
        assert.equal(Buffer.concat(diagnostics).toString(), "");
        assert.equal(Buffer.concat(decoded).toString("hex"), "000000ff000000ffffffffffffffffff");
        for (const { name, key, options, input, expected } of cases) {
            const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
            const result = await command.execute({ command: "magick", fs, cwd: "/", env: {},
                args: ["-size", "4x1", `xc:${input ?? "red"}`, "-set", `8BIM:1999,2998:${key}`, path,
                    ...options, "-negate", "+clip", "-depth", "8", "rgba:-"],
                stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
                stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
                stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
            });
            assert.equal(result.exitCode, 0, name + ": " + Buffer.concat(stderr).toString());
            assert.equal(Buffer.concat(stderr).toString(), "", name);
            assert.equal(Buffer.concat(stdout).toString("hex"), expected, name);
        }
    } finally { await fs.destroy(); }
});

test("public Shell applies a named clipping path and reports missing paths", async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        const result = await shell.exec(`magick -size 4x1 xc:red -set '8BIM:1999,2998:audit' '${path}' +clip-path audit -negate +clip -depth 8 rgba:/out.raw`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), "00ffffff00ffffffff0000ffff0000ff");
        for (const option of ["-clip", "-clip-path absent", "+clip-path absent"]) {
            const missing = await shell.exec(`magick -size 4x1 xc:red ${option} null:`);
            assert.notEqual(missing.exitCode, 0, option);
            assert.ok(missing.stderr.includes("no clip path defined"), missing.stderr);
        }
    } finally { await shell.dispose(); await fs.destroy(); }
});
