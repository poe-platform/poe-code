import { docxColumnTextWidth } from "./docx-columns.js";
import { measureStandard14TextWidth } from "@poe-code/pdf-ast";
import { docxStoryLayout } from "./docx-stories.js";
import { decodeJpegToStorage } from "@poe-code/image-ast";
import { RetainedPdf } from "./retained-pdf-storage.js";
import { retainPdfImage } from "./retained-pdf-image.js";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { RetainedTextBlocks, RetainedTextSnapshot } from "./retained-blocks.js";
import type { RetainedSofficeContext } from "./retained-input.js";

/** Preserve Writer's wrapping and page layout while words, page content and
 * output objects live in caller storage, including arbitrarily long words. */
export async function retainTextPdf(storage: PagedStorage, text: RetainedTextBlocks, snapshot: RetainedTextSnapshot,
  title: string, context: RetainedSofficeContext, filterOptions?: string): Promise<{ size: number; read(): AsyncGenerator<Uint8Array> }> {
  const { signal } = context, words = new IntegerTable(storage), pdf = new RetainedPdf(storage, context);
  const {width, height} = text.pageSize ?? {width: 612, height: 792};
  const layout = docxStoryLayout(width, height, text.stories), {contentWidth, left} = layout;
  let y = layout.top, column = 0, pageNotes: string[] = [];
  const columnLeft = () => left + column * (contentWidth + (text.stories?.columnGap ?? 0));
  const bodyBottom = () => layout.bottom + (pageNotes.length ? pageNotes.length * 15 + 10 : 0);
  const finishPage = async () => {
    for (const [index, line] of pageNotes.entries()) {
      await pdf.append(`q\n0 0 0 rg\nBT\n1 0 0 1 ${left} ${layout.bottom + (pageNotes.length - index - 1) * 15} Tm\n`);
      await pdf.text(line, false, 11); await pdf.append("ET\nQ\n");
    }
    pageNotes = [];
    for (const kind of ["header", "footer"] as const) {
      for (const [index, line] of (text.stories?.[kind] ?? []).entries()) {
        await pdf.append(`q\n0 0 0 rg\nBT\n1 0 0 1 ${left} ${(kind === "header" ? layout.headerY : layout.footerY) - index * 15} Tm\n`);
        await pdf.text(line, false, 11); await pdf.append("ET\nQ\n");
      }
    }
    await pdf.finishPage(); y = layout.top; column = 0;
  };
  const nextColumn = async () => {
    if (text.stories?.columnGap !== undefined && column === 0) { column = 1; y = layout.top; }
    else await finishPage();
  };
  for (let block = 0; block < snapshot.count; block++) {
    signal.throwIfAborted();
    const pageBreak = await text.pageBreak?.(snapshot, block);
    if (pageBreak) { if (pageBreak === "always" || y !== layout.top || column) await finishPage(); continue; }
    const image = await text.image?.(snapshot, block);
    if (image) {
      const retained = await retainPdfImage(storage, image, signal);
      if (!retained) throw new Error("Invalid referenced DOCX image");
      if (retained.jpeg) await decodeJpegToStorage({size: image.size, read: (offset, length) => storage.read(image.position + offset, length)}, storage, signal);
      if (y - (image.height + 12) < bodyBottom()) await finishPage();
      await pdf.image(retained, {x: left, y: y - image.height, width: image.width, height: image.height});
      y -= image.height + 12;
      continue;
    }
    const table = await text.table?.(snapshot, block);
    if (table) {
      const width = contentWidth / table.columns;
      const headerRows = table.headerRows ?? 0;
      if (headerRows) {
        const needed = Math.min(headerRows + 1, table.rows) * 22 + 6;
        if (layout.top - needed < layout.bottom) throw new Error("Unsupported table headers: do not fit on page with a data row");
        if (y - needed < bodyBottom()) await finishPage();
      }
      const drawRow = async (row: number) => {
        signal.throwIfAborted();
        const bottom = y - 22;
        await pdf.append(row === 0 ? `q\n0.92 0.94 0.97 rg\n0.5 0.55 0.62 RG\n0.75 w\n${left} ${bottom} ${contentWidth} 22 re\nB\nQ\n` : `q\n0.7 0.72 0.75 RG\n0.5 w\n${left} ${bottom} ${contentWidth} 22 re\nS\nQ\n`);
        const cells = await table.cells(row);
        for (let cell = 0; cell < cells; cell++) {
          const x = left + cell * width;
          if (cell) await pdf.append(`q\n0.7 0.72 0.75 RG\n0.5 w\n${x} ${bottom} m\n${x} ${y} l\nS\nQ\n`);
          await pdf.append(`q\n0 0 0 rg\nBT\n/${row === 0 ? "Heading" : "Body"} 10 Tf\n1 0 0 1 ${x + 6} ${bottom + 6} Tm\n`);
          const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
          for await (const bytes of table.streamCell(row, cell)) {
            const value = decoder.decode(bytes, { stream: true });
            if (value) await pdf.text(value, row === 0, 10);
          }
          const tail = decoder.decode();
          if (tail) await pdf.text(tail, row === 0, 10);
          await pdf.append("ET\nQ\n");
        }
        y = bottom; await yieldTurn(signal);
      };
      for (let row = 0; row < table.rows; row++) {
        if (y - 28 < bodyBottom()) {
          await finishPage();
          for (let header = 0; header < headerRows; header++) await drawRow(header);
        }
        await drawRow(row);
      }
      y -= 14; continue;
    }
    const heading = await text.isHeading(snapshot, block), columns = text.stories?.columnGap !== undefined;
    const maximum = columns ? Math.floor(contentWidth * 1000) : Math.max(1, Math.floor(contentWidth * (heading ? 48 : 84) / 504));
    const space = columns ? docxColumnTextWidth(" ", heading) : 1, decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    let position = 0, start = 0, wordBytes = 0, wordUnits = 0, count = 0;
    const finishWord = async () => {
      if (!wordBytes) return;
      await words.set(BigInt(count * 3), BigInt(start)); await words.set(BigInt(count * 3 + 1), BigInt(wordBytes));
      await words.set(BigInt(count * 3 + 2), BigInt(wordUnits)); count++; wordBytes = 0; wordUnits = 0;
    };
    const scan = async (value: string) => {
      for (const character of value) {
        const point = character.codePointAt(0)!;
        const bytes = point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
        if (!character.trim()) {
          await finishWord();
          if (character === "\n") {
            // A zero-length word marks a forced line boundary, including blank lines.
            await words.set(BigInt(count * 3), BigInt(position));
            await words.set(BigInt(count * 3 + 1), 0n);
            await words.set(BigInt(count * 3 + 2), 0n); count++;
          }
        }
        else {
          const units = columns ? docxColumnTextWidth(character, heading) : character.length;
          if (columns && wordUnits + units > maximum) await finishWord();
          if (!wordBytes) start = position;
          wordBytes += bytes; wordUnits += units;
        }
        position += bytes;
      }
    };
    for await (const bytes of text.streamBlock(snapshot, block)) { await scan(decoder.decode(bytes, { stream: true })); await yieldTurn(signal); }
    await scan(decoder.decode()); await finishWord();
    const notes = await text.footnotes?.(snapshot, block) ?? [];
    if (notes.length) {
      let lines = 1, units = 0;
      for (let word = 0; word < count; word++) {
        const next = Number(await words.get(BigInt(word * 3 + 2)));
        if (!next) { lines++; units = 0; }
        else if (units && units + space + next > maximum) { lines++; units = next; }
        else units += (units ? space : 0) + next;
      }
      const needed = lines * (heading ? 24 : 15) + 11 + notes.length * 15 + 10;
      if (layout.top - needed < layout.bottom) throw new Error("Unsupported DOCX footnote paragraph: does not fit on page");
      if (y - needed < bodyBottom()) await finishPage();
      pageNotes.push(...notes);
    }
    const styles = text.styles?.(snapshot, block)[Symbol.asyncIterator]();
    let style = await styles?.next();
    let first = 0, end = 0;
    do {
      end = first;
      let units = 0;
      while (end < count) {
        const next = Number(await words.get(BigInt(end * 3 + 2)));
        if (next === 0 || (end > first && units + space + next > maximum)) break;
        units += (end > first ? space : 0) + next; end++;
      }
      if (y - (heading ? 26 : 16) < bodyBottom()) await nextColumn();
      await pdf.append(`q\n${heading ? "0.1 0.15 0.28" : "0.15 0.15 0.15"} rg\nBT\n/${heading ? "Heading" : "Body"} ${heading ? 18 : 11} Tf\n1 0 0 1 ${columnLeft()} ${y} Tm\n`);
      const size = heading ? 18 : 11;
      let x = columnLeft(), link: {uri: {position: number; size: number}; left: number; right: number} | undefined;
      const finishLink = async () => {
        if (link) await pdf.link(link.uri, [link.left, y - size * 0.25, link.right, y + size]);
        link = undefined;
      };
      for (let word = first; word < end; word++) {
        if (word > first) { await pdf.append("( ) Tj\n"); x += measureStandard14TextWidth(" ", "Helvetica", size); }
        const range = { start: Number(await words.get(BigInt(word * 3))), length: Number(await words.get(BigInt(word * 3 + 1))) };
        let offset = range.start;
        const limit = range.start + range.length;
        while (offset < limit) {
          while (style && !style.done && style.value.start + style.value.length <= offset) style = await styles!.next();
          const active = style && !style.done && style.value.start <= offset ? style.value : undefined;
          const end = Math.min(limit, active ? active.start + active.length : style && !style.done ? style.value.start : limit);
          if (link?.uri.position !== active?.uri?.position) await finishLink();
          if (active?.uri && !link) link = {uri: active.uri, left: x, right: x};
          const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
          for await (const bytes of text.streamBlock(snapshot, block, {start: offset, length: end - offset})) {
            const value = decoder.decode(bytes, { stream: true });
            if (value) x += await pdf.text(value, heading || !!active?.bold, size, active?.italic);
          }
          const tail = decoder.decode();
          if (tail) x += await pdf.text(tail, heading || !!active?.bold, size, active?.italic);
          if (link) link.right = x;
          offset = end;
        }
      }
      await finishLink();
      if (first === end) await pdf.append("() Tj\n");
      await pdf.append("ET\nQ\n"); y -= heading ? 24 : 15; first = end < count && await words.get(BigInt(end * 3 + 2)) === 0n ? end + 1 : end;
      await yieldTurn(signal);
      // A consumed boundary still starts a line, even at the end of the block.
    } while (end < count);
    y -= heading ? 4 : 5;
  }
  await finishPage();
  return pdf.save({width, height, title, creator: "LibreOffice 24.8 (@poe-code/pdf-ast)", filterOptions});
}
