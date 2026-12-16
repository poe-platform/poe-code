/** The packaged standard library owns codec state and error-handler semantics. */
export const codecLibrary = String.raw`import sys,json,codecs,warnings
# The codec bridge is internal library code, not a user __main__ script.
warnings.filterwarnings("ignore",category=DeprecationWarning)
codec=None
for line in sys.stdin:
 try:
  request=json.loads(line)
  if request[0]=='init':
   _,name,operation,errors,stream=request
   info=codecs.lookup(name)
   if not info._is_text_encoding:
    raise LookupError("'%s' is not a text encoding; use codecs.open() to handle arbitrary codecs" % name)
   codec=(info.incrementaldecoder if operation=='decode' else info.incrementalencoder)(errors)
   if operation=='encode' and stream and info.name in ('utf-16','utf-32'):
    codec.setstate(0)
   result=''
  else:
   _,value,final,bulk=request
   if operation=='decode':
    data=bytes.fromhex(value)
    result=data.decode(name,errors) if bulk else codec.decode(data,final)
   else:
    result=(value.encode(name,errors) if bulk else codec.encode(value,final)).hex()
  response=['ok',result]
 except Exception as error:
  response=['error',type(error).__name__,str(error)]
 sys.stdout.write(json.dumps(response,ensure_ascii=True)+'\n')
 sys.stdout.flush()
`;
