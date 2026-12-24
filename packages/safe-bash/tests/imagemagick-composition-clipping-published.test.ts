import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createConvertCommand, imagemagickCommands } from "../src/commands/imagemagick/index.js";
import { Shell } from "../src/shell/index.js";

// Independently recorded native ImageMagick 7.1.2-38 Q16-HDRI bytes for the full canvas.
const cases = [
  { compose: "DstIn", source: "RGB", clipped: "14283c002864c840c85a28800a5aaac09632dcff50c82880", outside: "14283c002864c840c85a28800a5aaac09632dcff50c82880" },
  { compose: "DstIn", source: "RGBA", clipped: "14283c002864c810c85a28600a5aaac09632dcff50c82880", outside: "14283c002864c810c85a28600a5aaa009632dc0050c82800" },
  { compose: "SrcIn", source: "RGB", clipped: "14283c001eb45a40d23264800a5aaac09632dcff50c82880", outside: "14283c001eb45a40d23264800a5aaac09632dcff50c82880" },
  { compose: "SrcIn", source: "RGBA", clipped: "14283c001eb45a10d23264600a5aaac09632dcff50c82880", outside: "14283c001eb45a10d23264600a5aaa009632dc0050c82800" },
  { compose: "DstOut", source: "RGB", clipped: "14283c0000000000000000000a5aaac09632dcff50c82880", outside: "1eb45a0000000000000000001eb45ac01eb45affd2326480" },
  { compose: "DstOut", source: "RGBA", clipped: "14283c002864c830c85a28200a5aaac09632dcff50c82880", outside: "1eb45a002864c830c85a28201eb45a001eb45a00d2326400" },
];

test("bundled ImageMagick honors composition clipping aliases and operator defaults", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/dst.pam", Buffer.concat([
      Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
      Buffer.from("14283c002864c840c85a28800a5aaac09632dcff50c82880", "hex"),
    ]));
    for (const alpha of [false, true]) {
      await writeFuseFile(fs, alpha ? "/RGBA.pam" : "/RGB.pam", Buffer.concat([
        Buffer.from(`P7\nWIDTH 2\nHEIGHT 1\nDEPTH ${alpha ? 4 : 3}\nMAXVAL 255\nTUPLTYPE ${alpha ? "RGB_ALPHA" : "RGB"}\nENDHDR\n`),
        Buffer.from(alpha ? "1eb45a40d23264c0" : "1eb45ad23264", "hex"),
      ]));
    }
    for (const { compose, source, clipped, outside } of cases) {
      for (const [option, expected] of [
        [undefined, compose === "DstOut" ? clipped : outside],
        ["compose:clip-to-self=true", clipped],
        ["compose:clip-to-self=false", outside],
        ["compose:outside-overlay=false", clipped],
        ["compose:outside-overlay=true", outside],
      ] as const) {
        await t.test(`${compose}, ${source}, ${option ?? "default"}`, async () => {
          const args = ["/dst.pam", `/${source}.pam`, "-geometry", "+1+0", "-compose", compose,
            ...(option ? ["-define", option] : []), "-composite", "-depth", "8", "rgba:/out.raw"];
          const result = await shell.exec(`magick ${args.join(" ")}`);
          const label = `${compose}, ${source}, ${option ?? "default"}`;
          assert.equal(result.exitCode, 0, `${label}: ${result.stderr}`);
          assert.equal(result.stderr, "", label);
          assert.equal(result.stdout, "", label);
          assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), expected, label);

          // The convert SDK shares the renderer: cover one explicit override in each direction.
          if (source === "RGBA" && (compose === "DstIn" && option === "compose:clip-to-self=true"
            || compose === "DstOut" && option === "compose:outside-overlay=true")) {
            const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
            const converted = await createConvertCommand().execute({
              command: "convert", args: [...args.slice(0, -1), "rgba:-"],
              fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
              stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
              stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
            });
            assert.equal(converted.exitCode, 0, Buffer.concat(stderr).toString());
            assert.equal(Buffer.concat(stderr).toString(), "");
            assert.equal(Buffer.concat(stdout).toString("hex"), expected, label);
          }
        });
      }
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
