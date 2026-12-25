"""Recompute every repeated browser counter and output; retain the page/module lifecycle boundary."""
import lzma
import hashlib, json, os, statistics
from pathlib import Path
import gzip, sys
r = Path(sys.argv[1] if len(sys.argv) > 1 else '.')
read = lambda p: json.loads((r / p).read_text())
s = read('dataframe-browser-repeat31408-summary.json')
outputs = read('dataframe-browser-repeat31408-output-evidence.json')
integrity = read('dataframe-browser-repeat31408-integrity.json')
receipt = read('portable-evidence-receipt.json')
wanted = {key for cell in s['rows'] for key in cell['runKeys']} | {f['key'] for cell in s['rows'] for f in cell['failedRuns']}
records = {}
archive = r / read('portable-evidence-receipt.json')['artifact']
assert outputs['summarySha256'] == integrity['summarySha256'] == hashlib.sha256((r / 'dataframe-browser-repeat31408-summary.json').read_bytes()).hexdigest()
assert hashlib.file_digest(archive.open('rb'), 'sha256').hexdigest() == receipt['compressedSha256']
with (lzma.open if archive.suffix == '.xz' else gzip.open)(archive, 'rt') as stream:
    for line in stream:
        item = json.loads(line)
        parts = item['path'].split('/')
        if len(parts) == 3 and parts[0] == 'browser-runs' and (parts[1] in wanted):
            records[item['path']] = item['value']
read = lambda name: records[name]
valid = 0
outputCount = 0
for cell in s['rows']:
    assert cell['valid'] == len(cell['trials']) == len(cell['runKeys'])
    assert cell['attempts'] == cell['valid'] + len(cell['failedRuns'])
    assert cell['complete'] == (cell['valid'] == 3)
    for key, trial in zip(cell['runKeys'], cell['trials']):
        assert key == trial['key']
        base = 'browser-runs/' + key + '/'
        q = read(base + 'qualification.json')
        x = read(base + 'result.json')
        d = read(base + 'driver-result.json')
        samples = read(base + 'samples.json')
        assert q['passed'] and q['workloadPassed'] and d['passed'] and (x['exitCode'] == 0)
        assert x['measurementBoundaryReached'] and (not x['timedOut']) and (not x['pssCeilingExceeded'])
        assert d['work']['count'] == 20
        assert len(outputs['outputs'][key]) == 20 == len(q['independent']['outputs'])
        for i, raw in enumerate(outputs['outputs'][key]):
            assert json.loads(raw) == outputs['expected']
            item = q['independent']['outputs'][i]
            assert item['iteration'] == i and item['bytes'] == len(raw.encode()) and (item['sha256'] == hashlib.sha256(raw.encode()).hexdigest())
            outputCount += 1
        seen = {p['pid'] for a in samples for p in a['processes']}
        assert {p['id'] for stage in ['before', 'after'] for p in d[stage]['processInfo']} <= seen
        first = {(p['pid'], p['startTicks']): p['cpuTicks'] for p in samples[0]['processes']}
        last = {}
        for sample in samples:
            assert sample['rssBytes'] == sum((p['rssBytes'] for p in sample['processes']))
            assert sample['pssBytes'] == sum((p['pssBytes'] or 0 for p in sample['processes']))
            assert sample['pssMissing'] == sum((p['pssBytes'] is None for p in sample['processes']))
            for p in sample['processes']:
                identity = (p['pid'], p['startTicks'])
                last[identity] = max(last.get(identity, 0), p['cpuTicks'])
                if p.get('pssSource') == 'zombie-no-mm':
                    assert p['procState'] == 'Z' and p['rssBytes'] == p['pssBytes'] == 0
        assert max(samples, key=lambda a: a['pssBytes'])['pssMissing'] == 0
        cpu = sum((max(0, v - first.get(k, 0)) for k, v in last.items())) / integrity['clockTicksPerSecond']
        assert cpu == x['observedTreeCpuSeconds']
        e = {event['phase']: event for event in d['work']['events']}
        assert e['references-dropped']['moduleCacheRetained'] and (not e['references-dropped']['forcedGc'])
        durations = [e[f'operation-finished-{i}']['timeMs'] - e[f'operation-start-{i}']['timeMs'] for i in range(20)]
        idle = e['settled-after-close']['timeMs'] - e['references-dropped']['timeMs']
        assert idle >= 29900
        actual = dict(peakPssMiB=max((a['pssBytes'] for a in samples)) / 2 ** 20, peakRssMiB=max((a['rssBytes'] for a in samples)) / 2 ** 20, observedCpuSeconds=cpu, baselinePssMiB=samples[0]['pssBytes'] / 2 ** 20, endPssMiB=samples[-1]['pssBytes'] / 2 ** 20 if samples[-1]['pssMissing'] == 0 else None, endRssMiB=samples[-1]['rssBytes'] / 2 ** 20, endMissingPssProcesses=samples[-1]['pssMissing'], initializationMs=e['engine-ready']['timeMs'] - e['ready']['timeMs'], firstOperationMs=durations[0], laterOperationMedianMs=statistics.median(durations[1:]), operationElapsedMs=durations, idleElapsedMs=idle, measuredWindowSeconds=(samples[-1]['monoNs'] - samples[0]['monoNs']) / 1000000000.0, maximumSampleIntervalSeconds=max(((b['monoNs'] - a['monoNs']) / 1000000000.0 for a, b in zip(samples, samples[1:]))), missingPssSamples=sum((a['pssMissing'] > 0 for a in samples)), totalSamples=len(samples), validatedOutputs=20)
        for field, value in actual.items():
            assert trial[field] == value, (key, field, trial[field], value)
        valid += 1
    for field in ['peakPssMiB', 'peakRssMiB', 'observedCpuSeconds', 'baselinePssMiB', 'endPssMiB', 'endRssMiB', 'initializationMs', 'firstOperationMs', 'laterOperationMedianMs', 'idleElapsedMs', 'measuredWindowSeconds', 'maximumSampleIntervalSeconds']:
        values = [t[field] for t in cell['trials'] if t[field] is not None]
        if values:
            assert cell[field] == dict(min=min(values), max=max(values), median=statistics.median(values)), (cell['engine'], field)
    for failure in cell['failedRuns']:
        assert not read('browser-runs/' + failure['key'] + '/qualification.json')['passed']
assert valid == s['totals']['valid'] and outputCount == s['totals']['validatedOutputs']
out = dict(passed=True, qualifiedSessions=valid, validatedOutputs=outputCount, completeCells=s['totals']['completeCells'], clockTicksPerSecond=integrity['clockTicksPerSecond'], summarySha256=hashlib.sha256((r / 'dataframe-browser-repeat31408-summary.json').read_bytes()).hexdigest(), scope='Allfulloutputs, rawsampled browser process counters, completepeakPSS, samepage30secondidle boundary and per-session summaries. NotkernelRSS, noforcedGC or runtimeunloadclaim.')
out['compressedSha256'] = receipt['compressedSha256']
print(json.dumps(out))
