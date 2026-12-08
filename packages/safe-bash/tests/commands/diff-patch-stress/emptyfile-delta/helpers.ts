import type { FileSystem } from "@poe-code/safe-fs";
import { MemoryFileSystem, Shell, diffPatchCommands, type FuseFileSystem, type FuseInode } from "../../../../src/index.js";
import { decoys, type Vector } from "./vectors.js";

export const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

export async function setup(vector?: Vector): Promise<MemoryFileSystem> {
  const fs = new MemoryFileSystem();
  await fs.mkdir("/work");
  await fs.mkdir("/authorized");
  for (const [path, content] of Object.entries(decoys)) await fs.writeFile(`/work/${path}`, Buffer.from(content));
  if (vector && vector.initial !== null) await fs.writeFile(target(vector), Buffer.from(vector.initial));
  return fs;
}

export const target = (vector: Vector): string => vector.args.includes("/authorized/target") ? "/authorized/target" : "/work/target";

export async function snapshot(fs: MemoryFileSystem): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  async function visit(path: string): Promise<void> {
    const stat = await fs.lstat(path);
    result[path] = { type: stat.type, mode: stat.mode, nlink: stat.nlink,
      ...(stat.type === "file" ? { bytes: Buffer.from(await fs.readFile(path)).toString("base64") }
        : stat.type === "symlink" ? { link: await fs.readlink(path) } : {}) };
    if (stat.type === "directory") for (const entry of await fs.readdir(path)) await visit(`${path === "/" ? "" : path}/${entry.name}`);
  }
  await visit("/");
  return result;
}

export async function contents(fs: MemoryFileSystem, path: string): Promise<string | null> {
  try { return Buffer.from(await fs.readFile(path)).toString("utf8"); }
  catch (error) { if ((error as { code?: string }).code === "ENOENT") return null; throw error; }
}

export function execute(fs: FileSystem, args: readonly string[], input: string, signal?: AbortSignal) {
  return new Shell({ fs: fs.fuse!, cwd: "/work", limits: { maxOutputBytes: 65_536 } }).use(diffPatchCommands())
    .exec(["patch", ...args].map(quote).join(" "), { stdin: input, ...(signal ? { signal } : {}) });
}

export interface Mutation { method: "publish" | "unlink" | "rmdir"; path: string; signal: AbortSignal | undefined; aborted: boolean | undefined }

export function observe(fs: MemoryFileSystem, fault?: { method: Mutation["method"]; path: string; after: boolean; error: Error }) {
  const calls: string[] = [];
  const mutations: Mutation[] = [];
  const core = fs.fuse!;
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
  return { fs, calls, mutations };
}
