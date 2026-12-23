import type { Resources } from "./resources.js";

/** Literal VFS resolution with scratch admission before splitting components. */
export function virtualPath(cwd: string, input: string, resources: Resources): string {
  if (input.includes("\0") || input === "-") throw new Error("Invalid or unsupported ExifTool file path");
  const extent = input.length + (input.startsWith("/") ? 0 : cwd.length + 1);
  // Includes separator-only and dot-only inputs with short normalized results.
  resources.admit("decoded", extent * 2);
  resources.admit("retained", extent * 32 + 256);
  resources.admit("work", extent * 24 + 16);
  const parts: string[] = [];
  for (const part of (input.startsWith("/") ? input : cwd + "/" + input).split("/")) {
    if (part === "..") parts.pop(); else if (part && part !== ".") parts.push(part);
  }
  return "/" + parts.join("/");
}

/** Filename substitutions only; no tag expressions or host path access. */
export function outputPath(format: string, file: string, copy: number, resources: Resources, sequence = { file: 0, directory: 0 }, tagName?: string, extension = "txt"): { path: string; numbered: boolean } {
  resources.admit("work", format.length + file.length);
  resources.admit("retained", (format.length + file.length) * 4);
  const slash = file.lastIndexOf("/");
  const directory = file.slice(0, slash + 1);
  const name = file.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  const values: Readonly<Record<string, string>> = { d: directory, D: directory.slice(0, -1), f: dot < 0 ? name : name.slice(0, dot), F: name, e: dot < 0 ? "" : name.slice(dot + 1), E: dot < 0 ? "" : name.slice(dot), ...(tagName === undefined ? {} : { t: tagName, s: extension }) };
  let path = "", numbered = false;
  for (let index = 0; index < format.length; index++) {
    resources.admit("work", 1);
    if (format[index] !== "%") { path += format[index]; continue; }
    if (format[++index] === "%") { path += "%"; continue; }
    const sign = format[index] === "-" || format[index] === "+" ? format[index++] : "";
    let widthText = "", offsetText = "";
    while (format[index]! >= "0" && format[index]! <= "9") widthText += format[index++];
    const separator = format[index] === "." || format[index] === ":" ? format[index++] : "";
    while (format[index]! >= "0" && format[index]! <= "9") offsetText += format[index++];
    const modifier = ["l", "u", "n"].includes(format[index] ?? "") ? format[index++] : "";
    const code = format[index] ?? "";
    const width = widthText ? Number(widthText) : undefined, offset = Number(offsetText);
    if (width !== undefined && !Number.isSafeInteger(width) || !Number.isSafeInteger(offset)) throw new RangeError("ExifTool filename format width exceeds supported address space");
    let value: string;
    if (code === "c" || code === "C") {
      let number = copy;
      if (code === "C") {
        const counter = sign === "-" ? "directory" : "file";
        if (separator === ":") {
          numbered = true;
          if (copy) sequence[counter]++;
        }
        number = (width ?? 0) + sequence[counter];
      } else numbered = true;
      if (modifier === "n") number++;
      if (!Number.isSafeInteger(number)) throw new RangeError("ExifTool filename sequence exceeds supported address space");
      const padding = code === "C" ? offset : Math.max(width ?? 0, offset);
      resources.admit("retained", padding * 4 + 64);
      resources.admit("work", padding + 64);
      value = String(number);
      if (modifier === "l" || modifier === "u") {
        value = "";
        let remaining = number;
        do { value = String.fromCharCode((modifier === "l" ? 97 : 65) + remaining % 26) + value; remaining = Math.floor(remaining / 26) - 1; } while (remaining >= 0);
      }
      value = code === "C" || copy || separator ? (code === "C" ? "" : sign === "-" ? "-" : sign === "+" ? "_" : "") + value.padStart(padding, modifier === "l" ? "a" : modifier === "u" ? "A" : "0") : "";
    } else {
      if (!Object.hasOwn(values, code) || modifier === "n") throw new Error("Unsupported ExifTool filename format: %" + code);
      value = values[code]!;
      if (separator === ":") {
        if (code !== "d" && code !== "D") throw new Error("Directory levels require %d or %D");
        const levels = directory ? directory.slice(0, -1).split("/") : [];
        const start = sign === "-" ? Math.max(0, levels.length - offset - (width ?? levels.length)) : offset;
        const end = sign === "-" ? Math.max(0, levels.length - offset) : width === undefined ? levels.length : start + width;
        value = levels.slice(start, end).join("/");
        if (code === "d" && end > start && levels.length) value += "/";
      } else {
        const start = sign === "-" ? Math.max(0, value.length - offset - (width ?? value.length)) : offset;
        const end = sign === "-" ? Math.max(0, value.length - offset) : width === undefined ? value.length : start + width;
        value = value.slice(start, end);
      }
      if (modifier === "l") value = value.toLowerCase();
      if (modifier === "u") value = value.toUpperCase();
    }
    resources.admit("decoded", value.length * 2);
    resources.admit("retained", value.length * 4);
    resources.admit("work", value.length * 2);
    path += value;
  }
  return { path, numbered };
}
