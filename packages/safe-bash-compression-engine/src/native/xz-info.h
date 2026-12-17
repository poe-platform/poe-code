/* Read-only liblzma metadata. Modes: version, filter help, encoder settings. */
API int bridge_xz_info(const char *spec, int mode, int alone) {
 if(active||mode<0||mode>2)return -1;
 limit=SIZE_MAX;peak=used=0;made=0;
 if(mode==0){
  const char *version=lzma_version_string();
  made=strlen(version);memcpy(output,version,made);return 0;
 }
 char *description=NULL;
 if(mode==1){
  if(lzma_str_list_filters(&description,LZMA_VLI_UNKNOWN,LZMA_STR_ENCODER,&allocator)!=LZMA_OK)return -2;
  size_t length=strlen(description);
  if(length>=CHUNK){release(NULL,description);return -2;}
  memcpy(output,description,length);made=length;release(NULL,description);return 0;
 }
 lzma_filter filters[LZMA_FILTERS_MAX+1];
 if(lzma_str_to_filters(spec,NULL,filters,LZMA_STR_ALL_FILTERS,&allocator))return -2;
 if(alone&&filters[0].id==LZMA_FILTER_LZMA2&&filters[1].id==LZMA_VLI_UNKNOWN)filters[0].id=LZMA_FILTER_LZMA1;
 int result=-2;
 if(lzma_str_from_filters(&description,filters,LZMA_STR_ENCODER|LZMA_STR_GETOPT_LONG,&allocator)!=LZMA_OK)goto done;
 size_t length=strlen(description);
 if(length>CHUNK-16)goto done;
 double memory[2]={(double)lzma_raw_encoder_memusage(filters),(double)lzma_raw_decoder_memusage(filters)};
 memcpy(output,memory,16);memcpy(output+16,description,length);made=16+length;result=0;
done:
 release(NULL,description);lzma_filters_free(filters,&allocator);return result;
}
