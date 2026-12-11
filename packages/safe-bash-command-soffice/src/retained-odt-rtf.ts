import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { RetainedTextBlocks } from "./retained-blocks.js";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { retainOdtText } from "./retained-odt.js";
import { RetainedSpans } from "./retained-spans.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

/** Stream Writer paragraphs and run properties from the existing bounded ODT reader. */
export async function retainOdtRtf(storage: PagedStorage, source: SofficeSnapshot, context: RetainedSofficeContext): Promise<SofficeSnapshot> {
  const { signal } = context, document = new RetainedOfficeBlocks(storage, signal);
  await retainOdtText(storage, source, context, {blocks: document});
  const output = new RetainedSpans(storage, signal), encoder = new TextEncoder(), snapshot = document.snapshot();
  const append = async (value: string) => {
    const bytes = encoder.encode(value);
    for (let offset = 0; offset < bytes.length; offset += 16384) {
      signal.throwIfAborted();
      const part = bytes.subarray(offset, offset + 16384);
      await output.add({position: await storage.append(part), size: part.length});
    }
  };
  const escaped = async (value: string, instruction = false) => {
    let text = "";
    for (let at = 0; at < value.length; at++) {
      const code = value.charCodeAt(at), char = value[at]!;
      // A literal quote must not terminate the field operand; preserve it as a URI escape.
      text += instruction && char === '"' ? "%22" : "\\{}".includes(char) ? "\\" + char : char === "\n" ? "\\line " : char === "\t" ? "\\tab " : code >= 32 && code < 127 ? char : `\\u${code > 32767 ? code - 65536 : code}?`;
    }
    await append(text);
  };
  const styledText = async (bytes: AsyncIterable<Uint8Array>, styles: ReturnType<NonNullable<RetainedTextBlocks["styles"]>>) => {
    const chunks = bytes[Symbol.asyncIterator](), decoder = new TextDecoder("utf-8", {ignoreBOM: true});
    let chunk: Uint8Array = new Uint8Array(0), offset = 0, position = 0;
    const text = async (end: number) => {
      while (position < end) {
        if (offset === chunk.length) {
          const next = await chunks.next();
          if (next.done) break;
          chunk = next.value; offset = 0;
          await yieldTurn(signal);
        }
        const count = Math.min(chunk.length - offset, end - position);
        await escaped(decoder.decode(chunk.subarray(offset, offset + count), {stream: true}));
        offset += count; position += count;
      }
      await escaped(decoder.decode());
    };
    let uri: SofficeSnapshot | undefined;
    for await (const run of styles) {
      const start = Math.max(position, run.start), end = run.start + run.length;
      if (end <= start) continue;
      if (uri && (start > position || uri.position !== run.uri?.position || uri.size !== run.uri.size)) {
        await append("}}"); uri = undefined;
      }
      await text(start);
      if (run.uri && !uri) {
        uri = run.uri;
        await append('{\\field{\\*\\fldinst HYPERLINK "');
        const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
        for (let offset = 0; offset < uri.size; offset += 16384) {
          await yieldTurn(signal);
          await escaped(decoder.decode(await storage.read(uri.position + offset, Math.min(16384, uri.size - offset)), {stream: true}), true);
        }
        await escaped(decoder.decode(), true);
        await append('"}{\\fldrslt ');
      }

      if (run.pageField === "NUMPAGES") await append("{\\field{\\*\\fldinst NUMPAGES}{\\fldrslt ");
      await append(`{\\b${Number(run.bold)}\\i${Number(run.italic)}\\fs${Math.round((run.size ?? 11) * 2)}\\f${run.fontFamily === "Times-Roman" ? 1 : run.fontFamily === "Courier" ? 2 : 0} `);
      if (run.color) await append(`\\cf${await colors.get(BigInt(parseInt(run.color, 16)))} `);
      if (run.pageField === "PAGE") await append("{\\field{\\*\\fldinst PAGE}{\\fldrslt ");
      await text(end);
      if (run.pageField === "PAGE") await append("}}");
      await append("}");
      if (run.pageField === "NUMPAGES") await append("}}");
    }
    if (uri) await append("}}");
    await text(Infinity);
  };
  if (document.hasUnsupportedOdtTable) throw new Error("Unsupported ODT-to-RTF table structure");
  await append("{\\rtf1\\ansi\\ansicpg1252\\uc1\\deff0{\\fonttbl{\\f0 Arial;}{\\f1 Times New Roman;}{\\f2 Courier New;}}\n");
  // Color indices stay in paged storage, so the palette does not grow the JS heap.
  const colors = new IntegerTable(storage);
  let colorCount = 0;
  await append("{\\colortbl;");
  const palette = async (styles: ReturnType<NonNullable<RetainedTextBlocks["styles"]>>) => {
    for await (const run of styles) {
      await yieldTurn(signal);
      if (!run.color) continue;
      const rgb = parseInt(run.color, 16);
      if (await colors.get(BigInt(rgb)) !== undefined) continue;
      await colors.set(BigInt(rgb), BigInt(++colorCount));
      await append(`\\red${rgb >> 16}\\green${rgb >> 8 & 255}\\blue${rgb & 255};`);
    }
  };
  for (let block = 0; block < snapshot.count; block++) {
    await yieldTurn(signal);
    const table = await document.table(snapshot, block);
    if (table) {
      for (let row = 0; row < table.rows; row++) {
        const cells = await table.cells(row);
        for (let column = 0; column < cells; column++) await palette(table.styles!(row, column));
      }
    } else if (!await document.image(snapshot, block) && !await document.pageBreak(snapshot, block)) {
      await palette(document.styles(snapshot, block));
    }
  }
  await append("}\n");
  for (let block = 0; block < snapshot.count; block++) {
    signal.throwIfAborted();
    const table = await document.table(snapshot, block);
    if (table) {
      for (let row = 0; row < table.rows; row++) {
        const cells = await table.cells(row);
        await append("\\trowd\\trgaph108\\trleft0");
        for (let column = 0; column < cells; column++)
          await append(`\\cellx${Math.round((column + 1) * 9360 / cells)}`);
        await append("\n");
        for (let column = 0; column < cells; column++) {
          for await (const image of table.images!(row, column)) {
            void image;
            throw new Error("Unsupported ODT-to-RTF table image");
          }
          await append("{\\pard\\plain\\intbl\\f0\\fs22 ");
          await styledText(table.streamCell(row, column), table.styles!(row, column));
          await append("\\cell}\n");
        }
        await append("\\row\n");
      }
      continue;
    }
    const image = await document.image(snapshot, block);
    if (image) {
      if (image.pagePosition) throw new Error("Unsupported ODT-to-RTF positioned image");
      const header = await storage.read(image.position, Math.min(24, image.size));
      if (header.length !== 24 || ![137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82].every((byte, at) => header[at] === byte))
        throw new Error("Unsupported ODT-to-RTF image format: expected PNG");
      const view = new DataView(header.buffer, header.byteOffset, header.byteLength), width = view.getUint32(16), height = view.getUint32(20);
      if (!width || !height) throw new Error("Invalid ODT-to-RTF PNG dimensions");
      await append(`{\\pard{\\pict\\pngblip\\picw${width}\\pich${height}\\picwgoal${Math.round(image.width * 20)}\\pichgoal${Math.round(image.height * 20)} `);
      for (let offset = 0; offset < image.size; offset += 4096) {
        signal.throwIfAborted();
        const bytes = await storage.read(image.position + offset, Math.min(4096, image.size - offset));
        let hex = "";
        for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
        await append(hex);
        await yieldTurn(signal);
      }
      await append("}\\par}\n");
      continue;
    }
    const pageBreak = await document.pageBreak(snapshot, block);
    if (pageBreak) { await append("\\page\n"); continue; }
    const alignment = await document.alignment(snapshot, block);
    await append(`{\\pard\\plain\\f0\\fs22\\${alignment === "center" ? "qc" : alignment === "right" ? "qr" : "ql"} `);
    await styledText(document.streamBlock(snapshot, block), document.styles(snapshot, block));
    await append("\\par}\n");
  }
  await append("}\n");
  return output.finish();
}
