import type { CommandContext } from "safe-bash-contracts";

/** Reservations belong to the listing or rendering scope that retains the data. */
export class ListingMemory {
  private readonly releases: (() => void)[] = [];

  constructor(private readonly budget: CommandContext["memoryBudget"]) {}

  reserve(bytes: number): void {
    if (!bytes) return;
    // Include the retained release callback and its array slot.
    const release = this.budget?.reserve(bytes + 64);
    if (release) this.releases.push(release);
  }

  [Symbol.dispose](): void {
    for (const release of this.releases) release();
    this.releases.length = 0;
  }
}
