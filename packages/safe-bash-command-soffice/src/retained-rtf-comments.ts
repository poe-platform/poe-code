import type {PagedStorage} from "@poe-code/safe-fs/storage";
import {yieldTurn} from "safe-bash-contracts/yield";
import type {RetainedComment, RetainedCommentMark} from "./retained-docx-comments.js";
import type {SofficeSnapshot} from "./retained-input.js";

/** Write one retained annotation or range endpoint without materializing its body. */
export async function writeRtfComment(storage: PagedStorage, signal: AbortSignal, comment: RetainedComment | RetainedCommentMark, append: (text: string) => Promise<void>): Promise<void> {
  const mark = "kind" in comment ? comment : undefined;
  if (mark && mark.kind !== "point") await append(`{\\*\\atrf${mark.kind} ${mark.id}}`);
  if (mark?.kind === "start") return;
  const text = async (span: SofficeSnapshot) => {
    const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
    const escaped = async (value: string) => {
      let result = "";
      for (let at = 0; at < value.length; at++) {
        const char = value[at]!, code = value.charCodeAt(at);
        result += "\\{}".includes(char) ? "\\" + char : char === "\n" ? "\\line " : char === "\t" ? "\\tab " : code >= 32 && code < 127 ? char : `\\u${code > 32767 ? code - 65536 : code}?`;
      }
      await append(result);
    };
    for (let offset = 0; offset < span.size; offset += 16384) {
      await yieldTurn(signal);
      await escaped(decoder.decode(await storage.read(span.position + offset, Math.min(16384, span.size - offset)), {stream: true}));
    }
    await escaped(decoder.decode());
  };
  await append("{\\*\\atnid ");
  if (mark) await text(mark.initials);
  await append("}{\\*\\atnauthor "); await text(comment.author);
  await append("}\\chatn{\\*\\annotation");
  if (mark?.kind === "end") await append(`{\\*\\atnref ${mark.id}}`);
  if (comment.date.size === 17) {
    const date = new TextDecoder().decode(await storage.read(comment.date.position, comment.date.size));
    const year = Number(date.slice(2, 6)), month = Number(date.slice(6, 8)), day = Number(date.slice(8, 10));
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const packed = weekday << 29 | (year - 1900) << 20 | month << 16 | day << 11 | Number(date.slice(10, 12)) << 6 | Number(date.slice(12, 14));
    await append(`{\\*\\atndate ${packed}}`);
  }
  await append("\\pard\\plain ");
  if (comment.paragraphs) for (let offset = 0; offset < comment.paragraphs.size; offset += 16) {
    await yieldTurn(signal);
    if (offset) await append("\\par ");
    const bytes = await storage.read(comment.paragraphs.position + offset, 16), view = new DataView(bytes.buffer, bytes.byteOffset, 16);
    await text({position: view.getFloat64(0), size: view.getFloat64(8)});
  }
  else await text(comment.contents);
  await append("}");
}
