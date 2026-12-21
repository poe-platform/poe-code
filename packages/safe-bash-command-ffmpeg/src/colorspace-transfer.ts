import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

export const transferCharacteristics: Record<string, { alpha: number; beta: number; gamma: number; slope: number }> = {
  bt709: { alpha: 1.099, beta: 0.018, gamma: 0.45, slope: 4.5 },
  linear: { alpha: 1, beta: 0, gamma: 1, slope: 0 },
  srgb: { alpha: 1.055, beta: 0.0031308, gamma: 1 / 2.4, slope: 12.92 }
};

export async function createTransferTable(
  input: string, output: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<Int16Array> {
  signal?.throwIfAborted();
  const from = transferCharacteristics[input]!, to = transferCharacteristics[output]!;
  // RGB uses 28672 units per white, with LUT headroom from -2048 to 30719.
  // Compose both LUTs but retain the intermediate rounding and clipped index.
  try {
    budget.allocateMemory(32768 * 2);
    const table = new Int16Array(32768);
    for (let start = 0; start < table.length; start += 1024) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      for (let i = start; i < start + 1024; i++) {
        const encoded = (i - 2048) / 28672;
        const linear = encoded <= -from.beta * from.slope
          ? -Math.pow((1 - from.alpha - encoded) / from.alpha, 1 / from.gamma)
          : encoded < from.beta * from.slope ? encoded / from.slope
            : Math.pow((encoded + from.alpha - 1) / from.alpha, 1 / from.gamma);
        const sample = linear * 28672;
        const rounded = sample - Math.floor(sample) === 0.5 ? 2 * Math.round(sample / 2) : Math.round(sample);
        const value = Math.max(-2048, Math.min(30719, rounded)) / 28672;
        const converted = value <= -to.beta ? -to.alpha * Math.pow(-value, to.gamma) + (to.alpha - 1)
          : value < to.beta ? to.slope * value : to.alpha * Math.pow(value, to.gamma) - (to.alpha - 1);
        const result = converted * 28672;
        table[i] = Math.max(-32768, Math.min(32767,
          result - Math.floor(result) === 0.5 ? 2 * Math.round(result / 2) : Math.round(result)));
      }
    }
    return table;
  } catch (error) {
    budget.releaseMemory(32768 * 2);
    throw error;
  }
}
