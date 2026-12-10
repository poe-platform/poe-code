export const pythonRuntimeRelocation = `
import sys, site, zipimport, importlib.machinery

def _rebase_runtime_path(value):
 return _safe_runtime_mount + value if isinstance(value, str) and (value == '/lib' or value.startswith('/lib/')) else value

def _rebase_runtime_loader(loader):
 if isinstance(loader, zipimport.zipimporter):
  archive = _rebase_runtime_path(loader.archive)
  if archive != loader.archive:
   return zipimport.zipimporter(archive + '/' + loader.prefix)
 elif isinstance(loader, (importlib.machinery.SourceFileLoader, importlib.machinery.SourcelessFileLoader, importlib.machinery.ExtensionFileLoader)):
  path = _rebase_runtime_path(loader.path)
  if path != loader.path:
   return type(loader)(loader.name, path)
 return loader
for _attribute in ('prefix', 'exec_prefix', 'base_prefix', 'base_exec_prefix'):
 setattr(sys, _attribute, _safe_runtime_mount + getattr(sys, _attribute).rstrip('/'))
if 'sysconfig' in sys.modules:
 sys.modules['sysconfig']._BASE_PREFIX = sys.base_prefix
 sys.modules['sysconfig']._BASE_EXEC_PREFIX = sys.base_exec_prefix
site.PREFIXES = [sys.prefix, sys.exec_prefix]
sys.path[:] = [_rebase_runtime_path(value) for value in sys.path]
for _module in list(sys.modules.values()):
 if _module is None:
  continue
 for _attribute in ('__file__', '__cached__'):
  if hasattr(_module, _attribute):
   setattr(_module, _attribute, _rebase_runtime_path(getattr(_module, _attribute)))
 if hasattr(_module, '__path__'):
  _module.__path__ = [_rebase_runtime_path(value) for value in _module.__path__]
 if hasattr(_module, '__loader__'):
  _module.__loader__ = _rebase_runtime_loader(_module.__loader__)
 _spec = getattr(_module, '__spec__', None)
 if _spec is not None:
  _spec.origin = _rebase_runtime_path(_spec.origin)
  _spec.loader = _rebase_runtime_loader(_spec.loader)
  if _spec.submodule_search_locations is not None:
   _spec.submodule_search_locations = [_rebase_runtime_path(value) for value in _spec.submodule_search_locations]
sys.path_importer_cache.clear()
# Bundle extraction may cache a temporary directory in the bootstrap filesystem.
if 'tempfile' in sys.modules:
 sys.modules['tempfile'].tempdir = None
`;

export const pythonImportMetadata = `
import importlib._bootstrap_external, types, json
_safe_import_stat_callback = _safe_import_stat
_safe_original_import_stat = importlib._bootstrap_external._path_stat
def _safe_import_path_stat(path):
 if path == _safe_runtime_mount or path.startswith(_safe_runtime_mount + '/'):
  return _safe_original_import_stat(path)
 value = json.loads(_safe_import_stat_callback(path))
 if 'errno' in value:
  raise OSError(value['errno'], 'filesystem import metadata unavailable', path)
 return types.SimpleNamespace(st_mode=value['mode'], st_size=value['size'], st_mtime=value['mtimeMs'] / 1000)
importlib._bootstrap_external._path_stat = _safe_import_path_stat
`;

export const pythonDirectoryEntries = `
import os, json, errno
_safe_directory_callback = _safe_directory_entries
def _safe_listdir(path='.'):
 if isinstance(path, int):
  raise OSError(errno.ENOTSUP, 'retained directory descriptors are unsupported')
 original = os.fspath(path) if path is not None else '.'
 value = json.loads(_safe_directory_callback(os.fsdecode(original)))
 if 'errno' in value:
  raise OSError(value['errno'], 'directory enumeration failed', path)
 return [os.fsencode(name) for name in value['entries']] if isinstance(original, bytes) else value['entries']
os.listdir = _safe_listdir
# The frozen importer holds the posix module separately from os.
importlib._bootstrap_external._os.listdir = _safe_listdir
`;

export const pythonStatProjection = `
import os, json, errno
_safe_stat_callback = _safe_stat_projection
_safe_stat_type = os.stat_result
_safe_fspath = os.fspath
_safe_fsdecode = os.fsdecode

def _safe_stat(path, *, dir_fd=None, follow_symlinks=True):
 if dir_fd is not None:
  raise OSError(errno.ENOTSUP, 'dir_fd metadata is unsupported')
 if isinstance(path, int):
  if not follow_symlinks:
   raise ValueError('stat: cannot use fd and follow_symlinks together')
 else:
  path = _safe_fsdecode(_safe_fspath(path))
 value = json.loads(_safe_stat_callback(path, follow_symlinks))
 if 'errno' in value:
  raise OSError(value['errno'], 'filesystem metadata unavailable', path)
 keys = ('mode','ino','dev','nlink','uid','gid','size')
 if any(key not in value for key in keys):
  raise OSError(errno.EOVERFLOW, 'canonical identity or required stat metadata unavailable', path)
 times = [value[key] / 1000 for key in ('atimeMs','mtimeMs','ctimeMs')]
 extras = dict(zip(('st_atime','st_mtime','st_ctime'), times))
 for name, milliseconds in zip(('atime','mtime','ctime'), (value['atimeMs'],value['mtimeMs'],value['ctimeMs'])):
  seconds = int(milliseconds // 1000)
  extras['st_' + name + '_ns'] = seconds * 1000000000 + round((milliseconds - seconds * 1000) * 1000000)
 for key in ('blocks','blksize','rdev'):
  if key in value:
   extras['st_' + key] = value[key]
 return _safe_stat_type(tuple(value[key] for key in keys) + tuple(int(time // 1) for time in times), extras)

def _safe_lstat(path, *, dir_fd=None):
 return _safe_stat(path, dir_fd=dir_fd, follow_symlinks=False)

def _safe_fstat(fd):
 if not isinstance(fd, int):
  raise TypeError('file descriptor must be an integer')
 return _safe_stat(fd)
os.stat = _safe_stat
os.lstat = _safe_lstat
os.fstat = _safe_fstat
import stat as _safe_stat_module
class _SafeDirEntry:
 def __init__(self, root, name, kind, ino):
  self.name = name
  self.path = os.path.join(root, name)
  self._type = kind
  self._ino = ino
  self._cache = {}
 def __fspath__(self):
  return self.path
 def stat(self, *, follow_symlinks=True):
  if follow_symlinks not in self._cache:
   self._cache[follow_symlinks] = os.stat(self.path, follow_symlinks=follow_symlinks)
  return self._cache[follow_symlinks]
 def inode(self):
  return self._ino
 def is_dir(self, *, follow_symlinks=True):
  if self._type is not None and (self._type != 'symlink' or not follow_symlinks):
   return self._type == 'directory'
  try:
   return _safe_stat_module.S_ISDIR(self.stat(follow_symlinks=follow_symlinks).st_mode)
  except FileNotFoundError:
   return False
 def is_file(self, *, follow_symlinks=True):
  if self._type is not None and (self._type != 'symlink' or not follow_symlinks):
   return self._type == 'file'
  try:
   return _safe_stat_module.S_ISREG(self.stat(follow_symlinks=follow_symlinks).st_mode)
  except FileNotFoundError:
   return False
 def is_symlink(self):
  if self._type is not None:return self._type == 'symlink'
  try:
   return _safe_stat_module.S_ISLNK(self.stat(follow_symlinks=False).st_mode)
  except FileNotFoundError:
   return False
_safe_cursor_callback = _safe_directory_cursor
def _safe_cursor(operation, *args, path=None):
 result = json.loads(_safe_cursor_callback(operation, *args))
 if 'errno' in result:
  raise OSError(result['errno'], 'directory enumeration failed', path)
 return result.get('value')
class _SafeScandir:
 def __init__(self, path):
  self._handle = None
  self._entries = iter(())
  self._path = path
  if not path:raise FileNotFoundError(errno.ENOENT, 'directory enumeration failed', path)
  absolute = os.fsdecode(path)
  if not os.path.isabs(absolute):absolute = os.getcwd() + '/' + absolute
  if absolute == _safe_runtime_mount or absolute.startswith(_safe_runtime_mount + '/'):
   self._entries = iter(os.listdir(path))
  else:
   self._handle = _safe_cursor('directoryOpen', absolute, path=path)
 def __iter__(self):
  return self
 def __next__(self):
  try:
   if self._handle is None:
    name = next(self._entries)
    kind = None
    ino = os.lstat(os.path.join(self._path, name)).st_ino
   else:
    while True:
     entry = _safe_cursor('directoryNext', self._handle)
     if entry is None:
      raise StopIteration
     try:
      ino = _safe_cursor('directoryLookup', self._handle, entry['name'])['ino']
      break
     except FileNotFoundError:
      continue
    name, kind = entry['name'], entry['type']
    if isinstance(self._path, bytes):name = os.fsencode(name)
   return _SafeDirEntry(self._path, name, kind, ino)
  except BaseException:
   self.close()
   raise
 def close(self):
  handle, self._handle = self._handle, None
  self._entries = iter(())
  if handle is not None:_safe_cursor('close', handle)
 def __enter__(self):
  return self
 def __exit__(self, *args):
  self.close()
 def __del__(self):
  try:self.close()
  except Exception:pass
def _safe_scandir(path='.'):
 if isinstance(path, int):
  raise OSError(errno.ENOTSUP, 'retained directory descriptors are unsupported')
 return _SafeScandir(os.fspath(path) if path is not None else '.')
os.scandir = _safe_scandir

`;

export const pythonRealPaths = `
_safe_native_realpath = os.path.realpath
_safe_realpath_callback = _safe_realpath_projection
def _safe_realpath(filename, *, strict=False):
 path = os.fspath(filename)
 if type(path) not in (str, bytes) or strict is not False and strict is not True:
  return _safe_native_realpath(path, strict=strict)
 text = os.fsdecode(path)
 if not text or text == _safe_runtime_mount or text.startswith(_safe_runtime_mount + '/'):
  return _safe_native_realpath(path, strict=strict)
 try:text.encode('utf-8')
 except UnicodeEncodeError:return _safe_native_realpath(path, strict=strict)
 value = json.loads(_safe_realpath_callback(text))
 if 'value' in value:
  return os.fsencode(value['value']) if isinstance(path, bytes) else value['value']
 # Python also resolves missing suffixes and non-strict loop/permission errors.
 return _safe_native_realpath(path, strict=strict)
os.path.realpath = _safe_realpath
`;

export const pythonHardLinks = `
import os, json, errno
_safe_link_callback = _safe_hard_link
def _safe_link(src, dst, *, src_dir_fd=None, dst_dir_fd=None, follow_symlinks=True):
 if src_dir_fd is not None or dst_dir_fd is not None:
  raise OSError(errno.ENOTSUP, 'dir_fd hard links are unsupported')
 source = os.fsdecode(os.fspath(src))
 destination = os.fsdecode(os.fspath(dst))
 value = json.loads(_safe_link_callback(source, destination, bool(follow_symlinks)))
 if 'errno' in value:
  raise OSError(value['errno'], 'hard link creation failed', src, None, dst)
os.link = _safe_link
os.supports_follow_symlinks.add(_safe_link)
`;

export const pythonTreeCleanup = `
import shutil, os, json
_safe_tree_callback = _safe_tree_cleanup
_safe_original_rmtree_impl = shutil._rmtree_impl
def _safe_rmtree_impl(path, dir_fd, onexc):
 if dir_fd is not None:
  return _safe_original_rmtree_impl(path, dir_fd, onexc)
 value = json.loads(_safe_tree_callback(os.fsdecode(path)))
 if not value['supported']:
  return _safe_original_rmtree_impl(path, dir_fd, onexc)
 if 'errno' in value:
  onexc(os.rmdir, path, OSError(value['errno'], 'directory cleanup failed', path))
shutil._rmtree_impl = _safe_rmtree_impl
`;
