import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import type { SplitArguments, SplitLimits } from "./options.js";

export class Names {
  private digits: number[];
  private extension = "";
  private first = true;

  constructor(private readonly args: SplitArguments, private readonly limits: SplitLimits) {
    this.digits = Array.from({ length: args.suffixLength }, () => 0);
    if (args.alphabet[0] === "0") {
      const start = args.numericStart.padStart(args.suffixLength, "0");
      this.digits = Array.from(start, digit => args.alphabet.indexOf(digit));
    }
    if (args.mode === "chunks" && args.chunkMode === "round-robin" && !args.selectedChunk && !args.elideEmpty) {
      // Check the last required suffix without enumerating names or opening files.
      let carry = args.size - 1n;
      const base = BigInt(args.alphabet.length);
      for (let index = this.digits.length - 1; index >= 0 && carry; index--) {
        carry = (BigInt(this.digits[index]!) + carry) / base;
      }
      if (carry) throw new PublicDiagnostic("output file suffixes exhausted");
    }
  }

  next(): string {
    if (!this.first) {
      let advanced = false;
      for (let index = this.digits.length - 1; index >= 0; index--) {
        this.digits[index] = this.digits[index]! + 1;
        if (index === 0 && this.args.automatic && this.digits[index] === this.args.alphabet.length - 1) {
          if (this.extension.length + this.digits.length + 2 > this.limits.maxSuffixLength) throw new PublicDiagnostic("split suffix length limit exceeded");
          this.extension += this.args.alphabet.at(-1)!;
          this.digits = Array.from({ length: this.digits.length + 1 }, () => 0);
          advanced = true;
          break;
        }
        if (this.digits[index]! < this.args.alphabet.length) { advanced = true; break; }
        this.digits[index] = 0;
      }
      if (!advanced) throw new PublicDiagnostic("output file suffixes exhausted");
    }
    this.first = false;
    return this.args.prefix + this.extension + this.digits.map(digit => this.args.alphabet[digit]).join("") + this.args.additionalSuffix;
  }
}
