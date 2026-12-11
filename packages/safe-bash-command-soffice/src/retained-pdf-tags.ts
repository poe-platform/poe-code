import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { PdfSerializedOutputObject } from "@poe-code/pdf-ast";

/** Page-local roles, alternative text and MCIDs stay in caller-owned bounded storage. */
export class RetainedPdfTags {
  private readonly roles: IntegerTable;
  private readonly pages: IntegerTable;
  private count = 0;
  private first = 0;
  private open = false;
  constructor(private readonly storage: PagedStorage, private readonly signal: AbortSignal) {
    this.roles = new IntegerTable(storage); this.pages = new IntegerTable(storage);
  }
  async begin(level: number | "Figure", alt?: {position: number; size: number}): Promise<string> {
    if (this.open) return "";
    this.signal.throwIfAborted();
    await this.roles.set(BigInt(this.count * 3), BigInt(level === "Figure" ? 7 : Math.min(level, 6)));
    await this.roles.set(BigInt(this.count * 3 + 1), BigInt(alt?.position ?? 0));
    await this.roles.set(BigInt(this.count * 3 + 2), BigInt(alt?.size ?? 0));
    this.open = true;
    return `/${level === "Figure" ? level : level ? `H${Math.min(level, 6)}` : "P"} << /MCID ${this.count++ - this.first} >> BDC\n`;
  }
  end(): string {
    if (!this.open) return "";
    this.open = false;
    return "EMC\n";
  }
  async finishPage(page: number): Promise<void> {
    await this.pages.set(BigInt(page * 2), BigInt(this.first));
    await this.pages.set(BigInt(page * 2 + 1), BigInt(this.count - this.first));
    this.first = this.count;
  }
  async *objects(root: number, pageCount: number, selected?: readonly number[]): AsyncGenerator<PdfSerializedOutputObject> {
    const encoder = new TextEncoder(), {signal, pages, roles, storage} = this;
    async function* body(kind: "root" | "document" | "parents") {
      if (kind === "root") {
        yield encoder.encode(`<< /Type /StructTreeRoot /K [${root + 1} 0 R] /ParentTree ${root + 2} 0 R /ParentTreeNextKey ${pageCount} >>`);
        return;
      }
      yield encoder.encode(kind === "document" ? `<< /Type /StructElem /S /Document /P ${root} 0 R /K [` : "<< /Nums [");
      let element = root + 3;
      for (let index = 0; index < pageCount; index++) {
        const count = Number(await pages.get(BigInt((selected?.[index] ?? index) * 2 + 1)));
        if (kind === "parents") yield encoder.encode(`${index} [`);
        for (let mcid = 0; mcid < count; mcid++) { signal.throwIfAborted(); yield encoder.encode(`${element++} 0 R `); }
        if (kind === "parents") yield encoder.encode("] ");
      }
      yield encoder.encode("] >>");
    }
    for (const [index, kind] of (["root", "document", "parents"] as const).entries()) {
      let length = 0;
      for await (const bytes of body(kind)) length += bytes.length;
      yield {objectNumber: root + index, generationNumber: 0, body: {length, chunks: body(kind)}};
    }
    let element = root + 3;
    for (let index = 0; index < pageCount; index++) {
      const page = selected?.[index] ?? index;
      const first = Number(await pages.get(BigInt(page * 2))), count = Number(await pages.get(BigInt(page * 2 + 1)));
      for (let mcid = 0; mcid < count; mcid++) {
        signal.throwIfAborted();
        const key = BigInt((first + mcid) * 3), level = Number(await roles.get(key));
        const position = Number(await roles.get(key + 1n)), size = Number(await roles.get(key + 2n));
        async function* content() {
          yield encoder.encode(`<< /Type /StructElem /S /${level === 7 ? "Figure" : level ? `H${level}` : "P"} /P ${root + 1} 0 R /Pg ${6 + index * 2} 0 R /K ${mcid}`);
          if (size) {
            yield encoder.encode(" /Alt <feff");
            const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
            for (let offset = 0; offset < size; offset += 2048) {
              signal.throwIfAborted();
              const length = Math.min(2048, size - offset);
              const text = decoder.decode(await storage.read(position + offset, length), {stream: offset + length < size});
              let hex = "";
              for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, "0");
              yield encoder.encode(hex);
            }
            yield encoder.encode(">");
          }
          yield encoder.encode(" >>");
        }
        let length = 0;
        for await (const bytes of content()) length += bytes.length;
        yield {objectNumber: element++, generationNumber: 0, body: {length, chunks: content()}};
      }
    }
  }
}
