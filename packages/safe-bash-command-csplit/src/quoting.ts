import { quoteBytes as quote } from "safe-bash-byte-codec-engine/quote";
import { latin1Bytes, latin1Text } from "safe-bash-io-engine/byte-encoding";

/** GNU diagnostic quoting for strings whose code units represent raw bytes. */
export function quoteBytes(text: string, unicode: boolean): string {
  return latin1Text(quote(latin1Bytes(text), false, unicode));
}
