import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { runMagickCli, runMagickCliSync } from "./index.js";
import { runSipsCli } from "safe-bash-command-sips";
import { heifFixtures } from "@poe-code/image-ast/heif-fixtures";

it.each(Object.entries(heifFixtures))("rejects unsupported %s without replacing output", async (format, fixture) => {
  const input = Buffer.from(fixture, "base64"), previous = new TextEncoder().encode("keep");
  for (const mode of ["sync", "async", "retained", "sips"] as const) {
    const files = new Map([[`/in.${format}`, input], ["/out.png", previous]]);
    const filesystem = new MemoryFileSystem();
    for (const [path, bytes] of files) await filesystem.writeFile(path, bytes);
    const args = [`/in.${format}`, "/out.png"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : mode === "async" ? await runMagickCli(args, files)
      : mode === "retained" ? await runMagickCli(args, { filesystem:filesystem.fuse!, cwd: "/" })
      : await runSipsCli(["-s", "format", "png", `/in.${format}`, "--out", "/out.png"], { filesystem:filesystem.fuse!, cwd: "/" });
    expect(result.exitCode, mode).not.toBe(0);
    expect(result.stderr, mode).toContain("Unsupported HEIF/HEIC/AVIF compression");
    expect(files.get("/out.png")).toEqual(previous);
    expect(await filesystem.readFile("/out.png")).toEqual(previous);
  }
});

it.each(["heic", "heif", "avif"] as const)("rejects %s exports without damaging the destination", async format => {
  const input = new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n");
  for (const existing of [false, true]) for (const mode of ["sync", "async", "retained", "sips", "sips-map"] as const) {
    const output = `/out.${format}`, previous = Uint8Array.of(42);
    const files = new Map([["/in.ppm", input]]);
    if (existing) files.set(output, previous);
    const filesystem = new MemoryFileSystem();
    for (const [path, bytes] of files) await filesystem.writeFile(path, bytes);
    const args = ["/in.ppm", output], sipsArgs = ["-s", "format", format, "/in.ppm", "--out", output];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : mode === "async" ? await runMagickCli(args, files)
      : mode === "retained" ? await runMagickCli(args, { filesystem:filesystem.fuse!, cwd: "/" })
      : mode === "sips-map" ? await runSipsCli(sipsArgs, files)
      : await runSipsCli(sipsArgs, { filesystem:filesystem.fuse!, cwd: "/" });
    expect(result.exitCode, mode).not.toBe(0);
    expect(result.stderr, mode).toContain("no HEVC/AV1 encode delegate");
    expect(files.get(output)).toEqual(existing ? previous : undefined);
    if (existing) expect(await filesystem.readFile(output)).toEqual(previous);
    else await expect(filesystem.stat(output)).rejects.toMatchObject({ code: "ENOENT" });
  }
});
