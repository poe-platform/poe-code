#include <tesseract/baseapi.h>
#include <string>

struct PoeOcrModel {
  const char *language;
  const unsigned char *data;
  int size;
};

// FileReader has no context argument. Its buffers are scoped to synchronous Init
// on the calling thread; later reads and other OCR tasks cannot access them.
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

extern "C" int PoeTesseractInit(void *handle, const unsigned char *data,
                                int size, const char *language,
                                const PoeOcrModel *models, size_t count,
                                int oem, const char *const *names,
                                const char *const *values, size_t variable_count) {
  ModelReader reader(models, count, language);
  auto *api = static_cast<tesseract::TessBaseAPI *>(handle);
  std::vector<std::string> variable_names, variable_values;
  for (size_t i = 0; i < variable_count; ++i) {
    variable_names.emplace_back(names[i]);
    variable_values.emplace_back(values[i]);
  }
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
