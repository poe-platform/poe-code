import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { runMagickCli, runMagickCliSync } from "./index.js";
import { runSipsCli } from "safe-bash-command-sips";
import { heifFixtures } from "../../image-ast/src/heif-fixtures.js";

it.each(Object.entries(heifFixtures))("rejects unsupported %s without replacing output", async (format, fixture) => {
  const input = Buffer.from(fixture, "base64"), previous = new TextEncoder().encode("keep");
  for (const mode of ["sync", "async", "retained", "sips"] as const) {
    const files = new Map([[`/in.${format}`, input], ["/out.png", previous]]);
    const filesystem = new MemoryFileSystem();
    for (const [path, bytes] of files) await filesystem.writeFile(path, bytes);
    const args = [`/in.${format}`, "/out.png"];
    const result = mode === "sync" ? runMagickCliSync(args, files)
      : mode === "async" ? await runMagickCli(args, files)
      : mode === "retained" ? await runMagickCli(args, { filesystem, cwd: "/" })
      : await runSipsCli(["-s", "format", "png", `/in.${format}`, "--out", "/out.png"], { filesystem, cwd: "/" });
    expect(result.exitCode, mode).not.toBe(0);
    expect(result.stderr, mode).toContain("Unsupported HEIF/HEIC/AVIF compression");
    expect(files.get("/out.png")).toEqual(previous);
    expect(await filesystem.readFile("/out.png")).toEqual(previous);
  }
});
