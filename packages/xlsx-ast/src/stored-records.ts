import type { XmlElement } from '@poe-code/safe-fs/xml';
import { ZipStorageFailure, yieldEventLoop } from '@poe-code/office-package';
import { SsconvertError, type CapabilityContext, type WorkingStorage } from '@poe-code/spreadsheet-engine/contracts';

/** Length-prefixed UTF-8 records share one serialized 16 KiB transfer window.
 * Ordered XML content is canonical; children/text are reconstructed on replay. */
export function createXlsxRecords(context: CapabilityContext, release: () => void) {
  let storage: WorkingStorage | undefined = undefined;
  let closed = false, closing: Promise<void> | undefined, pending: Promise<unknown> = Promise.resolve();
  const scratch = new Uint8Array(16384), view = new DataView(scratch.buffer), encoder = new TextEncoder();
  const check = () => { context.signal.throwIfAborted(); if (closed) throw new SsconvertError('invalid-request', 'XLSX record storage is closed'); };
  context.own(() => { closed = true; return closing ??= pending.then(async () => { scratch.fill(0); release(); await storage?.close(); }); });
  try {
    check();
    if (!context.createWorkingStorage) throw new SsconvertError('capability-denied', 'XLSX records require caller storage');
    storage = context.createWorkingStorage(); check();
  } catch (error) { throw new ZipStorageFailure(error); }
  let work = 0;
  function serial<T>(action: () => Promise<T>): Promise<T> {
    const result = pending.then(async () => {
      check();
      // Memory-backed reads and writes only yield microtasks. Give deadlines a
      // task turn during both record construction and every replay.
      if (++work % 64 === 0) { await yieldEventLoop(); check(); }
      return action();
    }).catch(error => { throw error instanceof ZipStorageFailure ? error : new ZipStorageFailure(error); });
    pending = result.then(() => undefined, () => undefined); return result;
  }
  async function append(value: unknown): Promise<number> {
    // Share equal scopes within this record only: no workbook-sized resident
    // dictionary, and every record remains independently replayable.
    const namespaces = new Map<string, number>();
    const text = JSON.stringify(value, function(key, value: unknown) {
      if (this.kind === 'element' && (key === 'children' || key === 'text')) return undefined;
      if (this.kind === 'element' && key === 'namespaces' && value instanceof Map) {
        const entries = [...value], scope = JSON.stringify(entries), index = namespaces.get(scope);
        if (index !== undefined) return index;
        namespaces.set(scope, namespaces.size);
        return entries;
      }
      return value instanceof Map ? [...value] : value;
    });
    let length = 0;
    for (const character of text) {
      const point = character.codePointAt(0)!;
      length += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    }
    const address = storage!.allocate(8 + length);
    view.setFloat64(0, length, true); await storage!.write(address, scratch.subarray(0, 8)); check();
    for (let at = 0, offset = 0; at < text.length;) {
      const { read, written } = encoder.encodeInto(text.slice(at), scratch);
      await storage!.write(address + 8 + offset, scratch.subarray(0, written)); check();
      at += read; offset += written;
    }
    return address;
  }
  async function read<T>(address: number): Promise<{ value: T; end: number }> {
    const header = await storage!.read(address, 8); check();
    if (header.length !== 8) throw new SsconvertError('io', 'Truncated XLSX record header');
    const length = new DataView(header.buffer, header.byteOffset, 8).getFloat64(0, true);
    if (!Number.isSafeInteger(length) || length < 0 || length > Number.MAX_SAFE_INTEGER - address - 8) throw new SsconvertError('io', 'Invalid XLSX record length');
    let text = '';
    const decoder = new TextDecoder('utf-8', { fatal: true });
    for (let at = 0; at < length; at += scratch.length) {
      const take = Math.min(scratch.length, length - at), bytes = await storage!.read(address + 8 + at, take); check();
      if (bytes.length !== take) throw new SsconvertError('io', 'Truncated XLSX record payload');
      text += decoder.decode(bytes, { stream: true });
    }
    text += decoder.decode();
    const namespaces: [string, string][][] = [];
    const value = JSON.parse(text, function(key, value: unknown) {
      // Resolve fields in serialized order, before the element reviver runs;
      // an element's namespaces may appear before or after its content.
      if (this.kind === 'element' && key === 'namespaces') {
        const entries = typeof value === 'number' ? namespaces[value] : value as [string, string][];
        if (!entries) throw new SsconvertError('io', 'Invalid XLSX namespace reference');
        if (typeof value !== 'number') namespaces.push(entries);
        return new Map(entries);
      }
      if (value && typeof value === 'object' && 'kind' in value && value.kind === 'element') {
        const node = value as XmlElement;
        return { ...node,
          children: node.content.filter(item => item.kind === 'element'),
          text: node.content.filter(item => item.kind === 'text' || item.kind === 'cdata').map(item => item.text).join('') };
      }
      return value;
    }) as T;
    return { value, end: address + 8 + length };
  }
  return { storage, check, serial, append, read };
}
