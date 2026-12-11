import { cooperationCases } from "./command-cooperation.fixture.js";
import { createFfmpegCommand } from "safe-bash-command-ffmpeg";
cooperationCases([
  ["ffmpeg", createFfmpegCommand, ["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-f", "wav", "/out.wav"], "", {}]
]);
