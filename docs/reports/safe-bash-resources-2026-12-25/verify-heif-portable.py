"""Verify HEIC costs from distributed evidence without installed image engines."""
import lzma
import gzip
import hashlib
import json
import statistics
import sys
from pathlib import Path
r = Path(sys.argv[1] if len(sys.argv) > 1 else '.')
read = lambda name: json.loads((r / name).read_text())
s = read('heif-summary.json')
receipt = read('heif-run-receipt.json')
fixtures = {item['size']: item for item in read('heif-fixtures.json')['cases']}
assert hashlib.sha256((r / 'heif-fixtures.json').read_bytes()).hexdigest() == receipt['files']['heif-fixtures.json']
assert set(fixtures) == {'small', 'medium', 'large'}
for spec in fixtures.values():
    assert spec['originalBytesEqual'] and spec['referenceBytes'] == spec['width'] * spec['height'] * 4
    assert spec['originalSha256'] == spec['referenceSha256'] == receipt['files'][spec['originalPath']] == receipt['files'][spec['referencePath']]
    assert spec['sha256'] == receipt['files'][spec['path']]
archive = r / read('portable-evidence-receipt.json')['artifact']
assert hashlib.file_digest(archive.open('rb'), 'sha256').hexdigest() == read('portable-evidence-receipt.json')['compressedSha256']
wanted = set()
for cell in s['cold']:
    wanted.update(cell['runKeys'])
    wanted.update(cell['failedRunKeys'])
    wanted.add(cell['qualificationKey'])
for cell in s['repeated']:
    wanted.update((o['key'] for o in cell['observations']))
    wanted.update(cell['failedKeys'])
records = {}
with (lzma.open if archive.suffix == '.xz' else gzip.open)(archive, 'rt') as stream:
    for line in stream:
        item = json.loads(line)
        parts = item['path'].split('/')
        if len(parts) == 3 and parts[0] == 'runs' and (parts[1] in wanted):
            assert item['path'] not in records
            records[item['path']] = item['value']
get = lambda key, name: records['runs/' + key + '/' + name]
seen = set()
outputs = 0

def verify(o, c, count):
    global outputs
    key = o['key']
    assert key not in seen
    root = r / 'runs' / key
    x, q, u = [get(key, name) for name in ['result.json', 'qualification.json', 'engine-usage.json']]
    assert q['passed'] and (not q.get('diagnosticOnly')) and (x['exitCode'] == 0) and (not x['timedOut']) and (not x.get('rssCeilingExceeded', False))
    assert x['pid'] == u['pid'] == int(get(key, 'engine.pid'))
    assert x['usageSource'].startswith('native launcher wait4 on engine child')
    for field in ['peakRssBytes', 'userCpuSeconds', 'systemCpuSeconds', 'wallSeconds', 'exitCode']:
        assert x[field] == u[field]
    assert o['peakRssMiB'] == u['peakRssBytes'] / 2 ** 20 and o['totalCpuSeconds'] == u['userCpuSeconds'] + u['systemCpuSeconds']
    assert (q['engine'], q['host'], q['size'], q['count']) == (c['engine'], c['host'], c['size'], count)
    spec = fixtures[c['size']]
    events = {event['phase']: event for event in x['events']}
    assert events['input-ready']['inputSha256'] == spec['sha256'] and events['input-ready']['inputBytes'] == spec['encodedBytes']
    assert len(q['outputs']) == o['validatedOutputs'] == count
    values = []
    for i, output in enumerate(q['outputs']):
        assert output == dict(iteration=i, bytes=spec['referenceBytes'], sha256=spec['referenceSha256'])
        event = events[f'artifact-written-{i}']
        assert event['bytes'] == spec['referenceBytes'] and event['sha256'] == spec['referenceSha256']
        start, end = (events[f'operation-start-{i}'], events[f'operation-finished-{i}'])
        values.append(sum((end['cpu'][field] - start['cpu'][field] for field in ['user', 'system'])) / 1000000.0)
        if c['engine'] == 'magick':
            assert end['reserved'] == 0 and end['peakReserved'] > 0
        outputs += 1
    assert o['operationCpuSeconds'] == values and o['firstOperationCpuSeconds'] == values[0]
    assert o['laterOperationCpuMedianSeconds'] == (statistics.median(values[1:]) if count > 1 else None)
    assert o['setupCpuSeconds'] == sum((events['engine-ready']['cpu'][field] - events['input-ready']['cpu'][field] for field in ['user', 'system'])) / 1000000.0
    assert o['idleRssMiB'] == events['natural-idle']['memory']['rss'] / 2 ** 20
    assert o['initializedRssMiB'] == events['engine-ready']['memory']['rss'] / 2 ** 20
    for field, source in [('initializedJsHeapUsedMiB', 'heapUsed'), ('initializedExternalMiB', 'external')]:
        value = events['engine-ready']['memory'].get(source)
        assert o[field] == (value / 2 ** 20 if value is not None else None)
    capacity = max([0] + [sum(event.get('observedMainThreadWasmBytes', [])) / 2 ** 20 for event in x['events']]) if c['engine'] == 'wasm' else None
    assert o['largestObservedMainThreadWasmMiB'] == capacity
    elapsed = (int(events['natural-idle']['monoNs']) - int(events['references-dropped']['monoNs'])) / 1000000.0
    assert o['idleElapsedMs'] == elapsed and elapsed >= 1900
    assert events['references-dropped']['moduleCacheRetained'] and (not events['references-dropped']['forcedGc'])
    if c['engine'] == 'native':
        assert events['engine-ready']['pillowHeif'] == '1.9.0' and events['engine-ready']['libheif']['libheif'] == '1.23.7'
        assert events['engine-ready']['decodeThreads'] == 4
    elif c['engine'] == 'magick':
        assert events['engine-ready']['packageVersion'] == '0.0.38'
    else:
        assert events['engine-ready']['libheif'] == '1.23.7'
        assert events['references-dropped']['decoderContextExplicitlyFreed']
        if c['engine'] == 'wasm':
            assert any((event['observedMainThreadWasmBytes'] for event in x['events'])), 'No actual WASM memory observed'
    seen.add(key)
assert len(s['cold']) == len(s['repeated']) == 21
for c in s['cold']:
    pilot = get(c['qualificationKey'], 'qualification.json')
    assert pilot['passed'] and pilot['diagnosticOnly'] and (pilot['differentBytes'] == 0)
    assert c['validTrials'] == len(c['runKeys']) == len(c['observations'])
    assert c['attempts'] == c['validTrials'] + len(c['failedRunKeys'])
    assert (c['status'] == 'complete') == (c['validTrials'] == 10)
    for key, o in zip(c['runKeys'], c['observations']):
        assert key == o['key']
        verify(o, c, 1)
    if c['observations']:
        rss = [o['peakRssMiB'] for o in c['observations']]
        cpu = [o['totalCpuSeconds'] for o in c['observations']]
        for field, value in dict(peakRssMinMiB=min(rss), peakRssMedianMiB=statistics.median(rss), peakRssMaxMiB=max(rss), cpuMinSeconds=min(cpu), cpuMedianSeconds=statistics.median(cpu), cpuMaxSeconds=max(cpu)).items():
            assert c[field] == value, field
    for key in c['failedRunKeys']:
        assert not get(key, 'qualification.json')['passed']
for c in s['repeated']:
    assert c['successfulProcesses'] == len(c['observations'])
    for o in c['observations']:
        verify(o, c, 20)
    for key in c['failedKeys']:
        assert not get(key, 'qualification.json')['passed']
assert len(seen) == s['totals']['coldSuccesses'] + s['totals']['repeatedProcesses']
assert outputs == s['totals']['coldSuccesses'] + s['totals']['validatedRepeatedOutputs']
print(json.dumps(dict(passed=True, independentProcesses=len(seen), validatedOutputs=outputs, totals=s['totals'], summarySha256=hashlib.sha256((r / 'heif-summary.json').read_bytes()).hexdigest(), scope='Recomputes saved successful costs from raw kernel counters and phase intervals; verifies every decoded output receipt against the original/native pixel hashes. This uses retained qualification evidence, not a new decoder execution or a claim of camera/HDR coverage.')))
