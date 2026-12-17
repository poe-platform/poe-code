import { bytesFrom, compareBytes } from "safe-bash-byte-engine";

export function collationLocale(env: Readonly<Record<string, string | undefined>>): string {
  for (const key of ["LC_ALL", "LC_COLLATE", "LANG"]) {
    if (Object.hasOwn(env, key) && env[key]) return env[key]!;
  }
  return "C";
}

export function nameComparator(locale: string): (left: string | Uint8Array, right: string | Uint8Array) => number {
  const language = locale.split(".")[0]!.split("@")[0]!.replaceAll("_", "-");
  if (language !== "C" && language !== "POSIX") {
    try {
      if (Intl.Collator.supportedLocalesOf(language).length) {
        const collator = new Intl.Collator(language);
        const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
        return (left, right) => {
          try { return collator.compare(typeof left === "string" ? left : decoder.decode(left), typeof right === "string" ? right : decoder.decode(right)); }
          catch { return compareBytes(typeof left === "string" ? bytesFrom(left) : left, typeof right === "string" ? bytesFrom(right) : right); }
        };
      }
    } catch { /* Invalid or unavailable locales retain C ordering, as with failed setlocale. */ }
  }
  return (left, right) => compareBytes(typeof left === "string" ? bytesFrom(left) : left, typeof right === "string" ? bytesFrom(right) : right);
}

/** C-locale version ordering, without converting digit runs to numbers. */
export function compareVersions(left: Uint8Array, right: Uint8Array): number {
  const digit = (byte: number | undefined): boolean => byte !== undefined && byte >= 48 && byte <= 57;
  let state: "normal" | "integer" | "fraction" | "zeros" = "normal";
  let index = 0;
  while (index < left.length && left[index] === right[index]) {
    const byte = left[index++]!;
    if (!digit(byte)) state = "normal";
    else if (state === "normal") state = byte === 48 ? "zeros" : "integer";
    else if (state === "zeros" && byte !== 48) state = "fraction";
  }
  const a = left[index] ?? 0;
  const b = right[index] ?? 0;
  const difference = a - b;
  if (!difference) return 0;
  if (state === "zeros") {
    if (!digit(a) && digit(b)) return 1;
    if (digit(a) && !digit(b)) return -1;
  }
  if (state === "integer") {
    if (digit(a) && !digit(b)) return 1;
    if (!digit(a) && digit(b)) return -1;
  }
  if (digit(a) && digit(b) && (state === "integer" || (state === "normal" && a !== 48 && b !== 48))) {
    let endA = index + 1;
    let endB = index + 1;
    while (digit(left[endA])) endA++;
    while (digit(right[endB])) endB++;
    if (endA !== endB) return endA - endB;
  }
  return difference;
}
