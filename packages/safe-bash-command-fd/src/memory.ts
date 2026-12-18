import type { CommandContext } from 'safe-bash-contracts';

/** Scoped reservations; nested scopes also retire on invocation failure. */
export class FdMemory {
  private readonly releases = new Set<() => void>();
  failure: { reason: unknown } | undefined;
  constructor(private readonly budget: CommandContext['memoryBudget']) {}

  reserve(bytes: number): () => void {
    if (this.failure) throw this.failure.reason;
    if (!this.budget || bytes === 0) return () => {};
    let releaseParent: () => void;
    try {
      if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('fd memory size exceeds safe integer range');
      releaseParent = this.budget.reserve(bytes);
    } catch (reason) { this.failure = { reason }; throw reason; }
    const release = () => { if (this.releases.delete(release)) releaseParent(); };
    this.releases.add(release);
    return release;
  }

  clear(): void {
    for (const release of this.releases) release();
  }
}
