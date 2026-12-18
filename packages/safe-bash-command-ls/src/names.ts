import { concatenate } from "safe-bash-io-engine/internal";
import { decodeFoldUnit, portableWidth } from "safe-bash-command-fold";

export type Name = string | Uint8Array;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
export const quotingStyles = ["literal", "shell", "shell-always", "shell-escape", "shell-escape-always", "c", "c-maybe", "escape", "locale", "clocale"] as const;

export function decodeName(bytes: Uint8Array): Name {
  try { return decoder.decode(bytes); }
  catch { return bytes; }
}

export function joinName(parent: Name, name: Name): Name {
  let end = parent.length;
  while (end && (parent[end - 1] === "/" || parent[end - 1] === 47)) end--;
  parent = parent.slice(0, end);
  if (typeof parent === "string" && typeof name === "string") return `${parent}/${name}`;
  return concatenate([typeof parent === "string" ? encoder.encode(parent) : parent, Uint8Array.of(47), typeof name === "string" ? encoder.encode(name) : name]);
}

export function quoteName(name: Name, style: typeof quotingStyles[number], utf8: boolean, hide: boolean, check?: () => void): Uint8Array {
  const bytes = typeof name === "string" ? encoder.encode(name) : name;
  if (style === "literal" && !hide) return bytes;
  const units: { bytes: Uint8Array; char: string; special: boolean }[] = [];
  for (let offset = 0; offset < bytes.length;) {
    check?.();
    const unit = utf8 ? decodeFoldUnit(bytes, offset, bytes.length - offset, true)! : { cp: bytes[offset]!, length: 1, valid: bytes[offset]! < 128 };
    units.push({ bytes: bytes.subarray(offset, offset + unit.length), char: String.fromCodePoint(unit.cp),
      special: !unit.valid || portableWidth(unit.cp) < 0 || unit.cp === 0x2028 || unit.cp === 0x2029 });
    offset += unit.length;
  }
  const parts: Uint8Array[] = [];
  const text = (value: string) => parts.push(encoder.encode(value));
  const escapes: Record<string, string> = { "\x07": "\\a", "\b": "\\b", "\t": "\\t", "\n": "\\n", "\v": "\\v", "\f": "\\f", "\r": "\\r" };
  const escape = (unit: typeof units[number]) => escapes[unit.char] ?? Array.from(unit.bytes, byte => `\\${byte.toString(8).padStart(3, "0")}`).join("");
  const literal = () => parts.push(bytes);
  if (style === "literal") literal();
  else if (style.startsWith("shell")) {
    const escaped = style.startsWith("shell-escape");
    const special = units.some(unit => " \t\n\r\"'`$&*;<>?[\\]^|=(){}!".includes(unit.char) || escaped && unit.special);
    if (!style.endsWith("always") && bytes.length && !special && !"#~".includes(units[0]!.char)) literal();
    else if (units.some(unit => unit.char === "'") && !units.some(unit => "$`\\\"".includes(unit.char) || escaped && unit.special)) {
      text('"'); literal(); text('"');
    } else {
      text("'");
      let escaping = false;
      for (const unit of units) {
        check?.();
        const next = escaped && unit.special;
        if (next !== escaping) { text(next ? "'$'" : unit.char === "'" ? "" : "''"); escaping = next; }
        if (next) text(escape(unit));
        else if (unit.char === "'") text("'\\''");
        else parts.push(unit.bytes);
      }
      text("'");
    }
  } else if (style === "c-maybe" && !units.some(unit => unit.char === '"' || unit.special)) literal();
  else {
    let open = '"', close = '"';
    if (style === "escape") open = close = "";
    else if (style === "locale" || style === "clocale") {
      open = utf8 ? "‘" : style === "locale" ? "'" : '"';
      close = utf8 ? "’" : open;
    }
    text(open);
    for (const unit of units) {
      check?.();
      if (unit.char === "\\" || unit.char === close || style === "escape" && unit.char === " ") { text("\\"); parts.push(unit.bytes); }
      else if (unit.special) text(escape(unit));
      else parts.push(unit.bytes);
    }
    text(close);
  }
  const quoted = concatenate(parts);
  if (!hide) return quoted;
  const visible: Uint8Array[] = [];
  for (let offset = 0; offset < quoted.length;) {
    check?.();
    const unit = utf8 ? decodeFoldUnit(quoted, offset, quoted.length - offset, true)! : { cp: quoted[offset]!, length: 1, valid: quoted[offset]! < 128 };
    visible.push(!unit.valid || portableWidth(unit.cp) < 0 || unit.cp === 0x2028 || unit.cp === 0x2029 ? Uint8Array.of(63) : quoted.subarray(offset, offset + unit.length));
    offset += unit.length;
  }
  return concatenate(visible);
}

export function nameWidth(bytes: Uint8Array, utf8: boolean, tabSize: number, start = 0, check?: () => void): number {
  let column = start;
  for (let offset = 0; offset < bytes.length;) {
    check?.();
    const unit = utf8 ? decodeFoldUnit(bytes, offset, bytes.length - offset, true)! : { cp: bytes[offset]!, length: 1, valid: bytes[offset]! < 128 };
    if (unit.cp === 9 && tabSize) column += tabSize - column % tabSize;
    else column += unit.valid ? Math.max(0, portableWidth(unit.cp)) : 1;
    offset += unit.length;
  }
  return column - start;
}
