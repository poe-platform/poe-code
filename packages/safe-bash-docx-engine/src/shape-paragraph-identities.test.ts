import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { Volume } from 'memfs';
import { inspectDocumentShapes, editDocumentShapes } from './index.js';
import { openDocumentLocations } from './locations.js';
import { DocumentXmlEditor } from './xml-write.js';
import { box } from '../tests/fixtures/shapes.js';
import { textFixture, textContext } from '../tests/fixtures/text.js';

const identities = 'xmlns:x="http://schemas.microsoft.com/office/word/2010/wordml" x:paraId="01234567" x:textId="89ABCDEF"';

it.each(['plain', 'noids'])('edits the Apache POI %s box while retaining identities and the package envelope', async name => {
  const input = new Uint8Array(readFileSync(new URL(`../tests/fixtures/apache-poi-shape-identities/${name}.docx`, import.meta.url)));
  const original = input.slice();
  const listing = await inspectDocumentShapes(input, {}, textContext);
  expect(listing.items[0]).toMatchObject({ support: 'edit', details: { editSupport: 'supported' } });
  const before = await openDocumentLocations(input, textContext);
  const selected = before.shapeCarrier(listing.items[0]!.location.token).bodies[0]!.node.children[0]!;
  const source = before.snapshot().members.find(member => member.name === 'word/document.xml')!.bytes;
  const sourceXml = new TextDecoder().decode(source);
  const editor = new DocumentXmlEditor(source);
  let paragraph = editor.root;
  for (const index of before.shapeStory(listing.items[0]!.location.token).value.path) paragraph = paragraph.children[index]!;
  paragraph = paragraph.children[0]!;
  const oldParagraph = editor.sourceXml(paragraph);
  const volume = Volume.fromJSON({ '/output': '' });
  await editDocumentShapes(input, { operation: 'shapes.set', options: { shape: 1, text: 'Updated floating label', output: '-' } }, {
    ...textContext, encoding: { order: 'input', compression: 'store' },
    stdout: { async write(bytes) { volume.appendFileSync('/output', bytes); } }
  });
  const output = new Uint8Array(volume.readFileSync('/output') as Buffer);
  const after = await openDocumentLocations(output, textContext);
  const afterListing = await inspectDocumentShapes(output, {}, textContext);
  const changed = after.shapeCarrier(afterListing.items[0]!.location.token).bodies[0]!.node.children[0]!;
  expect(changed.attributes).toEqual(selected.attributes);
  expect(after.text({ select: after.shapeStory(afterListing.items[0]!.location.token).token }).text).toBe('Updated floating label');
  const outputXml = new TextDecoder().decode(after.snapshot().members.find(member => member.name === 'word/document.xml')!.bytes);
  const prefix = sourceXml.slice(0, sourceXml.indexOf(oldParagraph));
  const suffix = sourceXml.slice(sourceXml.indexOf(oldParagraph) + oldParagraph.length);
  expect(outputXml.startsWith(prefix)).toBe(true);
  expect(outputXml.endsWith(suffix)).toBe(true);
  expect(after.snapshot().members.map(member => member.name)).toEqual(before.snapshot().members.map(member => member.name));
  for (const member of before.snapshot().members.filter(member => member.name !== 'word/document.xml')) {
    expect(after.snapshot().members.find(candidate => candidate.name === member.name)!.bytes).toEqual(member.bytes);
  }
  expect(input).toEqual(original);
});

it.each(['office', 'vml', 'native'] as const)('retains namespaced identities on a %s paragraph when removing runs', async kind => {
  const input = await textFixture(box(`<w:p ${identities}><w:r><w:t>First</w:t></w:r><w:r><w:t>Second</w:t></w:r></w:p>`, kind));
  const volume = Volume.fromJSON({ '/output': '' });
  await editDocumentShapes(input, { operation: 'shapes.set', options: { shape: 1, text: '', output: '-' } }, {
    ...textContext, encoding: { order: 'input', compression: 'store' },
    stdout: { async write(bytes) { volume.appendFileSync('/output', bytes); } }
  });
  const after = await openDocumentLocations(new Uint8Array(volume.readFileSync('/output') as Buffer), textContext);
  const paragraph = after.shapeCarrier(after.list('shape')[0]!.token).bodies[0]!.node.children[0]!;
  expect(paragraph.attributes.filter(attribute => attribute.namespace === 'http://schemas.microsoft.com/office/word/2010/wordml').map(attribute => [attribute.localName, attribute.value])).toEqual([['paraId', '01234567'], ['textId', '89ABCDEF']]);
  expect(after.text({ scope: 'text-boxes' }).text).toBe('');
});

it.each([
  `<w:p ${identities}><w:commentRangeStart w:id="0"/><w:r><w:t>Bound</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>`,
  `<w:p ${identities}><w:bookmarkStart w:id="0" w:name="bound"/><w:r><w:t>Bound</w:t></w:r><w:bookmarkEnd w:id="0"/></w:p>`,
  `<w:p ${identities} x:unknownBinding="opaque"><w:r><w:t>Bound</w:t></w:r></w:p>`,
  `<w:p ${identities}><w:r x:paraId="11111111"><w:t>Bound</w:t></w:r></w:p>`
])('refuses unsupported bindings without advertising edit support or publishing', async content => {
  const input = await textFixture(box(content, 'vml'));
  const original = input.slice();
  const listing = await inspectDocumentShapes(input, {}, textContext);
  expect(listing.items[0]!.support).toBe('preserve');
  let writes = 0;
  await expect(editDocumentShapes(input, { operation: 'shapes.set', options: { shape: 1, text: 'Changed', output: '-' } }, {
    ...textContext, encoding: { order: 'input', compression: 'store' }, stdout: { async write() { writes++; } }
  })).rejects.toMatchObject({ code: 'unsupported-edit' });
  expect(writes).toBe(0);
  expect(input).toEqual(original);
});

it('retains identities when filling an empty paragraph without widening generic XML authority', async () => {
  const input = await textFixture(box(`<w:p ${identities}/>`, 'vml'));
  const volume = Volume.fromJSON({ '/output': '' });
  await editDocumentShapes(input, { operation: 'shapes.set', options: { shape: 1, text: 'Filled', output: '-' } }, {
    ...textContext, encoding: { order: 'input', compression: 'store' },
    stdout: { async write(bytes) { volume.appendFileSync('/output', bytes); } }
  });
  const after = await openDocumentLocations(new Uint8Array(volume.readFileSync('/output') as Buffer), textContext);
  expect(after.text({ scope: 'text-boxes' }).text).toBe('Filled');
  const source = new TextDecoder().decode(after.snapshot().members.find(member => member.name === 'word/document.xml')!.bytes);
  expect(source).toContain(`x:paraId="01234567" x:textId="89ABCDEF"`);
  const generic = new DocumentXmlEditor(new TextEncoder().encode(source));
  const pending = [generic.root];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.localName === 'p' && node.attributes.some(attribute => attribute.localName === 'paraId')) {
      expect(() => generic.replaceElement(node, '<w:p/>')).toThrow('faithful preservation');
      return;
    }
    pending.push(...node.children);
  }
  throw new Error('Missing identity-bearing paragraph');
});
