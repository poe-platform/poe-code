import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI preserves both auxiliary planes after separation.
const input = Buffer.concat([
  Buffer.from("P7\nWIDTH 3\nHEIGHT 2\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n"),
  Buffer.from("11285a0030356d334f4280666e4f93998d5ca6ccac69b9ff", "hex")
]);
const red = Buffer.from("111111ff303030ff4f4f4fff6e6e6eff8d8d8dffacacacff", "hex");
const green = Buffer.from("282828ff353535ff424242ff4f4f4fff5c5c5cff696969ff", "hex");

for (const retained of [false, true]) {
  it.each([
    { name: "deleted green frame", alpha: "on", frames: [red], remove: ["-delete", "1"] },
    { name: "popped green frame", alpha: "on", frames: [red], remove: ["+delete"] },
    { name: "both frames", alpha: "on", frames: [red, green], remove: [] },
    { name: "inactive alpha", alpha: "off", frames: [red], remove: ["-delete", "1"] },
    { name: "overwritten red plane", alpha: "on", frames: [green], remove: ["-delete", "1"], overwrite: true },
    { name: "16-bit planes", alpha: "on", frames: [red, green], remove: [], depth: 16 },
    { name: "edited frames", alpha: "on", frames: [red, green], remove: [], edit: true }
  ])(`writes readable MIFF with $name, retained=${retained}`, async ({ alpha, frames, remove, overwrite, depth = 8, edit }) => {
    const files = new Map<string, Uint8Array>([["/in0.pam", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in0.pam", input);
    const result = await (retained ? runMagickCli : runConvertCli)([
      "/in0.pam", "-alpha", alpha, "-channel-fx", overwrite ? "r=>meta0,g=>meta0,g=>meta1" : "r=>meta0,g=>meta1",
      "-channel", "Meta0,Meta1", "-separate", "+channel", ...remove,
      ...(edit ? ["-evaluate", "Add", "0"] : []),
      "-compress", "None", "-depth", String(depth), "-endian", "MSB", "-write", "miff:/out.gif",
      "-write", "rgba:/out.raw", ...(frames.length === 1 ? ["-write", "PNG32:/out.png"] : []),
      "-format", "%s:%wx%h%O:%[channels];", "info:/out.meta"
    ], retained ? { filesystem, cwd: "/" } : files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const outputs = new Map<string, Uint8Array>();
    for (const path of ["/out.gif", "/out.raw", "/out.meta", ...(frames.length === 1 ? ["/out.png"] : [])])
      outputs.set(path, retained ? await readFuseFile(filesystem, path) : files.get(path)!);
    const pixels = Buffer.concat(frames);
    expect(Buffer.from(outputs.get("/out.raw")!)).toEqual(depth === 8 ? pixels : Buffer.from([...pixels].flatMap(value => [value, value])));
    expect(Buffer.from(outputs.get("/out.meta")!).toString()).toBe(frames.map((_, page) => `${page}:3x2+0+0:gray  3.2;`).join(""));
    for (const [page, expected] of frames.entries()) {
      const miff = decodeImage(outputs.get("/out.gif")!, { page });
      expect(miff).toMatchObject({ width: 3, height: 2, hasAlpha: false });
      expect(Buffer.from(miff.data)).toEqual(expected);
      expect(miff.metaChannels).toHaveLength(2);
      for (const [index, plane] of [overwrite ? green : red, green].entries()) {
        expect(miff.metaChannels![index]).toMatchObject({ width: 3, height: 2 });
        expect(Buffer.from(miff.metaChannels![index]!.data)).toEqual(plane);
        if (depth === 16) expect(miff.metaChannels![index]!.data16).toEqual(Uint16Array.from(plane, value => value * 257));
      }
    }
    if (frames.length === 1) expect(Buffer.from(decodeImage(outputs.get("/out.png")!).data)).toEqual(frames[0]);
  });
}
