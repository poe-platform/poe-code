import {quoteBytes} from "safe-bash-byte-codec-engine/quote";
import type { CommandContext } from "safe-bash-contracts";

export function unicodeLocale(context: Pick<CommandContext, "env">): boolean {
  const locale = (context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG || "C")
    .split("@", 1)[0]!.toLowerCase();
  // Locale names select diagnostic quoting, not byte-formatting availability.
  return locale.endsWith(".utf-8") || locale.endsWith(".utf8");
}

export function quote(bytes: Uint8Array, shell: boolean | "filename", unicode = false): string {
  return new TextDecoder("utf-8", {ignoreBOM: true}).decode(quoteBytes(bytes, shell, unicode));
}
