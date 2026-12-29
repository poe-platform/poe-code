import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from 'fflate';
import { createFsFromVolume, Volume } from 'memfs';

let build = 0;

async function runBuild(t, { requirement = 'dependency>=2,<3', version = '2.1', metadataName = 'Example', metadataVersion = '1.0', directory = 'example-1.0', file = 'example-1.0-py3-none-any.whl', metadata, extraFiles = {}, sha256, local = false, pyodideSha256 } = {}) {
  const wheel = (directory, metadata, files = {}) => zipSync({ [`${directory}.dist-info/METADATA`]: strToU8(metadata), ...files });
  const archives = [
    wheel(directory, metadata ?? `Metadata-Version: 2.1\nName: ${metadataName}\nVersion: ${metadataVersion}\nRequires-Dist: ${requirement}\n\n`, extraFiles),
    wheel(`dependency-${version}`, `Metadata-Version: 2.1\nName: dependency\nVersion: ${version}\n\n`),
  ];
  const catalog = Object.fromEntries(['example', 'dependency'].map((name, index) => [name, {
    version: index ? version : '1.0',
    file: index ? `dependency-${version}-py3-none-any.whl` : file,
    url: `https://wheels.invalid/${index}.whl`,
    sha256: createHash('sha256').update(archives[index]).digest('hex'),
  }]));
  if (sha256) catalog.example.sha256 = sha256;
  if (pyodideSha256) catalog.example.pyodideSha256 = pyodideSha256;
  if (local) catalog.example.url = './vendor/example.whl';
  const root = new URL('../', import.meta.url);
  const volume = Volume.fromJSON({ [fileURLToPath(new URL('wheels.json', root))]: JSON.stringify(catalog) });
  if (local) {
    volume.mkdirSync(fileURLToPath(new URL('vendor', root)));
    volume.writeFileSync(fileURLToPath(new URL('vendor/example.whl', root)), archives[0]);
  }
  const memory = createFsFromVolume(volume).promises;
  for (const name of ['readFile', 'mkdir', 'writeFile']) t.mock.method(fs, name, memory[name].bind(memory));
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  t.mock.method(globalThis, 'fetch', async url => new Response(archives[Number(new URL(url).pathname.split('/').at(-1).split('.')[0])]));
  const result = import(`./build.mjs?validation=${build++}`);
  return { result, volume, output: fileURLToPath(new URL('dist/example.js', root)) };
}

test('builder rejects a hashed wheel whose required version is incompatible', async t => {
  const { result, volume, output } = await runBuild(t, { version: '3.0' });
  await assert.rejects(result, /example requires dependency>=2,<3.*3\.0/);
  assert.equal(volume.existsSync(output), false);
});

for (const [field, value] of [['metadataName', 'another-project'], ['metadataVersion', '9.0'], ['directory', 'another-1.0'], ['file', 'example-9.0-py3-none-any.whl']]) {
  test(`builder rejects mismatched wheel identity: ${field}`, async t => {
    const { result, volume, output } = await runBuild(t, { [field]: value });
    await assert.rejects(result, /Wheel identity mismatch: example/);
    assert.equal(volume.existsSync(output), false);
  });
}

test('builder keeps the dependency selection for a compatible wheel', async t => {
  const { result, volume, output } = await runBuild(t);
  await result;
  assert.match(volume.readFileSync(output, 'utf8'), /import dependency0 from '\.\/dependency\.js'/);
});

// PEP 440 cases, including the exclusion used by the pinned fpdf2 wheel.
for (const [requirement, version, compatible] of [
  ['dependency!=9.2.*,>=8.3.2', '9.2.1', false],
  ['dependency!=9.2.*,>=8.3.2', '12.2.0', true],
  ['dependency~=2.1.0', '2.2', false],
  ['dependency~=2.1.0', '2.1.9', true],
  ['dependency (>=2, <3, !=2.1)', '2.1.0', false],
  ['Dependency (>=2, <3, !=2.1)', '2.2', true],
  ['dependency==2.1', '2.1.0', true],
  ['dependency==2.1', '2.1.post1', false],
  ['dependency==2.1.*', '2.2.0', false],
  ['dependency==2.1.*', '2.1.9', true],
  ['dependency>2.1', '2.1.post1', false],
  ['dependency>=1!2.0', '2.1', false],
  ['dependency==2.1+local', '2.1+local', true],
]) {
  test(`${requirement} ${compatible ? 'accepts' : 'rejects'} ${version}`, async t => {
    const { result } = await runBuild(t, { requirement, version });
    if (compatible) await result;
    else await assert.rejects(result, /Incompatible dependency/);
  });
}

for (const requirement of ['dependency>=banana', 'dependency[extra]>=2', 'dependency @ https://wheels.invalid/other.whl', 'dependency (>=2', 'dependency>=2; unknown == "value"']) {
  test(`builder refuses unsupported requirements: ${requirement}`, async t => {
    const { result } = await runBuild(t, { requirement });
    await assert.rejects(result, /Unrecognized wheel dependency/);
  });
}

for (const requirement of ['missing; extra == "test"', "missing; python_version < '3.11'", "missing; python_full_version < '3.11'", "missing; python_full_version == '3.8.*' and platform_python_implementation != 'PyPy'"]) {
  test(`builder preserves excluded optional requirements: ${requirement}`, async t => {
    const { result, volume, output } = await runBuild(t, { requirement });
    await result;
    assert.doesNotMatch(volume.readFileSync(output, 'utf8'), /import dependency/);
  });
}

for (const marker of ["python_full_version >= '3.9' and platform_python_implementation != 'PyPy'", 'implementation_name != "PyPy"']) {
  test(`builder retains dependencies required by Pyodide CPython: ${marker}`, async t => {
    const { result, volume, output } = await runBuild(t, { requirement: `dependency>=2; ${marker}` });
    await result;
    assert.match(volume.readFileSync(output, 'utf8'), /import dependency0/);
  });
}

test('builder still rejects an unbundled dependency', async t => {
  const { result } = await runBuild(t, { requirement: 'missing>=1' });
  await assert.rejects(result, /Unbundled dependency/);
});

test('builder checks the hash before trusting metadata', async t => {
  const { result } = await runBuild(t, { sha256: '0'.repeat(64), metadataName: 'wrong' });
  await assert.rejects(result, /Wheel integrity mismatch/);
});

test('builder rejects native wheels outside the pinned Pyodide ABI', async t => {
  const { result } = await runBuild(t, { file: 'example-1.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl' });
  await assert.rejects(result, /Native wheel does not match Pyodide: example/);
});

for (const compatible of [true, false]) {
  test(`builder ${compatible ? 'accepts' : 'rejects'} a vendored native wheel's Pyodide base`, async t => {
    const file = 'example-1.0-cp314-cp314-pyemscripten_2026_0_wasm32.whl';
    const runtime = createRequire(import.meta.url)('pyodide/pyodide-lock.json');
    runtime.packages.example = { file_name: file, sha256: '1'.repeat(64), depends: [] };
    t.after(() => { delete runtime.packages.example; });
    const { result, volume, output } = await runBuild(t, { local: true, file,
      pyodideSha256: (compatible ? '1' : '2').repeat(64) });
    if (compatible) {
      await result;
      assert.match(volume.readFileSync(output, 'utf8'), /import dependency0/);
    } else await assert.rejects(result, /Native wheel does not match Pyodide/);
  });
}

test('builder verifies vendored wheel bytes before reading their metadata', async t => {
  const { result } = await runBuild(t, { local: true, sha256: '0'.repeat(64) });
  await assert.rejects(result, /Wheel integrity mismatch/);
});

for (const metadata of [
  'Version: 1.0\n\n',
  'Name: Example\n\n',
  'Name: Example\nName: Another\nVersion: 1.0\n\n',
  'Name: Example\nVersion: 1.0\nVersion: 9.0\n\n',
]) {
  test(`builder rejects incomplete or duplicate identity headers: ${JSON.stringify(metadata)}`, async t => {
    const { result } = await runBuild(t, { metadata });
    await assert.rejects(result, /Wheel identity mismatch/);
  });
}

test('builder refuses ambiguous wheel metadata', async t => {
  const { result } = await runBuild(t, { extraFiles: { 'other-1.0.dist-info/METADATA': strToU8('Name: other\nVersion: 1.0\n\n') } });
  await assert.rejects(result, /Expected one wheel metadata file/);
});

test('builder unfolds metadata headers and ignores the description body', async t => {
  const { result, volume, output } = await runBuild(t, {
    metadata: 'Name: Example\r\nVersion: 1.0\r\nRequires-Dist: dependency\r\n >=2,<3\r\n\r\nRequires-Dist: missing\r\n',
  });
  await result;
  assert.match(volume.readFileSync(output, 'utf8'), /import dependency0/);
});
