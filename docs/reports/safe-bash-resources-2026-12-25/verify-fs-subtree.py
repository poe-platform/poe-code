"""Verify same-directory summaries from local records or the delivered raw archive."""
import lzma
import csv
import datetime
import gzip
import hashlib
import json
import statistics
import sys
from pathlib import Path
r = Path(sys.argv[1] if len(sys.argv) > 1 else '.')
read = lambda name: json.loads((r / name).read_text())
s = read('fs-subtree-summary.json')
receipt = read('fs-subtree-receipt.json')
identity = read('fs-subtree-artifact-identity.json')
fixtures = {x['size']: x for x in read('fs-tree-fixtures.json')['cases']}
tree_receipt = read('fs-tree-receipt.json')
local = (r / 'runs').is_dir()
records = {}
checked = set()
retained = 0
wanted = {key for c in s['cells'] for key in c['runKeys'] + c['failedRunKeys'] + [c['qualificationKey']]}
wanted.update((q['key'] for q in s['originalTreeQualifications']))
if local:
    for key in wanted:
        root = r / 'runs' / key
        for name in ['result.json', 'qualification.json', 'engine-usage.json', 'engine.pid']:
            p = root / name
            if p.exists():
                records['runs/' + key + '/' + name] = json.loads(p.read_text()) if name.endswith('.json') else p.read_text()
    for source in [receipt, tree_receipt, identity]:
        for name, digest in source['files'].items():
            assert hashlib.file_digest((r / name).open('rb'), 'sha256').hexdigest() == digest, name
    for spec in receipt['hosts'].values():
        assert hashlib.file_digest(Path(spec['path']).open('rb'), 'sha256').hexdigest() == spec['sha256']
    for name, digest in identity['wasm']['files'].items():
        assert hashlib.file_digest((r / 'clean-rust-wasm' / name).open('rb'), 'sha256').hexdigest() == digest
else:
    archive = r / read('portable-evidence-receipt.json')['artifact']
    assert hashlib.file_digest(archive.open('rb'), 'sha256').hexdigest() == read('portable-evidence-receipt.json')['compressedSha256']
    with (lzma.open if archive.suffix == '.xz' else gzip.open)(archive, 'rt') as stream:
        for line in stream:
            x = json.loads(line)
            parts = x['path'].split('/')
            if len(parts) == 3 and parts[0] == 'runs' and (parts[1] in wanted) and (parts[2] in ['result.json', 'qualification.json', 'engine-usage.json', 'engine.pid']):
                records[x['path']] = x['value']
get = lambda key, name: records['runs/' + key + '/' + name]
expected = {}
for size, spec in fixtures.items():
    paths = [entry['path'] for entry in spec['entries']]
    names = sorted((Path(path).name for path in paths))
    assert len(paths) == len(set(paths)) == spec['fileCount']
    assert sum((e['bytes'] for e in spec['entries'])) == spec['inputBytes']
    assert all((Path(path).parent.as_posix() == 'home/audit' for path in paths))
    outputs = {'ls': '\n'.join(names) + '\n', 'find': '\n'.join(('/' + path for path in sorted(paths) if path.endswith('.txt'))) + '\n'}
    outputs['tree'] = '/home/audit\n' + ''.join((('`-- ' if i == len(names) - 1 else '|-- ') + name + '\n' for i, name in enumerate(names))) + '\n1 directory, ' + str(len(names)) + ' files\n'
    assert sum((path.endswith('.txt') for path in paths)) == spec['matchingFindFiles']
    for name, text in outputs.items():
        data = text.encode()
        item = spec['expected'][name]
        assert len(data) == item['bytes'] and hashlib.sha256(data).hexdigest() == item['sha256'], (size, name, 'Manifest oracle mismatch')
        expected[size, name] = data

def output_check(key, c, q):
    global retained
    spec = fixtures[c['size']]
    oracle = spec['expected'][c['name']]
    assert (q['host'], q['variant'], q['name'], q['size']) == (c['host'], c['variant'], c['name'], c['size'])
    assert q['outputBytes'] == oracle['bytes'] and q['expectedSha256'] == oracle['sha256']
    if c['name'] != 'find' or q['orderedByteMatch']:
        assert q['outputSha256'] == oracle['sha256']
    p = r / 'fs-subtree-artifacts' / key / 'output-0.bin'
    if local and p.exists():
        data = p.read_bytes()
        assert hashlib.sha256(data).hexdigest() == q['outputSha256'] and len(data) == q['outputBytes']
        if c['name'] == 'find':
            lines = data.decode().splitlines()
            assert len(lines) == len(set(lines)) and set(lines) == set(expected[c['size'], c['name']].decode().splitlines())
        else:
            assert data == expected[c['size'], c['name']]
        retained += 1
corrections = []
for q in s['originalTreeQualifications']:
    assert q == get(q['key'], 'qualification.json') and q['diagnosticOnly'] and (not q['passed'])
    assert q['error'] == "AssertionError('Complete formatted output differs')"
    oracle = expected[q['size'], 'tree']
    digest = hashlib.sha256(oracle).hexdigest()
    if local:
        p = r / 'fs-subtree-artifacts' / q['key'] / 'output-0.bin'
        assert p.read_bytes() == oracle
        corrections.append(dict(key=q['key'], bytes=len(oracle), sha256=digest, originalPassed=False))
    else:
        correction = next((x for x in read('fs-tree-oracle-correction.json')['outputs'] if x['key'] == q['key']))
        assert correction == dict(key=q['key'], bytes=len(oracle), sha256=digest, originalPassed=False)
    if q['host'] != 'native':
        events = {e['phase']: e for e in get(q['key'], 'result.json')['events']}
        assert events['validated-0']['outputSha256'] == digest
if local:
    (r / 'fs-tree-oracle-correction.json').write_text(json.dumps(dict(utc=datetime.datetime.now(datetime.timezone.utc).isoformat(), passed=True, outputs=corrections, scope='Every original failed tree output equals the independently reconstructed ASCII/root-inclusive oracle. Original qualifications unchanged. Frozen tree source chooses ASCII under declared LC_ALL=C. New corrected cohorts are measured separately.'), indent=2) + '\n')
assert len(s['cells']) == 45
assert {(c['name'], c['size'], c['host'], c['variant']) for c in s['cells']} == {(name, size, host, variant) for name in ['ls', 'find', 'tree'] for size in fixtures for host, variant in receipt['routes']}
for c in s['cells']:
    assert c['fileCount'] == fixtures[c['size']]['fileCount'] and c['inputBytes'] == fixtures[c['size']]['inputBytes']
    assert c['runKeys'] == [o['key'] for o in c['observations']]
    assert c['validTrials'] == len(c['runKeys']) and c['attempts'] == c['validTrials'] + len(c['failedRunKeys'])
    assert (c['status'] == 'complete') == (c['validTrials'] == 10)
    if c['qualification']:
        q = get(c['qualificationKey'], 'qualification.json')
        assert q == c['qualification'] and q['diagnosticOnly']
        if q['passed']:
            output_check(c['qualificationKey'], c, q)
    if c['observations']:
        assert c['qualification']['passed']
    for o in c['observations']:
        key = o['key']
        assert key not in checked
        checked.add(key)
        x, q, u = [get(key, name) for name in ['result.json', 'qualification.json', 'engine-usage.json']]
        assert q['passed'] and (not q['diagnosticOnly']) and (x['exitCode'] == 0) and (not x['timedOut']) and (not x.get('rssCeilingExceeded', False))
        assert x['usageSource'].startswith('native launcher wait4 on engine child')
        assert x['pid'] == u['pid'] == int(get(key, 'engine.pid'))
        for field in ['exitCode', 'peakRssBytes', 'userCpuSeconds', 'systemCpuSeconds', 'wallSeconds']:
            assert x[field] == u[field], (key, field)
        assert o['peakRssMiB'] == u['peakRssBytes'] / 2 ** 20 and o['totalCpuSeconds'] == u['userCpuSeconds'] + u['systemCpuSeconds'] and (o['wallSeconds'] == u['wallSeconds'])
        output_check(key, c, q)
        assert o['outputSha256'] == q['outputSha256'] and o['outputBytes'] == q['outputBytes'] and (o['orderedByteMatch'] == q['orderedByteMatch'])
        events = {e['phase']: e for e in x['events']}
        a, b = (events['engine-ready'], events['executed-0'])
        assert o['operationCpuSeconds'] == sum((b['cpu'][f] - a['cpu'][f] for f in ['user', 'system'])) / 1000000.0
        assert o['operationWallSeconds'] == (int(b['monoNs']) - int(a['monoNs'])) / 1000000000.0
        assert o['initializedRssMiB'] == a['memory']['rss'] / 2 ** 20 and o['settledRssMiB'] == events['settled-0']['memory']['rss'] / 2 ** 20
        assert o['largestObservedMainThreadWasmMiB'] == max([0] + [sum(e.get('observedMainThreadWasmBytes', [])) / 2 ** 20 for e in x['events']])
        end = events.get('settled-after-disposal')
        assert o['afterDisposalRssMiB'] == (end['memory']['rss'] / 2 ** 20 if end else None)
        for label, field in [('initializedJsHeapUsedMiB', 'heapUsed'), ('initializedExternalMiB', 'external')]:
            assert o[label] == (a['memory'][field] / 2 ** 20 if field in a['memory'] else None)
        if c['host'] != 'native':
            spec = fixtures[c['size']]
            assert events['input-ready']['inputBytes'] == spec['inputBytes']
            assert events['input-ready']['inputSha256'] == {e['path']: e['sha256'] for e in spec['entries']}
            assert events['validated-0']['outputSha256'] == q['outputSha256'] and events['executed-0']['reserved'] == 0
        if c['variant'] == 'rust-wasm-clean':
            assert o['largestObservedMainThreadWasmMiB'] > 0
    for key in c['failedRunKeys']:
        assert not get(key, 'qualification.json')['passed']
    if c['observations']:
        rss = [o['peakRssMiB'] for o in c['observations']]
        cpu = [o['totalCpuSeconds'] for o in c['observations']]
        for field, value in dict(peakRssMinMiB=min(rss), peakRssMedianMiB=statistics.median(rss), peakRssMaxMiB=max(rss), cpuMinSeconds=min(cpu), cpuMedianSeconds=statistics.median(cpu), cpuMaxSeconds=max(cpu)).items():
            assert c[field] == value, field
assert s['totals'] == dict(plannedCells=45, passedQualifications=sum((bool(c['qualification'] and c['qualification']['passed']) for c in s['cells'])), failedQualifications=sum((bool(c['qualification'] and (not c['qualification']['passed'])) for c in s['cells'])), attempts=sum((c['attempts'] for c in s['cells'])), successfulTrials=len(checked), completeCells=sum((c['status'] == 'complete' for c in s['cells'])))
with (r / 'fs-subtree-matrix.csv').open() as file:
    rows = list(csv.DictReader(file))
    assert len(rows) == 45
    for row, c in zip(rows, s['cells']):
        for key, value in row.items():
            assert value == ('' if c.get(key) is None else str(c[key])), (key, value, c.get(key))
proof = dict(utc=datetime.datetime.now(datetime.timezone.utc).isoformat(), passed=True, mode='local' if local else 'archive-only', independentProcesses=len(checked), retainedOutputsChecked=retained, totals=s['totals'], summarySha256=hashlib.sha256((r / 'fs-subtree-summary.json').read_bytes()).hexdigest(), scope='Independent manifest oracle, full output qualification receipts, retained output bytes when available, process identity and kernel usage, phase values, CSV cells and aggregates. Archive-only mode does not rerun installed engines or check runtime bytes.')
if local:
    (r / 'fs-subtree-integrity.json').write_text(json.dumps(proof, indent=2) + '\n')
print(json.dumps(proof))
