import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

test('metadata-free roots require loaded catalog provenance and retain version validation', () => {
 const result = spawnSync(process.env.LLM_TEST_PYTHON ?? 'python3', ['-B', '-c', String.raw`
import ast, json, sys, types, importlib.metadata as metadata
from pip._vendor.packaging.requirements import Requirement
from pip._vendor.packaging.utils import canonicalize_name
source = ast.parse(json.load(sys.stdin))
selected = [node for node in source.body if isinstance(node, ast.FunctionDef) and node.name in ('_safe_validate', '_safe_installed_version')]
compat = types.SimpleNamespace(lockfile_packages={'affine-tests': {'version': '2.4.0'}, 'libheif': {'version': '1.12.0'}, 'libproj': {'version': '9.6.2'}}, loadedPackages=types.SimpleNamespace())
def distribution(name):
 if name == 'wheel': return types.SimpleNamespace(version='1.0')
 raise metadata.PackageNotFoundError(name)
namespace = {'_safe_metadata': types.SimpleNamespace(distribution=distribution, PackageNotFoundError=metadata.PackageNotFoundError), '_safe_distribution_version': lambda dist: dist.version, '_safe_name': canonicalize_name, '_safe_compat': compat}
exec(compile(ast.Module(body=selected, type_ignores=[]), '<resources>', 'exec'), namespace)
validate = namespace['_safe_validate']
for name, package in compat.lockfile_packages.items():
 for origin in (None, 'pypi', 'https://example.test/wheel.whl'):
  setattr(compat.loadedPackages, name, origin)
  try: validate([Requirement(name)])
  except metadata.PackageNotFoundError: pass
  else: raise AssertionError('accepted missing native installation')
 setattr(compat.loadedPackages, name, 'default channel')
 validate([Requirement(name + '==' + package['version'])])
 try: validate([Requirement(name + '==0')])
 except ValueError: pass
 else: raise AssertionError('accepted wrong catalog version')
validate([Requirement('wheel==1.0')])
try: validate([Requirement('wheel==2.0')])
except ValueError: pass
else: raise AssertionError('ordinary metadata validation bypassed')
compat.lockfile_packages['wheel'] = {'version': '2.0'}
setattr(compat.loadedPackages, 'wheel', 'default channel')
validate([Requirement('wheel==1.0')])
try: validate([Requirement('wheel==2.0')])
except ValueError: pass
else: raise AssertionError('catalog version replaced ordinary distribution metadata')
validate([Requirement('Affine_Tests==2.4.0')])
validate([Requirement('missing; python_version < "1"')])
setattr(compat.loadedPackages, 'missing', 'default channel')
try: validate([Requirement('missing')])
except metadata.PackageNotFoundError: pass
else: raise AssertionError('non-catalog entry accepted without metadata')
restore = next(node for node in source.body if isinstance(node, ast.If) and isinstance(node.test, ast.Name) and node.test.id == '_safe_metadata_only')
restore_code = compile(ast.Module(body=[restore], type_ignores=[]), '<restore resources>', 'exec')
for name, records, metadata_only in [('affine-tests', {}, False), ('affine-tests', {'affine-tests': True}, True), ('ordinary-wheel', {}, True)]:
 namespace.update(_safe_metadata_only=True, _safe_restore=[name + '==1'], _safe_record_by_name=records, _SafeRequirement=Requirement)
 exec(restore_code, namespace)
 assert namespace['_safe_metadata_only'] == metadata_only
`], { input: JSON.stringify(readFileSync(new URL('./package-program.py', import.meta.url), 'utf8')), encoding: 'utf8', timeout: 5000 });
 assert.ifError(result.error);
 assert.equal(result.status, 0, result.stdout + result.stderr);
});
