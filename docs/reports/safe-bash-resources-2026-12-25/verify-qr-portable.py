"""Verify QR report costs from distributed evidence without an installed decoder."""
import lzma
import gzip
import hashlib
import json
import statistics
import sys
from pathlib import Path
r = Path(sys.argv[1] if len(sys.argv) > 1 else '.')
read = lambda name: json.loads((r / name).read_text())
s = read('qr-summary.json')
inputs = read('qr-input-evidence.json')
receipt = read('qr-run-receipt.json')
archive = r / read('portable-evidence-receipt.json')['artifact']
assert hashlib.file_digest(archive.open('rb'), 'sha256').hexdigest() == read('portable-evidence-receipt.json')['compressedSha256']
wanted = set()
for cell in s['cold']:
    wanted.update(cell['runKeys'])
    wanted.update(cell['failedRunKeys'])
for cell in s['repeated']:
    wanted.update((o['key'] for o in cell['observations']))
    wanted.update(cell['failedKeys'])
records = {}
with (lzma.open if archive.suffix == '.xz' else gzip.open)(archive, 'rt') as stream:
    for line in stream:
        item = json.loads(line)
        parts = item['path'].split('/')
        if len(parts) == 3 and parts[0] == 'runs' and (parts[1] in wanted):
            records[item['path']] = item['value']
get = lambda key, name: records['runs/' + key + '/' + name]
checked = set()
output_count = 0

def verify(o, cell, count):
    global output_count
    key = o['key']
    x, q, u = (get(key, name) for name in ['result.json', 'qualification.json', 'engine-usage.json'])
    assert key not in checked, ('Duplicate process', key)
    assert q['passed'] and x['exitCode'] == 0 and (not x['timedOut']) and (not x.get('rssCeilingExceeded', False))
    assert x['pid'] == u['pid'] == int(get(key, 'engine.pid'))
    assert x['usageSource'].startswith('native launcher wait4 on engine child')
    for field in ['peakRssBytes', 'userCpuSeconds', 'systemCpuSeconds', 'wallSeconds', 'exitCode']:
        assert x[field] == u[field], (key, field)
    assert o['peakRssMiB'] == u['peakRssBytes'] / 2 ** 20
    assert o['totalCpuSeconds'] == u['userCpuSeconds'] + u['systemCpuSeconds']
    assert (q['host'], q['engine'], q['size'], q['count']) == (cell['host'], cell['engine'], cell['size'], count)
    fixture = inputs['fixtures'][cell['size']]
    data = fixture['text'].encode()
    digest = hashlib.sha256(data).hexdigest()
    assert digest == fixture['textSha256'] == receipt['files']['candidates-next/fixtures/' + cell['size'] + '-qr.txt']
    events = {event['phase']: event for event in x['events']}
    assert events['input-ready']['inputSha256'] == receipt['files']['candidates-next/fixtures/' + cell['size'] + '-qr.rgba']
    assert events['input-ready']['inputBytes'] == fixture['width'] * fixture['height'] * 4
    assert len(q['outputs']) == count
    cpu = []
    for i, output in enumerate(q['outputs']):
        assert output == dict(iteration=i, bytes=len(data), sha256=digest)
        event = events[f'artifact-written-{i}']
        assert event['bytes'] == len(data) and event['sha256'] == digest
        a, b = (events[f'operation-start-{i}'], events[f'operation-finished-{i}'])
        cpu.append(sum((b['cpu'][field] - a['cpu'][field] for field in ['user', 'system'])) / 1000000.0)
    assert events['references-dropped']['moduleCacheRetained'] and (not events['references-dropped']['forcedGc'])
    elapsed = (int(events['natural-idle']['monoNs']) - int(events['references-dropped']['monoNs'])) / 1000000.0
    assert elapsed >= 1900
    if count == 20:
        assert o['validatedOutputs'] == 20 and o['operationCpuSeconds'] == cpu
        assert o['firstOperationCpuSeconds'] == cpu[0] and o['laterOperationCpuMedianSeconds'] == statistics.median(cpu[1:])
        assert o['idleRssMiB'] == events['natural-idle']['memory']['rss'] / 2 ** 20
        assert o['idleElapsedMs'] == elapsed
    else:
        assert o['outputBytes'] == len(data)
        for field, start, end in [('initializationCpuSeconds', 'input-ready', 'engine-ready'), ('firstOperationCpuSeconds', 'operation-start-0', 'operation-finished-0')]:
            assert o[field] == sum((events[end]['cpu'][name] - events[start]['cpu'][name] for name in ['user', 'system'])) / 1000000.0
        assert o['initializedRssMiB'] == events['engine-ready']['memory']['rss'] / 2 ** 20
        assert o['largestObservedMainThreadWasmMiB'] == max([0] + [sum(event['observedMainThreadWasmBytes']) / 2 ** 20 for event in x['events']])
    checked.add(key)
    output_count += count
assert len(s['cold']) == len(s['repeated']) == 12
assert {(c['engine'], c['host'], c['size']) for c in s['cold']} == {(engine, host, size) for engine in ['jsqr', 'zxing'] for host in ['node', 'bun'] for size in ['small', 'medium', 'large']}
for cell in s['cold']:
    assert cell['runKeys'] == [o['key'] for o in cell['observations']]
    assert cell['validTrials'] == len(cell['runKeys'])
    assert cell['attempts'] == cell['validTrials'] + len(cell['failedRunKeys'])
    assert (cell['status'] == 'complete') == (cell['validTrials'] == 10)
    for o in cell['observations']:
        verify(o, cell, 1)
    if cell['observations']:
        rss = [o['peakRssMiB'] for o in cell['observations']]
        cpu = [o['totalCpuSeconds'] for o in cell['observations']]
        for field, value in dict(peakRssMinMiB=min(rss), peakRssMaxMiB=max(rss), peakRssMedianMiB=statistics.median(rss), cpuMinSeconds=min(cpu), cpuMaxSeconds=max(cpu), cpuMedianSeconds=statistics.median(cpu)).items():
            assert cell[field] == value, field
    for key in cell['failedRunKeys']:
        assert not get(key, 'qualification.json')['passed']
for cell in s['repeated']:
    assert cell['successfulProcesses'] == len(cell['observations'])
    for o in cell['observations']:
        verify(o, cell, 20)
    for key in cell['failedKeys']:
        assert not get(key, 'qualification.json')['passed']
assert len(checked) == s['totals']['coldSuccesses'] + s['totals']['repeatedProcesses']
assert output_count == s['totals']['coldSuccesses'] + s['totals']['validatedRepeatedOutputs']
assert checked, 'No completed measurements in this snapshot'
print(json.dumps(dict(passed=True, independentProcesses=len(checked), validatedOutputs=output_count, summarySha256=hashlib.sha256((r / 'qr-summary.json').read_bytes()).hexdigest(), scope='Recomputed published statistics, raw kernel counters, phase CPU and complete payload hashes. Retained qualification evidence, not a new decoder execution or camera-robustness test.')))
