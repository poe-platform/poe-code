import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createPythonCommands } from './index.js';
import { createNodePythonWorker } from '../dist/node.js';
import { baseline } from '../../safe-bash-python-libraries/dist/index.js';

// The runtime is supplied explicitly, just as it is by an application.
const runtimeModuleURL = process.env.PYODIDE_MODULE_URL;
if (!runtimeModuleURL) throw new Error('Set PYODIDE_MODULE_URL to a local Pyodide 314.0.6 module');

test('bundled wheels create and reopen PDF, XLSX, DOCX and PNG through the Python command', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const source = `
from docx import Document
from openpyxl import Workbook, load_workbook
from fpdf import FPDF
from pypdf import PdfReader
from PIL import Image
import xlsxwriter
from lxml import etree
from fontTools.ttLib import TTFont
from defusedxml.ElementTree import fromstring

doc = Document(); doc.add_paragraph('Hello document'); doc.save('/report.docx')
assert Document('/report.docx').paragraphs[0].text == 'Hello document'
book = Workbook(); book.active['A1'] = 'Hello sheet'; book.save('/report.xlsx')
assert load_workbook('/report.xlsx').active['A1'].value == 'Hello sheet'
other = xlsxwriter.Workbook('/other.xlsx'); other.add_worksheet().write(0, 0, 42); other.close()
assert load_workbook('/other.xlsx').active['A1'].value == 42
pdf = FPDF(); pdf.add_page(); pdf.set_font('Helvetica', size=12); pdf.cell(text='Hello PDF'); pdf.output('/report.pdf')
assert 'Hello PDF' in PdfReader('/report.pdf').pages[0].extract_text()
Image.new('RGB', (2, 3), 'red').save('/image.png')
assert Image.open('/image.png').size == (2, 3)
assert etree.fromstring(b'<item>42</item>').text == '42'
assert fromstring('<item>safe</item>').text == 'safe'
assert len(TTFont().keys()) == 1
print('documents ok')
`;
    const values = createCommandArguments(['-c', source]);
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const command = createPythonCommands({ libraries: baseline, createWorker: () => createNodePythonWorker({ trustedPython: true, runtimeModuleURL }) })[0]!;
    const result = await command.execute({ command: 'python', args: values.args, argumentValues: values, fs, cwd: '/', env: {},
      stdin: toByteSource(''), stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(30000) });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stdout).toString(), 'documents ok\n');
    for (const path of ['/report.docx', '/report.xlsx', '/other.xlsx', '/report.pdf', '/image.png']) assert.ok((await readFuseFile(fs, path)).length > 50, path);
  } finally { await fs.destroy(); }
});

test('wheels install offline without runtime network fallback', async () => {
  const { loadPyodide } = await import(runtimeModuleURL!);
  const { loadPythonLibraries, installPythonLibraries } = await import('./libraries.js');
  const runtime = await loadPyodide();
  const assets = await loadPythonLibraries(baseline, 32 * 1024 * 1024, new AbortController().signal);
  const original = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('Network disabled'); };
  try {
    await installPythonLibraries(runtime, assets);
    assert.equal(runtime.runPython('from PIL import Image; from docx import Document; from openpyxl import Workbook; from fpdf import FPDF; "offline ok"'), 'offline ok');
  } finally { globalThis.fetch = original; }
});
