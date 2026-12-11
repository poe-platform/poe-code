import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { createFsFromVolume, Volume } from "memfs";
import { expect, it } from "vitest";
import ts from "typescript";
import {build} from "esbuild";
import { publishRootImagePackage } from "./bundle-image.mjs";

const codecManifests = Object.fromEntries(await Promise.all(
  ["safe-bash-checksum-engine", "safe-bash-byte-codec-engine", "safe-bash-compression-engine"].map(async name =>
    [`/repo/packages/${name}/package.json`, await readFile(new URL(`../node_modules/${name}/package.json`, import.meta.url), "utf8")])
));

it("ships built image and PDF entrypoints without private codec or filesystem imports", async () => {
  const data: Record<string, string> = {...codecManifests};
  for (const name of ["image-ast", "pdf-ast"]) data[`/repo/packages/${name}/dist/index.js`] = await readFile(new URL(`../node_modules/@poe-code/${name}/dist/index.js`, import.meta.url), "utf8");
  const volume = Volume.fromJSON(data);
  await publishRootImagePackage("/repo", createFsFromVolume(volume).promises);
  for (const name of ["image-ast", "pdf-ast"]) {
    const source = volume.readFileSync(`/repo/dist/${name}.js`, "utf8").toString();
    expect(ts.preProcessFile(source).importedFiles.map(entry => entry.fileName).filter(name => name.startsWith("safe-bash-checksum-engine") || name.startsWith("safe-bash-byte-codec-engine") || name.startsWith("safe-bash-compression-engine") || name.startsWith("@poe-code/safe-fs"))).toEqual([]);
  }
});

it("keeps PDF encryption independent of shell command helpers", async () => {
  const result = await build({stdin: {contents: `export {CipherTransformFactory} from ${JSON.stringify(fileURLToPath(new URL("../node_modules/@poe-code/pdf-ast/dist/vendor/pdfjs-fonts.mjs", import.meta.url)))};`, resolveDir: process.cwd()},
    bundle: true, write: false, platform: "browser", format: "esm", metafile: true});
  expect(Object.keys(result.metafile!.inputs).filter(name => name.includes("safe-bash-contracts/") || name.includes("safe-bash-io-engine/") || name.includes("moment-timezone/"))).toEqual([]);
});

it.each(["image-ast", "pdf-ast"])("routes %s Rust checksum imports to shipped runtime files", async name => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  expect(manifest.files).not.toContain("packages/safe-bash-checksum-engine/dist");
  expect(manifest.imports["#checksum-wasm"]).toBeUndefined();
  const checksum = JSON.parse(codecManifests["/repo/packages/safe-bash-checksum-engine/package.json"]!);
  expect(checksum.imports["#checksum-wasm"]).toEqual({workerd: "./dist/module.workerd.js", default: "./dist/module.js"});
  for (const target of Object.values(checksum.imports["#checksum-wasm"]) as string[]) {
    expect(await readFile(new URL("../node_modules/safe-bash-checksum-engine/" + target, import.meta.url), "utf8")).toContain("loadWasm");
  }
  const source = 'import {createHasher} from "safe-bash-checksum-engine"; import {RustAes} from "safe-bash-checksum-engine/aes"; export {crc32} from "safe-bash-checksum-engine/crc32"; const label = "safe-bash-checksum-engine/aes";';
  const volume = Volume.fromJSON({...codecManifests,
    "/repo/packages/image-ast/dist/index.js": "export {};",
    "/repo/packages/pdf-ast/dist/index.js": "export {};",
    [`/repo/packages/${name}/dist/index.js`]: source,
  });
  await publishRootImagePackage("/repo", createFsFromVolume(volume).promises);
  expect(volume.readFileSync(`/repo/dist/${name}.js`, "utf8")).toBe(
    'import {createHasher} from "../packages/safe-bash-checksum-engine/dist/index.js"; import {RustAes} from "../packages/safe-bash-checksum-engine/dist/aes.js"; export {crc32} from "../packages/safe-bash-checksum-engine/dist/crc32.js"; const label = "safe-bash-checksum-engine/aes";'
  );
  expect(volume.readFileSync(`/repo/packages/${name}/dist/index.js`, "utf8")).toBe(source);
});

it("ships image aliases with the public PDF identity without changing workspace output", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const target = manifest.exports["./safe-bash/image-ast"].import;
  expect(manifest.exports["./safe-bash/sharp"].import).toBe(target);
  expect(target).toBe("./dist/image-ast.js");
  const source = 'import { PdfDocument } from "@poe-code/pdf-ast"; export { PdfDocument }; import "pako"; const label = "@poe-code/pdf-ast";';
  const volume = Volume.fromJSON({...codecManifests, "/repo/packages/image-ast/dist/index.js": source, "/repo/packages/pdf-ast/dist/index.js": "export {};" });
  await publishRootImagePackage("/repo", createFsFromVolume(volume).promises);
  expect(volume.readFileSync("/repo/dist/image-ast.js", "utf8")).toBe(
    'import { PdfDocument } from "poe-code/safe-bash/pdf-ast"; export { PdfDocument }; import "pako"; const label = "@poe-code/pdf-ast";'
  );
  expect(volume.readFileSync("/repo/packages/image-ast/dist/index.js", "utf8")).toBe(source);
});

it("routes image storage and error contracts to the canonical public filesystem", async () => {
  const source = 'import { PagedStorage } from "@poe-code/safe-fs/storage"; import { FsError } from "@poe-code/safe-fs/contracts"; import { scopeFuseFileSystem, compareFuseInodes } from "@poe-code/safe-fs/runtime-core"; export { PagedStorage, FsError, compareFuseInodes, scopeFuseFileSystem };';
  const volume = Volume.fromJSON({...codecManifests,"/repo/packages/image-ast/dist/index.js": source, "/repo/packages/pdf-ast/dist/index.js": "export {};"});
  await publishRootImagePackage("/repo", createFsFromVolume(volume).promises);
  const output = volume.readFileSync("/repo/dist/image-ast.js", "utf8");
  expect(output).not.toContain("@poe-code/safe-fs");
  expect(output).toContain('from "poe-code/safe-fs/core"');
  expect(volume.readFileSync("/repo/packages/image-ast/dist/index.js", "utf8")).toBe(source);
});

it("ships the PDF image reader and its filesystem imports through public root exports", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const image = 'export { PdfRetainedReader } from "@poe-code/pdf-ast/image"; const label = "@poe-code/pdf-ast/image";';
  const pdf = 'import { PagedStorage } from "@poe-code/safe-fs/storage"; import { FsError } from "@poe-code/safe-fs/contracts"; export { PagedStorage, FsError }; import "pako";';
  const volume = Volume.fromJSON({...codecManifests,
    "/repo/packages/image-ast/dist/index.js": image,
    "/repo/packages/pdf-ast/dist/index.js": pdf
  });
  await publishRootImagePackage("/repo", createFsFromVolume(volume).promises);
  expect(volume.readFileSync("/repo/dist/image-ast.js", "utf8")).toBe(
    'export { PdfRetainedReader } from "poe-code/safe-bash/pdf-ast"; const label = "@poe-code/pdf-ast/image";'
  );
  expect(manifest.exports["./safe-bash/pdf-ast"].import).toBe("./dist/pdf-ast.js");
  expect(volume.readFileSync("/repo/dist/pdf-ast.js", "utf8")).toBe(
    'import { PagedStorage } from "poe-code/safe-fs/core"; import { FsError } from "poe-code/safe-fs/core"; export { PagedStorage, FsError }; import "pako";'
  );
  expect(volume.readFileSync("/repo/packages/pdf-ast/dist/index.js", "utf8")).toBe(pdf);
  expect(volume.readFileSync("/repo/packages/image-ast/dist/index.js", "utf8")).toBe(image);
});

it("routes private compression exports to their declared shipped files", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  expect(manifest.files).not.toContain("packages/safe-bash-compression-engine/dist");
  expect(manifest.imports["#compression-wasm"]).toBeUndefined();
  const compression = JSON.parse(codecManifests["/repo/packages/safe-bash-compression-engine/package.json"]!);
  expect(compression.imports["#compression-wasm"]).toEqual({workerd: "./dist/module.workerd.js", default: "./dist/module.js"});
  for (const target of Object.values(compression.imports["#compression-wasm"]) as string[]) {
    expect(await readFile(new URL("../node_modules/safe-bash-compression-engine/" + target, import.meta.url), "utf8")).toContain("loadWasm");
  }
  const source = 'import bz2 from "safe-bash-compression-engine/native/generated/bz2"; export {loadZstdDecoder} from "safe-bash-compression-engine/zstd-decode"; const label = "safe-bash-compression-engine/native/generated/bz2";';
  const volume = Volume.fromJSON({...codecManifests,
    "/repo/packages/image-ast/dist/index.js": source,
    "/repo/packages/pdf-ast/dist/index.js": "export {};",
  });
  await publishRootImagePackage("/repo", createFsFromVolume(volume).promises);
  expect(volume.readFileSync("/repo/dist/image-ast.js", "utf8")).toBe(
    'import bz2 from "../packages/safe-bash-compression-engine/dist/native/bz2.js"; export {loadZstdDecoder} from "../packages/safe-bash-compression-engine/dist/zstd-decode.js"; const label = "safe-bash-compression-engine/native/generated/bz2";'
  );
  expect(volume.readFileSync("/repo/packages/image-ast/dist/index.js", "utf8")).toBe(source);
});
