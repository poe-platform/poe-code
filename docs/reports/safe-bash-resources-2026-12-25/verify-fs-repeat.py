"""Verify repeated filesystem work locally or from an empty archive-only consumer."""
import datetime
import gzip
import hashlib
import json
import lzma
import statistics
import sys
from pathlib import Path
r=Path(sys.argv[1] if len(sys.argv)>1 else '.');read=lambda name:json.loads((r/name).read_text())
s=read('fs-repeat-summary.json');receipt=read('fs-repeat-receipt.json');spec=next(x for x in read('fs-tree-fixtures.json')['cases'] if x['size']=='large');local=(r/'runs').is_dir();records={};seen=set();outputs=0;retained=0
for name in ['fs-tree-fixtures.json','fs-subtree-artifact-identity.json']:
 assert hashlib.sha256((r/name).read_bytes()).hexdigest()==receipt['files'][name],name
wanted={o['key'] for c in s['rows'] for o in c['observations']}|{key for c in s['rows'] for key in c['failedKeys']}
if local:
 for key in wanted:
  for name in ['result.json','qualification.json','engine-usage.json','engine.pid']:
   p=r/'runs'/key/name
   if p.exists():records[key,name]=json.loads(p.read_text()) if name.endswith('.json') else p.read_text()
 for entry in receipt['hosts'].values():assert hashlib.file_digest(Path(entry['path']).open('rb'),'sha256').hexdigest()==entry['sha256']
 for name,digest in receipt['files'].items():assert hashlib.file_digest((r/name).open('rb'),'sha256').hexdigest()==digest,name
 for name,digest in read('fs-subtree-artifact-identity.json')['files'].items():assert hashlib.file_digest((r/name).open('rb'),'sha256').hexdigest()==digest,name
else:
 ar=read('portable-evidence-receipt.json');archive=r/ar['artifact'];assert hashlib.file_digest(archive.open('rb'),'sha256').hexdigest()==ar['compressedSha256']
 with (lzma.open if archive.suffix=='.xz' else gzip.open)(archive,'rt') as stream:
  for line in stream:
   item=json.loads(line);p=item['path'].split('/')
   if len(p)==3 and p[0]=='runs' and p[1] in wanted and p[2] in ['result.json','qualification.json','engine-usage.json','engine.pid']:records[p[1],p[2]]=item['value']
paths=sorted(e['path'] for e in spec['entries']);names=[Path(path).name for path in paths];assert len(paths)==len(set(paths))==1024
expected={'ls':('\n'.join(names)+'\n').encode(),'find':('\n'.join('/'+path for path in paths if path.endswith('.txt'))+'\n').encode(),'tree':('/home/audit\n'+''.join(('`-- ' if i==len(names)-1 else '|-- ')+name+'\n' for i,name in enumerate(names))+'\n1 directory, 1024 files\n').encode()}
for name,value in expected.items():assert hashlib.sha256(value).hexdigest()==spec['expected'][name]['sha256']
assert len(s['rows'])==15 and {(c['name'],c['host'],c['variant']) for c in s['rows']}=={tuple(job) for job in receipt['jobs']}
for c in s['rows']:
 assert c['callsPerProcess']==20 and c['size']=='large' and c['successfulProcesses']==len(c['observations']) and c['attempts']==c['successfulProcesses']+len(c['failedKeys'])
 assert (c['status']=='complete')==(len(c['observations'])==3)
 for o in c['observations']:
  key=o['key'];assert key not in seen;seen.add(key);x,q,u=[records[key,name] for name in ['result.json','qualification.json','engine-usage.json']]
  assert q['passed'] and not q.get('diagnosticOnly',False) and x['exitCode']==0 and not x['timedOut'] and not x.get('rssCeilingExceeded',False)
  assert x['pid']==u['pid']==int(records[key,'engine.pid']) and x['usageSource'].startswith('native launcher wait4 on engine child')
  for field in ['exitCode','peakRssBytes','userCpuSeconds','systemCpuSeconds','wallSeconds']:assert x[field]==u[field]
  assert (q['name'],q['host'],q['variant'],q['size'],q['count'])==(c['name'],c['host'],c['variant'],'large',20)
  assert o['peakRssMiB']==u['peakRssBytes']/2**20 and o['totalCpuSeconds']==u['userCpuSeconds']+u['systemCpuSeconds'] and o['amortizedCpuSeconds']==o['totalCpuSeconds']/20 and o['wallSeconds']==u['wallSeconds']
  assert o['validatedOutputs']==len(q['outputs'])==20;e={event['phase']:event for event in x['events']};cpu=[];wall=[];rss=[]
  if c['host']!='native':
   assert e['input-ready']['inputBytes']==spec['inputBytes']
   assert e['input-ready']['inputSha256']=={item['path']:item['sha256'] for item in spec['entries']}
  for i,artifact in enumerate(q['outputs']):
   assert artifact['iteration']==i and artifact['bytes']==len(expected[c['name']]) and artifact['expectedSha256']==spec['expected'][c['name']]['sha256']
   if c['name']!='find' or artifact['orderedByteMatch']:assert artifact['sha256']==artifact['expectedSha256']
   p=r/'fs-repeat-artifacts'/key/f'output-{i}.bin'
   if local and p.exists():
    data=p.read_bytes();assert hashlib.sha256(data).hexdigest()==artifact['sha256']
    if c['name']=='find':
     lines=data.decode().splitlines();assert len(lines)==len(set(lines)) and set(lines)==set(expected['find'].decode().splitlines())
    else:assert data==expected[c['name']]
    retained+=1
   a=e['engine-ready' if i==0 else 'settled-'+str(i-1)];b=e['executed-'+str(i)];cpu.append(sum(b['cpu'][f]-a['cpu'][f] for f in ['user','system'])/1e6);wall.append((int(b['monoNs'])-int(a['monoNs']))/1e9);rss.append(e['settled-'+str(i)]['memory']['rss']/2**20)
   if c['host']!='native':assert e['validated-'+str(i)]['outputSha256']==artifact['sha256'] and b['reserved']==0
   outputs+=1
  assert o['operationCpuSeconds']==cpu and o['operationWallSeconds']==wall and o['settledRssMiB']==rss
  assert o['firstOperationCpuSeconds']==cpu[0] and o['laterOperationCpuMedianSeconds']==statistics.median(cpu[1:])
  end=e.get('settled-after-disposal');assert o['afterDisposalRssMiB']==(end['memory']['rss']/2**20 if end else None)
  assert o['largestObservedMainThreadWasmMiB']==max([0]+[sum(event.get('observedMainThreadWasmBytes',[]))/2**20 for event in x['events']])
 for key in c['failedKeys']:assert not records[key,'qualification.json']['passed']
assert s['totals']==dict(plannedProcesses=45,attempts=sum(c['attempts'] for c in s['rows']),successfulProcesses=len(seen),validatedOutputs=outputs,completeCells=sum(c['status']=='complete' for c in s['rows']))
proof=dict(utc=datetime.datetime.now(datetime.timezone.utc).isoformat(),passed=True,independentProcesses=len(seen),validatedOutputs=outputs,retainedOutputsChecked=retained,mode='local' if local else 'archive-only',summarySha256=hashlib.sha256((r/'fs-repeat-summary.json').read_bytes()).hexdigest(),scope='Complete manifest-derived output receipts, every retained output byte in local mode, exact kernel PID/usage and every phase CPU/RSS interval. Independent processes remain distinct from repeated calls; no cold/reuse pooling.')
if local:(r/'fs-repeat-integrity.json').write_text(json.dumps(proof,indent=2)+'\n')
print(json.dumps(proof))
