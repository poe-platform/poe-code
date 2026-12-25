"""Controlled descendants verify what the unchanged launcher actually records."""
import datetime,fcntl,hashlib,json,os,random,shutil,subprocess,time
from pathlib import Path
r=Path(__file__).resolve().parent;target=r/'wait4-boundary-scratch';assert not target.exists();target.mkdir();cases=[];page=os.sysconf('SC_PAGE_SIZE')
def sample(pid):
 pending=[pid];seen=set();rows=[]
 while pending:
  p=pending.pop()
  if p in seen:continue
  seen.add(p)
  try:
   raw=Path(f'/proc/{p}/stat').read_text();stat=raw[raw.rindex(')')+2:].split();pss=None
   try:pss=next(int(line.split()[1])*1024 for line in Path(f'/proc/{p}/smaps_rollup').read_text().splitlines() if line.startswith('Pss:'))
   except (OSError,StopIteration):pass
   rows.append(dict(pid=p,startTicks=int(stat[19]),rssBytes=int(stat[21])*page,pssBytes=pss))
   for task in Path(f'/proc/{p}/task').iterdir():
    try:pending.extend(map(int,(task/'children').read_text().split()))
    except OSError:pass
  except OSError:pass
 return dict(monotonicNs=time.monotonic_ns(),processes=rows,rssBytes=sum(x['rssBytes'] for x in rows),pssBytes=sum(x['pssBytes'] or 0 for x in rows),missingPss=sum(x['pssBytes'] is None for x in rows))
try:
 with (r/'benchmark.lock').open('w') as lock:
  fcntl.flock(lock,fcntl.LOCK_EX)
  jobs=[(trial,children) for trial in range(1,4) for children in [0,1,2]];random.Random(20261225).shuffle(jobs)
  for trial,children in jobs:
   folder=target/f'{trial}-{children}';folder.mkdir();pidFile=folder/'pid';usageFile=folder/'usage.json';samples=[]
   with (folder/'stdout').open('w') as out:proc=subprocess.Popen([str(r/'launch'),str(pidFile),str(usageFile),str(r/'wait4-boundary'),str(children)],stdout=out)
   start=time.monotonic()
   while proc.poll() is None:
    assert time.monotonic()-start<10,'Control timeout'
    try:pid=int(pidFile.read_text());samples.append(sample(pid))
    except (OSError,ValueError):pass
    time.sleep(.01)
   assert proc.returncode==0;usage=json.loads(usageFile.read_text());self=json.loads((folder/'stdout').read_text());pid=int(pidFile.read_text());assert usage['pid']==pid and usage['exitCode']==0 and self['children']==children
   totalCpu=usage['userCpuSeconds']+usage['systemCpuSeconds'];reportedCpu=self['selfCpuSeconds']+self['waitedChildCpuSeconds'];assert 0<=totalCpu-reportedCpu<.02
   assert abs(usage['peakRssBytes']-max(self['selfPeakRssBytes'],self['waitedChildPeakRssBytes']))<2*2**20
   complete=[s for s in samples if len(s['processes'])==children+1 and not s['missingPss']];assert complete
   if children:
    assert usage['peakRssBytes']>self['selfPeakRssBytes']+32*2**20
    assert self['waitedChildCpuSeconds']>=children*.12 and totalCpu>self['selfCpuSeconds']+children*.10
   if children==2:assert max(s['pssBytes'] for s in complete)>usage['peakRssBytes']+64*2**20
   cases.append(dict(trial=trial,children=children,launcher=usage,processSelfReport=self,samples=samples,sampledPeakCompleteTreePssBytes=max(s['pssBytes'] for s in complete),sampledPeakTreeRssBytes=max(s['rssBytes'] for s in samples)))
 proof=dict(utc=datetime.datetime.now(datetime.timezone.utc).isoformat(),passed=True,diagnosticOnly=True,kernel=os.uname().release,cases=cases,files={name:hashlib.sha256((r/name).read_bytes()).hexdigest() for name in ['launch','launch.c','wait4-boundary','wait4-boundary.c','qualify-wait4-boundary.py']},compiler=subprocess.check_output(['cc','--version'],text=True).splitlines()[0],scope='Three shuffled processes per zero/one/two waited-subprocess control. Parent touches16MiB; each child execs then touches64MiB; all stay resident concurrently. Unchanged actual launcher wait4 includes waited descendant CPU and the largest process RSS high-water mark, not a simultaneous tree memory sum. Complete sampled treePSS illustrates the distinction; it remains sampled evidence. These synthetic controls are not library cost cells.')
 (r/'wait4-boundary-diagnostic.json').write_text(json.dumps(proof,indent=2)+'\n');print(json.dumps({'passed':True,'processes':len(cases),'peakMiB':[(c['children'],round(c['launcher']['peakRssBytes']/2**20,1),round(c['sampledPeakCompleteTreePssBytes']/2**20,1)) for c in cases]}))
finally:shutil.rmtree(target)
