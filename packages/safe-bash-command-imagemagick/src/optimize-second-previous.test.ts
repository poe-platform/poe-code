import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";
import fixtures from "./optimize-second-previous.fixture.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 and 7.1.2-37 Q16-HDRI playback, compressed RGBA bytes.
for (const retained of [false, true]) {
  it.each(fixtures)(`restores the empty canvas through consecutive Previous patches: $name (retained=${retained})`, async fixture => {
    const files = new Map<string, Uint8Array>([["/in.gif", Buffer.from(fixture.input, "hex")]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    if (retained) await writeFuseFile(filesystem, "/in.gif", files.get("/in.gif")!);
    const args = ["/in.gif", "-coalesce", "-layers", "OptimizeFrame",
      "-format", "%wx%h%O:%D:%T;", "-write", "info:/patch.meta",
      "-coalesce", "-format", "%w,%h|%X,%Y|%T;", "-write", "info:/out.meta",
      "+append", "-depth", "8", "RGBA:/out.raw"];
    expect(retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files))
      .toMatchObject({ exitCode: 0, stderr: "" });
    const expected = inflateSync(Buffer.from(fixture.rgba, "base64"));
    const actual = retained ? await readFuseFile(filesystem, "/out.raw") : files.get("/out.raw")!;
    expect(actual.length).toBe(expected.length);
    for (let i = 0; i < expected.length; i += 4) {
      expect(actual[i + 3], `alpha at pixel ${i / 4}`).toBe(expected[i + 3]);
      if (expected[i + 3]) expect([...actual.subarray(i, i + 3)], `color at pixel ${i / 4}`)
        .toEqual([...expected.subarray(i, i + 3)]);
    }
    expect(new TextDecoder().decode(retained ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")))
      .toBe(fixture.metadata);
    if (fixture.patch) expect(new TextDecoder().decode(retained ? await readFuseFile(filesystem, "/patch.meta") : files.get("/patch.meta")))
      .toBe(fixture.patch);
  });
}
