import { UsageError } from "safe-bash-io-engine/internal";

// Valid UTF-8 filenames have the same byte and Unicode scalar ordering. Avoid
// allocating encoded copies for every comparison, including supplementary text.
export function compareNames(left: string, right: string): number {
  let a = 0, b = 0;
  while (a < left.length && b < right.length) {
    const first = left.codePointAt(a)!;
    const second = right.codePointAt(b)!;
    if (first !== second) return first - second;
    a += first > 0xffff ? 2 : 1;
    b += second > 0xffff ? 2 : 1;
  }
  return (a < left.length ? 1 : 0) - (b < right.length ? 1 : 0);
}

export function nameCollation(env: Readonly<Record<string, string>>): (left: string, right: string) => number {
  const locale = env.LC_ALL || env.LC_COLLATE || env.LANG || "C";
  if (["C", "POSIX", "C.UTF-8", "C.utf8", "C.UTF8", "C.utf-8"].includes(locale)) return compareNames;
  const language = locale.split(".")[0]!.replaceAll("_", "-");
  try {
    // Modifiers need explicit semantics; do not silently drop them or fall back
    // to the machine's default locale when a runtime has limited locale data.
    if (locale.includes("@") || !Intl.Collator.supportedLocalesOf(language).length) throw new RangeError();
    const compare = new Intl.Collator(language, { usage: "sort", numeric: false }).compare;
    return (left, right) => compare(left, right) || compareNames(left, right);
  } catch {
    throw new UsageError(`unsupported LC_COLLATE locale '${locale}'; use LC_ALL=C`);
  }
}

function digit(point: number): boolean { return point >= 48 && point <= 57; }
function alpha(point: number): boolean { return point >= 65 && point <= 90 || point >= 97 && point <= 122; }

function versionOrder(point: number | undefined): number {
  if (point === 126) return -2;
  if (point === undefined) return -1;
  if (digit(point)) return 0;
  return alpha(point) ? point : point + 256;
}

function versionParts(left: Uint8Array, right: Uint8Array, leftEnd: number, rightEnd: number): number {
  let a = 0, b = 0;
  while (a < leftEnd || b < rightEnd) {
    while (a < leftEnd && !digit(left[a]!) || b < rightEnd && !digit(right[b]!)) {
      const first = a < leftEnd ? left[a] : undefined;
      const second = b < rightEnd ? right[b] : undefined;
      const difference = versionOrder(first) - versionOrder(second);
      if (difference) return difference;
      a++; b++;
    }
    while (a < leftEnd && left[a]! === 48) a++;
    while (b < rightEnd && right[b]! === 48) b++;
    let difference = 0;
    while (a < leftEnd && b < rightEnd && digit(left[a]!) && digit(right[b]!)) {
      difference ||= left[a]! - right[b]!;
      a++; b++;
    }
    if (a < leftEnd && digit(left[a]!)) return 1;
    if (b < rightEnd && digit(right[b]!)) return -1;
    if (difference) return difference;
  }
  return 0;
}

// Strip the longest nonempty sequence of .[A-Za-z~][A-Za-z0-9~]*
// suffixes without stripping the entire filename or allocating substrings.
function versionPrefix(name: Uint8Array): number {
  let end = name.length, afterDot = false;
  for (let index = name[0] === 46 ? 1 : 0; index < name.length; index++) {
    const point = name[index]!;
    const letter = point === 126 || alpha(point);
    if (afterDot && !letter) end = name.length;
    afterDot = point === 46;
    if (afterDot) {
      if (end === name.length) end = index;
    } else if (!letter && !digit(point)) end = name.length;
  }
  return afterDot ? name.length : end;
}

// GNU version sorting and its lexical tie-break both compare filename bytes.
export function compareVersions(left: Uint8Array, right: Uint8Array): number {
  const special = (name: Uint8Array) => !name.length ? 0 : name[0] !== 46 ? 4 : name.length === 1 ? 1 : name.length === 2 && name[1] === 46 ? 2 : 3;
  const difference = special(left) - special(right)
    || versionParts(left, right, versionPrefix(left), versionPrefix(right))
    || versionParts(left, right, left.length, right.length);
  if (difference) return difference;
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    if (left[index] !== right[index]) return left[index]! - right[index]!;
  }
  return left.length - right.length;
}
