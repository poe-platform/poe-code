import { mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem, Shell, diffPatchCommands, type FuseInode } from "../../../../src/index.js";
import { decoys, type Vector } from "./vectors.js";

export const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

export async function setup(vector?: Vector): Promise<ReturnType<typeof createMemoryFuseFileSystem>> {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await mkdirFusePath(fs, "/authorized");
  for (const [path, content] of Object.entries(decoys)) await writeFuseFile(fs, `/work/${path}`, Buffer.from(content));
  if (vector && vector.initial !== null) await writeFuseFile(fs, target(vector), Buffer.from(vector.initial));
  return fs;
}

export const target = (vector: Vector): string => vector.args.includes("/authorized/target") ? "/authorized/target" : "/work/target";

export async function snapshot(fs: ReturnType<typeof createMemoryFuseFileSystem>): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  async function visit(path: string): Promise<void> {
    const stat = await statFusePath(fs, path, {followFinal:false});
    result[path] = { type: stat.type, mode: stat.mode!, nlink: stat.nlink,
      ...(stat.type === "file" ? { bytes: Buffer.from(await readFuseFile(fs, path)).toString("base64") }
        : stat.type === "symlink" ? { link: await readlinkFusePath(fs, path) } : {}) };
    if (stat.type === "directory") for (const entry of await readFuseDirectory(fs, path)) await visit(`${path === "/" ? "" : path}/${Buffer.from(entry.name).toString()}`);
  }
  await visit("/");
  return result;
}

export async function contents(fs: ReturnType<typeof createMemoryFuseFileSystem>, path: string): Promise<string | null> {
  try { return Buffer.from(await readFuseFile(fs, path)).toString("utf8"); }
  catch (error) { if ((error as { code?: string }).code === "ENOENT") return null; throw error; }
}

export function execute(fs: FuseFileSystem, args: readonly string[], input: string, signal?: AbortSignal) {
  return new Shell({ fs: fs, cwd: "/work", limits: { maxOutputBytes: 65_536 } }).use(diffPatchCommands())
    .exec(["patch", ...args].map(quote).join(" "), { stdin: input, ...(signal ? { signal } : {}) });
}

export interface Mutation { method: "publish" | "unlink" | "rmdir"; path: string; signal: AbortSignal | undefined; aborted: boolean | undefined }

export function observe(fs: ReturnType<typeof createMemoryFuseFileSystem>, fault?: { method: Mutation["method"]; path: string; after: boolean; error: Error }) {
  const calls: string[] = [];
  const mutations: Mutation[] = [];
  const core = { ...fs };
  const paths = new Map<FuseInode, string>([[core.root, "/"]]);
  const childPath = (parent: FuseInode, name: Uint8Array) => `${paths.get(parent) === "/" ? "" : paths.get(parent)}/${new TextDecoder("utf-8", { ignoreBOM: true }).decode(name)}`;
  for (const method of Object.keys(core) as (keyof FuseFileSystem)[]) {
    const original = core[method];
    if (typeof original !== "function" || method === "destroy") continue;
    Reflect.set(core, method, async (...args: unknown[]) => {
      calls.push(method);
      const mutation = method === "publish" || method === "unlink" || method === "rmdir";
      const path = mutation || method === "lookup" ? childPath(args[0] as FuseInode, args[1] as Uint8Array) : paths.get(args[0] as FuseInode);
      const options = args.at(-1) as { signal?: AbortSignal } | undefined;
      if (mutation) mutations.push({ method, path: path!, signal: options?.signal, aborted: options?.signal?.aborted });
      const fail = fault?.method === method && fault.path === path;
      if (fail && !fault.after) throw fault.error;
      const result: unknown = await Reflect.apply(original, core, args);
      if (method === "lookup") paths.set((result as { ino: FuseInode }).ino, path!);
      if (fail) throw fault.error;
      return result;
    });
  }
  return { fs: core, calls, mutations };
}
