import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

test('catalog dependency selection uses bounded provenance reads and preserves wheel metadata', () => {
 const result = spawnSync(process.env.LLM_TEST_PYTHON ?? 'python3', ['-B', '-c', String.raw`
import ast, contextlib, importlib.metadata as metadata, io, json, pathlib, sys, tempfile, types
from unittest.mock import patch
from pip._vendor.packaging.utils import canonicalize_name
tree = ast.parse(json.load(sys.stdin))
selected = [node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.ClassDef)) and node.name in ('_safe_distribution_requires', '_safe_header_items', '_safe_header_values', '_SafeMetadataLines')]
namespace = {
 '_safe_metadata': metadata, '_safe_name': canonicalize_name, '_safe_installation_root': '/caller',
 '_safe_distribution_metadata': lambda distribution: contextlib.nullcontext(distribution.metadata),
 '_safe_compat': types.SimpleNamespace(lockfile_packages={
  'bitstring': {'depends': ['bitarray', 'native-library']},
  'bitarray': {'package_type': 'package'}, 'native-library': {'package_type': 'shared_library'},
 }),
}
exec(compile(ast.Module(body=selected, type_ignores=[]), '<catalog-dependencies>', 'exec'), namespace)
opened = []
class Marker(io.BytesIO):
 def read(self, size=-1):
  assert size == 8, ('unbounded provenance read', size)
  return super().read(size)
def open_marker(path, mode):
 assert str(path) == '/bitstring.dist-info/PYODIDE_SOURCE' and mode == 'rb'
 if source is None: raise FileNotFoundError(str(path))
 value = Marker(source); opened.append(value); return value
def spool(**kwargs):
 assert kwargs['dir'] == '/caller'
 value = io.StringIO(); opened.append(value); return value
def read_text(self, name):
 return 'Name: bitstring\nVersion: 4.4.0\nRequires-Dist: tibs>=0.5.6\nRequires-Dist: six; extra == "feature"\n' if name == 'METADATA' else None
distribution = metadata.PathDistribution(pathlib.Path('/bitstring.dist-info'))
with patch.object(pathlib.Path, 'open', open_marker), patch.object(metadata.PathDistribution, 'read_text', read_text), patch.object(tempfile, 'TemporaryFile', spool):
 for source in (b'pyodide', b'pypi', b'file:///work/bitstring.whl', b'pyodide-extra', None):
  values = namespace['_safe_distribution_requires'](distribution)
  assert list(values) == (['bitarray'] if source == b'pyodide' else ['tibs>=0.5.6', 'six; extra == "feature"'])
  assert all(value.closed for value in opened)
 source = b'pyodide'
 values = namespace['_safe_distribution_requires'](distribution)
 assert next(values) == 'bitarray'
 values.close()
 assert all(value.closed for value in opened)
 for dependency in ('astropy_iers_data', 'astropy-iers-data', 'Astropy.IERS_Data'):
  namespace['_safe_compat'].lockfile_packages = {
   'bitstring': {'depends': [dependency, 'Native_Library']},
   'astropy-iers-data': {'package_type': 'package'},
   'native-library': {'package_type': 'shared_library'},
  }
  assert list(namespace['_safe_distribution_requires'](distribution)) == [canonicalize_name(dependency)]
  assert all(value.closed for value in opened)
`], {
  input: JSON.stringify(readFileSync(new URL('./package-program.py', import.meta.url), 'utf8')),
  encoding: 'utf8', timeout: 5000,
 });
 assert.ifError(result.error);
 assert.equal(result.status, 0, result.stdout + result.stderr);
});
