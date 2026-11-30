import type {CommandContext} from "safe-bash-contracts";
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
    const stat = await (entry.path ? context.fs.lstat(full, {signal: context.signal}) : Promise.reject()).catch(() => {
      context.signal.throwIfAborted();
      throw new Error(`stepping, cannot stat file: ${entry.path}`);
    });
    let data: SqlValue = null;
    if (stat.type === "file") data = await readFile(full);
    else if (stat.type === "symlink") {
      if (!context.fs.readlink) throw new Error("fsdir requires filesystem readlink support");
      const target = await context.fs.readlink(full, {signal: context.signal});
      accountInput(encoder.encode(target).byteLength);
      data = target;
    }
    const mode = stat.mode | (stat.type === "directory" ? 0o040000 : stat.type === "symlink" ? 0o120000 : stat.type === "character" ? 0o020000 : 0o100000);
    rows.push([base === undefined ? entry.path : entry.path.slice(base.length + 1), mode, Math.floor(stat.mtimeMs / 1000), data, entry.level]);
    if (stat.type === "directory") {
      const children = await context.fs.readdir(full, {signal: context.signal});
      checkRows(rows.length + pending.length + children.length);
      for (let i = children.length - 1; i >= 0; i--) {
        const name = children[i]!.name;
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
