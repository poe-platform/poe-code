import { describe, expect, it } from "vitest";
import { build } from "esbuild";
import { createFsFromVolume, Volume } from "memfs";
import { compositeImage, decodeImage, encodeImage } from "./portable.js";

describe("portable image engine", () => {
  it("rejects HEIF output without an encode delegate", () => {
    const image = decodeImage(undefined, { create: { width: 1, height: 1, channels: 4, background: { r: 12, g: 34, b: 56, alpha: 1 } } });
    expect(() => encodeImage(image, { format: "heif" })).toThrow("no HEVC/AV1 encode delegate");
  });

  it("requires an injected filesystem for composite paths", () => {
    const image = decodeImage(undefined, { create: { width: 1, height: 1, channels: 4, background: { r: 12, g: 34, b: 56, alpha: 1 } } });
    const fs = createFsFromVolume(Volume.fromJSON({ "/overlay.png": Buffer.from(encodeImage(image, { format: "png" }).data) }));
    expect(() => compositeImage(image, [{ input: "/overlay.png" }])).toThrow("explicit readFile capability");
    expect(compositeImage(image, [{ input: "/overlay.png" }], path => new Uint8Array(fs.readFileSync(path) as Buffer)).data).toEqual(image.data);
  });
  it("bundles for Workers without Node builtins", async () => {
    const result = await build({
      entryPoints: [new URL("./portable.ts", import.meta.url).pathname],
      bundle: true, platform: "browser", format: "esm", write: false,
      metafile: true, logLevel: "silent"
    });
    expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports)).toEqual([]);
    expect(result.outputFiles[0]!.text).not.toContain('"node:');
    expect(Object.values(result.metafile!.outputs).flatMap(output => Object.entries(output.inputs)).filter(([file, input]) =>
      input.bytesInOutput > 0 && file.includes("/safe-fs/") && file.includes("/fs/")
      // Shared traversal and authority helpers use caller-provided cores.
      // Concrete storage providers must remain outside the image bundle.
      && !["fuse-runtime", "fuse-identity", "fuse-runtime-identity", "fuse-atomic", "fuse-scoped", "fuse-stat", "mount/fuse"]
        .some(name => ["ts", "js"].some(extension => file.endsWith(`/fs/${name}.${extension}`)))
    )).toEqual([]);
  });
  it("externalizes @poe-code/pdf-ast and the shared Rust codec in dist/index.js and re-exports ./index.js from portable/browser entrypoints", async () => {
    const fsNode = await import("node:fs");
    const distIndex = fsNode.readFileSync(new URL("../dist/index.js", import.meta.url), "utf8");
    const distPortable = fsNode.readFileSync(new URL("../dist/portable.js", import.meta.url), "utf8");
    const distBrowser = fsNode.readFileSync(new URL("../dist/index.browser.js", import.meta.url), "utf8");
    expect(distIndex).toContain('"@poe-code/pdf-ast"');
    expect(distIndex).toContain('"safe-bash-byte-codec-engine"');
    expect(distIndex).not.toContain('"pako"');
    expect(distPortable).toContain('from "./index.js"');
    expect(distBrowser).toContain('from "./index.js"');
  });
});

it("keeps filesystem error and storage ownership external in the built image adapter", async () => {
  const {readFileSync}=await import("node:fs");
  const built=readFileSync(new URL("../dist/index.js",import.meta.url),"utf8");
  expect(built.includes('"@poe-code/safe-fs/contracts"')).toBe(true);
  expect(built.includes('"@poe-code/safe-fs/storage"')).toBe(true);
  expect(built.includes('class PagedStorage')).toBe(false);
});
