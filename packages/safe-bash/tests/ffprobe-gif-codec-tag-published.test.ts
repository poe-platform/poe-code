import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFprobe 7.0.2: an 8x6 GIF with four frames and a grayscale palette.
const gif = Buffer.from("R0lGODlhCAAGAPcAAAAAAAEBAQICAgMDAwQEBAUFBQYGBgcHBwgICAkJCQoKCgsLCwwMDA0NDQ4ODg8PDxAQEBERERISEhMTExQUFBUVFRYWFhcXFxgYGBkZGRoaGhsbGxwcHB0dHR4eHh8fHyAgICEhISIiIiMjIyQkJCUlJSYmJicnJygoKCkpKSoqKisrKywsLC0tLS4uLi8vLzAwMDExMTIyMjMzMzQ0NDU1NTY2Njc3Nzg4ODk5OTo6Ojs7Ozw8PD09PT4+Pj8/P0BAQEFBQUJCQkNDQ0REREVFRUZGRkdHR0hISElJSUpKSktLS0xMTE1NTU5OTk9PT1BQUFFRUVJSUlNTU1RUVFVVVVZWVldXV1hYWFlZWVpaWltbW1xcXF1dXV5eXl9fX2BgYGFhYWJiYmNjY2RkZGVlZWZmZmdnZ2hoaGlpaWpqamtra2xsbG1tbW5ubm9vb3BwcHFxcXJycnNzc3R0dHV1dXZ2dnd3d3h4eHl5eXp6ent7e3x8fH19fX5+fn9/f4CAgIGBgYKCgoODg4SEhIWFhYaGhoeHh4iIiImJiYqKiouLi4yMjI2NjY6Ojo+Pj5CQkJGRkZKSkpOTk5SUlJWVlZaWlpeXl5iYmJmZmZqampubm5ycnJ2dnZ6enp+fn6CgoKGhoaKioqOjo6SkpKWlpaampqenp6ioqKmpqaqqqqurq6ysrK2tra6urq+vr7CwsLGxsbKysrOzs7S0tLW1tba2tre3t7i4uLm5ubq6uru7u7y8vL29vb6+vr+/v8DAwMHBwcLCwsPDw8TExMXFxcbGxsfHx8jIyMnJycrKysvLy8zMzM3Nzc7Ozs/Pz9DQ0NHR0dLS0tPT09TU1NXV1dbW1tfX19jY2NnZ2dra2tvb29zc3N3d3d7e3t/f3+Dg4OHh4eLi4uPj4+Tk5OXl5ebm5ufn5+jo6Onp6erq6uvr6+zs7O3t7e7u7u/v7/Dw8PHx8fLy8vPz8/T09PX19fb29vf39/j4+Pn5+fr6+vv7+/z8/P39/f7+/v///yH5BAQBAAAALAAAAAAIAAYAAAhuAAEAbABQA8ATAGkADALQCcAtADsAVAHwBkAiAKMA9AJwDUA8AHUAPAKQCsAwAN0A3AMQEcBKAK8AJAMwDkA/ABcBxASwFEBZAOkADATQEcBNAFEBrAVQGMBnACMB9ARwFUBcAIsBlAbwG0B2AQEAIfkEBAIAAAAsAAAAAAgABgAACG4ASwCUAfAHQCYAswA0A3AOQEAAhQB8ApALwDQA7QAcBBASwE4AvwBkAzAPQEMAJwEEBbAVQF0A+QBMBNASwFEAYQHsBVAZwGsAMwE0BXAWQGAAmwHUBvAcQHoAbQEcBhAawG4A1QG8B5AAwAgBAQAh+QQEBAAAACwAAAAACAAGAAAIbgCVALwCkAzAOAD9AFwEEBPAUgDPAKQDMBBARwA3AUQFsBZAYQAJAYwE0BPAVQBxASwGUBrAbwBDAXQFcBdAZACrARQH8B1AfgB9AVwGEBvAcgDlAfwHkAHADAC3AUQHsB5AAQAfAOQAMAVAGwEBACH5BAQIAAAALAAAAAAIAAYAAAhuAN8A5AMwEUBLAEcBhAWwF0BlABkBzATQFMBZAIEBbAZQG8BzAFMBtAVwGEBoALsBVAfwHkACAI0BnAYQHMB2APUBPACQAsAQAMcBhAewH0AFAC8AJAEwBkAfAAEAbABQA8ATAGkADALQCcAtAQEAOw==", "base64");

for (const aspect of [0, 81]) {
  test(`bundled ffprobe reports the zero GIF codec tag with aspect byte ${aspect}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const bytes = Buffer.from(gif);
    bytes[12] = aspect;
    // Exercise a multi-block comment alongside the non-square pixel aspect.
    const input = aspect ? Buffer.concat([
      bytes.subarray(0, 781), Buffer.from("21fe034f6e650354776f00", "hex"), bytes.subarray(781)
    ]) : bytes;
    await writeFuseFile(fs, "/clip.gif", input);
    let stdout = "", stderr = "", reserved = 0;
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", "-count_frames", "-show_entries",
        "stream=codec_name,codec_tag,codec_tag_string,sample_aspect_ratio,display_aspect_ratio,pix_fmt,nb_frames,nb_read_frames:stream_tags",
        "-of", "json", "/clip.gif"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(reserved, 0);
    assert.deepEqual(JSON.parse(stdout), {
      programs: [], stream_groups: [], streams: [{
        codec_name: "gif", codec_tag_string: "[0][0][0][0]", codec_tag: "0x0000", pix_fmt: "bgra",
        nb_frames: "4", nb_read_frames: "4",
        ...(aspect ? { sample_aspect_ratio: "3:2", display_aspect_ratio: "2:1" } : {})
      }]
    });
  });
}
