import { PdfFileSource, type PdfIndexStorage, type PdfRetainedDestination } from "@poe-code/pdf-ast";
import { sortMetadataIndices } from "./metadata-order.js";

export function formatDestination(name: string, target: NonNullable<PdfRetainedDestination["target"]>): string {
  const { kind, operands } = target;
  const coordinate = (index: number) => operands[index] == null ? "null" : operands[index]!.toFixed(0).padStart(4);
  let cell = ` ${kind}`.padEnd(25);
  if (kind === "XYZ") {
    const zoom = !operands[2] ? "null" : operands[2]!.toFixed(2).padStart(4);
    cell = ` XYZ ${coordinate(0)} ${coordinate(1)} ${zoom}      `;
  } else if (kind === "FitH" || kind === "FitV" || kind === "FitBH" || kind === "FitBV") {
    cell = ` ${kind} ${coordinate(0)}${" ".repeat(19 - kind.length)}`;
  } else if (kind === "FitR") {
    cell = ` FitR ${coordinate(0)} ${coordinate(1)} ${coordinate(2)} ${coordinate(3)}`;
  }
  return `${String(target.pageNumber).padStart(4)} [${cell}] "${name}"\n`;
}

/** Keep destination records on caller backing while sorting their offsets. */
export async function* sortedDestinations(input: AsyncIterable<PdfRetainedDestination>, storage: PdfIndexStorage, signal: AbortSignal): AsyncGenerator<PdfRetainedDestination> {
  async function* records() {
    for await (const destination of input) {
      // JSON escaping can expand a code unit to six ASCII characters; admit
      // the serialized string, encoded bytes and fixed record fields first.
      const release = storage.memoryBudget?.reserve(512 + 24 * (destination.name.length + (destination.target?.kind.length ?? 0)) + 64 * (destination.target?.operands.length ?? 0));
      try {
        const bytes = new TextEncoder().encode(JSON.stringify(destination));
        const header = new Uint8Array(4);
        new DataView(header.buffer).setUint32(0, bytes.length);
        yield header; yield bytes;
      } finally { release?.(); }
    }
  }
  const source = await PdfFileSource.fromStream(storage.fs, storage.directory, records(), { signal, ...(storage.memoryBudget ? { memoryBudget: storage.memoryBudget } : {}) });
  async function length(offset: number) {
    const bytes = await source.read(offset, 4, signal);
    return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
  }
  async function read(offset: number): Promise<PdfRetainedDestination> {
    return JSON.parse(new TextDecoder().decode(await source.read(offset + 4, await length(offset), signal))) as PdfRetainedDestination;
  }
  async function* offsets() {
    for (let offset = 0; offset < source.size;) { yield offset; offset += 4 + await length(offset); }
  }
  let failed = false;
  try {
    const compare = async (a: number, b: number) => {
      const left = await read(a), right = await read(b);
      return (left.target?.pageNumber ?? 0) - (right.target?.pageNumber ?? 0) ||
        (left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
    };
    for await (const offset of sortMetadataIndices(offsets(), compare, storage, signal)) yield await read(offset);
  } catch (error) { failed = true; throw error; }
  finally { await source.close().catch(error => { if (!failed) throw error; }); }
}
