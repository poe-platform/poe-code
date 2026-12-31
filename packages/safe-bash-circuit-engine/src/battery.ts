export function batteryVoltage(charge: number, params: readonly number[]): number {
  // Below empty, public loaded controls extend three times the average
  // slope over the first ten percent. Full charge is capped separately.
  if (charge < 0) return params[8]! + charge * 30 * (batteryVoltage(.1, params) - params[8]!);
  for (let index = 9; index < params.length; index += 2) if (charge <= params[index]!)
    return params[index - 1]! + (params[index + 1]! - params[index - 1]!) * (charge - params[index - 2]!) / (params[index]! - params[index - 2]!);
  return params.at(-1)!;
}
