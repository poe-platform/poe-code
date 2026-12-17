
#include <stdint.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>
#if defined(XZ)
#include "lzma.h"
#else
#define ZSTD_STATIC_LINKING_ONLY
#include "zstd.h"
#include "zstd_errors.h"
#include "zdict.h"
#include <time.h>
/* Training progress is disabled; its unused refresh timer needs no host clock. */
clock_t clock(void) { return 0; }
#endif
#define API __attribute__((visibility("default")))
#define CHUNK 65536
static uint8_t input[CHUNK],output[CHUNK];
static size_t used, peak, limit;
static uint32_t taken, made;
static int active, decompressing;
typedef union { max_align_t alignment; size_t size; } allocation_header;
static void *allocate(void *opaque, size_t n) {
 (void)opaque;
 if (n > SIZE_MAX - sizeof(allocation_header)) return NULL;
 size_t total=n+sizeof(allocation_header);
 if(total>limit-used)return NULL;
 allocation_header *p=malloc(total);if(!p)return NULL;
 p->size=total;used+=total;if(used>peak)peak=used;return p+1;
}
static void release(void *opaque, void *p) { (void)opaque; if(p) {allocation_header *h=(allocation_header*)p-1;used-=h->size;free(h);} }
#if defined(XZ)
static lzma_stream s;
static uint32_t adjusted_dictionary;
static void *xzalloc(void*p,size_t n,size_t size){if(size&&n>SIZE_MAX/size)return NULL;return allocate(p,n*size);}
static const lzma_allocator allocator={xzalloc,release,NULL};
#else
static ZSTD_CCtx *enc; static ZSTD_DCtx *dec;
#endif
API void bridge_destroy(void) {
 if(!active)return;
#if defined(XZ)
 lzma_end(&s);
#else
 ZSTD_freeCCtx(enc);ZSTD_freeDCtx(dec);enc=NULL;dec=NULL;
#endif
 active=0;
}
API int bridge_create(int decode,int level,uint32_t memory_low,uint32_t window_log,int small_or_check,int ignore_check,int alone,uint32_t memory_high,int no_adjust) {
 uint64_t memory_limit=((uint64_t)memory_high<<32)|memory_low;
 if(memory_limit==0)memory_limit=UINT64_MAX;
#if defined(XZ)
 int check=small_or_check;
#endif
#if defined(XZ)
 if(((uint32_t)level & ~LZMA_PRESET_EXTREME)>9||!lzma_check_is_supported(check)||(ignore_check!=0&&ignore_check!=1)||(alone!=0&&alone!=1)||(no_adjust!=0&&no_adjust!=1))return -1;
#else
 if(level<ZSTD_minCLevel()||level>ZSTD_maxCLevel())return -1;
#endif
 if(active||(memory_limit!=0&&memory_limit<1024)||window_log<10||window_log>30)return -1;
 limit=memory_limit>SIZE_MAX?SIZE_MAX:(size_t)memory_limit;peak=used=0;taken=made=0;decompressing=!!decode;active=1;int ok=0;
#if defined(XZ)
 s=(lzma_stream)LZMA_STREAM_INIT;s.allocator=&allocator;
 adjusted_dictionary=0;
 if(!decode){
  lzma_options_lzma options;
  if(lzma_lzma_preset(&options,level)){bridge_destroy();return -2;}
  lzma_filter filters[2]={{alone?LZMA_FILTER_LZMA1:LZMA_FILTER_LZMA2,&options},{LZMA_VLI_UNKNOWN,NULL}};
  const uint32_t original=options.dict_size;
  /* Like single-thread xz: keep the preset, reduce only the dictionary in MiB steps. */
  while(lzma_raw_encoder_memusage(filters)>memory_limit){
   if(no_adjust||options.dict_size<=1048576){bridge_destroy();return -2;}
   options.dict_size=(options.dict_size-1)&~(1048576U-1);
  }
  if(options.dict_size!=original)adjusted_dictionary=options.dict_size;
  ok=(alone?lzma_alone_encoder(&s,&options):lzma_stream_encoder(&s,filters,check))==LZMA_OK;
 }else ok=(alone?lzma_alone_decoder(&s,memory_limit):lzma_auto_decoder(&s,memory_limit,ignore_check?LZMA_IGNORE_CHECK:0))==LZMA_OK;
#else
 ZSTD_customMem mem={allocate,release,NULL};
 if(decode){dec=ZSTD_createDCtx_advanced(mem);ok=dec&&!ZSTD_isError(ZSTD_DCtx_setParameter(dec,ZSTD_d_windowLogMax,window_log));}
 else{enc=ZSTD_createCCtx_advanced(mem);ok=enc&&!ZSTD_isError(ZSTD_CCtx_setParameter(enc,ZSTD_c_compressionLevel,level))&&!ZSTD_isError(ZSTD_CCtx_setParameter(enc,ZSTD_c_checksumFlag,1));}
#endif
 if(!ok){bridge_destroy();return -2;}return 0;
}
#if !defined(XZ)
API void *bridge_zstd_alloc(uint32_t size) { return active ? allocate(NULL,size) : NULL; }
API void bridge_zstd_free(void *pointer) { release(NULL,pointer); }
API int bridge_zstd_dictionary(const void *dictionary,uint32_t size,int patch,int no_id) {
 if(!active)return -1;
 /* Copy into the context: the caller may release its transfer buffer. Raw
  * content preserves patch bases even when their bytes resemble a dictionary. */
 ZSTD_dictContentType_e type=patch?ZSTD_dct_rawContent:ZSTD_dct_auto;
 if(decompressing)return ZSTD_isError(ZSTD_DCtx_loadDictionary_advanced(dec,dictionary,size,ZSTD_dlm_byCopy,type))?-1:0;
 if(ZSTD_isError(ZSTD_CCtx_setParameter(enc,ZSTD_c_dictIDFlag,!no_id)))return -1;
 if(patch&&ZSTD_isError(ZSTD_CCtx_setParameter(enc,ZSTD_c_enableLongDistanceMatching,1)))return -1;
 return ZSTD_isError(ZSTD_CCtx_loadDictionary_advanced(enc,dictionary,size,ZSTD_dlm_byCopy,type))?-1:0;
}
API int bridge_zstd_train(void *dictionary,uint32_t capacity,const void *samples,const size_t *sizes,uint32_t count,uint32_t id) {
 if(!active||decompressing)return -1;
 size_t result=ZDICT_trainFromBuffer(dictionary,capacity,samples,sizes,count);
 if(ZDICT_isError(result))return -1;
 if(id){uint8_t *p=(uint8_t*)dictionary+4;for(int i=0;i<4;i++)p[i]=(uint8_t)(id>>(8*i));}
 return (int)result;
}
API int bridge_zstd_memory(uint32_t bytes) {
 if(!active||!decompressing)return -1;
 return ZSTD_isError(ZSTD_DCtx_setMaxWindowSize(dec,bytes))?-1:0;
}
API int bridge_zstd_parameter(int parameter,int value) {
 if(!active||decompressing)return -1;
 return ZSTD_isError(ZSTD_CCtx_setParameter(enc,(ZSTD_cParameter)parameter,value))?-1:0;
}
API int bridge_zstd_config(int check,int literals,int row,int window,uint32_t size_low,uint32_t size_high,int size_known,int hint,int no_content_size) {
 if(!active||(check!=0&&check!=1)||literals<0||literals>2||row<0||row>2||(window!=0&&(window<10||window>30))||(size_known!=0&&size_known!=1)||hint<0||(no_content_size!=0&&no_content_size!=1))return -1;
 if(decompressing)return ZSTD_isError(ZSTD_DCtx_setParameter(dec,ZSTD_d_forceIgnoreChecksum,check?ZSTD_d_validateChecksum:ZSTD_d_ignoreChecksum))?-1:0;
 if(ZSTD_isError(ZSTD_CCtx_setParameter(enc,ZSTD_c_checksumFlag,check))||ZSTD_isError(ZSTD_CCtx_setParameter(enc,ZSTD_c_literalCompressionMode,literals))||ZSTD_isError(ZSTD_CCtx_setParameter(enc,ZSTD_c_useRowMatchFinder,row))||ZSTD_isError(ZSTD_CCtx_setParameter(enc,ZSTD_c_srcSizeHint,hint)))return -1;
 if(ZSTD_isError(ZSTD_CCtx_setParameter(enc,ZSTD_c_contentSizeFlag,!no_content_size)))return -1;
 if(window&&(ZSTD_isError(ZSTD_CCtx_setParameter(enc,ZSTD_c_enableLongDistanceMatching,1))||ZSTD_isError(ZSTD_CCtx_setParameter(enc,ZSTD_c_windowLog,window))))return -1;
 if(size_known&&ZSTD_isError(ZSTD_CCtx_setPledgedSrcSize(enc,((uint64_t)size_high<<32)|size_low)))return -1;
 return 0;
}
#endif
#if defined(XZ)
#include "xz-info.h"
API uint32_t bridge_xz_adjusted_dictionary(void){return adjusted_dictionary;}
static int fit_xz_filters(lzma_filter *filters,uint64_t memory_limit,int decode,int no_adjust){
 size_t last=0;while(filters[last+1].id!=LZMA_VLI_UNKNOWN)last++;
 lzma_options_lzma *opts=(filters[last].id==LZMA_FILTER_LZMA1||filters[last].id==LZMA_FILTER_LZMA2)?filters[last].options:NULL;
 uint32_t original=opts?opts->dict_size:0;
 adjusted_dictionary=0;
 while((decode?lzma_raw_decoder_memusage(filters):lzma_raw_encoder_memusage(filters))>memory_limit){
  if(decode||no_adjust||!opts||opts->dict_size<=1048576)return -2;
  opts->dict_size=(opts->dict_size-1)&~(1048576U-1);
 }
 if(opts&&opts->dict_size!=original)adjusted_dictionary=opts->dict_size;
 return 0;
}
/* Modes: validate XZ, validate all formats, prepare an XZ chain, update a Block.
 * Normalize prepared chains so dictionary adjustments survive later switches. */
API int bridge_xz_filters(const char *spec,int mode,uint32_t memory_low,uint32_t memory_high,int no_adjust){
 if(mode<0||mode>3||(mode==3)!=!!active||decompressing&&active)return -1;
 uint64_t memory_limit=((uint64_t)memory_high<<32)|memory_low;
 if(memory_limit==0)memory_limit=UINT64_MAX;
 if(!active){limit=SIZE_MAX;peak=used=0;}
 lzma_filter filters[LZMA_FILTERS_MAX+1];
 if(lzma_str_to_filters(spec,NULL,filters,mode==1?LZMA_STR_ALL_FILTERS:0,&allocator))return -2;
 int result=-2;char *description=NULL;
 adjusted_dictionary=0;
 if(mode>=2&&fit_xz_filters(filters,memory_limit,0,no_adjust))goto done;
 if(mode==3){result=lzma_filters_update(&s,filters)==LZMA_OK?0:-2;goto done;}
 if(lzma_str_from_filters(&description,filters,LZMA_STR_ENCODER,&allocator)!=LZMA_OK)goto done;
 size_t length=strlen(description);
 if(length>=CHUNK)goto done;
 memcpy(output,description,length);made=length;result=0;
done:
 release(NULL,description);lzma_filters_free(filters,&allocator);return result;
}
API int bridge_validate_filters(const char *spec){
 if(active)return -1;
 limit=SIZE_MAX;peak=used=0;
 lzma_filter filters[LZMA_FILTERS_MAX+1];
 if(lzma_str_to_filters(spec,NULL,filters,LZMA_STR_ALL_FILTERS|LZMA_STR_NO_VALIDATION,&allocator))return -2;
 lzma_filters_free(filters,&allocator);return 0;
}
API double bridge_index_memusage(uint32_t streams_low,uint32_t streams_high,uint32_t blocks_low,uint32_t blocks_high){
 return (double)lzma_index_memusage(((uint64_t)streams_high<<32)|streams_low,((uint64_t)blocks_high<<32)|blocks_low);
}
/* Inspect a bounded Block Header without decoding or allocating its dictionary.
 * Output: compressed size, decoder memory and minimum version as doubles,
 * followed by the NUL-terminated filter description. */
API int bridge_xz_block(const uint8_t *header, int check, uint32_t unpadded_low, uint32_t unpadded_high, uint32_t decoded_low, uint32_t decoded_high) {
 if(active || !header[0])return -1;
 limit=SIZE_MAX;peak=used=0;
 lzma_filter filters[LZMA_FILTERS_MAX+1];
 lzma_block block={0};block.header_size=lzma_block_header_size_decode(header[0]);block.check=check;block.filters=filters;
 if(lzma_block_header_decode(&block,&allocator,header)!=LZMA_OK)return -1;
 uint64_t decoded=((uint64_t)decoded_high<<32)|decoded_low;
 int result=-1;
 char *description=NULL;
 if(lzma_block_compressed_size(&block,((uint64_t)unpadded_high<<32)|unpadded_low)!=LZMA_OK
   || (block.uncompressed_size!=LZMA_VLI_UNKNOWN && block.uncompressed_size!=decoded))goto done;
 uint32_t version=50000002;
 for(size_t i=0;filters[i].id!=LZMA_VLI_UNKNOWN;i++){
  if(filters[i].id==LZMA_FILTER_RISCV)version=50060002;
  if(filters[i].id==LZMA_FILTER_ARM64 && version<50040002)version=50040002;
  if(filters[i].id==LZMA_FILTER_LZMA2 && !decoded && version<50000022)version=50000022;
 }
 if(lzma_str_from_filters(&description,filters,LZMA_STR_DECODER|LZMA_STR_GETOPT_LONG,&allocator)!=LZMA_OK)goto done;
 size_t length=strlen(description);
 if(length>=CHUNK-24)goto done;
 double metadata[3]={(double)block.compressed_size,(double)lzma_raw_decoder_memusage(filters),(double)version};
 memcpy(output,metadata,sizeof(metadata));memcpy(output+24,description,length+1);made=24+length;
 result=0;
done:
 release(NULL,description);lzma_filters_free(filters,&allocator);return result;
}
API int bridge_create_filters(int decode,const char *spec,int raw,int alone,int check,uint32_t memory_low,uint32_t memory_high,int no_adjust,int ignore_check) {
 uint64_t memory_limit=((uint64_t)memory_high<<32)|memory_low;
 if(memory_limit==0)memory_limit=UINT64_MAX;
 if(active||memory_limit<1024||!lzma_check_is_supported(check))return -1;
 limit=memory_limit>SIZE_MAX?SIZE_MAX:(size_t)memory_limit;peak=used=0;taken=made=0;decompressing=!!decode;adjusted_dictionary=0;
 lzma_filter filters[LZMA_FILTERS_MAX+1];
 if(lzma_str_to_filters(spec,NULL,filters,LZMA_STR_ALL_FILTERS|LZMA_STR_NO_VALIDATION,&allocator))return -2;
 int ok=0;
 if(alone&&!decode&&(filters[0].id!=LZMA_FILTER_LZMA1||filters[1].id!=LZMA_VLI_UNKNOWN))goto done;
 if(!decode||raw){
  if(fit_xz_filters(filters,memory_limit,decode,raw||no_adjust))goto done;
 }
 active=1;s=(lzma_stream)LZMA_STREAM_INIT;s.allocator=&allocator;
 if(raw)ok=(decode?lzma_raw_decoder(&s,filters):lzma_raw_encoder(&s,filters))==LZMA_OK;
 else if(alone)ok=(decode?lzma_alone_decoder(&s,memory_limit):lzma_alone_encoder(&s,filters[0].options))==LZMA_OK;
 else if(!decode)ok=lzma_stream_encoder(&s,filters,check)==LZMA_OK;
 else ok=lzma_auto_decoder(&s,memory_limit,ignore_check?LZMA_IGNORE_CHECK:0)==LZMA_OK;
done:
 lzma_filters_free(filters,&allocator);
 if(!ok){bridge_destroy();return -2;}return 0;
}
/* ZIP method 14 is raw LZMA1, never an XZ stream. Admit before allocation. */
API int bridge_create_lzma(int decode,int level,uint32_t memory_low,uint32_t dictionary,uint32_t properties,int eos,uint32_t size_low,uint32_t size_high,uint32_t memory_high) {
 uint64_t memory_limit=((uint64_t)memory_high<<32)|memory_low;
 if(memory_limit==0)memory_limit=UINT64_MAX;
 if(active||(memory_limit!=0&&memory_limit<1024)||level<1||level>9||properties>=225||(eos!=0&&eos!=1))return -1;
 uint32_t lc=properties%9,lp=(properties/9)%5,pb=properties/45;
 if(lc+lp>4)return -1;
 lzma_options_lzma options;
 if(lzma_lzma_preset(&options,level))return -1;
 options.dict_size=dictionary<4096?4096:dictionary;options.lc=lc;options.lp=lp;options.pb=pb;
 options.ext_flags=0;options.ext_size_low=size_low;options.ext_size_high=size_high;
 lzma_filter filters[2]={{!eos?LZMA_FILTER_LZMA1EXT:LZMA_FILTER_LZMA1,&options},{LZMA_VLI_UNKNOWN,NULL}};
 limit=memory_limit>SIZE_MAX?SIZE_MAX:(size_t)memory_limit;peak=used=0;taken=made=0;decompressing=!!decode;
 if((decode?lzma_raw_decoder_memusage(filters):lzma_raw_encoder_memusage(filters))>memory_limit)return -2;
 active=1;
 s=(lzma_stream)LZMA_STREAM_INIT;s.allocator=&allocator;
 int ok=(decode?lzma_raw_decoder(&s,filters):lzma_raw_encoder(&s,filters))==LZMA_OK;
 if(!ok){bridge_destroy();return -2;}return 0;
}
#endif
API int bridge_step(uint8_t*in,uint32_t inlen,uint8_t*out,uint32_t outlen,int finish){
 taken=made=0;if(!active||inlen>CHUNK||outlen>CHUNK||!outlen)return -1;
#if defined(XZ)
 s.next_in=in;s.avail_in=inlen;s.next_out=out;s.avail_out=outlen;
 int r=lzma_code(&s,finish==2?LZMA_FULL_FLUSH:finish==3?LZMA_SYNC_FLUSH:finish?LZMA_FINISH:LZMA_RUN);taken=inlen-s.avail_in;made=outlen-s.avail_out;
 if(r==LZMA_STREAM_END)return finish>1?4:1;if(r!=LZMA_OK)return -3;
#else
 ZSTD_inBuffer ib={in,inlen,0};ZSTD_outBuffer ob={out,outlen,0};
 size_t r=decompressing?ZSTD_decompressStream(dec,&ob,&ib):ZSTD_compressStream2(enc,&ob,&ib,finish?ZSTD_e_end:ZSTD_e_continue);
 taken=ib.pos;made=ob.pos;if(ZSTD_isError(r))return ZSTD_getErrorCode(r)==ZSTD_error_checksum_wrong?-5:-3;if(r==0&&(decompressing||finish))return 1;
#endif
 if(!taken&&!made&&finish)return -4;return made==outlen?3:2;
}
API uint32_t bridge_consumed(void){return taken;}
API uint32_t bridge_produced(void){return made;}
API uint32_t bridge_used(void){return used;}
API uint32_t bridge_peak(void){return peak;}
API void *bridge_input(void){return input;}
API void *bridge_output(void){return output;}
