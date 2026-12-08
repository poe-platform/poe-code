import {FsError} from "@poe-code/safe-fs/contracts";
import type {CommandContext} from "safe-bash-contracts";
import {readFuseDirectory, readlinkFusePath, statFusePath} from "@poe-code/safe-fs/core";
import type {SqlValue} from "./engine.js";

export async function readFsdir(
  context: CommandContext,
  path: string,
  base: string | undefined,
  readFile: (path: string) => Promise<Uint8Array>,
  accountInput: (bytes: number) => void,
  checkRows: (rows: number) => void
): Promise<SqlValue[][]> {
  const root = base === undefined ? path : `${base}/${path}`;
  const pending = [{path: root, level: 1}];
  const rows: SqlValue[][] = [];
  const encoder = new TextEncoder();
  accountInput(encoder.encode(root).byteLength + 32);
  while (pending.length) {
    context.signal.throwIfAborted();
    const entry = pending.pop()!;
    checkRows(rows.length + pending.length + 1);
    const full = entry.path.startsWith("/") ? entry.path : `${context.cwd}/${entry.path}`;
    const stat = await (entry.path ? statFusePath(context.fs, full, {signal: context.signal, followFinal: false}) : Promise.reject()).catch(() => {
      context.signal.throwIfAborted();
      throw new Error(`stepping, cannot stat file: ${entry.path}`);
    });
    let data: SqlValue = null;
    if (stat.type === "file") data = await readFile(full);
    else if (stat.type === "symlink") {
      const target = await readlinkFusePath(context.fs, full, {signal: context.signal});
      accountInput(encoder.encode(target).byteLength);
      data = target;
    }
    if (stat.mode === undefined || stat.mtimeNs === undefined) throw new Error('fsdir requires mode and modification metadata');
    const mode = stat.mode | (stat.type === "directory" ? 0o040000 : stat.type === "symlink" ? 0o120000 : stat.type === "character" ? 0o020000 : 0o100000);
    const seconds = stat.mtimeNs / 1000000000n - (stat.mtimeNs < 0n && stat.mtimeNs % 1000000000n !== 0n ? 1n : 0n);
    rows.push([base === undefined ? entry.path : entry.path.slice(base.length + 1), mode, seconds, data, entry.level]);
    if (stat.type === "directory") {
      const children = await readFuseDirectory(context.fs, full, {signal: context.signal});
      checkRows(rows.length + pending.length + children.length);
      for (let i = children.length - 1; i >= 0; i--) {
        let name: string;
        try { name = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(children[i]!.name); }
        catch { throw new FsError("ENOTSUP", {syscall: "readdir", path: full, message: "Directory entry is not valid UTF-8"}); }
        if (name !== "." && name !== "..") {
          const path = `${entry.path}/${name}`;
          accountInput(encoder.encode(path).byteLength + 32);
          pending.push({path, level: entry.level + 1});
        }
      }
    }
  }
  return rows;
}
