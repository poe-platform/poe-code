import { fileURLToPath } from "node:url";
import type { Plugin } from "esbuild";

/** Keep Worker spill/failure tests small while exercising the real storage engine. */
export const smallProbeStorage: Plugin = {
  name: "small-probe-storage",
  setup(build) {
    const source = fileURLToPath(new URL("../src/", import.meta.url));
    build.onResolve({ filter: /^safe-bash-command-ffprobe$/ }, () => ({ path: source + "index.ts" }));
    build.onResolve({ filter: /^@poe-code\/safe-fs\/storage$/ }, args => {
      if (args.importer.startsWith(source)) return { path: "storage", namespace: "small-probe-storage" };
    });
    build.onLoad({ filter: /.*/, namespace: "small-probe-storage" }, async () => {
      const storage = await build.resolve("@poe-code/safe-fs/storage", { resolveDir: source, kind: "import-statement" });
      if (storage.errors.length) return { errors: storage.errors };
      return { contents: `export * from ${JSON.stringify(storage.path)};
        import { PagedStorage as Storage, IntegerTable as Table } from ${JSON.stringify(storage.path)};
        export class PagedStorage extends Storage {
          constructor(context, pages = 4, cache) { super(context, pages, cache); }
        }
        export class IntegerTable extends Table {
          constructor(storage, entries = 128) { super(storage, entries); }
        }`,
        resolveDir: source
      };
    });
  }
};
