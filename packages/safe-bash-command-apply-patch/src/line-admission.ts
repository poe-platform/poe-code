import { readBytes, type ByteSource } from "safe-bash-contracts";
import { PatchError, type Work } from "./shared.js";

/** Reject excessive lines before their block reaches document storage or indexing. */
export function admitLines(source: ByteSource, work: Work, patch: boolean): ByteSource {
  const maximum = work.remaining("maxLines");
  if (maximum === Infinity) return source;
  return { async *[Symbol.asyncIterator]() {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    let lines = 0, pending = 0, start = true, carriageReturn = false;
    for await (const bytes of readBytes(source, work.context.signal)) {
      for (let offset = 0; offset < bytes.length; offset += 16384) {
        const block = bytes.subarray(offset, offset + 16384);
        let text: string;
        try { text = decoder.decode(block, { stream: true }); }
        catch { throw new PatchError("invalid UTF-8", patch ? 2 : 1); }
        for (const character of text) {
          work.step();
          if (work.due) await work.checkpoint();
          if (patch) {
            // Only LF separates patch records. Leading/trailing whitespace is
            // trimmed; defer blank records until non-whitespace confirms them.
            if (character === "\n" && lines) pending++;
            if (character.trim().length) {
              lines = lines ? lines + pending : 1;
              pending = 0;
            }
          } else {
            // Targets count every record, including empty and unterminated ones.
            if (carriageReturn && character === "\n") { carriageReturn = false; continue; }
            if (start) lines++;
            carriageReturn = character === "\r";
            start = carriageReturn || character === "\n";
          }
          if (lines > maximum) throw new PatchError("maxLines limit exceeded");
        }
        yield block;
      }
    }
    try { decoder.decode(); }
    catch { throw new PatchError("invalid UTF-8", patch ? 2 : 1); }
  } };
}
