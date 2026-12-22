import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

// Rounded 14-bit RGB matrices: BT470M (.67,.33; .21,.71; .14,.08),
// white C (.310,.316), to BT709 (.64,.33; .30,.60; .15,.06), D65 (.3127,.329).
// Compose RGB->XYZ, the named cone-response adaptation, and XYZ->RGB.
// Identity skips chromatic adaptation, but still converts the RGB primaries.
export const whitepointMatrices: Record<string, number[][]> = {
  bradford: [[24349, -6612, -1353], [-411, 15631, 1165], [-446, -722, 17552]],
  vonkries: [[24473, -6439, -1650], [-391, 15432, 1343], [-449, -756, 17589]],
  identity: [[23725, -5860, -1311], [-432, 14710, 1055], [-428, -631, 18395]]
};

export async function createWhitepointTables(budget: MediaBudgetTracker, signal?: AbortSignal): Promise<Int16Array> {
  signal?.throwIfAborted();
  try {
    budget.allocateMemory(65536 * 2);
    const tables = new Int16Array(65536);
    for (let start = 0; start < 32768; start += 1024) {
      await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu();
      for (let i = start; i < start + 1024; i++) {
        const value = (i - 2048) / 28672;
        const linear = Math.sign(value) * Math.abs(value) ** 2.2 * 28672;
        const encoded = (value <= -0.018 ? -1.099 * (-value) ** 0.45 + 0.099
          : value < 0.018 ? 4.5 * value : 1.099 * value ** 0.45 - 0.099) * 28672;
        // The native LUT uses round-to-nearest, ties-to-even, then signed saturation.
        tables[i] = Math.max(-32768, Math.min(32767,
          linear - Math.floor(linear) === 0.5 ? 2 * Math.round(linear / 2) : Math.round(linear)));
        tables[32768 + i] = Math.max(-32768, Math.min(32767,
          encoded - Math.floor(encoded) === 0.5 ? 2 * Math.round(encoded / 2) : Math.round(encoded)));
      }
    }
    return tables;
  } catch (error) {
    budget.releaseMemory(65536 * 2);
    throw error;
  }
}
