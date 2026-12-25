"""Verify reported process costs using only delivered summaries and the raw archive.

Usage: python3 verify-distributed-costs.py REPORT_DIRECTORY
Requires Python 3.11+ standard library. No runs/ directory or installed engine is read.
Browser sampling, output fidelity and general feature parity need their separate evidence.
"""
import lzma
import collections, datetime, gzip, hashlib, json, math, statistics, sys
from pathlib import Path
USAGE_FIELDS = ['pid', 'exitCode', 'peakRssBytes', 'userCpuSeconds', 'systemCpuSeconds', 'wallSeconds', 'majorFaults', 'minorFaults', 'voluntarySwitches', 'involuntarySwitches']
RECORD_FILES = ['result.json', 'qualification.json', 'engine-usage.json', 'engine.pid']

def cost_cells(data):
    if isinstance(data, dict):
        if 'runKeys' in data and any((f in data for f in ['peakRssMinMiB', 'peakRssMaxMiB', 'peakRssMiB', 'rssMaxMiB'])):
            yield data
        else:
            for value in data.values():
                yield from cost_cells(value)
    elif isinstance(data, list):
        for value in data:
            yield from cost_cells(value)

def verify_process(key, record, expected):
    assert set(record) == set(RECORD_FILES), (key, 'Missing archived original record')
    for name in RECORD_FILES:
        assert record[name]['originalSha256'] == expected[name], (key, name, 'Original hash differs from OS proof')
    x = record['result.json']['value']
    q = record['qualification.json']['value']
    u = record['engine-usage.json']['value']
    pid = int(record['engine.pid']['value'])
    assert x['key'] == key and q['passed'] and (not q.get('diagnosticOnly', False)), (key, 'Unqualified process')
    assert x['exitCode'] == 0 and (not x.get('timedOut', False)) and (not x.get('rssCeilingExceeded', False))
    assert x['usageSource'].startswith('native launcher wait4 on engine child')
    assert x['pid'] == u['pid'] == pid, (key, 'Engine PID differs')
    for field in USAGE_FIELDS:
        assert x[field] == u[field], (key, field, 'Result differs from kernel receipt')
    assert u['peakRssBytes'] > 0 and u['userCpuSeconds'] >= 0 and (u['systemCpuSeconds'] >= 0) and (u['wallSeconds'] > 0)

def verify_cell(cell, records):
    keys = cell['runKeys']
    assert len(keys) == len(set(keys)), 'Duplicate sample'
    for field in ['validTrials', 'successes', 'passed']:
        if field in cell:
            assert cell[field] == len(keys), (field, 'Sample count differs')
    if not keys:
        return set()
    values = [records[key]['result.json']['value'] for key in keys]
    rss = [x['peakRssBytes'] / 2 ** 20 for x in values]
    cpu = [x['userCpuSeconds'] + x['systemCpuSeconds'] for x in values]
    expected = dict(peakRssMinMiB=min(rss), peakRssMaxMiB=max(rss), peakRssMedianMiB=statistics.median(rss), cpuMedianSeconds=statistics.median(cpu), cpuMinSeconds=min(cpu), cpuMaxSeconds=max(cpu), peakRssMiB=max(rss), rssMaxMiB=max(rss), rssMedianMiB=statistics.median(rss))
    checked = 0
    for field, value in expected.items():
        if field in cell:
            assert math.isclose(cell[field], value, rel_tol=1e-12, abs_tol=1e-12), (field, 'Reported statistic differs')
            checked += 1
    assert checked, 'No recognized scalar measurement'
    return set(keys)

def main(root):
    root = Path(root).resolve()
    cost = json.loads((root / 'cost-cell-integrity.json').read_text())
    chain = json.loads((root / 'launcher-chain-integrity.json').read_text())
    receipt = json.loads((root / 'portable-evidence-receipt.json').read_text())
    proof = json.loads((root / 'portable-evidence-integrity.json').read_text())
    assert proof['compressedSha256'] == receipt['compressedSha256']
    assert proof['receiptSha256'] == hashlib.sha256((root / 'portable-evidence-receipt.json').read_bytes()).hexdigest()
    expected = {x['key']: x['files'] for x in chain['records']}
    assert len(expected) == len(chain['records'])
    assert receipt['fileCounts'].get('runs/engine.pid', 0) >= len(expected), 'Archive lacks original PID receipts'
    archive = root / receipt['artifact']
    assert archive.parent == root
    with archive.open('rb') as stream:
        assert hashlib.file_digest(stream, 'sha256').hexdigest() == receipt['compressedSha256']
    seen = set()
    counts = collections.Counter()
    records = {}
    streamhash = hashlib.sha256()
    with (lzma.open if archive.suffix == '.xz' else gzip.open)(archive, 'rb') as stream:
        for line in stream:
            streamhash.update(line)
            item = json.loads(line)
            path = Path(item['path'])
            parts = path.parts
            assert len(parts) == 3 and (not path.is_absolute()) and ('..' not in parts) and (parts[0] in ['runs', 'browser-runs'])
            assert item['path'] not in seen, 'Duplicate archived path'
            seen.add(item['path'])
            counts[parts[0] + '/' + parts[2]] += 1
            if parts[0] != 'runs' or parts[1] not in expected or parts[2] not in RECORD_FILES:
                continue
            key, name = parts[1:]
            value = item['value']
            if name == 'result.json':
                value = {f: value[f] for f in USAGE_FIELDS + ['key', 'usageSource', 'timedOut', 'rssCeilingExceeded'] if f in value}
            elif name == 'qualification.json':
                value = {f: value[f] for f in ['passed', 'diagnosticOnly'] if f in value}
            records.setdefault(key, {})[name] = {'originalSha256': item['originalSha256'], 'value': value}
    assert streamhash.hexdigest() == receipt['uncompressedSha256'], 'Raw stream checksum differs'
    assert dict(counts) == receipt['fileCounts'] and len(seen) == proof['fileRecords']
    assert set(records) == set(expected), ('Archive snapshot lacks successful reported processes', len(set(expected) - set(records)))
    for key, record in records.items():
        verify_process(key, record, expected[key])
    sources = {}
    checked = {}
    used = set()
    for name, digest in cost['files'].items():
        if not name.endswith('.json'):
            continue
        path = root / name
        assert path.parent == root
        raw = path.read_bytes()
        assert hashlib.sha256(raw).hexdigest() == digest, (name, 'Summary differs from numeric proof')
        sources[name] = json.loads(raw)
    for name, data in sources.items():
        if name in ['language-cold-summary.json', 'next-cold-summary.json']:
            continue
        cells = list(cost_cells(data))
        assert cells, ('No scalar cells', name)
        for cell in cells:
            used.update(verify_cell(cell, records))
        checked[name] = len(cells)
    lineage_name = 'candidate-run-lineage.json'
    raw = (root / lineage_name).read_bytes()
    assert hashlib.sha256(raw).hexdigest() == chain['files'][lineage_name]
    lineage = json.loads(raw)['cells']
    for name in ['language-cold-summary.json', 'next-cold-summary.json']:
        for cell in sources[name]:
            matching = [x for x in lineage if (x['source'], x['case']) == (name, cell['case'])]
            assert len(matching) == 1
            used.update(verify_cell({**cell, 'runKeys': matching[0]['runKeys']}, records))
        checked[name] = len(sources[name])
    assert checked == cost['checkedCellsByFile']
    assert len(used) == cost['uniqueSuccessfulTrials'] == chain['successfulScalarCostTrials']
    assert len(records) == chain['successfulProcessRecords']
    report = dict(utc=datetime.datetime.now(datetime.timezone.utc).isoformat(), successfulScalarTrials=len(used), successfulOsProcessRecords=len(records), additionalRepeatedUseProcesses=len(records) - len(used), archiveFileRecords=len(seen), compressedSha256=receipt['compressedSha256'], scope='Standalone archive-based verification: original record hashes/PIDs, successful engine-child kernel counters, and all scalar RSS/CPU summaries. No engine, original runs directory, network or third-party module accessed. This does not reexecute workloads or establish output fidelity beyond the recorded qualification.', inputs={name: hashlib.sha256((root / name).read_bytes()).hexdigest() for name in ['cost-cell-integrity.json', 'launcher-chain-integrity.json', 'portable-evidence-receipt.json', 'portable-evidence-integrity.json']})
    print(json.dumps(report, indent=2))
if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).resolve().parent)
