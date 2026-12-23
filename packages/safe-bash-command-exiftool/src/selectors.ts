import { metadataTagName } from "./registry.js";
import type { MetadataTag } from "./png.js";
import type { Resources } from "./resources.js";

/** ExifTool tag globs, without regular expressions or executable selectors. */
export function selectorName(input: string, userParams?: ReadonlyMap<string, string>): string | undefined {
  const parts = input.split(":");
  if (parts.length > 2 || parts.some(part => !part)) return undefined;
  for (const part of parts) for (const char of part) {
    if (!(char >= "a" && char <= "z" || char >= "A" && char <= "Z" || char >= "0" && char <= "9" || "_-*?".includes(char))) return undefined;
  }
  const name = parts.at(-1)!;
  const known = metadataTagName(name);
  // Custom Office property names are discovered from the document.
  if (!known && !userParams?.has(name.toLowerCase() + "#") && !(parts.length === 2 && parts[0]!.toLowerCase() === "xml") && name.toLowerCase() !== "all" && !name.includes("*") && !name.includes("?") && name !== "MissingTag") return undefined;
  return (parts.length === 2 ? parts[0] + ":" : "") + (known ?? name);
}

function glob(pattern: string, value: string): boolean {
  let p = 0, v = 0, star = -1, retry = 0;
  while (v < value.length) {
    if (pattern[p] === "?" || pattern[p] === value[v]) { p++; v++; }
    else if (pattern[p] === "*") { star = p++; retry = v; }
    else if (star >= 0) { p = star + 1; v = ++retry; }
    else return false;
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}

export function matchesTag(selector: string, tag: Pick<MetadataTag, "name" | "group" | "fileGroup" | "document">, resources: Resources): boolean {
  if (!selector.includes(":") && !selector.includes("*") && !selector.includes("?") && selector.toLowerCase() !== "all") return selector.toLowerCase() === tag.name.toLowerCase();
  resources.admit("work", (selector.length + 1) * (tag.name.length + tag.group.length + 16));
  resources.admit("retained", (selector.length + tag.name.length + tag.group.length) * 4 + 128);
  const parts = selector.toLowerCase().split(":");
  const name = parts.at(-1)!;
  if (name !== "all" && !glob(name, tag.name.toLowerCase())) return false;
  if (parts.length === 1) return true;
  if (tag.fileGroup && parts[0] === tag.fileGroup.toLowerCase()) return true;
  const group = tag.group.toLowerCase();
  const family = group.startsWith("xmp-") ? "xmp"
    : ["ifd0", "ifd1", "exififd", "gps", "interopifd"].includes(group) ? "exif"
    : group === "system" ? "file" : group;
  return parts[0] === (tag.document === undefined ? "main" : "doc" + tag.document) || parts[0] === "all" || glob(parts[0]!, group) || glob(parts[0]!, family);
}
