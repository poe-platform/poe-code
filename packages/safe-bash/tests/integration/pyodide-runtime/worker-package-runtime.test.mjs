import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath } from '@poe-code/safe-fs/core';
import { toByteSource } from 'safe-bash-contracts';
import { createFetchTransport } from 'safe-bash-network-engine/fetch-transport';
import { createPythonExecutorCommands, createPythonPackageEnvironment, createPythonPackageManifestStore } from 'safe-bash-command-python/executor';
import { createNodePythonWorker } from 'safe-bash-command-python/node';
import { installPythonPackages } from '../../../../safe-bash-command-python/dist/provisioning-runtime.js';

// Explicit pinned-runtime acceptance, including ordinary Node 22 without JSPI.
// Downloads use the public package transport; all package state stays in memory FUSE.
const runtimeModuleURL = process.env.SAFE_BASH_PYODIDE_RUNTIME_URL
  ?? new URL('./node_modules/pyodide/pyodide.mjs', import.meta.url).href;

for (const profile of ['six', 'documents']) {
  test(`Node worker installs ${profile} and restores metadata/resources offline`, { timeout: 180000 }, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/work');
    await mkdirFusePath(fs, '/tmp');
    let requests = 0;
    const transport = createFetchTransport();
    const script = profile === 'six' ? `
import six, importlib.metadata as metadata
assert six.__version__ == metadata.version('six') == '1.17.0'
assert 'six.py' in [str(path) for path in metadata.files('six')]
print('verified')
` : `
import importlib.metadata as metadata, importlib.resources as resources
from docx import Document
from openpyxl import Workbook, load_workbook
from fpdf import FPDF
from pypdf import PdfReader
import xlsxwriter, lxml.etree, PIL.Image
assert metadata.version('python-docx') == '1.2.0'
assert resources.files('docx').joinpath('templates/default.docx').read_bytes().startswith(b'PK')
document = Document(); document.add_paragraph('restored'); document.save('document.docx')
assert Document('document.docx').paragraphs[0].text == 'restored'
book = Workbook(); book.active['A1'] = 42; book.save('book.xlsx')
assert load_workbook('book.xlsx').active['A1'].value == 42
pdf = FPDF(); pdf.add_page(); pdf.set_font('Helvetica', size=12); pdf.cell(text='restored'); pdf.output('document.pdf')
assert 'restored' in PdfReader('document.pdf').pages[0].extract_text()
print('verified')
`;
    try {
      for (const offline of [false, true]) {
        const environment = createPythonPackageEnvironment({
          cacheDirectory: '/packages', offline,
          authorize: ({ url }) => ['cdn.jsdelivr.net', 'pypi.org', 'files.pythonhosted.org'].includes(new URL(url).hostname),
          transport(request) {
            assert.equal(offline, false, 'fresh-worker restore must use the saved manifest and cache');
            requests++;
            return transport(request);
          },
        });
        const diagnostics = [];
        let stdout = '', stderr = '';
        const [command] = createPythonExecutorCommands({
          environment,
          createWorker: () => createNodePythonWorker({ trustedPython: true, runtimeModuleURL }),
          ...offline ? {} : profile === 'six' ? { packages: ['six==1.17.0'] } : { packageProfile: 'documents' },
          onDiagnostic: event => diagnostics.push(String(event.cause)),
        });
        try {
          const result = await command.execute({
            command: 'python', args: ['-c', script], cwd: '/work', env: {}, fs,
            signal: t.signal, stdin: toByteSource(''),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.equal(result.exitCode, 0, stderr + diagnostics.join('\n'));
          assert.equal(stdout, 'verified\n');
          assert.equal(stderr, '');
          assert.deepEqual(diagnostics, []);
        } finally {
          await environment.dispose();
        }
      }
      assert.ok(requests > 0, 'installation must exercise actual package downloads');
    } finally {
      await fs.destroy();
    }
  });
}

test('same-isolate JSPI installs and restores through asynchronous package callbacks', {
  skip: typeof WebAssembly.Suspending !== 'function', timeout: 60000,
}, async t => {
  const { loadPyodide } = await import(runtimeModuleURL);
  const fs = createMemoryFuseFileSystem();
  const context = { fs, cwd: '/', signal: t.signal };
  const manifestStore = createPythonPackageManifestStore();
  const environment = createPythonPackageEnvironment({
    manifestStore, scope: 'jspi', authorize: () => true, transport: createFetchTransport(),
  });
  try {
    for (const offline of [false, true]) {
      const runtime = await loadPyodide();
      assert.equal(runtime.version, '314.0.6');
      runtime.globals.set('_safe_runtime_mount', '');
      const start = await environment.prepare({ ...context, offline,
        requirements: offline ? [] : ['six==1.17.0'], recordTransport: 'host' });
      try {
        await installPythonPackages(runtime, start,
          (operation, ...args) => environment.dispatch(operation, args, context), 65536, '/installed');
        assert.equal(await runtime.runPythonAsync(`
import six, importlib.metadata as metadata
assert six.__version__ == metadata.version('six') == '1.17.0'
six.__version__
`), '1.17.0');
      } finally {
        await environment.finish(start);
      }
    }
  } finally {
    await environment.dispose();
    await manifestStore.dispose();
    await fs.destroy();
  }
});
