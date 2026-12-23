#include <tesseract/baseapi.h>
#include <string>
#include <ctime>
#include <cstring>
#include <memory>
#include <sys/mman.h>
#include <unistd.h>
#include <cerrno>

struct PoeOcrModel {
  const char *language;
  const unsigned char *data;
  int size;
};

// FileReader has no context argument. Its buffers are scoped to synchronous Init
// on the calling thread; unscoped reads and other OCR tasks cannot access them.
struct ModelReader {
  const PoeOcrModel *models;
  size_t count;
  std::string directory;
  static thread_local const ModelReader *current;
  const ModelReader *previous;
  ModelReader(const PoeOcrModel *models, size_t count, const char *language)
      : models(models), count(count), directory(std::string(language) + "/"),
        previous(current) { current = this; }
  ~ModelReader() { current = previous; }
  static bool read(const char *filename, std::vector<char> *data) {
    if (!current) return false;
    for (size_t i = 0; i < current->count; ++i) {
      const auto &model = current->models[i];
      if (current->directory + model.language + ".traineddata" == filename) {
        data->assign(model.data, model.data + model.size);
        return true;
      }
    }
    return false;
  }
};
thread_local const ModelReader *ModelReader::current = nullptr;

// Upstream dictionary loaders require fopen rather than FileReader. Give them
// only our anonymous memory descriptors, never a caller-controlled host path.
struct DictionaryFile {
  int fd = -1;
  ~DictionaryFile() { if (fd >= 0) close(fd); }
  bool load(const unsigned char *data, size_t size,
            const char *parameter, std::vector<std::string> &names,
            std::vector<std::string> &values) {
    if (!data) return true;
    fd = memfd_create("poe-ocr-dictionary", MFD_CLOEXEC);
    if (fd < 0) return false;
    size_t offset = 0;
    while (offset < size) {
      ssize_t written = write(fd, data + offset, size - offset);
      if (written < 0 && errno == EINTR) continue;
      if (written <= 0) return false;
      offset += written;
    }
    names.emplace_back(parameter);
    values.emplace_back("/proc/self/fd/" + std::to_string(fd));
    return true;
  }
};

extern "C" int PoeTesseractInit(void *handle, const unsigned char *data,
                                int size, const char *language,
                                const PoeOcrModel *models, size_t count,
                                int oem, const char *const *names,
                                const char *const *values, size_t variable_count,
                                const unsigned char *words, size_t words_size,
                                const unsigned char *patterns, size_t patterns_size) {
  ModelReader reader(models, count, language);
  auto *api = static_cast<tesseract::TessBaseAPI *>(handle);
  std::vector<std::string> variable_names, variable_values;
  for (size_t i = 0; i < variable_count; ++i) {
    variable_names.emplace_back(names[i]);
    variable_values.emplace_back(values[i]);
  }
  DictionaryFile words_file, patterns_file;
  if (!words_file.load(words, words_size, "user_words_file", variable_names, variable_values) ||
      !patterns_file.load(patterns, patterns_size, "user_patterns_file", variable_names, variable_values)) return -1;
  int status = api->Init(reinterpret_cast<const char *>(data), size, language,
      std::string(language) == "osd" ? tesseract::OEM_DEFAULT : static_cast<tesseract::OcrEngineMode>(oem), nullptr, 0, &variable_names, &variable_values, true,
      ModelReader::read);
  if (status != 0) return status;
  // Upstream tolerates missing/broken secondary models. Fail instead of silently
  // dropping requested script coverage.
  std::vector<std::string> loaded;
  api->GetLoadedLanguagesAsVector(&loaded);
  const std::string primary = std::string(language).substr(0, std::string(language).find('+'));
  bool primary_loaded = false;
  for (const auto &name : loaded) primary_loaded |= name == primary;
  if (!primary_loaded) return -1;
  for (size_t i = 0; i < count; ++i) {
    bool found = false;
    for (const auto &name : loaded) found |= name == models[i].language;
    if (!found) return -1;
  }
  return 0;
}

extern "C" char *PoeTesseractRender(void *handle, int format, int page) try {
  auto *api = static_cast<tesseract::TessBaseAPI *>(handle);
  switch (format) {
    case 2: return api->GetAltoText(page);
    case 3: {
      const std::string input_name = api->GetInputName() ? api->GetInputName() : "";
      // PAGE inserts GetInputName verbatim into an XML attribute. Escape only
      // for this renderer, retaining the original name for subsequent outputs.
      std::string escaped;
      for (char c : input_name) {
        switch (c) {
          case '&': escaped += "&amp;"; break;
          case '<': escaped += "&lt;"; break;
          case '>': escaped += "&gt;"; break;
          case '"': escaped += "&quot;"; break;
          case '\'': escaped += "&apos;"; break;
          case '\t': escaped += "&#9;"; break;
          case '\n': escaped += "&#10;"; break;
          case '\r': escaped += "&#13;"; break;
          default: escaped += c;
        }
      }
      // PAGE also requires a nonempty name for unnamed byte inputs.
      api->SetInputName(escaped.empty() ? "image" : escaped.c_str());
      std::unique_ptr<char[]> text(api->GetPAGEText(page));
      api->SetInputName(input_name.c_str());
      if (!text) return nullptr;
      std::string output;
      if (page == 0) {
        const auto now = std::time(nullptr);
        std::tm utc;
        char timestamp[32];
        if (!gmtime_r(&now, &utc) || !std::strftime(timestamp, sizeof(timestamp), "%Y-%m-%dT%H:%M:%SZ", &utc)) return nullptr;
        output = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<PcGts xmlns=\"http://schema.primaresearch.org/PAGE/gts/pagecontent/2019-07-15\"><Metadata><Creator>Tesseract - ";
        output += tesseract::TessBaseAPI::Version();
        output += "</Creator><Created>";
        output += timestamp;
        output += "</Created><LastChange>";
        output += timestamp;
        output += "</LastChange></Metadata>\n";
      }
      output += text.get();
      auto *result = new char[output.size() + 1];
      std::memcpy(result, output.c_str(), output.size() + 1);
      return result;
    }
    case 6: return api->GetUNLVText();
    case 7: return api->GetLSTMBoxText(page);
    case 8: return api->GetBoxText(page);
    case 9: return api->GetWordStrBoxText(page);
    default: return nullptr;
  }
} catch (...) {
  // Native renderer exceptions must not unwind through Rust's held engine lock.
  return nullptr;
}

// Keep Leptonica's opaque image inside native code; no renderer opens a file.
extern "C" int pixGetWidth(const Pix *);
extern "C" int pixGetHeight(const Pix *);
extern "C" int pixGetXRes(const Pix *);
extern "C" int pixSetXRes(Pix *, int);
extern "C" int pixGetPixel(Pix *, int, int, unsigned int *);
extern "C" void pixDestroy(Pix **);
extern "C" unsigned char *PoeTesseractThreshold(void *handle, unsigned int *width, unsigned int *height) {
  auto *pix = static_cast<tesseract::TessBaseAPI *>(handle)->GetThresholdedImage();
  if (!pix) return nullptr;
  *width = pixGetWidth(pix);
  *height = pixGetHeight(pix);
  auto *pixels = new unsigned char[static_cast<size_t>(*width) * *height];
  for (unsigned int y = 0; y < *height; ++y) {
    for (unsigned int x = 0; x < *width; ++x) {
      unsigned int value = 0;
      pixGetPixel(pix, x, y, &value);
      pixels[static_cast<size_t>(y) * *width + x] = value ? 0 : 255;
    }
  }
  pixDestroy(&pix);
  return pixels;
}
extern "C" void PoeTesseractFreePixels(unsigned char *pixels) { delete[] pixels; }

extern "C" Boxa *pixConnComp(Pix *, void *, int);
extern "C" int boxaGetCount(Boxa *);
extern "C" int boxaGetBoxGeometry(Boxa *, int, int *, int *, int *, int *);
extern "C" void boxaDestroy(Boxa **);

// Connected components retain isolated glyphs that automatic textline finding
// discards. Return their bounds and whether all four sides form a closed frame.
extern "C" int *PoeTesseractComponents(void *handle, size_t *count) {
  auto *api = static_cast<tesseract::TessBaseAPI *>(handle);
  // Inspect before segmentation removes ruling lines from the binary image.
  Pix *pix = api->GetThresholdedImage();
  if (!pix) return nullptr;
  Boxa *boxes = pixConnComp(pix, nullptr, 8);
  if (!boxes) { pixDestroy(&pix); return nullptr; }
  *count = boxaGetCount(boxes);
  auto *result = new int[*count * 5];
  const int scale = api->GetThresholdedImageScaleFactor();
  for (size_t i = 0; i < *count; ++i) {
    int x, y, w, h;
    boxaGetBoxGeometry(boxes, i, &x, &y, &w, &h);
    int top = 0, bottom = 0, left = 0, right = 0;
    unsigned int value;
    for (int dx = 0; dx < w; ++dx) {
      pixGetPixel(pix, x + dx, y, &value); top += value != 0;
      pixGetPixel(pix, x + dx, y + h - 1, &value); bottom += value != 0;
    }
    for (int dy = 0; dy < h; ++dy) {
      pixGetPixel(pix, x, y + dy, &value); left += value != 0;
      pixGetPixel(pix, x + w - 1, y + dy, &value); right += value != 0;
    }
    int *box = result + i * 5;
    box[0] = x / scale; box[1] = y / scale;
    box[2] = (x + w + scale - 1) / scale;
    box[3] = (y + h + scale - 1) / scale;
    bool hollow = false;
    if (w > 2 && h > 2 && top * 10LL >= w * 9LL && bottom * 10LL >= w * 9LL &&
        left * 10LL >= h * 9LL && right * 10LL >= h * 9LL) {
      for (int dx = 1; dx < w - 1 && !hollow; ++dx) {
        pixGetPixel(pix, x + dx, y + h / 2, &value);
        hollow = value == 0;
      }
    }
    box[4] = hollow;
  }
  boxaDestroy(&boxes);
  pixDestroy(&pix);
  return result;
}
extern "C" void PoeTesseractFreeComponents(int *boxes) { delete[] boxes; }

// OSD is loaded lazily by FindLines. Scope its byte reader to recognition too;
// no reader may fall back to host paths or another task's models.
extern "C" int PoeTesseractRecognize(void *handle, void *monitor, const unsigned char *osd, int size) {
  auto *api = static_cast<tesseract::TessBaseAPI *>(handle);
  const PoeOcrModel model = {"osd", osd, size};
  ModelReader reader(&model, 1, "");
  reader.directory = api->GetDatapath();
  if (api->GetPageSegMode() == tesseract::PSM_AUTO_OSD || api->GetPageSegMode() == tesseract::PSM_SPARSE_TEXT_OSD) {
    // Upstream treats broken OSD data as a warning and continues without OSD.
    // Validate it explicitly so requested orientation detection cannot disappear.
    tesseract::TessBaseAPI check;
    if (check.Init(reinterpret_cast<const char *>(osd), size, "osd", tesseract::OEM_TESSERACT_ONLY,
                   nullptr, 0, nullptr, nullptr, true, ModelReader::read) != 0) return -1;
  }
  return api->Recognize(static_cast<tesseract::ETEXT_DESC *>(monitor));
}

extern "C" char *PoeTesseractAnalyse(void *handle, unsigned int psm, int page) {
  auto *api = static_cast<tesseract::TessBaseAPI *>(handle);
  if (psm == 0) {
    // OSD reads the Pix X resolution, not SetSourceResolution's Y value.
    // Apply its own fallback before detection so it never logs missing DPI to
    // host stderr. GetInputImage shares this invocation's full-image Pix with
    // the thresholder; no process-wide logger or descriptor is changed.
    auto *pix = api->GetInputImage();
    if (pixGetXRes(pix) < tesseract::kMinCredibleResolution) {
      pixSetXRes(pix, tesseract::kMinCredibleResolution);
    }
    return api->GetOsdText(page);
  }
  std::unique_ptr<tesseract::PageIterator> it(api->AnalyseLayout());
  if (!it) return nullptr;
  tesseract::Orientation orientation;
  tesseract::WritingDirection direction;
  tesseract::TextlineOrder order;
  float angle;
  it->Orientation(&orientation, &direction, &order, &angle);
  char text[160];
  std::snprintf(text, sizeof(text), "Orientation: %d\nWritingDirection: %d\nTextlineOrder: %d\nDeskew angle: %.4f\n", orientation, direction, order, angle);
  auto *result = new char[std::strlen(text) + 1];
  std::strcpy(result, text);
  return result;
}

// Capture the fixed native parameter table in caller-owned memory. No paths,
// temporary files, process stdout, or environment variables enter this operation.
extern "C" int PoeTesseractParameters(void *handle, unsigned char *data, size_t size) {
  FILE *stream = fmemopen(data, size, "w");
  if (!stream) return -1;
  static_cast<tesseract::TessBaseAPI *>(handle)->PrintVariables(stream);
  const bool failed = fflush(stream) != 0 || ferror(stream);
  const long length = ftell(stream);
  const int closed = fclose(stream);
  return failed || closed != 0 || length < 0 || static_cast<size_t>(length) >= size
      ? -1 : static_cast<int>(length);
}
