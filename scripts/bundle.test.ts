import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import type { BuildOptions, BuildResult } from "esbuild";
import { beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { resolveConsumerGraph } from "./bundle-graph.mjs";

type PublicFs = typeof import("../packages/safe-fs/src/index.js");
const outdir = "/isolated/dist/shared/safe-js";
let load: (filename: string) => PublicFs;
let publicFs: PublicFs, bash: PublicFs, duplicated: PublicFs;
let consumer: BuildResult;
beforeAll(async () => {
  const esbuild = await vi.importActual<typeof import("esbuild")>("esbuild");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const require = createRequire(import.meta.url);
  const common: BuildOptions = {
    absWorkingDir: root,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node18",
    write: false,
    metafile: true
  };
  const producer = await esbuild.build({
    ...common,
    splitting: true,
    outdir,
    entryPoints: {
      "safe-fs": path.join(root, "packages/safe-fs/src/index.ts"),
      core: path.join(root, "packages/safe-fs/src/fs/memory/index.ts"),
      cli: path.join(root, "packages/safe-fs/src/fs/readonly/index.ts")
    }
  });
  const sourceGraph = {
    alias: { "@poe-code/safe-fs": path.join(root, "packages/safe-fs/src/index.ts") },
    external: ["node:*"]
  };
  consumer = await esbuild.build({
    ...common,
    ...resolveConsumerGraph(sourceGraph, {
      workspace: "@poe-code/safe-fs",
      specifier: "poe-code/safe-fs"
    }),
    stdin: { contents: 'export * from "@poe-code/safe-fs";', resolveDir: root },
    outfile: "/isolated/safe-bash.js"
  });
  const duplicate = await esbuild.build({
    ...common,
    ...sourceGraph,
    stdin: { contents: 'export * from "@poe-code/safe-fs";', resolveDir: root },
    outfile: "/isolated/duplicate.js"
  });
  async function modules(results: BuildResult[]) {
    const compiled = new Map<string, string>();
    await Promise.all(results.flatMap(result => result.outputFiles!).map(async output => {
      compiled.set(output.path, (await esbuild.transform(output.text, { format: "cjs", target: "node18" })).code);
    }));
    const cache = new Map<string, { exports: PublicFs }>();
    function load(filename: string): PublicFs {
      const existing = cache.get(filename);
      if (existing) return existing.exports;
      const module = { exports: {} as PublicFs };
      cache.set(filename, module);
      const code = compiled.get(filename);
      if (code === undefined) throw new Error(`Missing fixture output: ${filename}`);
      new Function("module", "exports", "require", code)(
        module,
        module.exports,
        (specifier: string) => {
          if (specifier === "poe-code/safe-fs") return load(`${outdir}/safe-fs.js`);
          if (specifier.startsWith("."))
            return load(path.resolve(path.dirname(filename), specifier));
          return require(specifier);
        }
      );
      return module.exports;
    }
    return load;
  }
  load = await modules([producer, consumer, duplicate]);
  publicFs = load(`${outdir}/safe-fs.js`);
  bash = load("/isolated/safe-bash.js");
  duplicated = load("/isolated/duplicate.js");
}, 30_000);

it("shares filesystem factories and authority registries across producer entries and an external consumer", async () => {
  expect(bash.FsError).toBe(publicFs.FsError);
  expect(publicFs.createMemoryFuseFileSystem).toBeTypeOf("function");
  expect(load(`${outdir}/core.js`).createMemoryFuseFileSystem).toBe(publicFs.createMemoryFuseFileSystem);
  expect(publicFs.createReadOnlyFuseFileSystem).toBeTypeOf("function");
  expect(load(`${outdir}/cli.js`).createReadOnlyFuseFileSystem).toBe(publicFs.createReadOnlyFuseFileSystem);
  expect(duplicated.FsError).not.toBe(publicFs.FsError);
  const foreignError = new duplicated.FsError("ENOENT");
  expect(foreignError instanceof publicFs.FsError).toBe(true);
  class LocalLimitError extends publicFs.FsError {}
  expect(foreignError instanceof LocalLimitError).toBe(false);
  const memory = publicFs.createMemoryFuseFileSystem();
  onTestFinished(() => memory.destroy());
  await publicFs.writeFuseFile(memory, "/local", new Uint8Array([1]));
  const remote = bash.createS3FuseFileSystem({
    bucket: "proof",
    transport: new bash.MockS3Client({ buckets: ["proof"] })
  });
  onTestFinished(() => remote.destroy());
  await bash.writeFuseFile(remote, "/remote", new Uint8Array([2]));
  const local = await publicFs.resolveFusePath(memory, "/local");
  const other = await bash.resolveFusePath(remote, "/remote");
  onTestFinished(() => local.forget());
  onTestFinished(() => other.forget());
  expect(await publicFs.compareFuseInodes(memory, local.ino, remote, other.ino, {})).toBe(false);
  const readonly = bash.createReadOnlyFuseFileSystem(remote);
  onTestFinished(() => readonly.destroy());
  const alias = await bash.resolveFusePath(readonly, "/remote");
  onTestFinished(() => alias.forget());
  expect(await publicFs.compareFuseInodes(memory, local.ino, readonly, alias.ino, {})).toBe(false);
  const duplicateRemote = duplicated.createS3FuseFileSystem({
    bucket: "proof",
    transport: new duplicated.MockS3Client({ buckets: ["proof"] })
  });
  onTestFinished(() => duplicateRemote.destroy());
  await duplicated.writeFuseFile(duplicateRemote, "/remote", new Uint8Array([3]));
  const duplicate = await duplicated.resolveFusePath(duplicateRemote, "/remote");
  onTestFinished(() => duplicate.forget());
  expect(await publicFs.compareFuseInodes(memory, local.ino, duplicateRemote, duplicate.ino, {})).toBeUndefined();
  await expect(publicFs.readFuseFile(memory, "/missing")).rejects.toBeInstanceOf(bash.FsError);
  expect(
    Object.keys(consumer.metafile!.inputs).some((filename) =>
      filename.includes("packages/safe-fs/src/")
    )
  ).toBe(false);
});
