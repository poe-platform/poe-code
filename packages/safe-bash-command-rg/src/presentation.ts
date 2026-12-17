import { SearchError } from "safe-bash-search-engine/options";

interface Style { fg?: string; bg?: string; bold?: boolean; intense?: boolean; underline?: boolean }
export type Colors = Record<"path" | "line" | "column" | "match", Style>;
export const defaultColors: Colors = { path: { fg: "magenta" }, line: { fg: "green" }, column: {}, match: { fg: "red", bold: true } };
const names = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];

export function setColor(colors: Colors, spec: string): void {
  const [target, kind, value, extra] = spec.split(":");
  if (target !== "path" && target !== "line" && target !== "column" && target !== "match") throw new SearchError(`invalid color target: ${target}`);
  if (kind === "none" && value === undefined) { colors[target] = {}; return; }
  if (extra !== undefined || value === undefined) throw new SearchError(`invalid color specification: ${spec}`);
  const style = colors[target];
  if (kind === "style") {
    switch (value) {
      case "bold": style.bold = true; return;
      case "nobold": style.bold = false; return;
      case "intense": style.intense = true; return;
      case "nointense": style.intense = false; return;
      case "underline": style.underline = true; return;
      case "nounderline": style.underline = false; return;
    }
  } else if (kind === "fg" || kind === "bg") {
    const components = value.split(",");
    if (names.includes(value) || (components.length === 1 || components.length === 3)
      && components.every(part => part.length > 0 && /^(?:[0-9]+|0[xX][0-9a-fA-F]+)$/u.test(part) && Number(part) <= 255)) {
      style[kind] = value;
      return;
    }
  }
  throw new SearchError(`invalid color specification: ${spec}`);
}

export function colorStart(style: Style): string {
  let result = style.bold ? "\x1b[1m" : "";
  if (style.underline) result += "\x1b[4m";
  for (const kind of ["fg", "bg"] as const) {
    const value = style[kind];
    if (value === undefined) continue;
    const index = names.indexOf(value);
    result += index >= 0
      ? style.intense ? `\x1b[${kind === "fg" ? 38 : 48};5;${index + 8}m` : `\x1b[${(kind === "fg" ? 30 : 40) + index}m`
      : `\x1b[${kind === "fg" ? 38 : 48};${value.includes(",") ? "2;" + value.split(",").map(Number).join(";") : "5;" + Number(value)}m`;
  }
  return result;
}

export function unescapeSeparator(value: string): string {
  let result = "";
  for (let i = 0; i < value.length; i++) {
    const next = value[i + 1];
    if (value[i] === "\\") {
      if (next === "x" && /^[0-9a-fA-F]{2}$/u.test(value.slice(i + 2, i + 4))) {
        result += String.fromCharCode(parseInt(value.slice(i + 2, i + 4), 16)); i += 3; continue;
      }
      const escaped = ({ "0": "\0", a: "\x07", b: "\b", t: "\t", n: "\n", v: "\v", f: "\f", r: "\r", "\\": "\\" } as Record<string, string>)[next ?? ""];
      if (escaped !== undefined) { result += escaped; i++; continue; }
    }
    result += value[i];
  }
  return result;
}
