import { resolvePath } from "safe-bash-contracts";
import { PatchError, Work } from "./shared.js";

export interface ChangeLine<T = string> { readonly kind: " " | "+" | "-"; readonly text: T; }
export interface Hunk<T = string> { readonly anchors: T[]; readonly lines: ChangeLine<T>[]; eof: boolean; }
export interface PatchFile<T = string> {
  readonly kind: "add" | "delete" | "update";
  readonly path: string;
  readonly label: string;
  readonly destination?: string;
  readonly destinationLabel?: string;
  readonly added: T[];
  readonly hunks: Hunk<T>[];
}

export interface StoredItems<T> extends AsyncIterable<T> {
  readonly length: number;
  push(value: T): Promise<void>;
}
export type PatchItems<T> = T[] | StoredItems<T>;
export interface ParsedHunk<T> { readonly anchors: PatchItems<T>; readonly lines: PatchItems<ChangeLine<T>>; eof: boolean }
export interface ParsedFile<T> extends Omit<PatchFile<T>, "added" | "hunks"> {
  readonly added: PatchItems<T>;
  readonly hunks: PatchItems<ParsedHunk<T>>;
}
export interface PatchCollections<T> {
  texts(): PatchItems<T>;
  lines(): PatchItems<ChangeLine<T>>;
  hunks(): PatchItems<ParsedHunk<T>>;
}

async function patchLines(text: string, work: Work): Promise<string[]> {
  const lines: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    if (work.due) await work.checkpoint();
    work.step();
    if (text[index] === "\n") {
      work.count("maxLines", 1);
      lines.push(await work.slice(text, start, text[index - 1] === "\r" ? index - 1 : index));
      start = index + 1;
    }
  }
  await work.checkpoint();
  if (start < text.length) { work.count("maxLines", 1); lines.push(await work.slice(text, start)); }
  await work.checkpoint();
  return lines;
}

export async function targetPath(value: string, work: Work): Promise<string> {
  await work.utf8(value, work.limits.maxPathBytes, 2);
  let components = 0;
  let start = 0;
  for (let index = 0; index <= value.length; index++) {
    if (work.due) await work.checkpoint();
    work.step();
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) throw new PatchError("control character in path", 2);
    if (index === value.length || value[index] === "/") {
      if (index > start) {
        if (++components > work.limits.maxPathComponents) throw new PatchError("maxPathComponents limit exceeded");
        if (value.slice(start, index) === "..") throw new PatchError("parent traversal is unsupported", 2);
      }
      start = index + 1;
    }
  }
  if (!value || value.endsWith("/") || value.split("/").at(-1) === ".") throw new PatchError("path names a directory", 2);
  const absolute = resolvePath(work.cwd, value);
  await work.utf8(absolute, work.limits.maxPathBytes, 2);
  if (absolute === "/") throw new PatchError("root target is unsupported", 2);
  if (absolute.split("/").length - 1 > work.limits.maxPathComponents) throw new PatchError("maxPathComponents limit exceeded");
  return absolute;
}

export async function parse(text: string, work: Work): Promise<PatchFile[]> {
  await work.utf8(work.cwd, work.limits.maxPathBytes, 2);
  if (!work.cwd.startsWith("/") || work.cwd.includes("\0")) throw new PatchError("cwd must be an absolute virtual path", 2);
  await work.charge(text.length);
  const lines = await patchLines(text.trim(), work);
  return parseRecords({ length: lines.length, async get(index, trim) {
    let line = lines[index]!;
    if (trim) {
      await work.charge(line.length);
      line = trim === "both" ? line.trim() : line.trimEnd();
    }
    return { prefix: line.slice(0, 32), size: line.length, slice: offset => line.slice(offset), async read(offset) { return work.slice(line, offset); }, async isBlank() { return line.trim().length === 0; } };
  } }, work) as Promise<PatchFile[]>;
}

export interface PatchRecord<T> {
  readonly prefix: string;
  readonly size: number;
  slice(offset: number): T;
  read(offset: number): Promise<string>;
  isBlank(): Promise<boolean>;
}

export async function parseRecords<T>(lines: { readonly length: number; get(index: number, trim?: "both" | "end"): Promise<PatchRecord<T>> }, work: Work, collections?: PatchCollections<T>): Promise<ParsedFile<T>[]> {
  let first = 0, last = lines.length - 1;
  if (lines.length >= 4 && ["<<EOF", "<<'EOF'", '<<"EOF"'].includes((await lines.get(first)).prefix)) {
    const closing = await lines.get(last);
    if (closing.size >= 3 && await closing.read(closing.size - 3) === "EOF") { first++; last--; }
  }
  if (first >= last || (await lines.get(first, "both")).prefix !== "*** Begin Patch" || (await lines.get(last, "both")).prefix !== "*** End Patch") throw new PatchError("expected Begin Patch and End Patch envelope");
  const files: ParsedFile<T>[] = [];
  let index = first + 1;
  if (index < last) {
    const preamble = await lines.get(index, "both");
    if (preamble.prefix.startsWith("*** Environment ID:")) {
      if (preamble.size === 19) throw new PatchError("environment_id cannot be empty");
      // Metadata is accepted; the caller's VFS remains the only environment.
      index++;
    }
  }
  while (index < last) {
    work.count("maxFiles", 1);
    const header = await lines.get(index++, "both");
    let kind: PatchFile["kind"];
    let label: string;
    if (header.prefix.startsWith("*** Add File: ")) { kind = "add"; label = await header.read(14); }
    else if (header.prefix.startsWith("*** Delete File: ")) { kind = "delete"; label = await header.read(17); }
    else if (header.prefix.startsWith("*** Update File: ")) { kind = "update"; label = await header.read(17); }
    else throw new PatchError(`invalid file header at patch line ${index}`);
    const path = await targetPath(label, work);
    let destination: string | undefined;
    let destinationLabel: string | undefined;
    if (kind === "update" && index < last && (await lines.get(index, "end")).prefix.startsWith("*** Move to: ")) {
      destinationLabel = await (await lines.get(index++, "end")).read(13);
      destination = await targetPath(destinationLabel, work);
    }
    const added = collections?.texts() ?? [];
    const hunks = collections?.hunks() ?? [];
    let current: ParsedHunk<T> | undefined;
    while (index < last) {
      const line = await lines.get(index);
      await work.charge(line.size + 1);
      // Update body indentation is data. Only its directive endings are trimmed.
      let directive = line;
      if (kind === "update" ? line.prefix.startsWith("***") || line.prefix.startsWith("@@") : !line.prefix.startsWith("+")) {
        directive = await lines.get(index, kind === "update" ? "end" : "both");
      }
      if (directive.prefix.startsWith("*** Add File: ") || directive.prefix.startsWith("*** Delete File: ") || directive.prefix.startsWith("*** Update File: ")) break;
      if (kind === "add") {
        if (!line.prefix.startsWith("+")) throw new PatchError(`invalid Add body at patch line ${index + 1}`);
        await added.push(line.slice(1));
      } else if (kind === "delete") throw new PatchError("Delete cannot have a body");
      else if (directive.prefix === "@@" || directive.prefix.startsWith("@@ ")) {
        const named = directive.prefix.startsWith("@@ ");
        if (current && current.lines.length === 0) {
          if (!named || current.anchors.length === 0) throw new PatchError("empty update hunk");
        } else {
          work.count("maxHunks", 1);
          if (current) await hunks.push(current);
          current = { anchors: collections?.texts() ?? [], lines: collections?.lines() ?? [], eof: false };
        }
        if (named) await current.anchors.push(directive.slice(3));
      } else if (current?.eof) {
        if (!await line.isBlank()) throw new PatchError("expected a new hunk after EOF");
      } else if (directive.prefix === "*** End of File") {
        if (!current?.lines.length) throw new PatchError("EOF requires a nonempty hunk");
        current.eof = true;
      } else {
        const prefix = line.prefix === "" ? " " : line.prefix[0];
        if (prefix !== " " && prefix !== "+" && prefix !== "-") throw new PatchError(`invalid hunk line ${index + 1}`);
        if (!current) {
          work.count("maxHunks", 1);
          current = { anchors: collections?.texts() ?? [], lines: collections?.lines() ?? [], eof: false };
        }
        await current.lines.push({ kind: prefix, text: line.slice(1) });
      }
      index++;
    }
    if (current) await hunks.push(current);
    if (kind === "update" && (hunks.length === 0 ? destination === undefined : !current?.lines.length)) throw new PatchError("Update requires a nonempty hunk");
    files.push({ kind, path, label, added, hunks, ...(destination === undefined ? {} : { destination, destinationLabel: destinationLabel! }) });
  }
  if (!files.length) throw new PatchError("patch contains no file operations");
  return files;
}
