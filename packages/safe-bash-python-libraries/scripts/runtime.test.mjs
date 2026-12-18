import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { loadPyodide } from 'pyodide';
import { baseline } from '../dist/index.js';

// Qualify the actual wheel bytes in the matching interpreter, without host files
// or package downloads. The interpreter itself is an exact development dependency.
test('pinned wheels support offline documents, images and font-backed PDFs', { timeout: 30000 }, async t => {
  const runtime = await loadPyodide();
  assert.equal(runtime.version, '314.0.6');
  const pins = JSON.parse(await readFile(new URL('../wheels.json', import.meta.url), 'utf8'));
  const assets = new Map(await Promise.all(Object.entries(Object.assign({}, ...baseline))
    .map(async ([name, load]) => [name, await load()])));
  t.mock.method(globalThis, 'fetch', () => assert.fail('Wheel qualification must stay offline'));
  const manager = runtime._api.packageManager;
  t.mock.method(manager, 'downloadPackage', async metadata => {
    const asset = assets.get(metadata.normalizedName);
    assert.ok(asset, `Unbundled native dependency: ${metadata.normalizedName}`);
    assert.equal(asset.file, runtime._api.lockfile_packages[metadata.normalizedName].file_name);
    return asset.bytes;
  });
  const errors = [];
  await runtime.loadPackage([...assets].filter(([, asset]) => !asset.file.endsWith('-none-any.whl')).map(([name]) => name), {
    messageCallback() {}, errorCallback(message) { errors.push(message); },
  });
  assert.deepEqual(errors, []);
  for (const asset of assets.values()) {
    if (asset.file.endsWith('-none-any.whl')) runtime.unpackArchive(asset.bytes, 'zip', { extractDir: '/lib/python3.14/site-packages' });
  }
  runtime.runPython('import importlib; importlib.invalidate_caches()');
  for (const [name, pin] of Object.entries(pins)) {
    assert.equal(runtime.runPython(`from importlib.metadata import version; version(${JSON.stringify(name)})`), pin.version, name);
  }
  assert.equal(runtime.runPython(`
from io import BytesIO
from docx import Document
from openpyxl import Workbook, load_workbook
from fpdf import FPDF
from pypdf import PdfReader
from PIL import Image
from lxml import etree
from defusedxml.ElementTree import fromstring
from defusedxml.common import EntitiesForbidden
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont
import xlsxwriter
import et_xmlfile
import typing_extensions

doc = Document(); doc.add_paragraph('Hello document')
stream = BytesIO(); doc.save(stream)
assert Document(stream).paragraphs[0].text == 'Hello document'
book = Workbook(); book.active['A1'] = 'Hello sheet'
stream = BytesIO(); book.save(stream)
assert load_workbook(stream).active['A1'].value == 'Hello sheet'
stream = BytesIO()
with xlsxwriter.Workbook(stream) as writer:
    writer.add_worksheet().write(0, 0, 42)
assert load_workbook(stream).active['A1'].value == 42
pdf = FPDF(); pdf.add_page(); pdf.set_font('Helvetica', size=12); pdf.cell(text='Hello PDF')
assert 'Hello PDF' in PdfReader(BytesIO(pdf.output())).pages[0].extract_text()
for format in ['PNG', 'JPEG', 'TIFF', 'WEBP']:
    stream = BytesIO(); Image.new('RGB', (2, 3), 'red').save(stream, format=format)
    image = Image.open(stream); image.load()
    assert image.size == (2, 3) and image.format == format, format
assert etree.fromstring(b'<item>42</item>').text == '42'
assert fromstring('<item>safe</item>').text == 'safe'
try:
    fromstring('<!DOCTYPE x [<!ENTITY x "unsafe">]><x>&x;</x>')
    raise AssertionError('entities must remain forbidden')
except EntitiesForbidden:
    pass

# Generate a tiny caller-supplied font in memory; fonts are not bundled assets.
font = FontBuilder(1000, isTTF=True)
font.setupGlyphOrder(['.notdef', 'A'])
font.setupCharacterMap({65: 'A'})
pen = TTGlyphPen(None); pen.moveTo((0, 0)); pen.lineTo((250, 700)); pen.lineTo((500, 0)); pen.closePath()
font.setupGlyf({'.notdef': TTGlyphPen(None).glyph(), 'A': pen.glyph()})
font.setupHorizontalMetrics({'.notdef': (500, 0), 'A': (500, 0)})
font.setupHorizontalHeader(ascent=800, descent=-200)
font.setupNameTable({'familyName': 'Qualification', 'styleName': 'Regular', 'uniqueFontIdentifier': 'Qualification', 'fullName': 'Qualification', 'psName': 'Qualification'})
font.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
font.setupPost()
stream = BytesIO(); font.save(stream); stream.seek(0)
assert TTFont(stream).getBestCmap()[65] == 'A'
# This path lives only in Pyodide's in-memory filesystem.
font.save('/qualification.ttf')
pdf = FPDF(); pdf.add_font('Qualification', fname='/qualification.ttf'); pdf.add_page(); pdf.set_font('Qualification', size=12); pdf.cell(text='AAA')
reader = PdfReader(BytesIO(pdf.output()))
assert reader.pages[0].extract_text() == 'AAA'
descriptor = next(iter(reader.pages[0]['/Resources']['/Font'].values())).get_object()['/DescendantFonts'][0].get_object()['/FontDescriptor']
assert len(descriptor['/FontFile2'].get_data()) > 0
import os
os.remove('/qualification.ttf')
assert not os.path.exists('/qualification.ttf')
'offline documents, images and fonts ok'
`), 'offline documents, images and fonts ok');
});
