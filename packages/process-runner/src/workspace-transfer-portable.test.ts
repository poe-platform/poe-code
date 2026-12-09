import { mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { build } from "esbuild";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";

it("transfers Unicode files and preserves local conflicts without Node", async () => {
  const source = (name: string) => fileURLToPath(new URL(name, import.meta.url));
  const bundle = await build({ entryPoints: [source("./workspace-transfer.ts")], bundle: true, write: false,
    platform: "browser", conditions: ["workerd"], format: "iife", globalName: "runtime", logLevel: "silent",
    alias: { "@poe-code/safe-fs/contracts": source("../../safe-fs/src/contracts/index.ts"), "@poe-code/safe-fs/runtime-core": source("../../safe-fs/src/runtime-core.ts"), "#transfer-filesystem": source("./transfer-filesystem.workerd.ts") } });
  const runtime = runInNewContext(`${bundle.outputFiles[0].text}; runtime`, { crypto: globalThis.crypto, TextEncoder, TextDecoder, Uint8Array, AbortController, AbortSignal, DOMException, setTimeout, clearTimeout });
  const fs = createMemoryFuseFileSystem();
  const remoteFs = createMemoryFuseFileSystem();
  onTestFinished(async () => { await fs.destroy(); await remoteFs.destroy(); });
  const encode = (text: string) => new TextEncoder().encode(text);
  await mkdirFusePath(fs, "/repo", { recursive: true });
  await writeFuseFile(fs, "/repo/café.txt", encode("hello 😀"));
  const env = { fs, remoteFs, cwd: "/repo", uploadDir: "/upload" };
  expect(await runtime.uploadWorkspace(env, {})).toMatchObject({ files: 1, bytes: 10 });
  const tar = await readFuseFile(remoteFs, "/upload/workspace.tar");
  expect(new TextDecoder().decode(tar.slice(0, 10))).toBe("café.txt\0");
  expect(new TextDecoder().decode(tar.slice(512, 522))).toBe("hello 😀");
  await writeFuseFile(remoteFs, "/workspace/café.txt", encode("remote"));
  await writeFuseFile(fs, "/repo/café.txt", encode("local"));
  expect(await runtime.downloadWorkspace(env, { conflictPolicy: "refuse" })).toMatchObject({ files: 0, conflicts: [{ path: "café.txt", reason: "local_modified" }] });
  expect(await runtime.downloadWorkspace(env, { conflictPolicy: "overwrite" })).toMatchObject({ files: 1, conflicts: [] });
  expect(new TextDecoder().decode(await readFuseFile(fs, "/repo/café.txt"))).toBe("remote");
});
