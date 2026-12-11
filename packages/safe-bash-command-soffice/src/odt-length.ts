export function odtLength(value: string | undefined): number {
  if (!value || value.length > 64) throw new Error("Invalid ODT length");
  const units: Record<string, number> = {in: 72, cm: 72 / 2.54, mm: 72 / 25.4, pt: 1, pc: 12, px: 0.75};
  const factor = units[value.slice(-2)], number = value.slice(0, -2);
  let digits = 0, dots = 0;
  for (const [index, character] of [...number].entries()) {
    if (character >= "0" && character <= "9") digits++;
    else if (character === ".") dots++;
    else if (index !== 0 || character !== "-" && character !== "+") throw new Error("Invalid ODT length");
  }
  const points = Number(number) * (factor ?? NaN);
  if (!digits || dots > 1 || !Number.isFinite(points)) throw new Error("Invalid ODT length");
  return points;
}

