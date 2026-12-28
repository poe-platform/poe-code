import {WASI,File,OpenFile,ConsoleStdout,PreopenDirectory} from '@bjorn3/browser_wasi_shim';

export async function compactBabelWheel(bytes, python) {
 const output=[];
 let errors='';
 // Reuse the pinned build interpreter. pickletools only rewrites opcodes; it never unpickles data.
 const source=`import base64,csv,hashlib,io,pickletools,sys,zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as wheel:
 files={entry.filename:wheel.read(entry) for entry in wheel.infolist()}
 changed={}
 for name,data in files.items():
  if name.startswith('babel/') and name.endswith('.dat'):
   files[name]=pickletools.optimize(data)
   changed[name]=files[name]
 for name,data in files.items():
  if name.endswith('.dist-info/RECORD'):
   record=io.StringIO()
   writer=csv.writer(record,lineterminator='\\n')
   for row in csv.reader(io.StringIO(data.decode())):
    if row[0] in changed:
     value=changed[row[0]]
     row=[row[0],'sha256='+base64.urlsafe_b64encode(hashlib.sha256(value).digest()).decode().rstrip('='),str(len(value))]
    writer.writerow(row)
   files[name]=record.getvalue().encode()
 result=io.BytesIO()
 with zipfile.ZipFile(result,'w') as compact:
  for entry in wheel.infolist():
   compact.writestr(entry,files[entry.filename],compress_type=zipfile.ZIP_STORED)
 sys.stdout.buffer.write(result.getvalue())
`;
 const wasi=new WASI(['python','-B','-c',source],[],[
  new OpenFile(new File(bytes)),new ConsoleStdout(chunk=>output.push(Buffer.from(chunk))),
  new ConsoleStdout(chunk=>{errors+=Buffer.from(chunk).toString();}),new PreopenDirectory('/',new Map())
 ],{debug:false});
 const {instance}=await WebAssembly.instantiate(python,{wasi_snapshot_preview1:wasi.wasiImport});
 if(wasi.start(instance)!==0)throw new Error('Cannot compact Babel wheel: '+errors);
 return Buffer.concat(output);
}
