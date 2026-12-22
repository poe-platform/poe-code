import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import type { CommandContext } from "safe-bash-contracts/command";
import { writeBytes } from "safe-bash-contracts/io";

/** Buffer synchronous codec records until the caller can await stderr. */
export class StageBenchmark {
  private records: string[] = [];
  private bytes = 0;
  private memory = 0;

  constructor(private budget: MediaBudgetTracker, private context: CommandContext) {}

  start(stage: string): () => void {
    const process = (globalThis as { process?: { cpuUsage?: () => { user: number; system: number } } }).process;
    const cpu = process?.cpuUsage?.();
    const started = performance.now();
    return () => {
      const real = Math.max(0, Math.round((performance.now() - started) * 1000));
      const elapsed = cpu && process?.cpuUsage?.();
      // Portable runtimes without CPU accounting report zero for those fields.
      const user = cpu && elapsed ? Math.max(0, elapsed.user - cpu.user) : 0;
      const system = cpu && elapsed ? Math.max(0, elapsed.system - cpu.system) : 0;
      const record = `bench: ${String(user).padStart(8)} user ${String(system).padStart(8)} sys ${String(real).padStart(8)} real ${stage}\n`;
      this.budget.checkCpu();
      this.budget.checkOutputBytes(this.bytes + record.length);
      const memory = record.length * 3 + 32;
      this.budget.allocateMemory(memory);
      this.memory += memory;
      this.bytes += record.length;
      this.records.push(record);
    };
  }

  async flush(): Promise<void> {
    try {
      for (const record of this.records) {
        this.budget.checkCpu();
        await writeBytes(this.context.stderr, new TextEncoder().encode(record), this.context.signal);
      }
    } finally {
      this.records.length = 0;
      this.budget.releaseMemory(this.memory);
      this.memory = 0;
    }
  }
}
