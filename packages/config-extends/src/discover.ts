import { readFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { path } from "./paths.js";
import { hasOwnErrorCode } from "./error-codes.js";
import type { ResolveOptions } from "./types.js";

export interface DiscoveredBase {
  content: string;
  filePath: string;
}

export async function findBase(
  name: string,
  bases: string[],
  fs: ResolveOptions["fs"]
): Promise<DiscoveredBase> {
  return findDocumentBase(name, bases, async filePath => new TextDecoder().decode(await readFuseFile(fs, filePath)));
}

export async function findDocumentBase(
  name: string,
  bases: string[],
  readDocument: (path: string) => Promise<string>
): Promise<DiscoveredBase> {
  const checkedPaths: string[] = [];

  for (const basePath of bases) {
    for (const extension of [".md", ".yaml", ".yml", ".json"]) {
      const filePath = path.join(basePath, `${name}${extension}`);
      const relativePath = path.relative(path.resolve(basePath), path.resolve(filePath));

      if (
        relativePath === ".." ||
        relativePath.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relativePath)
      ) {
        throw new Error("Base name must remain inside configured base directories.");
      }

      checkedPaths.push(filePath);

      try {
        return {
          content: await readDocument(filePath),
          filePath
        };
      } catch (error) {
        if (hasOwnErrorCode(error, "ENOENT")) {
          continue;
        }

        throw error;
      }
    }
  }

  throw new Error(`Base "${name}" not found.\nChecked paths:\n- ${checkedPaths.join("\n- ")}`);
}
