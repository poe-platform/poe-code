import { vi } from "vitest";
import type { Plugin } from "esbuild";
import { dirname } from "node:path";

// Spill/failure fixtures deliberately use 1 MiB, independently of the shared default.
const cachePages = vi.hoisted(() => 64);
vi.mock("@poe-code/safe-fs/storage", async importOriginal => {
  const actual = await importOriginal<typeof import("@poe-code/safe-fs/storage")>();
  return { ...actual, PagedStorage: class extends actual.PagedStorage {
    constructor(...args: ConstructorParameters<typeof actual.PagedStorage>) {
      super(args[0], args[1] ?? cachePages, args[2]);
    }
  } };
});

// Worker bundles need the same explicit test budget outside Vitest's module loader.
export const spillStorage: Plugin = {
  name: "spill-storage",
  setup(build) {
    build.onResolve({ filter: /^@poe-code\/safe-fs\/storage$/ }, async args => {
      if (args.pluginData?.spillStorage) return;
      const resolved = await build.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, pluginData: { spillStorage: true } });
      return { path: resolved.path, namespace: "spill-storage" };
    });
    build.onLoad({ filter: /.*/, namespace: "spill-storage" }, args => {
      const storage = JSON.stringify(args.path);
      return { resolveDir: dirname(args.path), contents: `export * from ${storage}; import {PagedStorage as Storage} from ${storage};
        export class PagedStorage extends Storage {
          constructor(context, maxPages, cache) { super(context, maxPages ?? ${cachePages}, cache); }
        }` };
    });
  }
};
