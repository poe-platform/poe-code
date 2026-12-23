#include <cstdio>
#include <new>
#include <string>

// Tesseract's logger uses a process-global FILE*. Wrap its accessor at link time
// so each synchronous OCR invocation owns its stream, including concurrent calls.
struct Diagnostics {
  std::string text;
  size_t limit;
  bool exceeded = false;
  FILE *stream = nullptr;
  Diagnostics *previous;
  static thread_local Diagnostics *current;

  static ssize_t write(void *cookie, const char *data, size_t size) noexcept {
    auto *self = static_cast<Diagnostics *>(cookie);
    if (size > self->limit - self->text.size()) {
      self->exceeded = true;
    } else if (!self->exceeded) {
      try { self->text.append(data, size); }
      catch (...) { self->exceeded = true; }
    }
    return static_cast<ssize_t>(size);
  }
};
thread_local Diagnostics *Diagnostics::current = nullptr;

extern "C" FILE *__real__ZN9tesseract11get_debugfpEv();
extern "C" FILE *__wrap__ZN9tesseract11get_debugfpEv() {
  return Diagnostics::current ? Diagnostics::current->stream
                              : __real__ZN9tesseract11get_debugfpEv();
}

extern "C" void *PoeTesseractDiagnosticsStart(size_t limit) {
  auto *capture = new (std::nothrow) Diagnostics;
  if (!capture) return nullptr;
  capture->limit = limit;
  capture->previous = Diagnostics::current;
  cookie_io_functions_t io = {};
  io.write = Diagnostics::write;
  capture->stream = fopencookie(capture, "w", io);
  if (!capture->stream) { delete capture; return nullptr; }
  setvbuf(capture->stream, nullptr, _IONBF, 0);
  Diagnostics::current = capture;
  return capture;
}

extern "C" const char *PoeTesseractDiagnosticsText(void *handle) {
  auto *capture = static_cast<Diagnostics *>(handle);
  return capture->exceeded ? nullptr : capture->text.c_str();
}

extern "C" void PoeTesseractDiagnosticsEnd(void *handle) {
  auto *capture = static_cast<Diagnostics *>(handle);
  fclose(capture->stream);
  Diagnostics::current = capture->previous;
  delete capture;
}
