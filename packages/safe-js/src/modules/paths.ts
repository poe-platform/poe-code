import { basename, dirname, extname, isAbsolutePath, joinPath, relativePath, resolvePath } from "@poe-platform/safe-fs/core";
import { hostCwd } from "#safe-js-platform";
export { basename, dirname, extname, isAbsolutePath as isAbsolute, joinPath as join };
export const sep = "/";
export function resolve(...paths: string[]): string { return resolvePath(hostCwd(), ...paths); }
export function relative(from: string, to: string): string { return relativePath(resolve(from), resolve(to)); }
const paths: {
  basename: typeof basename;
  dirname: typeof dirname;
  extname: typeof extname;
  isAbsolute: typeof isAbsolutePath;
  join: typeof joinPath;
  relative: typeof relative;
  resolve: typeof resolve;
  sep: string;
} = { basename, dirname, extname, isAbsolute: isAbsolutePath, join: joinPath, relative, resolve, sep };
export default paths;

export function pathToFileURL(path: string): URL {
  return new URL("file://" + resolve(path).split("/").map(segment => encodeURIComponent(segment)).join("/"));
}
