/* Decode APNG frames with the existing PNG coder, preserving its precision,
   palette, transparency and color profiles. Included by coders/video.c. */
#include <zlib.h>
#include "MagickCore/channel.h"
#include "MagickCore/property.h"

static unsigned int APNGLong(const unsigned char *p)
{
  return((unsigned int) p[0] << 24 | (unsigned int) p[1] << 16 |
    (unsigned int) p[2] << 8 | p[3]);
}

static void APNGWriteLong(unsigned char *p,const unsigned int value)
{
  p[0]=(unsigned char) (value >> 24);
  p[1]=(unsigned char) (value >> 16);
  p[2]=(unsigned char) (value >> 8);
  p[3]=(unsigned char) value;
}

static Image *ReadAPNGImage(const ImageInfo *image_info,ExceptionInfo *exception)
{
  Image *image=AcquireImage(image_info,exception),*images=(Image *) NULL,
    *frame,*coalesced;
  ImageInfo *read_info=(ImageInfo *) NULL;
  unsigned char *input=(unsigned char *) NULL,*png=(unsigned char *) NULL;
  const unsigned char *control=(const unsigned char *) NULL;
  size_t size,offset,header=33,used=33,count=0;
  unsigned int width=0,height=0,frames=0,plays=0;
  MagickSizeType sequence=0;
  MagickBooleanType data=MagickFalse,idat=MagickFalse,ended=MagickFalse;

  if (image == (Image *) NULL)
    return((Image *) NULL);
  if (OpenBlob(image_info,image,ReadBinaryBlobMode,exception) == MagickFalse)
    goto cleanup;
  /* APNG is registered as seekable, including when its input is stdin. */
  if ((GetBlobSize(image) < 33) || (GetBlobSize(image) > (SIZE_MAX-12)))
    goto corrupt;
  size=(size_t) GetBlobSize(image);
  input=(unsigned char *) AcquireQuantumMemory(size,1);
  png=(unsigned char *) AcquireQuantumMemory(size+12,1);
  if ((input == (unsigned char *) NULL) || (png == (unsigned char *) NULL))
    goto resource;
  if (ReadBlob(image,size,input) != (ssize_t) size)
    goto corrupt;
  if ((memcmp(input,"\211PNG\r\n\032\n",8) != 0) ||
      (APNGLong(input+8) != 13) || (memcmp(input+12,"IHDR",4) != 0))
    goto corrupt;
  width=APNGLong(input+16);
  height=APNGLong(input+20);
  if ((width == 0) || (height == 0) || (width > 0x7fffffffU) ||
      (height > 0x7fffffffU))
    goto corrupt;
  (void) memcpy(png,input,33);
  read_info=CloneImageInfo(image_info);
  (void) CopyMagickString(read_info->magick,"PNG",MagickPathExtent);
  read_info->filename[0]='\0';
  read_info->scene=0;
  read_info->number_scenes=0;
  read_info->scenes=DestroyString(read_info->scenes);
  read_info->ping=MagickFalse;
  for (offset=8; offset < size; )
  {
    unsigned int length;
    const unsigned char *type,*payload;
    if (size-offset < 12)
      goto corrupt;
    length=APNGLong(input+offset);
    type=input+offset+4;
    payload=input+offset+8;
    if ((length > 0x7fffffffU) || (length > size-offset-12) ||
        (crc32(0,type,length+4) != APNGLong(payload+length)))
      goto corrupt;
    if ((memcmp(type,"fcTL",4) == 0) || (memcmp(type,"IEND",4) == 0))
      {
        if (control != (const unsigned char *) NULL)
          {
            if (data == MagickFalse)
              goto corrupt;
            /* Finish the independent PNG frame. fdAT becomes ordinary IDAT. */
            (void) memcpy(png+used,"\0\0\0\0IEND\256\102\140\202",12);
            frame=BlobToImage(read_info,png,used+12,exception);
            if (frame == (Image *) NULL)
              goto cleanup;
            if (frame->alpha_trait == UndefinedPixelTrait)
              (void) SetImageAlphaChannel(frame,OpaqueAlphaChannel,exception);
            frame->background_color.red=0;
            frame->background_color.green=0;
            frame->background_color.blue=0;
            frame->page.width=width;
            frame->page.height=height;
            frame->page.x=(ssize_t) APNGLong(control+12);
            frame->page.y=(ssize_t) APNGLong(control+16);
            frame->delay=(size_t) control[20]*256+control[21];
            frame->ticks_per_second=(ssize_t) control[22]*256+control[23];
            if (frame->ticks_per_second == 0)
              frame->ticks_per_second=100;
            /* Use ImageMagick's usual centisecond delays when exact, while
               retaining the APNG fraction for sub-centisecond timing. */
            if ((frame->delay*100 % frame->ticks_per_second) == 0)
              {
                frame->delay=frame->delay*100/frame->ticks_per_second;
                frame->ticks_per_second=100;
              }
            frame->iterations=plays;
            frame->scene=count++;
            frame->dispose=control[24] == 2 ? PreviousDispose :
              control[24] == 1 ? BackgroundDispose : NoneDispose;
            (void) SetImageProperty(frame,"apng:blend",
              control[25] == 0 ? "source" : "over",exception);
            AppendImageToList(&images,frame);
            control=(const unsigned char *) NULL;
            data=MagickFalse;
          }
        if (memcmp(type,"IEND",4) == 0)
          {
            if ((length != 0) || (idat == MagickFalse) || (frames == 0) ||
                (count != frames))
              goto corrupt;
            ended=MagickTrue;
            break;
          }
      }
    if (memcmp(type,"IHDR",4) == 0)
      {
        if (offset != 8)
          goto corrupt;
      }
    else if (memcmp(type,"acTL",4) == 0)
      {
        if ((length != 8) || (frames != 0) || (idat != MagickFalse))
          goto corrupt;
        frames=APNGLong(payload);
        plays=APNGLong(payload+4);
        if (frames == 0)
          goto corrupt;
        if (frames > GetMagickResourceLimit(ListLengthResource))
          goto resource;
      }
    else if (memcmp(type,"fcTL",4) == 0)
      {
        unsigned int columns,rows,x,y;
        if ((length != 26) || (frames == 0) || (count >= frames) ||
            (APNGLong(payload) != sequence++))
          goto corrupt;
        columns=APNGLong(payload+4);
        rows=APNGLong(payload+8);
        x=APNGLong(payload+12);
        y=APNGLong(payload+16);
        if ((columns == 0) || (rows == 0) || (columns > width) ||
            (rows > height) || (x > width-columns) || (y > height-rows) ||
            (payload[24] > 2) || (payload[25] > 1))
          goto corrupt;
        if ((idat == MagickFalse) &&
            ((columns != width) || (rows != height) || (x != 0) || (y != 0)))
          goto corrupt;
        control=payload;
        used=header;
        APNGWriteLong(png+16,columns);
        APNGWriteLong(png+20,rows);
        APNGWriteLong(png+29,(unsigned int) crc32(0,png+12,17));
      }
    else if (memcmp(type,"IDAT",4) == 0)
      {
        if ((frames == 0) || (count != 0))
          goto corrupt;
        idat=MagickTrue;
        /* A default image before the first fcTL is not an animation frame. */
        if (control != (const unsigned char *) NULL)
          {
            (void) memcpy(png+used,input+offset,length+12);
            used+=length+12;
            data=MagickTrue;
          }
      }
    else if (memcmp(type,"fdAT",4) == 0)
      {
        if ((length < 4) || (idat == MagickFalse) ||
            (control == (const unsigned char *) NULL) ||
            (APNGLong(payload) != sequence++))
          goto corrupt;
        APNGWriteLong(png+used,length-4);
        (void) memcpy(png+used+4,"IDAT",4);
        (void) memcpy(png+used+8,payload+4,length-4);
        APNGWriteLong(png+used+length+4,
          (unsigned int) crc32(0,png+used+4,length));
        used+=length+8;
        data=MagickTrue;
      }
    else if (idat == MagickFalse)
      {
        /* Carry global PNG metadata (PLTE, tRNS, profiles, etc.) into each frame. */
        (void) memcpy(png+header,input+offset,length+12);
        header+=length+12;
        used=header;
      }
    else if ((type[0] & 0x20) == 0)
      goto corrupt;
    offset+=length+12;
  }
  if (ended == MagickFalse)
    goto corrupt;
  coalesced=CoalesceImages(images,exception);
  images=DestroyImageList(images);
  if (coalesced == (Image *) NULL)
    goto cleanup;
  images=coalesced;
  for (frame=images; frame != (Image *) NULL; frame=GetNextImageInList(frame))
  {
    (void) CopyMagickString(frame->filename,image_info->filename,MagickPathExtent);
    (void) CopyMagickString(frame->magick,"APNG",MagickPathExtent);
    /* Complete canvases must replace previous frames even at transparent pixels. */
    (void) SetImageProperty(frame,"apng:blend","source",exception);
  }
  goto done;

corrupt:
  (void) ThrowMagickException(exception,GetMagickModule(),CorruptImageError,
    "CorruptImage","`%s'",image_info->filename);
  goto cleanup;
resource:
  (void) ThrowMagickException(exception,GetMagickModule(),ResourceLimitError,
    "MemoryAllocationFailed","`%s'",image_info->filename);
cleanup:
  images=DestroyImageList(images);
done:
  if (read_info != (ImageInfo *) NULL)
    read_info=DestroyImageInfo(read_info);
  input=(unsigned char *) RelinquishMagickMemory(input);
  png=(unsigned char *) RelinquishMagickMemory(png);
  (void) CloseBlob(image);
  image=DestroyImage(image);
  return(images);
}
