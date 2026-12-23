/** Numeric shift grammar differs from conservative JSON token admission. */
export function isNumericShift(value: string): boolean {
  const end = value.endsWith("\n") ? value.length - 1 : value.length;
  let index = value[0] === "+" || value[0] === "-" ? 1 : 0;
  const digit = (): boolean => index < end && value.charCodeAt(index) >= 48 && value.charCodeAt(index) <= 57;
  const start = index;
  while (digit()) index++;
  let digits = index - start;
  if (value[index] === "." || value[index] === ",") {
    const start = ++index;
    while (digit()) index++;
    digits += index - start;
  }
  if (!digits) return false;
  if (value[index] === "e" || value[index] === "E") {
    index++;
    if (value[index] === "+" || value[index] === "-") index++;
    const start = index;
    while (digit()) index++;
    if (index === start) return false;
  }
  return index === end;
}

/** Scalar -= is conditional deletion; only date tags subtract a duration. */
export function editScalar(current: string | undefined, assignment: { name: string; operation: "set" | "add" | "remove"; value: string; numeric?: boolean }, onNonNumeric?: () => void): string | undefined {
  const { name, operation, value } = assignment;
  if (operation === "set") return value || undefined;
  if (current === undefined) return undefined;
  if (["ModifyDate", "DateTime", "DateTimeOriginal", "CreateDate"].includes(name)) {
    let direction = operation === "add" ? 1 : -1;
    let duration = value.trim();
    if (duration[0] === "-" || duration[0] === "+") {
      if (duration[0] === "-") direction *= -1;
      duration = duration.slice(1);
    }
    const words = duration.split(" ");
    if (!duration || words.length > 2) throw new Error("Invalid date shift for " + name);
    const components = words.map((word, wordIndex) => word.split(":").map((part, partIndex) => {
      const digits = wordIndex === words.length - 1 && partIndex === 2 ? part.split(".") : [part];
      if (digits.length > 2 || digits.some(value => [...value].some(char => char < "0" || char > "9"))
        || digits.length === 2 && digits.some(value => !value)) throw new Error("Invalid date shift for " + name);
      // Whole-second timestamps round the duration before applying its direction.
      const number = Math.round(Number(part));
      if (!Number.isSafeInteger(number)) throw new Error("Invalid date shift for " + name);
      return number;
    }));
    if (components.some(parts => parts.length > 3)) throw new Error("Invalid date shift for " + name);
    const days = words.length === 2 ? components[0]! : [];
    const time = components.at(-1)!;
    const date = current.slice(0, 10).split(":").map(Number);
    const clock = current.slice(11, 19).split(":").map(Number);
    if (date.length !== 3 || clock.length !== 3 || [...date, ...clock].some(n => !Number.isInteger(n))) throw new Error("Invalid date value for " + name);
    // A negative hours:minutes offset adjusts only a timezone, if one exists.
    if (value.trimStart().startsWith("-") && words.length === 1 && time.length === 2 && current.length === 19) return current;
    const shifted = new Date(0);
    shifted.setUTCFullYear(date[0]! + direction * (days.at(-3) ?? 0), date[1]! - 1 + direction * (days.at(-2) ?? 0), date[2]! + direction * (days.at(-1) ?? 0));
    shifted.setUTCHours(clock[0]! + direction * (time[0] ?? 0), clock[1]! + direction * (time[1] ?? 0), clock[2]! + direction * (time[2] ?? 0), 0);
    if (!Number.isFinite(shifted.getTime()) || shifted.getUTCFullYear() < 0 || shifted.getUTCFullYear() > 9999) throw new Error("Date shift outside supported range for " + name);
    const day = [shifted.getUTCFullYear().toString().padStart(4, "0"), String(shifted.getUTCMonth() + 1).padStart(2, "0"), String(shifted.getUTCDate()).padStart(2, "0")].join(":");
    return day + " " + [shifted.getUTCHours(), shifted.getUTCMinutes(), shifted.getUTCSeconds()].map(n => String(n).padStart(2, "0")).join(":") + current.slice(19);
  }
  if (operation === "remove") {
    // FocalLength PrintConvInv removes the unit, preserving the numeric spelling.
    const match = name === "FocalLength" && !assignment.numeric && value.endsWith("mm")
      ? value.slice(0, -2).trimEnd() : value;
    return current === match ? undefined : current;
  }
  if (!isNumericShift(value)) throw new Error("Shift value for " + name + " is not a number");
  if (!isNumericShift(current)) { onNonNumeric?.(); return current; }
  const next = Number(current.replace(",", ".")) + Number(value.replace(",", "."));
  if (!Number.isFinite(next)) throw new Error("Numeric shift outside supported range for " + name);
  return String(Number(next.toPrecision(15)));
}
