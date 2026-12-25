"""Recompute mixed-workload process costs and selected plot from the distributed raw archive."""
import lzma
import gzip, hashlib, json, statistics, sys
from pathlib import Path
r = Path(sys.argv[1] if len(sys.argv) > 1 else '.')
read = lambda p: json.loads((r / p).read_text())
summaryNames = ['mixed-wasm-summary.json', 'mixed-wasm-large-summary.json', 'mixed-wasm-order-summary.json', 'mixed-wasm-diagnostic6g-summary.json', 'mixed-wasm-subsets-summary.json']
summaries = {n: read(n) for n in summaryNames}
plot = read('mixed-memory-plot-data.json')
archive = r / read('portable-evidence-receipt.json')['artifact']
receipt = read('portable-evidence-receipt.json')
assert hashlib.file_digest(archive.open('rb'), 'sha256').hexdigest() == receipt['compressedSha256']
wanted = {s['key'] for s in plot['series']}
for name, s in summaries.items():
    for c in s.get('cold', []):
        wanted.update(c['runKeys'])
        wanted.update(c['failedRunKeys'])
    for c in s.get('repeated', []):
        wanted.update((o['key'] for o in c['observations']))
        wanted.update(c['failedKeys'])
    for c in s.get('rows', []):
        wanted.update((o['key'] for o in c['observations'] + c['failed']))
records = {}
hashes = {}
with (lzma.open if archive.suffix == '.xz' else gzip.open)(archive, 'rt') as stream:
    for line in stream:
        item = json.loads(line)
        parts = item['path'].split('/')
        if len(parts) == 3 and parts[0] == 'runs' and (parts[1] in wanted):
            records[item['path']] = item['value']
            hashes[item['path']] = item['originalSha256']
get = lambda key, name: records['runs/' + key + '/' + name]
engines = {'7zip', 'libvips', 'mupdf', 'typst', 'pandoc', 'duckdb', 'soffice'}
checked = set()
failures = set()
diagnostics = set()

def observation(o, diagnostic=False):
    key = o['key']
    x = get(key, 'result.json')
    q = get(key, 'qualification.json')
    u = get(key, 'engine-usage.json')
    assert x['pid'] == u['pid'] == int(get(key, 'engine.pid'))
    for field in ['peakRssBytes', 'userCpuSeconds', 'systemCpuSeconds', 'wallSeconds', 'exitCode']:
        assert x[field] == u[field], (key, field)
    assert o['peakRssMiB'] == x['peakRssBytes'] / 2 ** 20
    assert o['totalCpuSeconds'] == x['userCpuSeconds'] + x['systemCpuSeconds']
    assert q['passed'] and x['exitCode'] == 0 and (not x['timedOut']) and (not x['rssCeilingExceeded'])
    assert bool(q.get('diagnosticOnly')) == diagnostic
    assert x['auditRssCeilingBytes'] == (6 if diagnostic else 4) * 2 ** 30
    assert set(q['order']) == engines and len(q['order']) == 7
    assert {(a['cycle'], a['engine']) for a in q['outputs']} == {(i, e) for i in range(q['cycles']) for e in engines}
    assert len(q['outputs']) == 7 * q['cycles']
    for a in q['outputs']:
        assert a['bytes'] > 0 and len(a['sha256']) == 64 and a['validation']
    if diagnostic:
        assert o['validatedOutputs'] == len(q['outputs']) and o['passed']
        if q['mode'] == 'off':
            assert x['events'] == []
        diagnostics.add(key)
    else:
        assert o['cycles'] == q['cycles'] and o['order'] == q['order'] and (o['validatedArtifacts'] == len(q['outputs']))
        e = {event['phase']: event for event in x['events']}
        before = e['mixed-session-handles-dropped']
        after = e['mixed-natural-idle']
        elapsed = (int(after['monoNs']) - int(before['monoNs'])) / 1000000.0
        assert o['idleElapsedMs'] == elapsed and elapsed >= (29900 if q['cycles'] == 5 else 1900)
        assert o['idleRssMiB'] == after['memory']['rss'] / 2 ** 20 and o['afterReferencesDroppedRssMiB'] == before['memory']['rss'] / 2 ** 20
        assert len(o['perCommand']) == len(q['outputs'])
        for a in o['perCommand']:
            start = e[f"mixed-start-{a['cycle']}-{a['engine']}"]
            end = e[f"mixed-finished-{a['cycle']}-{a['engine']}"]
            assert a['cpuSeconds'] == sum((end['cpu'][f] - start['cpu'][f] for f in ['user', 'system'])) / 1000000.0
            assert a['afterRssMiB'] == end['memory']['rss'] / 2 ** 20
        checked.add(key)

def subset_observation(o, cell):
    key = o['key']
    x, q, u = (get(key, name) for name in ['result.json', 'qualification.json', 'engine-usage.json'])
    assert q['passed'] and x['exitCode'] == 0 and (not x['timedOut']) and (not x['rssCeilingExceeded'])
    assert not q.get('diagnosticOnly') and x['auditRssCeilingBytes'] == 4 * 2 ** 30
    assert x['pid'] == u['pid'] == int(get(key, 'engine.pid'))
    for field in ['peakRssBytes', 'userCpuSeconds', 'systemCpuSeconds', 'wallSeconds', 'exitCode']:
        assert x[field] == u[field]
    assert o['peakRssMiB'] == x['peakRssBytes'] / 2 ** 20 and o['totalCpuSeconds'] == x['userCpuSeconds'] + x['systemCpuSeconds']
    included = engines - ({cell['omitted']} if cell['omitted'] else set())
    assert q['omitted'] == cell['omitted'] and q['host'] == cell['host'] and (q['cycles'] == 1)
    assert set(q['order']) == included and len(q['order']) == len(included) and (o['order'] == q['order'])
    assert o['includedEngines'] == o['validatedArtifacts'] == len(q['outputs']) == len(included)
    assert {(a['cycle'], a['engine']) for a in q['outputs']} == {(0, name) for name in included}
    for a in q['outputs']:
        assert a['bytes'] > 0 and len(a['sha256']) == 64 and a['validation']
    starts = [e['phase'].removeprefix('mixed-start-0-') for e in x['events'] if e['phase'].startswith('mixed-start-0-')]
    finished = [e['phase'].removeprefix('mixed-finished-0-') for e in x['events'] if e['phase'].startswith('mixed-finished-0-')]
    assert starts == finished == q['order']
    e = {v['phase']: v for v in x['events']}
    assert o['idleRssMiB'] == e['mixed-natural-idle']['memory']['rss'] / 2 ** 20
    assert (int(e['mixed-natural-idle']['monoNs']) - int(e['mixed-session-handles-dropped']['monoNs'])) / 1000000.0 >= 1900
    checked.add(key)

def failed(key):
    assert not get(key, 'qualification.json')['passed']
    failures.add(key)
for name, s in summaries.items():
    for c in s.get('cold', []):
        assert c['validTrials'] == len(c['runKeys']) == len(c['observations'])
        assert c['attempts'] == c['validTrials'] + len(c['failedRunKeys'])
        for key, o in zip(c['runKeys'], c['observations']):
            assert key == o['key']
            if 'omitted' in c:
                subset_observation(o, c)
            else:
                observation(o)
        for key in c['failedRunKeys']:
            failed(key)
        if c['observations']:
            rss = [o['peakRssMiB'] for o in c['observations']]
            cpu = [o['totalCpuSeconds'] for o in c['observations']]
            for field, value in dict(peakRssMinMiB=min(rss), peakRssMedianMiB=statistics.median(rss), peakRssMaxMiB=max(rss), cpuMinSeconds=min(cpu), cpuMedianSeconds=statistics.median(cpu), cpuMaxSeconds=max(cpu)).items():
                assert c[field] == value, (name, field)
    for c in s.get('repeated', []):
        assert c['successfulProcesses'] == len(c['observations'])
        for o in c['observations']:
            observation(o)
        for key in c['failedKeys']:
            failed(key)
    for c in s.get('rows', []):
        assert s['diagnosticOnly']
        assert c['valid'] == len(c['observations']) and c['attempts'] == c['valid'] + len(c['failed'])
        for o in c['observations']:
            observation(o, True)
        for o in c['failed']:
            failed(o['key'])
        for field in ['peakRssMiB', 'totalCpuSeconds']:
            values = [o[field] for o in c['observations']]
            if values:
                assert c[field] == dict(min=min(values), max=max(values), median=statistics.median(values))
    for pair in s['pairs']:
        pairs = pair['observations'] if 'observations' in pair else [pair]
        for p in pairs:
            if 'subsetKey' in p:
                a, b = (get(p['subsetKey'], 'result.json'), get(p['allKey'], 'result.json'))
                subset = get(p['subsetKey'], 'qualification.json')
                whole = get(p['allKey'], 'qualification.json')
                assert subset['order'] == [name for name in whole['order'] if name != subset['omitted']]
                prefix = 'subsetAll'
            elif 'firstKey' in p:
                a, b = (get(p['firstKey'], 'result.json'), get(p['lastKey'], 'result.json'))
                first = get(p['firstKey'], 'qualification.json')['order']
                last = get(p['lastKey'], 'qualification.json')['order']
                assert first[0] == last[-1] == 'soffice' and first[1:] == last[:-1]
                prefix = 'firstLast'
            elif 'onKey' in p:
                a, b = (get(p['onKey'], 'result.json'), get(p['offKey'], 'result.json'))
                prefix = 'onOff'
            else:
                a, b = (get(p['bunKey'], 'result.json'), get(p['nodeKey'], 'result.json'))
                prefix = 'bunNode'
                assert get(p['bunKey'], 'qualification.json')['order'] == get(p['nodeKey'], 'qualification.json')['order'] == p['order']
            assert p[prefix + 'PeakRatio'] == a['peakRssBytes'] / b['peakRssBytes']
            assert p[prefix + 'CpuRatio'] == (a['userCpuSeconds'] + a['systemCpuSeconds']) / (b['userCpuSeconds'] + b['systemCpuSeconds'])
points = 0
for s in plot['series']:
    key = s['key']
    x = get(key, 'result.json')
    q = get(key, 'qualification.json')
    samples = get(key, 'samples.json')
    origin = int(samples[0]['monoNs'])
    expected = [[(int(a['monoNs']) - origin) / 1000000000.0, a['rssBytes'] / 2 ** 30] for a in samples]
    assert s['sampledPoints'] == expected
    display = expected[:]
    while display and display[-1][1] == 0:
        display.pop()
    assert s['plottedPoints'] == display and s['omittedTrailingZeroRssSamples'] == len(samples) - len(display)
    assert s['kernelPeakGiB'] == x['peakRssBytes'] / 2 ** 30 and s['successful'] == q['passed'] and (s['stoppedByAuditGuard'] == x['rssCeilingExceeded'])
    for name, digest in s['sourceHashes'].items():
        assert hashes['runs/' + key + '/' + name] == digest
    points += len(samples)
assert plot['series'][0]['order'] == plot['series'][1]['order']
assert plot['series'][0]['successful'] and plot['series'][1]['stoppedByAuditGuard']
assert not get('mixed-wasm-repeat5-03-bun', 'qualification.json')['passed']
cpu = read('mixed-cpu-summary.json')
taskIntervals = 0
for name, digest in cpu['sourceHashes'].items():
    assert hashlib.sha256((r / name).read_bytes()).hexdigest() == digest
for row in cpu['rows']:
    assert row['successfulProcesses'] == len(row['observations'])
    for o in row['observations']:
        q = get(o['key'], 'qualification.json')
        assert q['passed'] and q['cycles'] == 5
        e = {v['phase']: v for v in get(o['key'], 'result.json')['events']}
        values = []
        for cycle in range(5):
            a = e[f"mixed-start-{cycle}-{row['engine']}"]
            b = e[f"mixed-finished-{cycle}-{row['engine']}"]
            values.append(sum((b['cpu'][f] - a['cpu'][f] for f in ['user', 'system'])) / 1000000.0)
        assert o['firstTaskCpuSeconds'] == values[0] and o['laterTaskCpuSeconds'] == values[1:]
        assert o['laterTaskCpuMedianSeconds'] == statistics.median(values[1:])
        taskIntervals += 5
    for field in ['firstTaskCpuSeconds', 'laterTaskCpuMedianSeconds']:
        values = [o[field] for o in row['observations']]
        if values:
            assert row[field] == dict(min=min(values), max=max(values), median=statistics.median(values))
print(json.dumps(dict(passed=True, successfulPrimaryProcesses=len(checked), failedPrimaryProcesses=len(failures), successfulDiagnosticProcesses=len(diagnostics), plottedExternalSamples=points, compressedSha256=receipt['compressedSha256'], summaryHashes={n: hashlib.sha256((r / n).read_bytes()).hexdigest() for n in summaryNames}, scope='Recomputed scalar costs, kernel PID/counters, retained RSS, recorded complete-output validation coverage, paired ratios and selected raw plot. Artifact byte revalidation uses the original local checkers; this standalone verifier checks the recorded output receipts. Failed and diagnostic processes remain separate.', taskCpuIntervals=taskIntervals)))
