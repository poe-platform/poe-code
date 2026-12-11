import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { PdfSerializedOutputObject } from "@poe-code/pdf-ast";

const roles = ["P", "H1", "H2", "H3", "H4", "H5", "H6", "Figure", "Table", "TR", "TD"];

/** Page-local structure and MCIDs stay in caller-owned bounded storage. */
export class RetainedPdfTags {
  // Each node stores role, parent, first/last child, next sibling, MCID, ColSpan, alternative-text position/size.
  // Node handles are one-based so zero means no parent/child.
  private readonly nodes: IntegerTable;
  private readonly pages: IntegerTable;
  private count = 0;
  private first = 0;
  private mcid = 0;
  private open = false;
  constructor(private readonly storage: PagedStorage, private readonly signal: AbortSignal) {
    this.nodes = new IntegerTable(storage); this.pages = new IntegerTable(storage);
  }
  async structure(role: number | "Figure" | "Table" | "TR" | "TD", parent = 0, colSpan = 1): Promise<number> {
    this.signal.throwIfAborted();
    const node = ++this.count;
    await this.nodes.set(BigInt(node * 9), BigInt(typeof role === "number" ? role : roles.indexOf(role)));
    await this.nodes.set(BigInt(node * 9 + 1), BigInt(parent));
    if (colSpan > 1) await this.nodes.set(BigInt(node * 9 + 6), BigInt(colSpan));
    if (parent) {
      const last = Number(await this.nodes.get(BigInt(parent * 9 + 3)) ?? 0n);
      await this.nodes.set(BigInt(last ? last * 9 + 4 : parent * 9 + 2), BigInt(node));
      await this.nodes.set(BigInt(parent * 9 + 3), BigInt(node));
    }
    return node;
  }
  async begin(level: number | "Figure", alt?: {position: number; size: number}, parent = 0): Promise<string> {
    if (this.open) return "";
    const role = level === "Figure" ? 7 : Math.min(level, 6), node = await this.structure(role, parent);
    await this.nodes.set(BigInt(node * 9 + 5), BigInt(this.mcid));
    if (alt?.size) {
      await this.nodes.set(BigInt(node * 9 + 7), BigInt(alt.position));
      await this.nodes.set(BigInt(node * 9 + 8), BigInt(alt.size));
    }
    this.open = true;
    return `/${roles[role]} << /MCID ${this.mcid++} >> BDC\n`;
  }
  end(): string {
    if (!this.open) return "";
    this.open = false;
    return "EMC\n";
  }
  async finishPage(page: number): Promise<void> {
    await this.pages.set(BigInt(page * 2), BigInt(this.first));
    await this.pages.set(BigInt(page * 2 + 1), BigInt(this.count - this.first));
    this.first = this.count; this.mcid = 0;
  }
  async *objects(root: number, pageCount: number, selected?: readonly number[]): AsyncGenerator<PdfSerializedOutputObject> {
    const encoder = new TextEncoder(), {signal, pages, nodes, storage} = this;
    async function* body(kind: "root" | "document" | "parents") {
      if (kind === "root") {
        yield encoder.encode(`<< /Type /StructTreeRoot /K [${root + 1} 0 R] /ParentTree ${root + 2} 0 R /ParentTreeNextKey ${pageCount} >>`);
        return;
      }
      yield encoder.encode(kind === "document" ? `<< /Type /StructElem /S /Document /P ${root} 0 R /K [` : "<< /Nums [");
      let element = root + 3;
      for (let index = 0; index < pageCount; index++) {
        const page = selected?.[index] ?? index;
        const first = Number(await pages.get(BigInt(page * 2))), count = Number(await pages.get(BigInt(page * 2 + 1)));
        if (kind === "parents") yield encoder.encode(`${index} [`);
        for (let offset = 0; offset < count; offset++) {
          signal.throwIfAborted();
          const node = first + offset + 1;
          if (kind === "document" ? !await nodes.get(BigInt(node * 9 + 1)) : (await nodes.get(BigInt(node * 9)) ?? 0n) <= 7n)
            yield encoder.encode(`${element + offset} 0 R `);
        }
        element += count;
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
      const base = element - first - 1;
      for (let offset = 0; offset < count; offset++) {
        signal.throwIfAborted();
        const node = first + offset + 1;
        async function* contents() {
          const role = Number(await nodes.get(BigInt(node * 9))), parent = Number(await nodes.get(BigInt(node * 9 + 1)) ?? 0n);
          yield encoder.encode(`<< /Type /StructElem /S /${roles[role]} /P ${parent ? base + parent : root + 1} 0 R /Pg ${6 + index * 2} 0 R /K `);
          if (role <= 7) yield encoder.encode(String(await nodes.get(BigInt(node * 9 + 5))));
          else {
            yield encoder.encode("[");
            for (let child = Number(await nodes.get(BigInt(node * 9 + 2)) ?? 0n); child; child = Number(await nodes.get(BigInt(child * 9 + 4)) ?? 0n)) {
              signal.throwIfAborted(); yield encoder.encode(`${base + child} 0 R `);
            }
            yield encoder.encode("]");
          }
          const colSpan = await nodes.get(BigInt(node * 9 + 6)) ?? 0n;
          if (colSpan > 1n) yield encoder.encode(` /A << /O /Table /ColSpan ${colSpan} >>`);
          const position = Number(await nodes.get(BigInt(node * 9 + 7))), size = Number(await nodes.get(BigInt(node * 9 + 8)));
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
        for await (const bytes of contents()) length += bytes.length;
        yield {objectNumber: element++, generationNumber: 0, body: {length, chunks: contents()}};
      }
    }
  }
}
