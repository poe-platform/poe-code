#include "MagickCore/studio.h"
#include "MagickCore/exception.h"
#include "MagickCore/exception-private.h"
#include "MagickCore/cache.h"
#include "MagickCore/memory_.h"
#include "MagickCore/pixel-accessor.h"
#include <ImfRgbaFile.h>
#include <exception>

extern "C" MagickBooleanType ReadEXRChromaImage(Image *image,int part_index,
  ExceptionInfo *exception)
{
  using namespace OPENEXR_IMF_NAMESPACE;
  Rgba *scanline=(Rgba *) AcquireQuantumMemory(image->columns,sizeof(*scanline));
  if (scanline == nullptr)
    ThrowBinaryException(ResourceLimitError,"MemoryAllocationFailed",
      image->filename);
  MagickBooleanType status=MagickTrue;
  try
  {
    // OpenEXR owns the chroma filter, luminance weights and saturation repair.
    // Selecting the part here matches the Core reader's validated scene.
    RgbaInputFile file(part_index,image->filename,0);
    if ((file.channels() & WRITE_A) != 0)
      image->alpha_trait=BlendPixelTrait;
    const auto &window=file.dataWindow();
    file.setFrameBuffer(scanline-window.min.x,1,0);
    for (size_t y=0; y < image->rows; y++)
    {
      const int yy=(int) ((int64_t) window.min.y+(int64_t) y);
      file.readPixels(yy,yy);
      Quantum *q=QueueAuthenticPixels(image,0,y,image->columns,1,exception);
      if (q == nullptr)
      {
        status=MagickFalse;
        break;
      }
      for (size_t x=0; x < image->columns; x++)
      {
        SetPixelRed(image,ClampToQuantum(QuantumRange*(double) scanline[x].r),q);
        SetPixelGreen(image,ClampToQuantum(QuantumRange*(double) scanline[x].g),q);
        SetPixelBlue(image,ClampToQuantum(QuantumRange*(double) scanline[x].b),q);
        SetPixelAlpha(image,ClampToQuantum(QuantumRange*(double) scanline[x].a),q);
        q+=GetPixelChannels(image);
      }
      status=SyncAuthenticPixels(image,exception);
      if (status == MagickFalse)
        break;
    }
  }
  catch (const std::exception &error)
  {
    (void) ThrowMagickException(exception,GetMagickModule(),CorruptImageError,
      "UnableToReadImageData","`%s'",error.what());
    status=MagickFalse;
  }
  scanline=(Rgba *) RelinquishMagickMemory(scanline);
  return(status);
}
