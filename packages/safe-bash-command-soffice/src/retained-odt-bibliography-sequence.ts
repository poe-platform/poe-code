import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import {OfficeXml, SpanMap} from "./retained-office-xml.js";

/** Number distinct Writer bibliography entries in source order, independently of layout visits. */
export async function retainOdtBibliographySequence(index: OfficeXml, storage: PagedStorage, signal: AbortSignal): Promise<IntegerTable> {
  const numbers = new IntegerTable(storage), entries = new SpanMap(storage, signal);
  let count = 0;
  for await (const body of index.elements(0, index.count, ["body"])) {
    for await (const mark of index.elements(body.open + 1, body.end, ["bibliography-mark"], true)) {
      const key = {position: storage.allocate(0), size: 0};
      // Writer compares the entry fields, not the display cache or attribute order.
      // NUL cannot occur in XML values, so it separates streamed fields unambiguously.
      for (const name of ["identifier", "bibliography-type", "address", "annote", "author", "booktitle", "chapter",
        "edition", "editor", "howpublished", "institution", "journal", "month", "note", "number", "organizations",
        "pages", "publisher", "school", "series", "title", "report-type", "volume", "year", "url",
        "custom1", "custom2", "custom3", "custom4", "custom5", "isbn", "local-url", "target-type", "target-url"]) {
        const range = await index.attribute(mark, name);
        if (range) for await (const bytes of index.xml.value(range, true)) {
          signal.throwIfAborted();
          await storage.append(bytes); key.size += bytes.length;
        }
        await storage.append(Uint8Array.of(0)); key.size++;
      }
      // The map retains the first source occurrence; its number lives in the same table.
      const first = await entries.get(key);
      const number = first ? (await numbers.get(BigInt(first.position)))! : BigInt(++count);
      await numbers.set(BigInt(mark.first), number);
      if (!first) await entries.set(key, {position: mark.first, size: 0});
    }
  }
  return numbers;
}
