// Match the bounded pthread pool instead of advertising the host's CPU count.
addToLibrary({ emscripten_num_logical_cores: () => 2 });
/* global addToLibrary */
