import { shellValueByteLength } from "safe-bash-contracts/value";
import { matchesTag } from "./selectors.js";
import { parseTemplate, type Invocation } from "./arguments.js";
import type { MetadataTag } from "./png.js";
import { ResourceLimitError, type Resources } from "./resources.js";
import { escapeValue } from "./escaping.js";
import { encodeJsonScalar, encodePhpScalar, printable } from "./scalar.js";
import { exiftoolRegistry, stringMetadataTags } from "./registry.js";

export const xmlHeader = "<?xml version='1.0' encoding='UTF-8'?>\n<rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>\n";

export function textTagGroup(tag: Pick<MetadataTag, "group" | "fileGroup" | "document">, invocation: Invocation): string {
  if (invocation.groupFamily !== 1 && invocation.groupFamily !== 3 && invocation.groupFamily !== 8) return "";
  const group = invocation.groupFamily === 8 ? tag.fileGroup ?? "" : invocation.groupFamily === 3 ? (tag.document === undefined ? "Main" : "Doc" + tag.document) : tag.group;
  if (invocation.groupFamily === 8 && invocation.style === "values") return group + " ";
  const compact = invocation.style === "long" || invocation.groupFamily === 8 && invocation.style === "compact";
  return ("[" + group + "]").padEnd(compact ? 0 : 16) + (compact ? " " : "");
}

/** Sort selected references before print conversion so raw JSON values stay aligned. */
export function sortTags(tags: MetadataTag[], invocation: Invocation, resources: Resources): void {
  const grouped = invocation.groupFamily === 1 && invocation.tags.length === 0;
  if (invocation.sort === false || (!invocation.sort && !grouped)) return;
  resources.admit("work", tags.length);
  // Decorated keys, group map, sort scratch space and references are admitted
  // before allocation. Comparisons charge the lengths of the selected keys.
  resources.admit("retained", tags.length * 192);
  const groups = new Map<string, number>();
  const byName = (invocation.style !== "description" && invocation.style !== "long") || invocation.json || invocation.php || invocation.xml || invocation.csv;
  const entries = tags.map(tag => {
    resources.admit("work", tag.group.length + tag.name.length + 1);
    if (grouped && !groups.has(tag.group)) groups.set(tag.group, groups.size);
    const key = !invocation.sort ? "" : byName ? tag.name : tagDescription(tag.name, resources, tag.group, invocation.language);
    return { tag, key, group: grouped ? groups.get(tag.group)! : 0 };
  });
  entries.sort((a, b) => {
    resources.admit("work", a.key.length + b.key.length + a.tag.name.length + b.tag.name.length + 1);
    if (a.group !== b.group) return a.group - b.group;
    if (a.key !== b.key) return a.key < b.key ? -1 : 1;
    if (invocation.sort && !grouped && a.tag.name !== b.tag.name) return a.tag.name < b.tag.name ? -1 : 1;
    return 0;
  });
  for (let index = 0; index < tags.length; index++) tags[index] = entries[index]!.tag;
}

export function renderPresentation(file: string, tags: readonly MetadataTag[], invocation: Invocation, resources: Resources): string | { warning: string } {
  if (invocation.php) {
    resources.admit("work", tags.length + invocation.tags.length + 1);
    const extent = file.length + 32 + tags.reduce((sum, tag) => {
      resources.admit("work", tag.listValues?.length ?? 0);
      return sum + tag.name.length + tag.group.length + tag.value.length + 32
        + (tag.listValues?.reduce((size, value) => size + value.length + 16, 0) ?? 0);
    }, 0)
      + invocation.tags.reduce((sum, name) => sum + name.length + 32, 0);
    // Admit scans, escaping, keys, rows, both joins and final UTF-8 encoding
    // before allocation. The command charges actual output bytes once.
    resources.admit("work", extent * 16);
    resources.admit("decoded", extent * 8);
    resources.admit("retained", extent * 64);
    const entries = ['  "SourceFile" => ' + encodePhpScalar(file, true)];
    const names = new Set<string>(["SourceFile"]);
    const present = new Set(tags.map(tag => tag.name));
    for (const tag of tags) {
      const name = invocation.groupFamily === 1 ? tag.group + ":" + tag.name : tag.name;
      if (names.has(name)) continue;
      names.add(name);
      const quote = invocation.quoteScalars || stringMetadataTags.has(tag.name) || stringMetadataTags.has(tag.name.split("-")[0]!);
      const value = tag.listValues
        ? "Array(" + tag.listValues.map(item => encodePhpScalar(item, quote)).join(",") + ")"
        : encodePhpScalar(tag.value, quote);
      entries.push("  " + encodePhpScalar(name, true) + " => " + value);
    }
    if (invocation.missing) for (const name of invocation.tags) {
      if (present.has(name) || names.has(name) || invocation.excludedTags.has(name.toLowerCase())) continue;
      names.add(name);
      entries.push("  " + encodePhpScalar(name, true) + ' => "-"');
    }
    return "Array(\n" + entries.join(",\n") + "\n)";
  }
  if (invocation.tab && !invocation.tabular) {
    resources.admit("work", tags.length + invocation.tags.length);
    const extent = tags.reduce((sum, tag) => sum + tag.name.length * 2 + tag.group.length + tag.value.length + 64, 0)
      + invocation.tags.reduce((sum, name) => sum + name.length * 2 + 64, 0);
    // Reserve descriptions, scalar scans, rows, their join and UTF-8 encoding
    // before allocation. Explicit escapes additionally reserve their expansion.
    resources.admit("work", extent * 16);
    resources.admit("decoded", extent * 2);
    resources.admit("retained", extent * 32);
    resources.admit("output", extent * 3);
    const valuesOnly = invocation.style === "compact" || invocation.style === "values";
    const rows: string[] = [];
    const row = (name: string, value: string, group?: string, id?: number): void => {
      const text = invocation.escapeC ? escapeValue(value, "c", resources) : printable(value, { ...resources.limits, signal: resources.signal });
      if (valuesOnly) { rows.push(text); return; }
      const label = invocation.style === "description" ? tagDescription(name, resources, group, invocation.language) : name;
      rows.push((invocation.groupFamily === 1 ? (group ?? "Unknown") + "\t" : "")
        + (invocation.tagIds === undefined ? "" : (id === undefined ? "-" : invocation.tagIds === "hex" ? "0x" + id.toString(16).padStart(4, "0") : String(id)) + "\t")
        + label + "\t" + text);
    };
    for (const tag of tags) row(tag.name, tag.value, tag.group, tag.id);
    if (invocation.missing) {
      const present = new Set(tags.map(tag => tag.name));
      for (const name of invocation.tags) {
        if (!invocation.excludedTags.has(name.toLowerCase()) && !present.has(name)) row(name, "-");
      }
    }
    return rows.length ? rows.join(valuesOnly ? "\t" : "\n") + "\n" : "";
  }
  if (invocation.html) {
    resources.admit("work", tags.length + invocation.tags.length);
    const extent = tags.reduce((sum, tag) => sum + tag.name.length * 2 + tag.group.length + tag.value.length + 64, 0)
      + invocation.tags.reduce((sum, name) => sum + name.length * 2 + 64, 0) + 17;
    // Admit worst-case entities, row storage, the final join and encoding before
    // scanning/allocating escaped text. Limits are cumulative across all files.
    resources.admit("work", extent * 32);
    resources.admit("decoded", extent * 20);
    resources.admit("retained", extent * 96);
    resources.admit("output", extent * 10);
    const html = (value: string): string => {
      const escaped = escapeValue(value, "html", resources);
      return invocation.escapeC ? escapeValue(escaped, "c", resources) : printable(escaped, { ...resources.limits, signal: resources.signal });
    };
    const rows = ["<table>\n"];
    const row = (name: string, value: string, group?: string, id?: number): void => {
      const label = invocation.style === "description" ? tagDescription(name, resources, group, invocation.language) : name;
      rows.push("<tr>" + (invocation.groupFamily === 1 ? "<td>" + html(group ?? "") + "</td>" : "")
        + (invocation.tagIds === undefined ? "" : "<td>" + (id === undefined ? "-" : invocation.tagIds === "hex" ? "0x" + id.toString(16).padStart(4, "0") : String(id)) + "</td>")
        + (invocation.style === "description" || invocation.style === "short" ? "<td>" + html(label) + "</td>" : "")
        + "<td>" + html(value) + "</td></tr>\n");
    };
    for (const tag of tags) row(tag.name, tag.value, tag.group, tag.id);
    if (invocation.missing) {
      const present = new Set(tags.map(tag => tag.name));
      for (const name of invocation.tags) {
        if (!invocation.excludedTags.has(name.toLowerCase()) && !present.has(name)) row(name, "-");
      }
    }
    rows.push("</table>\n");
    return rows.join("");
  }
  if (invocation.argFormat) {
    resources.admit("work", tags.length + invocation.tags.length);
    const extent = tags.reduce((sum, tag) => sum + tag.name.length + tag.group.length + tag.value.length + 5, 0)
      + (invocation.missing ? invocation.tags.reduce((sum, name) => sum + name.length + 5, 0) : 0);
    // Reserve scalar scans, qualification, all lines, their join and UTF-8
    // encoding before constructing output. Punctuation needs no escaping.
    resources.admit("work", extent * (8 + invocation.valueConvTags.length) + invocation.tags.length * tags.length);
    resources.admit("decoded", extent * 2);
    resources.admit("retained", extent * 16 + (tags.length + invocation.tags.length) * 64);
    resources.admit("output", extent * 3);
    const lines = tags.map(tag => {
      const group = invocation.groupFamily === 1 ? tag.group + ":" : "";
      const qualifier = tag.numeric ? "#" : "";
      return "-" + group + tag.name + qualifier + "=" + (invocation.escapeC ? escapeValue(tag.value, "c", resources) : printable(tag.value, { ...resources.limits, signal: resources.signal })) + "\n";
    });
    if (invocation.missing) {
      for (const [index, name] of invocation.tags.entries()) {
        if (invocation.excludedTags.has(name.toLowerCase()) || tags.some(tag => tag.name === name)) continue;
        const qualifier = invocation.valueConvTags.includes(index) ? "#" : "";
        lines.push("-" + name + qualifier + "=-\n");
      }
    }
    return lines.join("");
  }
  const xmlLists = invocation.xml && (invocation.style === "description" || invocation.style === "long");
  const extent = file.length + tags.reduce((sum, tag) => {
    const items = xmlLists ? tag.listValues : undefined;
    resources.admit("work", items?.length ?? 0);
    return sum + tag.name.length + tag.value.length + 128
      + (items?.reduce((size, value) => size + value.length + 32, 0) ?? 0);
  }, 0) + (invocation.template?.length ?? 0) + 512;
  resources.admit("work", extent * 16);
  resources.admit("retained", extent * 96);
  const text = (value: string): string => invocation.escapeC ? escapeValue(value, "c", resources) : printable(value, { ...resources.limits, signal: resources.signal });
  const xml = (value: string): string => {
    const escapes: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&apos;", '"': "&quot;" };
    // XML 1.0 permits TAB, LF, CR and DEL. Keep these and stored spaces;
    // CleanXML in ExifTool replaces illegal C0 controls with dots.
    if (invocation.escape === "html") value = escapeValue(value, "html", resources);
    return Array.from(value, character => {
      const code = character.codePointAt(0)!;
      if (code < 32 && code !== 9 && code !== 10 && code !== 13) return ".";
      if ((code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff) return "\uFFFD";
      return invocation.escape === "html" ? character : escapes[character] ?? character;
    }).join("");
  };
  if (invocation.xml) {
    const groups = [...new Set(tags.map(tag => tag.group))];
    if (!groups.length) groups.push("PNG");
    const namespaces = groups.map(group => {
      const family = group.startsWith("XMP-") ? "XMP"
        : ["IFD0", "IFD1", "ExifIFD", "GPS", "InteropIFD"].includes(group) ? "EXIF"
        : group === "System" ? "File" : group;
      return "  xmlns:" + group + "='http://ns.exiftool.org/" + family + "/" + group + "/1.0/'";
    }).join("\n");
    const parts = ["\n<rdf:Description rdf:about='", xml(file), "'\n  xmlns:et='http://ns.exiftool.org/1.0/' et:toolkit='Image::ExifTool ", exiftoolRegistry.source.version, "'\n", namespaces, ">\n"];
    for (const tag of tags) {
      parts.push(" <", tag.group, ":", tag.name, ">");
      if (xmlLists && tag.listValues && tag.listValues.length > 1) {
        parts.push("\n  <rdf:Bag>\n");
        for (const value of tag.listValues) parts.push("   <rdf:li>", xml(value), "</rdf:li>\n");
        parts.push("  </rdf:Bag>\n ");
      } else parts.push(xml(tag.value));
      parts.push("</", tag.group, ":", tag.name, ">\n");
    }
    parts.push("</rdf:Description>\n");
    const length = parts.reduce((sum, part) => sum + part.length, 0);
    // Reserve escaped output, both joins and UTF-8 encoding before assembling.
    resources.admit("output", length * 3);
    resources.admit("retained", length * 9);
    resources.admit("work", length * 2);
    return parts.join("");
  }
  if (invocation.template !== undefined) {
    const parts = parseTemplate(invocation.template, invocation.userParams);
    const result: string[] = [];
    let outputBytes = 1;
    for (const part of parts) {
      resources.admit("work", tags.length * 32);
      const selected = part.literal ?? tags.find(tag => part.tag !== undefined && matchesTag(part.tag, tag, resources))?.value;
      if (selected === undefined && !invocation.missing && !invocation.ignoreMinorErrors) {
        if (invocation.quiet >= 2) return "";
        const prefix = "Warning: [Minor] Tag '", suffix = "' not defined - ";
        const length = prefix.length + part.tag!.length + suffix.length + file.length + 1;
        resources.admit("work", length * 2);
        resources.admit("retained", length * 2 + 64);
        const bytes = prefix.length + shellValueByteLength(part.tag!) + suffix.length + shellValueByteLength(file) + 1;
        if (bytes > resources.limits.maxOutputBytes - resources.usage.output) throw new ResourceLimitError("ExifTool output budget exceeded");
        return { warning: prefix + part.tag + suffix + file + "\n" };
      }
      const value = selected ?? (invocation.missing ? "-" : "");
      resources.admit("retained", value.length * 8 + 64);
      resources.admit("work", value.length * 4);
      outputBytes += shellValueByteLength(value);
      if (outputBytes > resources.limits.maxOutputBytes - resources.usage.output) throw new ResourceLimitError("ExifTool output budget exceeded");
      result.push(part.literal !== undefined ? value : text(value));
    }
    return result.join("") + "\n";
  }
  const names = invocation.tags.length ? invocation.tags.filter(name => !invocation.excludedTags.has(name.toLowerCase())) : tags.map(tag => tag.name);
  resources.admit("work", names.length * tags.length * 32);
  return names.map(name => text(tags.find(tag => tag.name === name)?.value ?? "-")).join("\t") + "\n";
}

/** ExifTool 13.59 MakeDescription, plus explicit descriptions in admitted tables. */
export function tagDescription(name: string, resources: Resources, group?: string, language?: Invocation["language"]): string {
  resources.admit("work", name.length * 8 + 64);
  resources.admit("retained", name.length * 8 + 128);
  if (language === "fr") {
    if (name === "ISO") return "Sensibilité ISO";
    if (name === "Artist") return "Artiste";
  }
  const descriptions: Readonly<Record<string, string>> = {
    WebP_Flags: "WebP Flags",
    Model: "Camera Model Name", DateTimeOriginal: "Date/Time Original",
    InteropIndex: "Interoperability Index", InteropVersion: "Interoperability Version",
    ISOSpeedLatitudeyyy: "ISO Speed Latitude yyy", ISOSpeedLatitudezzz: "ISO Speed Latitude zzz",
  };
  if (group !== undefined && Object.hasOwn(descriptions, name)) return descriptions[name]!;
  if (name === "FlashExposureComp" && group === "Nikon") return "Flash Exposure Compensation";
  let result = "";
  for (let index = 0; index < name.length; index++) {
    const current = name[index]!, previous = name[index - 1] ?? "", next = name[index + 1] ?? "";
    const upper = current >= "A" && current <= "Z";
    if ((previous >= "a" && previous <= "z" && (upper || current >= "0" && current <= "9")) ||
        (previous >= "A" && previous <= "Z" && upper && next >= "a" && next <= "z") ||
        (previous >= "0" && previous <= "9" && upper && next !== "" && next !== "_")) result += " ";
    result += current === "_" ? " " : index === 0 ? current.toUpperCase() : current;
  }
  return result;
}

/** JSON tag values retain their scalar/list policy with IDs or long descriptions. */
export function encodeJsonTagValue(tag: MetadataTag, invocation: Invocation, resources: Resources, unconverted = tag.value): string {
  let structured: string | undefined;
  if (tag.structValue) {
    // The admitted XMP structure contains string fields, including numeric-looking text.
    let extent = 32;
    for (const name in tag.structValue) {
      resources.admit("work", 1);
      extent += name.length + tag.structValue[name]!.length + 16;
    }
    resources.admit("work", extent * 16);
    resources.admit("retained", extent * 32);
    resources.admit("output", extent * 6);
    const options = { ...resources.limits, signal: resources.signal, quoteScalars: true };
    structured = "{\n" + Object.entries(tag.structValue).map(([name, value]) =>
      "    " + encodeJsonScalar(name, options) + ": " + encodeJsonScalar(value, options)).join(",\n") + "\n  }";
  }
  if (invocation.tagIds !== undefined || invocation.long) {
    resources.admit("work", tag.listValues?.length ?? 0);
    const extent = tag.rawName.length + tag.name.length * 2 + tag.value.length + (invocation.long ? unconverted.length : 0) + (tag.listValues?.reduce((sum, value) => sum + value.length + 4, 0) ?? 0) + 64;
    // Include descriptions, ID conversion, scalar escaping, the wrapper and UTF-8
    // expansion before allocating any of the encoded strings.
    resources.admit("work", extent * 16);
    resources.admit("decoded", extent * 2);
    resources.admit("retained", extent * 32);
    resources.admit("output", extent * 6);
  }
  const options = { ...resources.limits, signal: resources.signal, quoteScalars: invocation.quoteScalars };
  const value = structured ?? (tag.listValues
    ? "[" + tag.listValues.map(value => encodeJsonScalar(value, options)).join(",") + "]"
    : encodeJsonScalar(tag.value, options));
  if (invocation.tagIds === undefined && !invocation.long) return value;
  const fields: string[] = [];
  if (invocation.tagIds !== undefined) {
    const id = tag.id === undefined ? tag.rawName : invocation.tagIds === "hex" ? "0x" + tag.id.toString(16).padStart(4, "0") : String(tag.id);
    fields.push('"id": ' + encodeJsonScalar(id, options));
  }
  if (invocation.long) fields.push('"desc": ' + encodeJsonScalar(tagDescription(tag.name, resources, tag.group, invocation.language), { ...options, quoteScalars: true }));
  fields.push('"val": ' + value);
  if (invocation.long) {
    if (invocation.escape) unconverted = escapeValue(unconverted, invocation.escape, resources);
    if (unconverted !== tag.value) fields.push('"num": ' + encodeJsonScalar(unconverted, options));
  }
  return "{" + fields.join(", ") + "}";
}

/** Shared plain-text labels for present and missing tags in both execution paths. */
export function textTagLabel(name: string, invocation: Invocation, resources: Resources, group?: string): string {
  if (invocation.style === "values") return "";
  if (invocation.style === "compact") return name + ": ";
  const label = invocation.style === "short" ? name : tagDescription(name, resources, group, invocation.language);
  return invocation.style === "long" ? label + "\n      " : label.padEnd(32) + ": ";
}

export function textTagId(tag: MetadataTag, invocation: Invocation, resources: Resources): string {
  if (invocation.tagIds === undefined) return "";
  resources.admit("work", 64);
  resources.admit("decoded", 32);
  resources.admit("retained", 128);
  resources.admit("output", 32);
  const id = tag.id === undefined ? "-" : invocation.tagIds === "hex" ? "0x" + tag.id.toString(16).padStart(4, "0") : String(tag.id);
  return (invocation.style === "description" || invocation.style === "short" ? id.padStart(invocation.tagIds === "decimal" ? 5 : 6) : id) + " ";
}
