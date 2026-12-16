import { Budget, ToolError } from "safe-bash-diff-engine/shared";
import { decodeHeaderPath, safeTarget } from "./patch-path.js";
import type { IndexedUnifiedCursor } from "./unified.js";

export interface GitHeader {
  oldPath: string;
  newPath: string;
  oldMode?: number | undefined;
  newMode?: number | undefined;
  operation?: "rename" | "copy";
}

/** Git quotes each pathname independently; unquoted pathnames can contain spaces. */
function paths(text: string): [string, string] {
  let end = -1;
  if (text.startsWith('"')) {
    for (let index = 1; index < text.length; index++) {
      if (text[index] === "\\") index++;
      else if (text[index] === '"') { end = index + 1; break; }
    }
  } else {
    end = text.indexOf(' "');
    if (end < 0) end = text.indexOf(" b/");
    if (end < 0) end = text.indexOf(" ");
  }
  if (end < 0 || text[end] !== " ") throw new ToolError("malformed Git filename header");
  const oldPath = decodeHeaderPath(text.slice(0, end));
  const newPath = decodeHeaderPath(text.slice(end + 1));
  safeTarget(oldPath, 0); safeTarget(newPath, 0);
  return [oldPath, newPath];
}

export async function gitHeader(cursor: IndexedUnifiedCursor, budget: Budget): Promise<GitHeader> {
  const [oldPath, newPath] = paths((await cursor.input.read(cursor.index++))!.slice(11));
  const result: GitHeader = { oldPath, newPath };
  let from: string | undefined, to: string | undefined;
  const seen = new Set<string>();
  while (cursor.index < cursor.input.length) {
    const line = (await cursor.input.read(cursor.index))!;
    const prefix = ["old mode ", "new mode ", "new file mode ", "deleted file mode ", "rename from ", "rename to ", "copy from ", "copy to ", "similarity index ", "dissimilarity index ", "index "].find(prefix => line.startsWith(prefix));
    if (!prefix) break;
    budget.step();
    { const checkpoint = budget.checkpoint(); if (checkpoint) await checkpoint; }
    if (seen.has(prefix)) throw new ToolError("duplicate Git metadata");
    seen.add(prefix);
    const value = line.slice(prefix.length);
    if (prefix.includes("mode ")) {
      if (value !== "100644" && value !== "100755") throw new ToolError("unsupported Git file mode");
      const key = prefix === "old mode " || prefix === "deleted file mode " ? "oldMode" : "newMode";
      if (result[key] !== undefined) throw new ToolError("conflicting Git modes");
      result[key] = parseInt(value, 8) & 0o777;
      if (prefix === "new file mode ") result.oldPath = "/dev/null";
      if (prefix === "deleted file mode ") result.newPath = "/dev/null";
    } else if (prefix.startsWith("rename ") || prefix.startsWith("copy ")) {
      const operation = prefix.startsWith("rename ") ? "rename" : "copy";
      if (result.operation && result.operation !== operation) throw new ToolError("conflicting Git operations");
      result.operation = operation;
      const name = decodeHeaderPath(value);
      safeTarget(name, 0);
      if (prefix.endsWith("from ")) from = name; else to = name;
    } else if (prefix === "index ") {
      const [hashes, mode, ...extra] = value.split(" ");
      const pair = hashes!.split("..");
      if (extra.length || pair.length !== 2 || pair.some(hash => !hash || [...hash].some(c => !"0123456789abcdef".includes(c)))
        || mode !== undefined && mode !== "100644" && mode !== "100755") throw new ToolError("invalid Git index metadata");
    } else {
      const digits = value.slice(0, -1);
      if (!value.endsWith("%") || !digits || [...digits].some(c => c < "0" || c > "9") || Number(digits) > 100) throw new ToolError("invalid Git similarity index");
    }
    cursor.index++;
  }
  if (result.operation) {
    if (from === undefined || to === undefined || !oldPath.endsWith(`/${from}`) || !newPath.endsWith(`/${to}`)
      || result.oldPath === "/dev/null" || result.newPath === "/dev/null") throw new ToolError("inconsistent Git rename/copy filenames");
  }
  if (seen.has("old mode ") !== seen.has("new mode ")) throw new ToolError("incomplete Git mode change");
  return result;
}
