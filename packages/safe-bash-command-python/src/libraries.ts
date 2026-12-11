import { listenForAbort } from '@poe-code/safe-fs/core';

export interface PythonLibraryAsset { readonly file: string; readonly bytes: Uint8Array }
export type PythonLibrary = Readonly<Record<string, () => Promise<PythonLibraryAsset>>>;

export async function loadPythonLibraries(selections: readonly PythonLibrary[], maxBytes: number, signal: AbortSignal): Promise<ReadonlyMap<string, PythonLibraryAsset>> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError('Invalid Python library byte limit');
  const loaders = new Map<string, PythonLibrary[string]>();
  for (const selection of selections) for (const [name, loader] of Object.entries(selection)) {
    if (!name || [...name].some(character => !'abcdefghijklmnopqrstuvwxyz0123456789-'.includes(character)) || typeof loader !== 'function') throw new TypeError(`Invalid Python library: ${name}`);
    if (loaders.has(name) && loaders.get(name) !== loader) throw new TypeError(`Conflicting Python library: ${name}`);
    loaders.set(name, loader);
  }
  const assets = new Map<string, PythonLibraryAsset>();
  let bytes = 0;
  for (const [name, load] of loaders) {
    signal.throwIfAborted();
    let unsubscribe: (() => void) | undefined;
    let asset: PythonLibraryAsset;
    try {
      asset = await new Promise<PythonLibraryAsset>((resolve, reject) => {
        unsubscribe = listenForAbort(signal, () => reject(signal.reason));
        Promise.resolve().then(() => { signal.throwIfAborted(); return load(); }).then(resolve, reject);
      });
    } finally { unsubscribe?.(); }
    signal.throwIfAborted();
    if (!(asset.bytes instanceof Uint8Array) || !asset.file.endsWith('.whl') || asset.file.includes('/') || asset.file.includes('\\') || asset.file.includes('\0')) throw new TypeError(`Invalid Python wheel: ${name}`);
    bytes += asset.bytes.length;
    if (bytes > maxBytes) throw new RangeError('Python library byte limit exceeded');
    assets.set(name, { file: asset.file, bytes: new Uint8Array(asset.bytes) });
  }
  return assets;
}

/** Install selected wheels into the interpreter's private bootstrap filesystem. */
export async function installPythonLibraries(runtime: any, assets: ReadonlyMap<string, PythonLibraryAsset>): Promise<void> {
  if (!assets.size) return;
  if (runtime.version !== '314.0.6') throw new Error('Python library bundles require Pyodide 314.0.6');
  const native: string[] = [];
  const pure: PythonLibraryAsset[] = [];
  for (const [name, asset] of assets) {
    if (asset.file.endsWith('-none-any.whl')) pure.push(asset);
    else {
      if (runtime._api?.lockfile_packages?.[name]?.file_name !== asset.file) throw new Error(`Python native wheel does not match the runtime: ${name}`);
      native.push(name);
    }
  }
  if (native.length) {
    const manager = runtime._api.packageManager;
    const download = manager.downloadPackage;
    manager.downloadPackage = async (metadata: { normalizedName: string }) => {
      const asset = assets.get(metadata.normalizedName);
      if (!asset) throw new Error(`Python native dependency is not bundled: ${metadata.normalizedName}`);
      return asset.bytes;
    };
    try {
      const errors: string[] = [];
      await runtime.loadPackage(native, { messageCallback() {}, errorCallback(message: string) { errors.push(message); } });
      if (errors.length) throw new Error(errors.join('\n'));
    } finally { manager.downloadPackage = download; }
  }
  for (const asset of pure) runtime.unpackArchive(asset.bytes, 'zip', { extractDir: '/lib/python3.14/site-packages' });
  runtime.runPython('import importlib; importlib.invalidate_caches()');
}
