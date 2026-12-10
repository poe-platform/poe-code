import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import type { BuildOptions, BuildResult } from "esbuild";
import { beforeAll, expect, it, vi } from "vitest";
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

it("shares native FS factories and authority registries across producer entries and an external consumer", async () => {
  expect(bash.FsError).toBe(publicFs.FsError);
  expect(load(`${outdir}/core.js`).createMemoryFuseFileSystem).toBe(publicFs.createMemoryFuseFileSystem);
  expect(load(`${outdir}/cli.js`).createReadOnlyFuseFileSystem).toBe(publicFs.createReadOnlyFuseFileSystem);
  expect(duplicated.FsError).not.toBe(publicFs.FsError);
  const foreignError = new duplicated.FsError("ENOENT");
  expect(foreignError instanceof publicFs.FsError).toBe(true);
  class LocalLimitError extends publicFs.FsError {}
  expect(foreignError instanceof LocalLimitError).toBe(false);
  const memory = publicFs.createMemoryFuseFileSystem();
  await publicFs.writeFuseFile(memory, "/local", new Uint8Array([1]));
  const remote = bash.createS3FuseFileSystem({
    bucket: "proof",
    transport: new bash.MockS3Client({ buckets: ["proof"] })
  });
  await publicFs.writeFuseFile(remote, "/remote", new Uint8Array([2]));
  const readonly = bash.createReadOnlyFuseFileSystem(remote);
  const duplicateRemote = duplicated.createS3FuseFileSystem({
    bucket: "proof",
    transport: new duplicated.MockS3Client({ buckets: ["proof"] })
  });
  await duplicated.writeFuseFile(duplicateRemote, "/remote", new Uint8Array([3]));
  const local = await publicFs.resolveFusePath(memory, "/local");
  try {
    for (const [filesystem, expected] of [[remote, false], [readonly, false], [duplicateRemote, undefined]] as const) {
      const other = await publicFs.resolveFusePath(filesystem, "/remote");
      try {
        expect(await publicFs.compareFuseInodes(memory, local.ino, filesystem, other.ino, {})).toBe(expected);
      } finally { await other.forget(); }
    }
    await expect(publicFs.readFuseFile(memory, "/missing")).rejects.toBeInstanceOf(bash.FsError);
  } finally { await local.forget(); await readonly.destroy(); }
  expect(
    Object.keys(consumer.metafile!.inputs).some((filename) =>
      filename.includes("packages/safe-fs/src/")
    )
  ).toBe(false);
});
