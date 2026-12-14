// SPDX-License-Identifier: Apache-2.0
/**
 * When the sun rises and sets at a place (spec 028). Worked out here, with no outside service: the
 * "sunrise equation", good to about a minute away from the poles. Times are moments (milliseconds
 * since 1970), so no clock, time zone or daylight saving comes into it.
 */
export type SunEvent = "sunrise" | "sunset";

const DAY = 86_400_000;
const rad = (deg: number) => (deg * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
/** Days since noon of 1 Jan 2000 (UTC), for a moment. */
const sinceJ2000 = (at: number) => at / DAY + 2440587.5 - 2451545.0;
const fromJulian = (j: number) => (j - 2440587.5) * DAY;

/**
 * Sunrise and sunset of one solar day at a place. `day` counts days since 1 Jan 2000: the solar day
 * whose noon at this longitude is nearest to noon UTC of that day. null: the sun does not rise or does
 * not set that day (near a pole).
 */
export function sunTimes(day: number, lat: number, lon: number): { sunrise: number; sunset: number } | null {
  // The mean solar noon at this longitude.
  const noon = day + 0.0008 - lon / 360;
  const anomaly = (357.5291 + 0.98560028 * noon) % 360;
  const m = rad(anomaly);
  const centre = 1.9148 * Math.sin(m) + 0.02 * Math.sin(2 * m) + 0.0003 * Math.sin(3 * m);
  const lambda = rad((anomaly + centre + 180 + 102.9372) % 360);
  const transit = 2451545.0 + noon + 0.0053 * Math.sin(m) - 0.0069 * Math.sin(2 * lambda);
  const declination = Math.asin(Math.sin(lambda) * Math.sin(rad(23.4397)));
  // The sun's upper edge on the horizon, seen through the air: 0.833 degrees under it.
  const cos = (Math.sin(rad(-0.833)) - Math.sin(rad(lat)) * Math.sin(declination)) / (Math.cos(rad(lat)) * Math.cos(declination));
  if (cos < -1 || cos > 1 || Number.isNaN(cos)) return null;
  const half = deg(Math.acos(cos)) / 360;
  return { sunrise: Math.round(fromJulian(transit - half)), sunset: Math.round(fromJulian(transit + half)) };
}

/**
 * The next sunrise or sunset at a place, moved by some minutes (before: under 0), strictly after
 * `after`. Rounded to the whole minute. null: there is none within a year (a place that cannot be).
 */
export function nextSun(event: SunEvent, offsetMinutes: number, lat: number, lon: number, after: number): number | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const first = Math.floor(sinceJ2000(after)) - 2;
  for (let day = first; day < first + 370; day++) {
    const times = sunTimes(day, lat, lon);
    if (!times) continue;
    const at = Math.round((times[event] + offsetMinutes * 60_000) / 60_000) * 60_000;
    if (at > after) return at;
  }
  return null;
}
