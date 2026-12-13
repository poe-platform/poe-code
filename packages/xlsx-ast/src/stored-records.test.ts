import { expect, it, vi } from 'vitest';
import { parseXmlStream, type XmlElement } from '@poe-code/safe-fs/xml';
import { defaultSsconvertLimits, type CapabilityContext } from '@poe-code/spreadsheet-engine';
import { createXlsxRecords } from './stored-records.js';

it('stores repeated namespace scopes once per record and replays independent maps in any order', async () => {
  const bytes = new Uint8Array(128 * 1024), cleanup: (() => void | Promise<void>)[] = [];
  let allocated = 0;
  const close = vi.fn(async () => { bytes.fill(0); }), release = vi.fn();
  const context: CapabilityContext = {
    signal: new AbortController().signal, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: 'C', timezone: 'UTC' }, own(fn) { cleanup.push(fn); },
    createWorkingStorage() { return {
      allocate(length) { const address = allocated; allocated += length; if (allocated > bytes.length) throw Error('quota'); return address; },
      async read(position, length) { return bytes.subarray(position, position + length); },
      async write(position, value) { bytes.set(value, position); }, close
    }; }
  };
  const records = createXlsxRecords(context, release);
  const declarations = Array.from({ length: 8 }, (_, i) => `xmlns:p${i}="urn:retained:namespace:${i}:${'x'.repeat(40)}"`).join(' ');
  const row = await parseXmlStream([`<row xmlns="urn:sheet" ${declarations}>` +
    Array.from({ length: 20 }, (_, i) => `<c r="A${i}"><v>${i}</v></c>`).join('') + '</row>']);
  const shadowed = await parseXmlStream([`<row xmlns="urn:sheet" xmlns:p="urn:outer" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="p" mc:PreserveAttributes="p:flag" p:flag="keep">
    <p:unknown>before<![CDATA[é😀]]><!--retained--><p:child xmlns:p="urn:inner" p:flag="local" mc:ProcessContent="p:item"><p:item/></p:child>after</p:unknown>
    <plain xmlns="" xmlns:p="urn:third" p:flag="unqualified"><p:item/></plain><p:unknown/>
  </row>`]);
  // Recognition can rebuild nodes with a different property order.
  const { namespaces, ...rest } = shadowed;
  const reordered = { ...rest, namespaces };
  try {
    const first = await records.serial(() => records.append(row));
    const firstEnd = allocated;
    const second = await records.serial(() => records.append(reordered));
    const third = await records.serial(() => records.append(row));
    expect((await records.serial(() => records.read(third))).value).toEqual(row);
    expect((await records.serial(() => records.read(second))).value).toEqual(shadowed);
    const restored = await records.serial(() => records.read<XmlElement>(first));
    expect(restored).toEqual({ value: row, end: firstEnd });
    (restored.value.children[0]!.namespaces as Map<string, string>).set('p0', 'changed');
    expect(restored.value.children[1]!.namespaces.get('p0')).toBe(row.namespaces.get('p0'));
    expect((await records.serial(() => records.read(first))).value).toEqual(row);
    // The 41 elements share a scope; their storage must fit a single transfer page.
    expect(firstEnd).toBeLessThan(16384);
    const payload = new TextDecoder().decode(bytes.subarray(first + 8, firstEnd));
    expect(payload.split(JSON.stringify([...row.namespaces]))).toHaveLength(2);
  } finally { for (const fn of cleanup.reverse()) await fn(); }
  expect(close).toHaveBeenCalledOnce(); expect(release).toHaveBeenCalledOnce();
  await expect(records.serial(() => records.read(0))).rejects.toMatchObject({ cause: { message: 'XLSX record storage is closed' } });
});
