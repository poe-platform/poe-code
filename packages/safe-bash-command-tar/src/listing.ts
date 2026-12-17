import type { TarOptions } from "./options.js";
import { quoteShellOperand } from "safe-bash-contracts/escaping";
import { encodeBytes } from "safe-bash-io-engine/byte-encoding";

export const quotingStyles = ["literal", "escape", "c", "c-maybe", "shell", "shell-always", "shell-escape", "shell-escape-always", "locale", "clocale"] as const;

export function quoteName(name: string, style: TarOptions["quotingStyle"], env: Readonly<Record<string, string>> = {}): string {
  if (style === "literal") return name;
  const locale = (["LC_ALL", "LC_CTYPE", "LANG"].map(key => Object.hasOwn(env, key) ? env[key] : undefined).find(Boolean) ?? "C.UTF-8").toLowerCase();
  const utf8 = locale.includes("utf-8") || locale.includes("utf8");
  const nonprintable = (character: string): boolean => {
    const point = character.codePointAt(0)!;
    return point < 32 || point >= 127 && (!utf8 || point <= 159 || point === 0x2028 || point === 0x2029);
  };
  if (style.startsWith("shell")) {
    const escaped = style.startsWith("shell-escape");
    const special = [...name].some(character => " \t\n\r\"'`$&*;<>?[\\]^|=(){}!".includes(character) || escaped && nonprintable(character));
    if (!style.endsWith("always") && name && !special && !"#~".includes(name[0]!)) return name;
    if (escaped) return quoteShellOperand(name, utf8);
    if (name.includes("'") && !["$", "`", "\\", '"'].some(character => name.includes(character))) return `"${name}"`;
    return "'" + name.split("'").join("'\\''") + "'";
  }
  if (style === "c-maybe" && ![...name].some(character => character === '"' || nonprintable(character))) return name;
  const escapes: Record<string, string> = { "\x07": "\\a", "\b": "\\b", "\t": "\\t", "\n": "\\n", "\v": "\\v", "\f": "\\f", "\r": "\\r" };
  let open = '"', close = '"';
  if (style === "escape") open = close = "";
  else if (style === "locale" || style === "clocale") {
    open = utf8 ? "‘" : style === "locale" ? "'" : '"';
    close = utf8 ? "’" : open;
  }
  let result = open;
  for (const character of name) {
    const escape = escapes[character];
    if (escape !== undefined) result += escape;
    else if (character === close || character === "\\") result += `\\${character}`;
    else if (nonprintable(character)) {
      for (const byte of encodeBytes(character)) result += `\\${byte.toString(8).padStart(3, "0")}`;
    } else result += character;
  }
  return result + close;
}
