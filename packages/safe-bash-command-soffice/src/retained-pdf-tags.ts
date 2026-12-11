import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { PdfSerializedOutputObject } from "@poe-code/pdf-ast";

/** Page-local paragraph roles and MCIDs stay in caller-owned bounded storage. */
export class RetainedPdfTags {
  private readonly roles: IntegerTable;
  private readonly pages: IntegerTable;
  private count = 0;
  private first = 0;
  private open = false;
  constructor(storage: PagedStorage, private readonly signal: AbortSignal) {
    this.roles = new IntegerTable(storage); this.pages = new IntegerTable(storage);
  }
  async begin(level: number): Promise<string> {
    if (this.open) return "";
    this.signal.throwIfAborted();
    await this.roles.set(BigInt(this.count), BigInt(Math.min(level, 6)));
    this.open = true;
    return `/${level ? `H${Math.min(level, 6)}` : "P"} << /MCID ${this.count++ - this.first} >> BDC\n`;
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
    const encoder = new TextEncoder(), {signal, pages, roles} = this;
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
        const level = Number(await roles.get(BigInt(first + mcid)));
        const bytes = encoder.encode(`<< /Type /StructElem /S /${level ? `H${level}` : "P"} /P ${root + 1} 0 R /Pg ${6 + index * 2} 0 R /K ${mcid} >>`);
        yield {objectNumber: element++, generationNumber: 0, body: {length: bytes.length, chunks: (async function* () { yield bytes; })()}};
      }
    }
  }
}
