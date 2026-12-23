import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { PdfSerializedOutputObject } from "@poe-code/pdf-ast";

const roles = ["P", "H1", "H2", "H3", "H4", "H5", "H6", "Figure", "Table", "TR", "TD", "Link"];

/** Page-local structure and MCIDs stay in caller-owned bounded storage. */
export class RetainedPdfTags {
  // Each node stores role, parent, first/last child, next sibling, MCID, ColSpan, alternative-text position/size.
  // Link nodes reuse the alternative-text position for their page-local annotation index + 1.
  // Role 12 records another MCID owned by its parent, without a separate StructElem.
  // Node handles are one-based so zero means no parent/child.
  private readonly nodes: IntegerTable;
  private readonly pages: IntegerTable;
  private count = 0;
  private first = 0;
  private mcid = 0;
  private open = false;
  private paragraph = 0;
  link = 0;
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
    this.open = true; this.paragraph = node;
    return `/${roles[role]} << /MCID ${this.mcid++} >> BDC\n`;
  }
  async beginLink(node = 0): Promise<string> {
    if (!this.open || this.link) return "";
    this.link = node || await this.structure(11, this.paragraph);
    const content = node ? await this.structure(12, node) : this.link;
    await this.nodes.set(BigInt(content * 9 + 5), BigInt(this.mcid));
    return `EMC\n/Link << /MCID ${this.mcid++} >> BDC\n`;
  }
  async endLink(): Promise<string> {
    if (!this.link) return "";
    this.link = 0;
    const content = await this.structure(12, this.paragraph);
    await this.nodes.set(BigInt(content * 9 + 5), BigInt(this.mcid));
    const role = Number(await this.nodes.get(BigInt(this.paragraph * 9)));
    return `EMC\n/${roles[role]} << /MCID ${this.mcid++} >> BDC\n`;
  }
  async annotate(node: number, index: number): Promise<void> {
    await this.nodes.set(BigInt(node * 9 + 7), BigInt(index + 1));
  }
  end(): string {
    if (!this.open) return "";
    this.open = false; this.paragraph = 0; this.link = 0;
    return "EMC\n";
  }
  async finishPage(page: number): Promise<void> {
    await this.pages.set(BigInt(page * 2), BigInt(this.first));
    await this.pages.set(BigInt(page * 2 + 1), BigInt(this.count - this.first));
    this.first = this.count; this.mcid = 0;
  }
  async *objects(root: number, pageCount: number, annotations: IntegerTable, pageAnnotations: IntegerTable, selected?: readonly number[]): AsyncGenerator<PdfSerializedOutputObject> {
    const encoder = new TextEncoder(), {signal, pages, nodes, storage} = this;
    async function annotationObject(index: number, node: number): Promise<number> {
      const link = Number(await nodes.get(BigInt(node * 9 + 7)) ?? 0n);
      if (!link) return 0;
      const page = selected?.[index] ?? index;
      const notes = Number(await pageAnnotations.get(BigInt(page * 2 + 1))) - Number(await pageAnnotations.get(BigInt(page * 2)));
      return Number(await annotations.get(BigInt(index))) + notes + link - 1;
    }
    async function* body(kind: "root" | "document" | "parents") {
      if (kind === "root") {
        yield encoder.encode(`<< /Type /StructTreeRoot /K [${root + 1} 0 R] /ParentTree ${root + 2} 0 R /ParentTreeNextKey ${root} >>`);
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
          const role = Number(await nodes.get(BigInt(node * 9)) ?? 0n);
          const parent = Number(await nodes.get(BigInt(node * 9 + 1)) ?? 0n);
          if (kind === "document" ? !parent : role <= 7 || role >= 11)
            yield encoder.encode(`${role === 12 ? element - first - 1 + parent : element + offset} 0 R `);
        }
        if (kind === "parents") yield encoder.encode("] ");
        element += count;
      }
      if (kind === "parents") {
        element = root + 3;
        for (let index = 0; index < pageCount; index++) {
          const page = selected?.[index] ?? index;
          const first = Number(await pages.get(BigInt(page * 2))), count = Number(await pages.get(BigInt(page * 2 + 1)));
          for (let offset = 0; offset < count; offset++) {
            signal.throwIfAborted();
            const node = first + offset + 1;
            if (await nodes.get(BigInt(node * 9)) !== 11n) continue;
            const annotation = await annotationObject(index, node);
            if (annotation) yield encoder.encode(`${annotation} ${element + offset} 0 R `);
          }
          element += count;
        }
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
        if (await nodes.get(BigInt(node * 9)) === 12n) { element++; continue; }
        async function* contents() {
          const role = Number(await nodes.get(BigInt(node * 9))), parent = Number(await nodes.get(BigInt(node * 9 + 1)) ?? 0n);
          yield encoder.encode(`<< /Type /StructElem /S /${roles[role]} /P ${parent ? base + parent : root + 1} 0 R /Pg ${6 + index * 2} 0 R /K `);
          const firstChild = Number(await nodes.get(BigInt(node * 9 + 2)) ?? 0n);
          if (role <= 7 && !firstChild) yield encoder.encode(String(await nodes.get(BigInt(node * 9 + 5))));
          else {
            yield encoder.encode("[");
            if (role <= 7 || role >= 11) yield encoder.encode(`${await nodes.get(BigInt(node * 9 + 5))} `);
            for (let child = Number(await nodes.get(BigInt(node * 9 + 2)) ?? 0n); child; child = Number(await nodes.get(BigInt(child * 9 + 4)) ?? 0n)) {
              signal.throwIfAborted();
              yield encoder.encode(await nodes.get(BigInt(child * 9)) === 12n
                ? `${await nodes.get(BigInt(child * 9 + 5))} ` : `${base + child} 0 R `);
            }
            if (role === 11) {
              const annotation = await annotationObject(index, node);
              if (annotation) yield encoder.encode(`<< /Type /OBJR /Obj ${annotation} 0 R >> `);
            }
            yield encoder.encode("]");
          }
          const colSpan = await nodes.get(BigInt(node * 9 + 6)) ?? 0n;
          if (colSpan > 1n) yield encoder.encode(` /A << /O /Table /ColSpan ${colSpan} >>`);
          const position = Number(await nodes.get(BigInt(node * 9 + 7))), size = Number(await nodes.get(BigInt(node * 9 + 8)));
          if (role === 7 && size) {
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
