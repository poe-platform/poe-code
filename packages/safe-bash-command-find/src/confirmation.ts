import { FsError, readBytes, type CommandContext } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { FindFormatBudget } from "./find-format.js";

/** One reader for every -ok/-okdir action; retain only the current input chunk. */
export class FindConfirmation {
  private readonly responses: AsyncGenerator<boolean>;

  constructor(private readonly context: CommandContext) {
    this.responses = this.readResponses();
  }

  async confirm(command: string, display: string | Uint8Array): Promise<boolean> {
    {
      using prompt = new FindFormatBudget({ ...this.context, stdout: this.context.stderr });
      await prompt.text("< ");
      await prompt.text(command);
      await prompt.text(" ... ");
      if (typeof display === "string") await prompt.text(display);
      else await prompt.write(display);
      await prompt.text(" > ? ");
      await prompt.flush();
    }
    return (await this.responses.next()).value === true;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.responses.return(undefined);
  }

  private async *readResponses(): AsyncGenerator<boolean> {
    const context = this.context;
    let total = 0, untilYield = 1024;
    let first: number | undefined;
    for await (const chunk of readBytes(context.stdin, context.signal)) {
      context.checkBudget?.();
      total += chunk.length;
      context.inputBudget?.check(total);
      if (total > (context.inputBudget?.maxBytes ?? Infinity)) throw new FsError("EFBIG", { message: "input byte limit exceeded" });
      const release = context.memoryBudget?.reserve(chunk.length);
      try {
        for (const byte of chunk) {
          context.signal.throwIfAborted();
          context.checkBudget?.();
          first ??= byte;
          if (byte === 10) {
            const affirmative = first === 89 || first === 121;
            first = undefined;
            yield affirmative;
          }
          if (--untilYield === 0) { untilYield = 1024; await yieldTurn(context.signal); }
        }
        // Empty chunks must also yield/check work instead of starving cancellation.
        if (!chunk.length && --untilYield === 0) { untilYield = 1024; await yieldTurn(context.signal); }
      } finally { release?.(); }
    }
    if (first !== undefined) yield first === 89 || first === 121;
  }
}
