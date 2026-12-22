import { eq, satisfies, valid, validRange } from '@renovatebot/pep440';

function normalizeName(name) {
  return name.toLowerCase().replaceAll('_', '-').replaceAll('.', '-').split('-').filter(Boolean).join('-');
}

export function wheelDependencies(name, pin, files, catalog) {
  const metadata = Object.entries(files).filter(([path]) => path.endsWith('.dist-info/METADATA'));
  if (metadata.length !== 1) throw new Error(`Expected one wheel metadata file: ${name}`);
  const [path, bytes] = metadata[0];
  const headers = new Map();
  let values;
  for (const line of new TextDecoder().decode(bytes).replaceAll('\r\n', '\n').split('\n')) {
    if (!line) break;
    if (line.startsWith(' ') || line.startsWith('\t')) {
      if (!values) throw new Error(`Malformed wheel metadata: ${name}`);
      values[values.length - 1] += ` ${line.trim()}`;
      continue;
    }
    const colon = line.indexOf(':');
    if (colon < 1) throw new Error(`Malformed wheel metadata: ${name}`);
    const key = line.slice(0, colon).toLowerCase();
    values = headers.get(key) ?? [];
    values.push(line.slice(colon + 1).trim());
    headers.set(key, values);
  }

  const names = headers.get('name') ?? [];
  const versions = headers.get('version') ?? [];
  const filename = pin.file.slice(0, -4).split('-');
  const directory = path.slice(0, -'.dist-info/METADATA'.length).split('-');
  if (!valid(pin.version) || !pin.file.endsWith('.whl') || ![5, 6].includes(filename.length)
    || filename.some(part => !part || part.includes('/') || part.includes('\\'))
    || directory.length !== 2 || names.length !== 1 || versions.length !== 1
    || [names[0], directory[0], filename[0]].some(value => normalizeName(value) !== name)
    || [versions[0], directory[1], filename[1]].some(value => !valid(value) || !eq(value, pin.version))) {
    throw new Error(`Wheel identity mismatch: ${name}@${pin.version} (${pin.file})`);
  }

  return [...new Set((headers.get('requires-dist') ?? []).flatMap(line => {
    const [requirement, marker, ...rest] = line.split(';');
    if (rest.length) throw new Error(`Unrecognized wheel dependency: ${line}`);
    // Optional extras are separate features. These markers target Pyodide's CPython 3.14.
    if (marker) {
      if (marker.includes('extra ==') || ["python_version < '3.11'", "python_full_version < '3.11'",
        "python_full_version == '3.8.*' and platform_python_implementation != 'PyPy'"].includes(marker.trim())) return [];
      if (!["python_full_version >= '3.9' and platform_python_implementation != 'PyPy'",
        'implementation_name != "PyPy"'].includes(marker.trim())) throw new Error(`Unrecognized wheel dependency marker: ${line}`);
    }
    const value = requirement.trim();
    const end = [...value].findIndex(character => !'abcdefghijklmnopqrstuvwxyz0123456789._-'.includes(character.toLowerCase()));
    const dependency = normalizeName(end < 0 ? value : value.slice(0, end));
    let predicate = end < 0 ? '' : value.slice(end).trim();
    if (predicate.startsWith('(') && predicate.endsWith(')')) predicate = predicate.slice(1, -1).trim();
    if (!dependency || !validRange(predicate)) throw new Error(`Unrecognized wheel dependency: ${line}`);
    if (!Object.hasOwn(catalog, dependency)) throw new Error(`Unbundled dependency: ${name} requires ${dependency}`);
    const version = catalog[dependency].version;
    if (!valid(version) || (predicate && !satisfies(version, predicate))) {
      throw new Error(`Incompatible dependency: ${name} requires ${line}, catalog pins ${dependency}@${version}`);
    }
    return [dependency];
  }))];
}
