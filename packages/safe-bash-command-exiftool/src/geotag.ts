import { parseXmlSteps } from "@poe-code/safe-fs/xml";
import type { TagAssignment } from "./png.js";
import type { Resources } from "./resources.js";

function utcTime(value: string): number {
  const iso = value.slice(0, 10).replaceAll(":", "-") + "T" + value.slice(11);
  if (value.length < 20 || !value.endsWith("Z") || !["T", " "].includes(value[10]!)) throw new Error("Geotag requires an explicit UTC timestamp ending in Z");
  const time = Date.parse(iso);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== iso.slice(0, 19)) throw new Error("Invalid geotag timestamp");
  return time;
}

/** Interpolate within a GPX segment; never bridge gaps between track segments. */
export function geotagAssignments(input: Uint8Array, time: string, resources: Resources): TagAssignment[] {
  resources.admit("decoded", input.length * 2);
  resources.admit("retained", input.length * 16 + time.length * 4 + 4096);
  resources.admit("work", input.length + time.length);
  const target = utcTime(time);
  const parser = parseXmlSteps(new TextDecoder("utf-8", { fatal: true }).decode(input), {
    onElement() { resources.admit("retained", 256); },
  });
  let step = parser.next();
  while (!step.done) { resources.admit("work", step.value); step = parser.next(); }
  const root = step.value;
  if (root.localName !== "gpx" || !["", "http://www.topografix.com/GPX/1/1", "http://www.topografix.com/GPX/1/0"].includes(root.namespace)) throw new Error("Invalid GPX track");
  type Point = { time: number; latitude: number; longitude: number; altitude?: number };
  let position: Point | undefined;
  for (const track of root.children) {
    resources.admit("work", 1);
    if (track.localName !== "trk" || track.namespace !== root.namespace) continue;
    for (const segment of track.children) {
      resources.admit("work", 1);
      if (segment.localName !== "trkseg" || segment.namespace !== root.namespace) continue;
      let previous: Point | undefined;
      for (const node of segment.children) {
        resources.admit("work", node.attributes.length + node.children.length + 1);
        if (node.localName !== "trkpt" || node.namespace !== root.namespace) continue;
        resources.admit("retained", 512);
        const latitude = node.attributes.find(a => a.name === "lat")?.value;
        const longitude = node.attributes.find(a => a.name === "lon")?.value;
        const stamp = node.children.find(n => n.localName === "time" && n.namespace === root.namespace)?.text;
        const elevation = node.children.find(n => n.localName === "ele" && n.namespace === root.namespace)?.text;
        if (!latitude?.trim() || !longitude?.trim() || !stamp) throw new Error("GPX point requires latitude, longitude and UTC time");
        const point: Point = { time: utcTime(stamp), latitude: Number(latitude), longitude: Number(longitude), ...(elevation === undefined ? {} : { altitude: Number(elevation) }) };
        if (!Number.isFinite(point.latitude) || Math.abs(point.latitude) > 90 || !Number.isFinite(point.longitude) || Math.abs(point.longitude) > 180
          || elevation !== undefined && (!elevation.trim() || !Number.isFinite(point.altitude))) throw new Error("Invalid GPX coordinates");
        if (previous && point.time <= previous.time) throw new Error("GPX track times must increase within each segment");
        if (point.time === target) position = point;
        else if (previous && previous.time < target && target < point.time) {
          const fraction = (target - previous.time) / (point.time - previous.time);
          let longitudeDelta = point.longitude - previous.longitude;
          if (longitudeDelta > 180) longitudeDelta -= 360;
          if (longitudeDelta < -180) longitudeDelta += 360;
          const longitude = previous.longitude + fraction * longitudeDelta;
          position = { time: target, latitude: previous.latitude + fraction * (point.latitude - previous.latitude), longitude: (longitude + 540) % 360 - 180,
            ...(previous.altitude === undefined || point.altitude === undefined ? {} : { altitude: previous.altitude + fraction * (point.altitude - previous.altitude) }) };
        }
        previous = point;
      }
    }
  }
  if (!position) throw new Error("Geotime is outside the GPX track segments");
  const date = new Date(target);
  const values: Record<string, string> = {
    GPSVersionID: "2 3 0 0", GPSLatitudeRef: position.latitude < 0 ? "S" : "N", GPSLatitude: String(Math.abs(position.latitude)),
    GPSLongitudeRef: position.longitude < 0 ? "W" : "E", GPSLongitude: String(Math.abs(position.longitude)),
    GPSDateStamp: date.toISOString().slice(0, 10).replaceAll("-", ":"),
    GPSTimeStamp: `${date.getUTCHours()} ${date.getUTCMinutes()} ${date.getUTCSeconds() + date.getUTCMilliseconds() / 1000}`,
  };
  if (position.altitude !== undefined) {
    values.GPSAltitude = String(Math.abs(position.altitude));
    values.GPSAltitudeRef = position.altitude < 0 ? "1" : "0";
  }
  return Object.entries(values).map(([name, value]) => ({ name, value, operation: "set", numeric: true }));
}
