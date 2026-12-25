"""Standard-library-only browser evidence verification; no original engine or run folders."""
import lzma
import gzip, hashlib, json, statistics, sys
from pathlib import Path
root = Path(sys.argv[1] if len(sys.argv) > 1 else '.')
read = lambda p: json.loads((root / p).read_text())
summary = read('dataframe-browser-release31408-summary.json')
outputs = read('dataframe-browser-release31408-output-evidence.json')
integrity = read('dataframe-browser-release31408-integrity.json')
receipt = read('portable-evidence-receipt.json')
qualified = {k for c in summary['rows'] for k in c['runKeys']}
excluded = {f['key'] for c in summary['rows'] for f in c['failedRuns']}
wanted = qualified | excluded
records = {}
archive = root / read('portable-evidence-receipt.json')['artifact']
assert hashlib.file_digest(archive.open('rb'), 'sha256').hexdigest() == receipt['compressedSha256']
assert outputs['summarySha256'] == integrity['summarySha256'] == hashlib.sha256((root / 'dataframe-browser-release31408-summary.json').read_bytes()).hexdigest()
assert set(outputs['outputs']) == qualified
assert set(outputs['excludedOutputs']) == excluded
with (lzma.open if archive.suffix == '.xz' else gzip.open)(archive, 'rt') as source:
    for line in source:
        row = json.loads(line)
        parts = row['path'].split('/')
        if len(parts) == 3 and parts[0] == 'browser-runs' and (parts[1] in wanted):
            records[parts[1], parts[2]] = row['value']
valid = 0
for cell in summary['rows']:
    values = {field: [] for field in ['peakPssMiB', 'peakRssMiB', 'observedCpuSeconds', 'initializationMs', 'operationMs', 'measuredWindowSeconds', 'baselinePssMiB', 'maximumSampleIntervalSeconds']}
    missing = 0
    total = 0
    for key in cell['runKeys']:
        q = records[key, 'qualification.json']
        x = records[key, 'result.json']
        d = records[key, 'driver-result.json']
        samples = records[key, 'samples.json']
        assert q['passed'] and q['workloadPassed'] and d['passed'] and (x['exitCode'] == 0)
        assert x['measurementBoundaryReached'] and (not x['timedOut']) and (not x['pssCeilingExceeded'])
        raw = outputs['outputs'][key]
        assert hashlib.sha256(raw.encode()).hexdigest() == q['independent']['outputSha256']
        assert json.loads(raw) == outputs['expected'][cell['size']]
        seen = {p['pid'] for s in samples for p in s['processes']}
        assert {p['id'] for stage in ['before', 'after'] for p in d[stage]['processInfo']} <= seen
        first = {(p['pid'], p['startTicks']): p['cpuTicks'] for p in samples[0]['processes']}
        last = {}
        for s in samples:
            assert s['rssBytes'] == sum((p['rssBytes'] for p in s['processes']))
            assert s['pssBytes'] == sum((p['pssBytes'] or 0 for p in s['processes']))
            assert s['pssMissing'] == sum((p['pssBytes'] is None for p in s['processes']))
            for p in s['processes']:
                identity = (p['pid'], p['startTicks'])
                last[identity] = max(last.get(identity, 0), p['cpuTicks'])
                if p.get('pssSource') == 'zombie-no-mm':
                    assert p['procState'] == 'Z' and p['rssBytes'] == p['pssBytes'] == 0
        assert max(samples, key=lambda s: s['pssBytes'])['pssMissing'] == 0
        cpu = sum((max(0, v - first.get(k, 0)) for k, v in last.items())) / integrity['clockTicksPerSecond']
        assert cpu == x['observedTreeCpuSeconds']
        e = {event['phase']: event for event in d['work']['events']}
        actual = dict(peakPssMiB=max((s['pssBytes'] for s in samples)) / 2 ** 20, peakRssMiB=max((s['rssBytes'] for s in samples)) / 2 ** 20, observedCpuSeconds=cpu, initializationMs=e['engine-ready']['timeMs'] - e['ready']['timeMs'], operationMs=e['operation-finished-0']['timeMs'] - e['operation-start-0']['timeMs'], measuredWindowSeconds=(samples[-1]['monoNs'] - samples[0]['monoNs']) / 1000000000.0, baselinePssMiB=samples[0]['pssBytes'] / 2 ** 20, maximumSampleIntervalSeconds=max(((b['monoNs'] - a['monoNs']) / 1000000000.0 for a, b in zip(samples, samples[1:]))))
        for field, value in actual.items():
            values[field].append(value)
        missing += sum((s['pssMissing'] > 0 for s in samples))
        total += len(samples)
        valid += 1
    assert cell['valid'] == len(cell['runKeys'])
    assert cell['complete'] == (cell['valid'] >= 10)
    for field, v in values.items():
        if v:
            assert cell[field] == dict(min=min(v), max=max(v), median=statistics.median(v))
    if cell['valid']:
        assert cell['missingPssSamples'] == missing and cell['totalSamples'] == total
for cell in summary['rows']:
    for failure in cell['failedRuns']:
        key = failure['key']
        q = records[key, 'qualification.json']
        x = records[key, 'result.json']
        d = records[key, 'driver-result.json']
        samples = records[key, 'samples.json']
        assert not q['passed']
        assert failure['completeOutputMatchesReference'] == (json.loads(outputs['excludedOutputs'][key]) == outputs['expected'][cell['size']])
        assert failure['excludedPeakPssMiB'] == max((s['pssBytes'] for s in samples)) / 2 ** 20
        assert failure['excludedPeakRssMiB'] == max((s['rssBytes'] for s in samples)) / 2 ** 20
        first = {(p['pid'], p['startTicks']): p['cpuTicks'] for p in samples[0]['processes']}
        last = {}
        for sample in samples:
            for p in sample['processes']:
                identity = (p['pid'], p['startTicks'])
                last[identity] = max(last.get(identity, 0), p['cpuTicks'])
        assert failure['excludedObservedCpuSeconds'] == sum((max(0, v - first.get(k, 0)) for k, v in last.items())) / integrity['clockTicksPerSecond']
        assert max(samples, key=lambda s: s['pssBytes'])['pssMissing'] == 0
        assert {p['id'] for phase in ['before', 'after'] for p in d[phase]['processInfo']} <= {p['pid'] for sample in samples for p in sample['processes']}
assert valid == summary['totals']['valid']
print(json.dumps(dict(passed=True, qualifiedBrowserSessions=valid, excludedDiagnostics=len(excluded), completeCells=summary['totals']['completeCells'], compressedSha256=receipt['compressedSha256'], notes='Allsampled tree counters and full grouped outputs verified using delivered archive/JSON only; no kernel single-process memory claim or independent general dataframe parity.')))
