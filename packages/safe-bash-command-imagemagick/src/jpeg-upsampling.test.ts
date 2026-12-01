import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast";
import { runMagickCli, runMagickCliSync } from "./index.js";
import cases from "../../image-ast/src/codecs/jpeg-upsampling-cases.json" with { type: "json" };

for (const api of ["sync", "async", "retained"] as const) {
  it(`honors JPEG read-time fancy upsampling through ${api}`, async () => {
    const fixture = cases[0]!;
    for (const kind of ["baseline", "progressive"] as const) {
      const bytes = Buffer.from(fixture[kind], "base64");
      const fs = new MemoryFileSystem(), files = new Map([["in.jpg", bytes]]);
      await fs.writeFile("/in.jpg", bytes);
      for (const mode of ["on", "off", "default"]) {
        const args = [...(mode === "default" ? ["-define", "jpeg:fancy-upsampling=off", "+define", "jpeg:fancy-upsampling"] : ["-define", `jpeg:fancy-upsampling=${mode}`]), "in.jpg", "PNG24:out.png"];
        const result = api === "sync" ? runMagickCliSync(args, files) : await runMagickCli(args, api === "retained" ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode, result.stderr).toBe(0);
        const image = decodeImage(api === "retained" ? await fs.readFile("/out.png") : files.get("out.png")!);
        const expected = Buffer.from(mode === "off" ? fixture.off : fixture.on, "base64");
        expect(image.data).toEqual(new Uint8Array(expected));
      }
    }
  });
}
