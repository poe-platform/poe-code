import type { CommandContext } from "safe-bash-contracts";
import { shellValueByteLength, shellValueBytes, type ShellValue } from "safe-bash-contracts/value";
import { decodeBytes, encodeBytes } from "safe-bash-io-engine/byte-encoding";
import { UsageError } from "safe-bash-io-engine/internal";
import { EreSyntaxError, EreUnsupportedError } from "safe-bash-regex-engine/ere/errors";
import { EreLedger } from "safe-bash-regex-engine/ere/limits";
import { matchEre, matchEreBytes } from "safe-bash-regex-engine/ere/matcher";
import { compileEre, compileEreBytes } from "safe-bash-regex-engine/ere/syntax";
import { translateFindRegex } from "./regex-syntax.js";
import type { EreResource } from "safe-bash-regex-engine/ere/types";

/** Charge the engine's compilation and matching ledger to this invocation. */
export class FindRegexBudget extends EreLedger {
  private readonly releases: (() => void)[] = [];

  constructor(private readonly context: CommandContext) {
    super({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
  }

  override check(signal?: AbortSignal): void {
    super.check(signal);
    this.context.signal.throwIfAborted();
    this.context.checkBudget?.();
    this.context.signal.throwIfAborted();
  }

  override chargeWork(amount: number, signal?: AbortSignal): void {
    this.check(signal);
    super.chargeWork(amount, signal);
  }

  override charge(resource: EreResource, amount: number, signal?: AbortSignal): void {
    super.charge(resource, amount, signal);
    // Engine allocation units and capture slots represent JS storage slots.
    if (resource === "allocationUnits" || resource === "captureSlots") this.reserve(amount * 8);
    else if (resource === "captureBytes") this.reserve(amount * 2);
  }

  private reserve(bytes: number): void {
    this.check(this.context.signal);
    const release = this.context.memoryBudget?.reserve(bytes);
    if (release) this.releases.push(release);
  }

  private releaseFrom(mark: number): void {
    while (this.releases.length > mark) this.releases.pop()!();
  }

  [Symbol.dispose](): void { this.releaseFrom(0); }

  async compile(operand: string, value: ShellValue, insensitive: boolean, type = "findutils-default") {
    // Admit encoded/decoded sources and anchors before copying them. The
    // engine separately admits its parser, program and matcher allocations.
    this.reserve((operand.length + shellValueByteLength(value) + 8) * 8);
    const bytePattern = decodeBytes(shellValueBytes(value), "latin1");
    const locale = this.context.env.LC_ALL || this.context.env.LC_CTYPE || this.context.env.LANG;
    try {
      if (locale === "C" || locale === "POSIX") {
        const fragments = await translateFindRegex(bytePattern, type, this, this.context.signal, insensitive);
        const program = await compileEreBytes(fragments.map(fragment => ({
          bytes: encodeBytes(fragment.text, "latin1"), literal: fragment.literal,
        })), this, this.context.signal, insensitive, { ranges: true, classes: true }, true);
        return async (display: string | Uint8Array): Promise<boolean> => {
          const mark = this.releases.length;
          try {
            this.check(this.context.signal);
            if (typeof display === "string") this.reserve(shellValueByteLength(display));
            return (await matchEreBytes(program, typeof display === "string" ? shellValueBytes(display) : display,
              this, this.context.signal)).matched;
          } finally { this.releaseFrom(mark); }
        };
      }
      const program = await compileEre(await translateFindRegex(operand, type, this, this.context.signal, insensitive), this, this.context.signal,
        insensitive, { ranges: true, classes: true, unicode: true }, true, true);
      const byteProgram = bytePattern === operand ? program
        : await compileEre(await translateFindRegex(bytePattern, type, this, this.context.signal, insensitive), this, this.context.signal,
          insensitive, { ranges: true, classes: true, unicode: true }, true, true);
      return async (display: string | Uint8Array): Promise<boolean> => {
        const mark = this.releases.length;
        try {
          this.check(this.context.signal);
          if (typeof display !== "string") this.reserve(display.length * 2);
          const result = await matchEre(typeof display === "string" ? program : byteProgram,
            typeof display === "string" ? display : decodeBytes(display, "latin1"), this, this.context.signal);
          return result.matched;
        } finally { this.releaseFrom(mark); }
      };
    } catch (error) {
      if (error instanceof EreSyntaxError || error instanceof EreUnsupportedError) {
        throw new UsageError(`invalid regular expression '${operand}': ${error.message}`);
      }
      throw error;
    }
  }
}
