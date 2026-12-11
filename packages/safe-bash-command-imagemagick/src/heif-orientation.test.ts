import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import { heifFixtures } from "@poe-code/image-ast/heif-fixtures";
import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

const rotated = readFileSync(new URL("./fixtures/image-ast/avif/rot1mir1.avif", import.meta.url));

  for (const command of ["identify", "magick"] as const) for (const ping of [false, true]) {
    it(`identifies displayed AVIF geometry (${command}, sync, ping=${ping})`, async () => {
      const files = new Map([["/rotated.avif", rotated], ["/plain.avif", Buffer.from(heifFixtures.avif, "base64")]]);

      const args = [...(command === "magick" ? ["identify"] : []), ...(ping ? ["-ping"] : []), "-format", "%m %wx%h %[orientation]\\n", ...files.keys()];
      const runSync = command === "magick" ? runMagickCliSync : runIdentifyCliSync;

      const result = runSync(args, files);
      if (ping) expect(result).toEqual({ exitCode: 0, stdout: "AVIF 640x427 TopLeft\nAVIF 70x46 TopLeft\n", stderr: "" });
      else {
        expect(result.exitCode).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("no HEVC/AV1 decode delegate");
      }
    });
  }
  it(`keeps unsupported AV1 pixel conversion explicit (sync)`, async () => {
    const previous = Uint8Array.of(42), files = new Map<string, Uint8Array>([["/input.avif", rotated], ["/out.png", previous]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    const args = ["/input.avif", "/out.png"];
    const result = runMagickCliSync(args, files);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("no HEVC/AV1 decode delegate");
    expect(files.get("/out.png")).toEqual(previous);
    expect(await readFuseFile(filesystem, "/out.png")).toEqual(previous);
  });
