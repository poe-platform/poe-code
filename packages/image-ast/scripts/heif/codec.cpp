#include <libheif/heif.h>
#include <libheif/heif_properties.h>
#include <cstdlib>
#include <cstdio>
#include <cstring>
#include <vector>

// Each JS operation owns one isolated, capped runtime and closes all native objects.
static heif_context* context;
static heif_image* image;
static heif_image_handle* handle;
static heif_encoder* encoder;
static std::vector<unsigned char> output;
static int stride;
static heif_channel pixel_channel = heif_channel_interleaved;
static char error_message[256];

static int check(heif_error error) {
  if (error.code == heif_error_Ok) return 1;
  std::strncpy(error_message, error.message ? error.message : "HEIF codec failed", sizeof(error_message) - 1);
  return 0;
}

static void open_context() {
  context = heif_context_alloc();
  auto* limits = heif_context_get_security_limits(context);
  limits->max_image_size_pixels = 16777216;
  limits->max_memory_block_size = 134217728;
  limits->max_total_memory = 201326592;
  heif_context_set_max_decoding_threads(context, 0);
}

extern "C" {
const char* codec_error() { return error_message; }
void codec_close() {
  if (encoder) heif_encoder_release(encoder);
  if (handle) heif_image_handle_release(handle);
  if (image) heif_image_release(image);
  if (context) heif_context_free(context);
  encoder = nullptr; handle = nullptr; image = nullptr; context = nullptr;
  std::vector<unsigned char>().swap(output);
}

int codec_decode(const void* bytes, int length) {
  open_context();
  pixel_channel = heif_channel_interleaved;
  if (!check(heif_context_read_from_memory_without_copy(context, bytes, length, nullptr)) ||
      !check(heif_context_get_primary_image_handle(context, &handle))) return 0;
  auto* options = heif_decoding_options_alloc();
  options->convert_hdr_to_8bit = 0;
  options->strict_decoding = 1;
  const bool high_depth = heif_image_handle_get_luma_bits_per_pixel(handle) > 8;
  auto error = heif_decode_image(handle, &image, heif_colorspace_RGB,
    high_depth ? heif_chroma_interleaved_RRGGBBAA_LE : heif_chroma_interleaved_RGBA, options);
  heif_decoding_options_free(options);
  if (!check(error)) return 0;
  if (high_depth) {
    // Match ImageMagick's short import: align source precision to 16 bits.
    const int shift = 16 - heif_image_get_bits_per_pixel_range(image, heif_channel_interleaved);
    const bool alpha = heif_image_handle_has_alpha_channel(handle);
    auto* pixels = heif_image_get_plane(image, heif_channel_interleaved, &stride);
    for (int y = 0; y < heif_image_get_primary_height(image); y++) {
      auto* row = reinterpret_cast<uint16_t*>(pixels + y * stride);
      for (int x = 0; x < heif_image_get_primary_width(image) * 4; x++)
        row[x] = x % 4 == 3 && !alpha ? 65535 : row[x] << shift;
    }
  }
  return 1;
}
int codec_depth() { return heif_image_get_bits_per_pixel_range(image, pixel_channel); }
int codec_oriented() {
  const auto id = heif_image_handle_get_item_id(handle);
  return heif_item_get_properties_of_type(context, id, heif_item_property_type_transform_rotation, nullptr, 0) ||
    heif_item_get_properties_of_type(context, id, heif_item_property_type_transform_mirror, nullptr, 0);
}
int codec_width() { return heif_image_get_primary_width(image); }
int codec_height() { return heif_image_get_primary_height(image); }
unsigned char* codec_pixels() { return heif_image_get_plane(image, pixel_channel, &stride); }
int codec_stride() { return stride; }
int codec_create(int width, int height, int depth, int monochrome) {
  open_context();
  depth = depth <= 8 ? 8 : depth <= 10 ? 10 : 12;
  pixel_channel = monochrome ? heif_channel_Y : heif_channel_interleaved;
  return check(heif_image_create(width, height, monochrome ? heif_colorspace_monochrome : heif_colorspace_RGB,
      monochrome ? heif_chroma_monochrome : depth > 8 ? heif_chroma_interleaved_RRGGBBAA_LE : heif_chroma_interleaved_RGBA, &image)) &&
    check(heif_image_add_plane_safe(image, pixel_channel, width, height, depth,
      heif_context_get_security_limits(context)));
}
int codec_profile(const void* bytes, int length) {
  return check(heif_image_set_raw_color_profile(image, "prof", bytes, length));
}
void codec_clli(int maximum, int average) {
  heif_content_light_level light{static_cast<uint16_t>(maximum), static_cast<uint16_t>(average)};
  heif_image_set_content_light_level(image, &light);
}
int codec_cicp(int primaries, int transfer, int matrix, int full_range) {
  auto* nclx = heif_nclx_color_profile_alloc();
  if (!nclx) return 0;
  const bool valid = check(heif_nclx_color_profile_set_color_primaries(nclx, primaries)) &&
    check(heif_nclx_color_profile_set_transfer_characteristics(nclx, transfer)) &&
    check(heif_nclx_color_profile_set_matrix_coefficients(nclx, matrix));
  nclx->full_range_flag = full_range;
  const int result = valid && check(heif_image_set_nclx_color_profile(image, nclx));
  heif_nclx_color_profile_free(nclx);
  return result;
}
static heif_error write_output(heif_context*, const void* data, size_t size, void*) {
  if (size > 67108864 || output.size() > 67108864 - size)
    return {heif_error_Memory_allocation_error, heif_suberror_Unspecified, "HEIF encoded output exceeds 64 MiB"};
  const auto* bytes = static_cast<const unsigned char*>(data);
  output.insert(output.end(), bytes, bytes + size);
  return {heif_error_Ok, heif_suberror_Unspecified, "Success"};
}
int codec_encode(int av1, int quality, int lossless, int alpha, int orientation, int chroma, int speed, int downsampling) {
  // The bundled Kvazaar build supports only 8-bit samples. Never let libheif downconvert.
  if (!av1 && codec_depth() > 8) {
    std::snprintf(error_message, sizeof(error_message), "HEVC encoder does not support %d-bit output", codec_depth());
    return 0;
  }
  if (!check(heif_context_get_encoder_for_format(context, av1 ? heif_compression_AV1 : heif_compression_HEVC, &encoder)) ||
      !check(heif_encoder_set_lossy_quality(encoder, quality)) ||
      !check(heif_encoder_set_lossless(encoder, lossless))) return 0;
  if (av1) {
    if (!check(heif_encoder_set_parameter_integer(encoder, "speed", speed)) ||
        !check(heif_encoder_set_parameter_integer(encoder, "threads", 1))) return 0;
  }
  if (pixel_channel != heif_channel_Y && (chroma || (av1 && lossless))) {
    const char* sampling = chroma == 420 && !(av1 && lossless) ? "420" : "444";
    if (!check(heif_encoder_set_parameter_string(encoder, "chroma", sampling))) return 0;
  }
  heif_color_profile_nclx* nclx = nullptr;
  if (av1 && lossless && pixel_channel != heif_channel_Y) {
    auto error = heif_image_get_nclx_color_profile(image, &nclx);
    if (error.code == heif_error_Color_profile_does_not_exist) {
      nclx = heif_nclx_color_profile_alloc();
      if (!nclx) return 0;
      nclx->color_primaries = heif_color_primaries_ITU_R_BT_709_5;
      nclx->transfer_characteristics = heif_transfer_characteristic_IEC_61966_2_1;
    } else if (!check(error)) return 0;
    // Lossless AV1 cannot recover RGB samples rounded by a YCbCr conversion.
    nclx->matrix_coefficients = heif_matrix_coefficients_RGB_GBR;
    nclx->full_range_flag = true;
  }
  auto* options = heif_encoding_options_alloc();
  options->output_nclx_profile = nclx;
  if (nclx) options->save_two_colr_boxes_when_ICC_and_nclx_available = 1;
  if (downsampling) {
    options->color_conversion_options.preferred_chroma_downsampling_algorithm =
      static_cast<heif_chroma_downsampling_algorithm>(downsampling);
    options->color_conversion_options.only_use_preferred_chroma_algorithm = 1;
  }
  options->save_alpha_channel = alpha;
  options->image_orientation = static_cast<heif_orientation>(orientation);
  auto error = heif_context_encode_image(context, image, encoder, options, &handle);
  heif_encoding_options_free(options);
  heif_nclx_color_profile_free(nclx);
  if (!check(error)) return 0;
  heif_writer writer{1, write_output};
  return check(heif_context_write(context, &writer, nullptr));
}
const unsigned char* codec_output() { return output.data(); }
int codec_output_size() { return output.size(); }
}
