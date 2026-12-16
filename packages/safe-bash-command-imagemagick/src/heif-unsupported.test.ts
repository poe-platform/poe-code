import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, statFusePath } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";
import { heifFixtures } from "@poe-code/image-ast/heif-fixtures";
import { runMagickCli, runMagickCliSync } from "./index.js";

it.each(Object.entries(heifFixtures))("converts compressed %s without changing its source", async (format, fixture) => {
  const input = Buffer.from(fixture, "base64");
  for (const mode of ["sync", "async", "retained"] as const) {
    const files = new Map([[`/in.${format}`, input], ["/out.png", Uint8Array.of(42)]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    const args = [`/in.${format}`, "-crop", "20x10+5+7", "+repage", "/out.png"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : mode === "async" ? await runMagickCli(args, files)
      : await runMagickCli(args, { filesystem, cwd: "/" });
    expect(result, mode).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!;
    expect(decodeImage(output)).toMatchObject({ width: 20, height: 10, format: "png" });
    expect(files.get(`/in.${format}`)).toEqual(input);
    expect([...await readFuseFile(filesystem, `/in.${format}`)]).toEqual([...input]);
  }
});

it.each(["heic", "heif", "avif", "png"] as const)("writes real %s output", async format => {
  const input = new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n");
  for (const mode of ["sync", "async", "retained"] as const) {
    const output = `/out.${format}`, files = new Map([["/in.ppm", input]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.ppm", input);
    const args = ["/in.ppm", output];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : mode === "async" ? await runMagickCli(args, files)
      : await runMagickCli(args, { filesystem, cwd: "/" });
    expect(result, mode).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const decoded = decodeImage(mode === "retained" ? await readFuseFile(filesystem, output) : files.get(output)!);
    expect(decoded).toMatchObject({ width: 1, height: 1 });
    expect(decoded.data[0]).toBeGreaterThan(245);
    expect(decoded.data[1]).toBeLessThan(10);
    expect(decoded.data[3]).toBe(255);
  }
});

it("preserves existing destinations and creates none for truncated AVIF", async () => {
  const original = Buffer.from(heifFixtures.avif, "base64"), input = original.subarray(0, original.length - 100);
  for (const existing of [false, true]) for (const mode of ["sync", "async", "retained"] as const) {
    const previous = Uint8Array.of(42), files = new Map<string, Uint8Array>([["/in.avif", input]]);
    if (existing) files.set("/out.png", previous);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
    const args = ["/in.avif", "/out.png"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : mode === "async" ? await runMagickCli(args, files)
      : await runMagickCli(args, { filesystem, cwd: "/" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("HEIF");
    expect(files.get("/out.png")).toEqual(existing ? previous : undefined);
    if (existing) expect(await readFuseFile(filesystem, "/out.png")).toEqual(previous);
    else await expect(statFusePath(filesystem, "/out.png")).rejects.toMatchObject({ code: "ENOENT" });
  }
});
