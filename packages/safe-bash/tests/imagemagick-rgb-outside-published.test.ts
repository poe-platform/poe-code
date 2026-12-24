import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createConvertCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";
import { Shell } from "../src/shell/index.js";

// Uncovered RGBA8 bytes recorded with ImageMagick 7.1.2-35 Q16-HDRI.
for (const mode of ["DstIn", "SrcIn"]) {
  test(`bundled ${mode} preserves uncovered alpha only when source alpha is undefined`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
      await writeFuseFile(fs, "/dst.pam", Buffer.concat([
        Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
        Buffer.from("14283c002864c840c85a28800a5aaac09632dcff50c82880", "hex"),
      ]));
      for (const alpha of [false, true]) {
        await writeFuseFile(fs, "/src.pam", Buffer.concat([
          Buffer.from(`P7\nWIDTH 2\nHEIGHT 1\nDEPTH ${alpha ? 4 : 3}\nMAXVAL 255\nTUPLTYPE ${alpha ? "RGB_ALPHA" : "RGB"}\nENDHDR\n`),
          Buffer.from(alpha ? "1eb45a40d23264c0" : "1eb45ad23264", "hex"),
        ]));
        for (const outside of alpha ? [undefined] : [undefined, "false", "true"]) {
          const args = ["/dst.pam", "/src.pam", "-geometry", "+1+0", "-compose", mode,
            ...(outside === undefined ? [] : ["-define", `compose:outside-overlay=${outside}`]),
            "-composite", "-depth", "8", "rgba:/out.raw"];
          const result = await shell.exec(`magick ${args.join(" ")}`);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.stdout, "");
          const output = Buffer.from(await readFuseFile(fs, "/out.raw"));
          assert.equal(output.length, 24);
          assert.equal(output.subarray(0, 4).toString("hex"), "14283c00");
          assert.equal(output.subarray(12).toString("hex"), alpha ? "0a5aaa009632dc0050c82800" : "0a5aaac09632dcff50c82880");

          if (outside === undefined) {
            const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
            const converted = await createConvertCommand().execute({
              command: "convert", args: [...args.slice(0, -1), "rgba:-"], fs, cwd: "/", env: {},
              signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
              stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
              stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
            });
            assert.equal(converted.exitCode, 0, Buffer.concat(stderr).toString());
            assert.equal(Buffer.concat(stderr).toString(), "");
            assert.deepEqual(Buffer.concat(stdout), output);
          }
        }
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
