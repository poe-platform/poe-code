import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { build } from "esbuild";

it("ships filesystem storage as a portable public subpath", async () => {
  const directory = fileURLToPath(new URL("../packages/safe-fs/", import.meta.url));
  const manifest = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));
  expect(manifest.exports["./storage"].workerd).toBe("./dist/storage.js");
  const result = await build({
    entryPoints: [path.resolve(directory, manifest.exports["./storage"].workerd)],
    bundle: true, write: false, platform: "browser", format: "cjs", metafile: true
  });
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports)).toEqual([]);
  expect(Object.keys(result.metafile!.inputs).some(filename => filename.includes("/src/"))).toBe(false);
  const module = { exports: {} as { PagedStorage: new (context: unknown) => {
    append(bytes: Uint8Array): Promise<number>; read(position: number, length: number): Promise<Uint8Array>; close(): Promise<void>
  } } };
  runInContext(result.outputFiles[0]!.text, createContext({ module, exports: module.exports, AbortSignal, AbortController, Uint8Array }));
  const storage = new module.exports.PagedStorage({ fs: {}, cwd: "/", env: {}, signal: new AbortController().signal });
  try {
    const position = await storage.append(Uint8Array.of(1, 2, 3));
    expect([...await storage.read(position, 3)]).toEqual([1, 2, 3]);
  } finally { await storage.close(); }
});
