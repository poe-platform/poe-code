import { createMemoryFuseFileSystem, createQuotaFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from '@poe-platform/safe-fs/core';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { Shell, agentCommands } from "@poe-platform/safe-bash";
import { pythonCommands } from "@poe-platform/safe-bash/commands/python";
import { createWorker, createOfflineCache, delayedFileSystem } from './public-runtime-fixture.mjs';

// Explicit real-runtime integration only. Provision assets before this suite;
// no downloads and no host writes unless the operator requests artifact capture.
for (const profile of ['memory', 'delayed', 'quota', 'quota-delayed']) {
  // Delayed profiles check asynchronous storage and cleanup, injecting 1 ms per
  // FUSE primitive (over a million calls), rather than per pathname operation.
  // Allow that injected latency; non-delayed profiles retain the 180 s budget.
  test(`public Python document scripts through canonical ${profile} storage`, { timeout: profile.endsWith('delayed') ? 45 * 60 * 1000 : 180000 }, async t => {
    const storage = createMemoryFuseFileSystem();
    await mkdirFusePath(storage, '/work');
    await mkdirFusePath(storage, '/tmp');
    const bounded = profile.startsWith('quota') ? createQuotaFuseFileSystem(storage, { maxBytes: 32 * 1024 * 1024 }) : storage;
    const delayed = delayedFileSystem(bounded);
    const fs = profile.endsWith('delayed') ? delayed.fs : bounded;
    for (const mode of ['create', 'edit', 'verify', 'streams']) {
      await writeFuseFile(storage, `/work/documents-${mode}.py`, await readFile(new URL(`./fixtures/documents-${mode}.py`, import.meta.url)));
    }
    await writeFuseFile(storage, '/work/qualified-documents.py', await readFile(new URL('./browser-documents/documents.py', import.meta.url)));
    await writeFuseFile(storage, '/work/font.ttf', await readFile(new URL('../../../../../packages/terminal-png/assets/jetbrains-mono-400-normal.ttf', import.meta.url)));
    await writeFuseFile(storage, '/work/host-input.txt', Buffer.from('canonical host input\n'));
    const shell = new Shell({ fs, cwd: '/work' }).use(agentCommands()).use(pythonCommands({
      createWorker, packageProfile: 'documents',
      provisioning: { offline: true, cache: await createOfflineCache(),
        transport() { throw new Error('offline document acceptance attempted network'); } },
    }));
    const run = async command => {
      const result = await shell.exec(command, { signal: t.signal });
      assert.equal(result.exitCode, 0, command + '\n' + result.stderr);
      assert.equal(result.stderr, '', command);
      return result;
    };
    try {
      assert.equal((await run('python documents-create.py')).stdout, 'created\n');
      assert.equal(Buffer.from(await readFuseFile(storage, '/work/guest-output.txt')).toString(), 'created by guest\n');
      assert.equal(Buffer.from(await readFuseFile(storage, '/work/random-access.bin')).toString(), '0123AB67');
      // The independent reader checks XlsxWriter's explicit cached value before
      // openpyxl edits it. This is a supplied cache, not Python calculation.
      await run(`python3 -c 'from openpyxl import load_workbook; assert load_workbook("writer.xlsx", data_only=True)["Results"]["B4"].value == 5'`);
      for (const name of ['report.docx', 'openpyxl.xlsx', 'writer.xlsx']) {
        assert.deepEqual(Array.from((await readFuseFile(storage, '/work/' + name)).slice(0, 2)), [80, 75]);
      }
      await writeFuseFile(storage, '/work/host-edit.txt', Buffer.from('host reopened artifacts\n'));
      assert.equal((await run('python3 documents-edit.py')).stdout, 'edited\n');
      assert.equal((await run('cat guest-output.txt')).stdout, 'edited by guest\n');
      const verified = JSON.parse((await run('python documents-verify.py')).stdout);
      assert.deepEqual(verified, {
        docx: 'heading table image edited', xlsx: 'values styles formulas charts images edited',
        pdf: 'text pages image Helvetica edited', io: 'temporary seek truncate',
      });
      assert.equal((await run('python3 documents-streams.py')).stdout,
        'streams unicode paths spooled temporary files\n');
      for (const name of ['edited résumé.docx', 'openpyxl.xlsx', 'writer.xlsx', 'edited résumé.pdf']) {
        assert.ok((await readFuseFile(storage, '/work/résultats with spaces/' + name)).byteLength > 0);
      }
      assert.equal((await readFuseDirectory(storage, '/tmp')).length, 0);
      // Run the browser-qualified workload through actual public shell dispatch.
      // This adds dates, multi-sheet formatting, PDF merge/split and embedded
      // font/image stream assertions to the existing cross-invocation coverage.
      const qualifiedRun = await shell.exec('PROBE_ROOT=/work PROBE_FONT=/work/font.ttf PROBE_PROFILE=bridge python qualified-documents.py', { signal: t.signal });
      const qualification = JSON.parse(Buffer.from(await readFuseFile(storage, '/work/report.json')).toString());
      assert.equal(qualifiedRun.exitCode, 0, qualifiedRun.stderr);
      assert.equal(qualification.priority_passed, true);
      await t.test('required TemporaryDirectory conditional cleanup', () => {
        assert.equal(qualification.workflows.filesystem.status, 'passed',
          qualification.workflows.filesystem.traceback);
      });
      for (const name of ['pillow_image', 'nofollow_exclusive',
        'python_docx', 'openpyxl', 'xlsxwriter', 'fpdf2_pypdf', 'stream_modes',
        'invalid_inputs', 'timestamps', 'runtime_resources']) {
        assert.equal(qualification.workflows[name].status, 'passed', name);
      }
      assert.deepEqual(qualification.versions, {
        'python-docx': '1.2.0', openpyxl: '3.1.5', XlsxWriter: '3.2.9',
        pypdf: '6.18.1', fpdf2: '2.8.8', lxml: '6.0.2', Pillow: '12.2.0',
        fonttools: '4.65.0', defusedxml: '0.7.1', 'et-xmlfile': '2.0.0',
        'typing-extensions': '4.16.0',
      });
      // Rendering is qualified separately in the real browser worker; the
      // production document profile deliberately does not install PyMuPDF.
      assert.equal(qualification.pymupdf.status, 'unresolved');
      assert.equal(qualification.reportlab.status, 'not_needed');
      for (const [name, artifact] of Object.entries(qualification.artifacts)) {
        const bytes = await readFuseFile(storage, '/work/' + name);
        assert.equal(bytes.byteLength, artifact.bytes, name);
        assert.equal(createHash('sha256').update(bytes).digest('hex'), artifact.sha256, name);
      }
      assert.equal((await readFuseDirectory(storage, '/tmp')).length, 0);
      if (profile.endsWith('delayed')) {
        assert.ok(delayed.operations() > 0);
        assert.equal(delayed.handles.size, 0);
        assert.equal(delayed.directoryHandles.size, 0);
        t.diagnostic(`Delayed canonical operations: ${delayed.operations()}; open handles: ${delayed.handles.size}; directory handles: ${delayed.directoryHandles.size}`);
      }
      if (process.env.SAFE_BASH_PYTHON_ARTIFACT_DIR) {
        const root = resolve(process.env.SAFE_BASH_PYTHON_ARTIFACT_DIR);
        await mkdir(root, { recursive: true });
        const target = join(root, profile);
        await mkdir(target);
        for (const name of ['report.docx', 'openpyxl.xlsx', 'writer.xlsx', 'report.pdf', 'edited.pdf', 'fixture.png']) {
          await writeFile(join(target, name), await readFuseFile(storage, '/work/' + name), { flag: 'wx' });
        }
      }
    } finally {
      await shell.dispose();
    }
  });
}
