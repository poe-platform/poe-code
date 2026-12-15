export function numeric(text: string | undefined, label: string): number {
  if (text === undefined || text.trim() === "") throw new Error(`Missing ${label}`);
  const value = Number(text);
  if (!Number.isFinite(value)) throw new Error(`Invalid ${label}: ${text}`);
  return value;
}

export function seconds(text: string | undefined, rate: number): number {
  if (text?.endsWith("s")) return numeric(text.slice(0, -1), "sample position") / rate;
  if (text?.includes(":"))
    return text.split(":").reduce((sum, part) => sum * 60 + numeric(part, "time"), 0);
  return numeric(text, "time");
}

export function frequency(text: string | undefined): number {
  return text?.endsWith("k")
    ? 1000 * numeric(text.slice(0, -1), "frequency")
    : numeric(text, "frequency");
}
