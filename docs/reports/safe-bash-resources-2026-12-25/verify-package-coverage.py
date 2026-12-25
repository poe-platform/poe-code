"""Verify package coverage and helper witnesses using only delivered evidence.

This checks recorded operation profiles; it does not execute engines or infer
individual helper allocations. Scalar costs have their own archive verifier.
"""
import collections,gzip,hashlib,json,lzma,math,statistics,sys
from pathlib import Path

def verify(root):
 root=Path(root).resolve();read=lambda name:json.loads((root/name).read_text())
 proof=read('package-coverage-evidence.json')
 for name,digest in proof['files'].items():
  path=root/name;assert path.resolve().is_relative_to(root) and hashlib.sha256(path.read_bytes()).hexdigest()==digest,('Changed coverage evidence',name)
 coverage=read('coverage-status-current.json');source=read('coverage-identities.json');ledger=read('coverage-ledger.json');cost=read('cost-cell-integrity.json');chain=read('launcher-chain-integrity.json')
 assert cost['files']['coverage-status-current.json']==hashlib.sha256((root/'coverage-status-current.json').read_bytes()).hexdigest()
 directories={x['directory'] for x in source['source']};assert len(directories)==source['sourcePackages']==230
 assert directories=={x['directory'] for x in ledger}=={x['directory'] for x in coverage['rows']}
 assert len(coverage['rows'])==len({x['sourcePackage'] for x in coverage['rows']})==230
 runtime={alias:x for x in source['runtime'] for alias in x.get('manifestAliases',[x['manifest']])};sources={x['directory']:x for x in source['source']};scalar={x['key'] for x in chain['records']};op=read('operation-attribution-summary.json');helpers={x['sourcePackage']:x for x in op['rows']};counts=collections.Counter();callers=set();browser=read('playwright-browser-summary.json')
 for row in coverage['rows']:
  name=row['sourcePackage'];counts[row['status']]+=1
  assert name==Path(row['directory']).name and row['runtimeIdentities']==sources[row['directory']]['runtimeIdentities']
  if row['status']=='direct-qualified-cold-measurements':
   assert any(c['validTrials']>=10 for c in row['measurementCells']),name
   for cell in row['measurementCells']:
    assert len(cell['runKeys'])==len(set(cell['runKeys']))==cell['validTrials']
    if cell.get('measurementKind'):
     assert name=='safe-bash-command-playwright-cli' and cell['runKeys']==[x['key'] for x in browser['rows']] and cell['metrics']==browser['metrics']
    else:assert set(cell['runKeys'])<=scalar,(name,'Missing kernel evidence')
  elif row['status']=='executed-through-qualified-callers':
   assert not row['measurementCells'];item=helpers[name];assert row['qualifiedOperationCallers']==item['operationCallers'] and item['operationEvidence']
   manifests={s.split('#',1)[1] for s in row['runtimeIdentities']};assert item['operationCallers']==sorted({e['caller'] for e in item['evidence']})
   for e in item['evidence']:
    callers.add(e['caller']);profile=read('operation-attribution/'+e['caller']+'.json');window=profile['window']
    assert profile['passed'] and profile['exitCode']==0 and profile['excludedFromPerformanceMeasurements']
    assert window['phase'].startswith('executed') and len(window['coverageFiles'])==1 and window['excludedFromResourceMeasurements']
    assert e['package']['manifest'] in manifests
    artifact=runtime[e['package']['manifest']];assert all(e['package'][k]==artifact[k] for k in ['name','version','manifestSha256'])
    observer='observe-operation-v1.mjs' if profile['profileReceipt']=='receipt-v1.json' else 'observe-operation.mjs'
    assert profile['observerSha256']==hashlib.sha256((root/observer).read_bytes()).hexdigest()
    modules=[m for m in profile['modules'] if m['path']==e['module']];assert len(modules)==1;module=modules[0]
    assert module['sha256']==e['moduleSha256'] and module['package']==e['package'] and module['functions']==e['functions']
    assert e['functions'] and all(f['count']>0 and f['endOffset']>f['startOffset']>=0 and (f['name'] or f['startOffset']>0) for f in e['functions'])
  else:
   assert row['status']=='not-a-production-engine' and name in ['safe-bash-e2e','safe-bash-playground'] and not row['measurementCells']
 assert dict(counts)==coverage['statusCounts']=={'direct-qualified-cold-measurements':199,'executed-through-qualified-callers':29,'not-a-production-engine':2}
 assert len(helpers)==op['helperPackages']==op['operationProvenHelpers']==29
 assert len(callers)==op['profiles']==op['passedProfiles']==23 and not op['failedProfiles']
 for name in ['operation-coverage-selfcheck.json','operation-coverage-worker-selfcheck.json']:
  c=read(name);assert c['windowFound'] and c['startupCount']==0 and c['operationCount']==1
 assert read('operation-coverage-worker-selfcheck.json')['window']['workerProfilesExcluded']
 # The one separate browser adapter uses two explicit resource boundaries.
 receipt=read('portable-evidence-receipt.json');archive=root/receipt['artifact'];assert archive.parent==root
 assert hashlib.file_digest(archive.open('rb'),'sha256').hexdigest()==receipt['compressedSha256']
 wanted={row['key'] for row in browser['rows']};records={}
 with (lzma.open if archive.suffix=='.xz' else gzip.open)(archive,'rt') as stream:
  for line in stream:
   item=json.loads(line);parts=Path(item['path']).parts
   if len(parts)==3 and parts[0]=='browser-runs' and parts[1] in wanted and parts[2] in ['result.json','qualification.json','samples.json','driver-result.json']:
    key,file=parts[1:];assert item['originalSha256']==proof['browserRecords'][key][file];assert file not in records.setdefault(key,{});records[key][file]=item['value']
 assert set(records)==wanted and len(wanted)==browser['validTrials']==10
 for row in browser['rows']:
  key=row['key'];record=records[key];assert len(record)==4
  x=record['result.json'];q=record['qualification.json'];driver=record['driver-result.json'];samples=record['samples.json']
  assert x['exitCode']==0 and x['measurementBoundaryReached'] and q['passed'] and driver['passed'] and not driver['pageErrors']
  expected=[f'Record {i}: alpha beta {i*7}' for i in range(1000)];assert driver['work']['independentDom']==expected
  assert driver['work']['acquisitions']==driver['work']['releases']==1
  inv=driver['work']['invocations'];assert len(inv)==3 and all(i['exitCode']==0 for i in inv)
  snapshot=next(i['output'] for i in inv if i['args']==['snapshot']);assert all('"'+text+'"' in snapshot for text in expected)
  assert samples and all(b['monoNs']>a['monoNs'] for a,b in zip(samples,samples[1:]))
  seen={(p['pid'],p['startTicks']) for s in samples for p in s['processes']};known={p['id'] for stage in ['before','after'] for p in driver[stage]['processInfo']};assert known<={pid for pid,start in seen}
  for sample in samples:
   assert sample['rssBytes']==sum(p['rssBytes'] for p in sample['processes'])
   assert sample['pssBytes']==sum(p.get('pssBytes') or 0 for p in sample['processes'])
   assert sample['pssMissing']==sum(p.get('pssBytes') is None for p in sample['processes'])
  base={(p['pid'],p['startTicks']):p['cpuTicks'] for p in samples[0]['processes']};maxima={};first={}
  for sample in samples:
   for p in sample['processes']:
    identity=p['pid'],p['startTicks'];maxima[identity]=max(maxima.get(identity,0),p['cpuTicks']);first.setdefault(identity,p['cpuTicks'])
  start=samples[0]['monoNs']/1e9*proof['hostClockTicks'];assert not [(k,v) for k,v in first.items() if k not in base and k[1]<start-2 and v>0]
  cpu=sum(max(0,v-base.get(k,0)) for k,v in maxima.items())/proof['hostClockTicks'];assert math.isclose(cpu,x['observedTreeCpuSeconds'],abs_tol=1e-12)
  complete=[s for s in samples if s['pssMissing']==0];assert complete
  u=x['nodeHostUsage'];assert u['exitCode']==0 and u['peakRssBytes']>0 and u['wallSeconds']>0
  expectedMetrics=dict(nodeHostPeakRssMiB=u['peakRssBytes']/2**20,nodeHostCpuSeconds=u['userCpuSeconds']+u['systemCpuSeconds'],browserSampledPeakTreeRssMiB=max(s['rssBytes'] for s in samples)/2**20,browserSampledPeakCompleteTreePssMiB=max(s['pssBytes'] for s in complete)/2**20,browserObservedCpuSeconds=cpu)
  for k,v in expectedMetrics.items():assert math.isclose(row[k],v,abs_tol=1e-12),(key,k)
  assert row['sampleIntervalsMs']==[(b['monoNs']-a['monoNs'])/1e6 for a,b in zip(samples,samples[1:])]
  assert row['totalSamples']==len(samples) and row['missingPssSamples']==sum(s['pssMissing']>0 for s in samples)
  assert row['completeDomItems']==1000 and row['leaseAcquisitions']==row['leaseReleases']==1
 for field,metrics in browser['metrics'].items():
  values=[row[field] for row in browser['rows']];assert metrics==dict(min=min(values),median=statistics.median(values),max=max(values))
 return dict(passed=True,sourcePackages=230,statusCounts=dict(counts),operationWitnesses=29,instrumentedCallers=23,browserAdapterProcesses=10,browserDomOutputs=10000,scope='Frozen package membership, exact recorded helper/module/observer witnesses and no invented helper peaks. Direct scalar run keys linked to independently verified kernel proof; browser adapter checked from original archived samples and complete DOM/snapshot output. Recorded qualitative profiles are inspected, not reexecuted; source runtime code and raw V8 startup traces are not reconstructed.')
if __name__=='__main__':print(json.dumps(verify(sys.argv[1] if len(sys.argv)>1 else Path(__file__).resolve().parent),indent=2))
