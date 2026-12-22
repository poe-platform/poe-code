import type { PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { FootnoteLine } from "./docx-footnotes.js";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";

/** Read retained note paragraphs without converting layout wraps to authored breaks. */
export async function* rtfNoteParagraphs(storage: PagedStorage, signal: AbortSignal, note: NonNullable<Exclude<FootnoteLine, string>["content"]>) {
  const blocks = new RetainedOfficeBlocks(storage, signal);
  let start = 0, styleOffset = 0, paragraph = 0;
  const retain = async (end: number) => {
    const firstStyle = styleOffset, block = blocks.snapshot().count;
    while (styleOffset < note.styles.size) {
      const bytes = await storage.read(note.styles.position + styleOffset, 8);
      if (new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0) >= end) break;
      styleOffset += 120;
    }
    await blocks.paragraph({position: note.text.position + start, size: end - start}, false,
      {position: note.styles.position + firstStyle, size: styleOffset - firstStyle}, -start);
    const bytes = await storage.read(note.paragraphs.position + paragraph++ * 104, 104), view = new DataView(bytes.buffer, bytes.byteOffset, 104);
    const fontLength = view.getFloat64(96);
    const sourceFontFamily = fontLength ? new TextDecoder().decode(await storage.read(view.getFloat64(88), fontLength)) : undefined;
    async function* styles() {
      // The content encoder resets character properties for every paragraph.
      for await (const run of blocks.styles(blocks.snapshot(), block)) yield {...run, sourceFontFamily: run.sourceFontFamily ?? run.fontFamily ?? sourceFontFamily};
    }
    start = end + 1;
    return {text: blocks.streamBlock(blocks.snapshot(), block), styles: styles(),
      before: view.getFloat64(0), after: view.getFloat64(8), line: view.getFloat64(16), rule: view.getFloat64(24), alignment: view.getFloat64(32),
      left: view.getFloat64(40), firstLine: view.getFloat64(48), right: view.getFloat64(56),
      size: Number((view.getBigUint64(72) >> 5n) & 2047n) / 2,
      sourceFontFamily};
  };
  for (let offset = 0; offset < note.text.size; offset += 16384) {
    await yieldTurn(signal);
    const bytes = await storage.read(note.text.position + offset, Math.min(16384, note.text.size - offset));
    for (let at = 0; at < bytes.length; at++) if (bytes[at] === 30) yield await retain(offset + at);
  }
  if (start < note.text.size || !paragraph) yield await retain(note.text.size);
}
