import { parseTemplate, type Invocation } from "./arguments.js";
import type { MetadataTag } from "./png.js";
import type { Resources } from "./resources.js";
import { printable } from "./scalar.js";
import { exiftoolRegistry } from "./registry.js";

export const xmlHeader = "<?xml version='1.0' encoding='UTF-8'?>\n<rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>\n";

export function renderPresentation(file: string, tags: readonly MetadataTag[], invocation: Invocation, resources: Resources): string {
  const extent = file.length + tags.reduce((sum, tag) => sum + tag.name.length + tag.value.length + 128, 0) + (invocation.template?.length ?? 0) + 512;
  resources.admit("work", extent * 16);
  resources.admit("retained", extent * 96);
  const text = (value: string): string => printable(value, { ...resources.limits, signal: resources.signal });
  const xml = (value: string): string => {
    const escapes: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&apos;", '"': "&quot;" };
    // XML 1.0 permits TAB, LF, CR and DEL. Keep these and stored spaces;
    // CleanXML in ExifTool replaces illegal C0 controls with dots.
    return Array.from(value, character => {
      const code = character.codePointAt(0)!;
      if (code < 32 && code !== 9 && code !== 10 && code !== 13) return ".";
      if ((code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff) return "\uFFFD";
      return escapes[character] ?? character;
    }).join("");
  };
  if (invocation.xml) {
    const groups = [...new Set(tags.map(tag => tag.group))];
    if (!groups.length) groups.push("PNG");
    const namespaces = groups.map(group => "  xmlns:" + group + "='http://ns.exiftool.org/" + (group === "System" ? "File" : group) + "/" + group + "/1.0/'").join("\n");
    const parts = ["\n<rdf:Description rdf:about='", xml(file), "'\n  xmlns:et='http://ns.exiftool.org/1.0/' et:toolkit='Image::ExifTool ", exiftoolRegistry.source.version, "'\n", namespaces, ">\n"];
    for (const tag of tags) parts.push(" <", tag.group, ":", tag.name, ">", xml(tag.value), "</", tag.group, ":", tag.name, ">\n");
    parts.push("</rdf:Description>\n");
    const length = parts.reduce((sum, part) => sum + part.length, 0);
    // Reserve escaped output, both joins and UTF-8 encoding before assembling.
    resources.admit("output", length * 3);
    resources.admit("retained", length * 9);
    resources.admit("work", length * 2);
    return parts.join("");
  }
  if (invocation.template !== undefined) {
    const parts = parseTemplate(invocation.template);
    const result: string[] = [];
    for (const part of parts) {
      resources.admit("work", tags.length * 32);
      const value = part.literal ?? tags.find(tag => tag.name === part.tag)?.value ?? "-";
      resources.admit("retained", value.length * 8 + 64);
      resources.admit("work", value.length * 4);
      result.push(part.literal !== undefined ? value : text(value));
    }
    return result.join("") + "\n";
  }
  const names = invocation.tags.length ? invocation.tags.filter(name => !invocation.excludedTags.has(name.toLowerCase())) : tags.map(tag => tag.name);
  resources.admit("work", names.length * tags.length * 32);
  return names.map(name => text(tags.find(tag => tag.name === name)?.value ?? "-")).join("\t") + "\n";
}
