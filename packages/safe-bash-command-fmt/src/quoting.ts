import {quoteBytes} from "safe-bash-byte-codec-engine/quote";
import type { CommandContext } from "safe-bash-contracts";
import { FmtError } from './contracts.js';

export function unicodeLocale(context: Pick<CommandContext, "env">): boolean {
  const locale = (context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG || "C").toLowerCase();
  if (locale === 'c' || locale === 'posix') return false;
  // Shared quoting uses explicit byte/locale profiles,
  // not a claim that every host locale with a UTF-8 suffix is available.
  if (locale === 'c.utf-8' || locale === 'c.utf8' || locale === 'en_us.utf-8' || locale === 'en_us.utf8') return true;
  throw new FmtError('PROFILE', 'Unavailable fmt byte/locale profile');
}

export function quote(bytes: Uint8Array, shell: boolean | "filename", unicode = false): string {
  return new TextDecoder("utf-8", {ignoreBOM: true}).decode(quoteBytes(bytes, shell, unicode));
}
