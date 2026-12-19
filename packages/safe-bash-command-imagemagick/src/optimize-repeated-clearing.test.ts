import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";
import fixtures from "./optimize-repeated-clearing.json" with { type: "json" };

// Recorded with ImageMagick 7.1.2-38 Q16-HDRI WASM. A repeated display still
// needs an opaque patch with Background disposal when the next display clears it.
const colors: Record<string, number[]> = {
  ".": [0, 0, 0, 0], r: [255, 0, 0, 255], g: [0, 255, 0, 255], b: [0, 0, 255, 255]
};

for (const retained of [false, true]) {
  for (const method of ["OptimizeFrame", "Optimize"]) {
    it.each(fixtures)(`${method} preserves repeated clearing patches: $name (retained=${retained})`, async fixture => {
      const input = new Uint8Array(Buffer.from(fixture.gif, "hex"));
      const files = new Map([["/in.gif", input]]);
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/in.gif", input);
      const args = ["/in.gif", "-coalesce", "-layers", method,
        "-write", "/out.gif", "-format", "%wx%h%O:%T:%D;", "-write", "info:/metadata",
        "-coalesce", "-depth", "8", "rgba:/playback"];
      const result = retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      const metadata = retained ? await readFuseFile(filesystem, "/metadata") : files.get("/metadata")!;
      expect(new TextDecoder().decode(metadata)).toBe(fixture.metadata);

      const playback = retained ? await readFuseFile(filesystem, "/playback") : files.get("/playback")!;
      // Hidden RGB at zero alpha is outside the visible-pixel contract.
      for (let i = 0; i < playback.length; i += 4) {
        if (!playback[i + 3]) playback.fill(0, i, i + 3);
      }
      expect([...playback]).toEqual(fixture.frames.flatMap(frame => [...frame].flatMap(pixel => colors[pixel]!)));

      const output = retained ? await readFuseFile(filesystem, "/out.gif") : files.get("/out.gif")!;
      const expected = fixture.metadata.split(";").filter(Boolean);
      for (let page = 0; page < expected.length; page++) {
        const [geometry, delay, disposal] = expected[page]!.split(":");
        const frame = decodeImage(output, { page, coalesce: false });
        const canvas = frame.virtualCanvas!;
        // GIF writes an off-canvas pause at +0+0, with a transparent pixel.
        const offset = geometry!.includes("-1-1") ? "-1-1" : `+${canvas.x}+${canvas.y}`;
        expect(`${frame.width}x${frame.height}${offset}`).toBe(geometry);
        expect(frame.disposal).toBe(["Undefined", "None", "Background", "Previous"].indexOf(disposal!));
        expect(frame.delay?.[page]).toBe(Number(delay) * 10);
      }
      expect(decodeImage(output, { animated: true }).loop).toBe(fixture.frames[0]!.length === 12 ? 4 : 1);
    });
  }
}

it.each([false, true])("uses a repeated middle frame to clear pixels outside its preceding update (retained=%s)", async retained => {
  const files = new Map<string, Uint8Array>();
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  const frames = ["rr..........", "rr..bb......", "rr..bb......", "r...bg......", "rr.........."];
  const args: string[] = [];
  for (const [index, frame] of frames.entries()) {
    const path = `/f${index}.pam`;
    const input = Buffer.concat([
      Buffer.from("P7\nWIDTH 4\nHEIGHT 3\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
      Buffer.from([...frame].flatMap(pixel => colors[pixel]!))
    ]);
    files.set(path, input);
    await writeFuseFile(filesystem, path, input);
    args.push("(", "-delay", String(index + 2), "-dispose", "Background", path, ")");
  }
  args.push("-loop", "4", "-background", "black", "-layers", "OptimizeFrame", "-format", "%wx%h%O:%T:%D;", "info:");
  const result = retained ? await runMagickCli(args, { filesystem, cwd: "/" }) : await runConvertCli(args, files);
  expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout:
    "2x1+0+0:2:None;2x1+0+1:3:None;1x1+1+0:4:Background;2x1+0+1:5:Background;1x1+1+0:6:Background;" });
});
