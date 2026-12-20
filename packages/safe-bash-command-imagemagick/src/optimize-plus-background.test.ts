import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { runConvertCli, runConvertCliSync } from "./index.js";

// Recorded with ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI.
for (const mode of ["buffered", "retained", "sync"]) for (const size of [1, 2]) {
  it.each([
    { background: "black", pause: "00000000" },
    { background: undefined, pause: "ffffff00" },
  ])(`${mode} ${size}x${size} preserves OptimizePlus pause RGB with background $background`, async ({ background, pause }) => {
    const files = new Map<string, Uint8Array>();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const args = [
      "(", "-size", `${size}x${size}`, "-delay", "1x24", "xc:red", ")",
      "(", "-size", `${size}x${size}`, "-delay", "7x1000", "xc:red", ")",
      "(", "-size", `${size}x${size}`, "-delay", "1x3", "xc:blue", ")",
      ...(background ? ["-background", background] : []),
      "-layers", "OptimizePlus", "-loop", "4", "-depth", "8",
      "-write", "rgba:/before.raw", "-write", "/out.gif", "-write", "rgba:/after.raw",
      "-format", "%s:%wx%h%O:%T:%D;", "info:/out.meta",
    ];
    const result = mode === "sync" ? runConvertCliSync(args, files)
      : await runConvertCli(args, mode === "retained" ? { filesystem, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    for (const path of ["/before.raw", "/after.raw"]) {
      const bytes = mode === "retained" ? await readFuseFile(filesystem, path) : files.get(path)!;
      expect(Buffer.from(bytes).toString("hex")).toBe("ff0000ff".repeat(size * size) + pause + "0000ffff".repeat(size * size));
    }
    const metadata = mode === "retained" ? await readFuseFile(filesystem, "/out.meta") : files.get("/out.meta")!;
    expect(new TextDecoder().decode(metadata)).toBe(`0:${size}x${size}+0+0:1:None;1:1x1-1-1:7:None;2:${size}x${size}+0+0:1:None;`);
  });
}
