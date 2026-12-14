// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { nextSun, sunTimes } from "./sun.js";

const CHENNAI = { lat: 13.0827, lon: 80.2707 };
const DALLAS = { lat: 32.7767, lon: -96.797 };
const MIN = 60_000;
const DAY = 86_400_000;
const near = (at: number | null, iso: string, minutes = 4) => {
  expect(at).not.toBeNull();
  expect(Math.abs(at! - Date.parse(iso)) / MIN, `${new Date(at!).toISOString()} is not within ${minutes} minutes of ${iso}`).toBeLessThanOrEqual(minutes);
};

describe("when the sun rises and sets", () => {
  it("is right to a few minutes for Chennai and for Dallas", () => {
    // Chennai keeps one clock all year (UTC+5:30): about 06:14 and 18:20 at the March equinox.
    near(nextSun("sunrise", 0, CHENNAI.lat, CHENNAI.lon, Date.UTC(2026, 2, 19, 20)), "2026-03-20T00:44:00Z");
    near(nextSun("sunset", 0, CHENNAI.lat, CHENNAI.lon, Date.UTC(2026, 2, 20, 6)), "2026-03-20T12:50:00Z");
    // Dallas, the longest day: about 06:20 and 20:37 on its summer clock (UTC-5).
    near(nextSun("sunrise", 0, DALLAS.lat, DALLAS.lon, Date.UTC(2026, 5, 21, 6)), "2026-06-21T11:20:00Z");
    near(nextSun("sunset", 0, DALLAS.lat, DALLAS.lon, Date.UTC(2026, 5, 21, 18)), "2026-06-22T01:37:00Z");
    // On the equator at the equinox the day is a little over twelve hours, around noon by the sun.
    const equator = sunTimes(Math.round(Date.UTC(2026, 2, 20, 12) / DAY + 2440587.5 - 2451545), 0, 0)!;
    near(equator.sunrise, "2026-03-20T06:04:00Z", 3);
    near(equator.sunset, "2026-03-20T18:11:00Z", 3);
  });
  it("is the next one strictly after a moment, on the whole minute, moved by its minutes", () => {
    const after = Date.UTC(2026, 2, 7, 12);
    const sunset = nextSun("sunset", 0, DALLAS.lat, DALLAS.lon, after)!;
    expect(sunset % MIN).toBe(0);
    expect(nextSun("sunset", -15, DALLAS.lat, DALLAS.lon, after)).toBe(sunset - 15 * MIN);
    expect(nextSun("sunset", 30, DALLAS.lat, DALLAS.lon, after)).toBe(sunset + 30 * MIN);
    const next = nextSun("sunset", 0, DALLAS.lat, DALLAS.lon, sunset)!;
    expect(next).toBeGreaterThan(sunset);
    expect(Math.abs(next - sunset - DAY)).toBeLessThan(3 * MIN);
    // Before the moved moment of today, after the sunset itself: still today's.
    expect(nextSun("sunset", 30, DALLAS.lat, DALLAS.lon, sunset + 10 * MIN)).toBe(sunset + 30 * MIN);
  });
  it("has no sunrise in the polar night, and finds the next one that is", () => {
    const tromso = { lat: 69.6492, lon: 18.9553 };
    expect(sunTimes(Math.round(Date.UTC(2026, 11, 21, 12) / DAY + 2440587.5 - 2451545), tromso.lat, tromso.lon)).toBeNull();
    const back = nextSun("sunrise", 0, tromso.lat, tromso.lon, Date.UTC(2026, 11, 21))!;
    expect(new Date(back).toISOString().slice(0, 7)).toBe("2027-01");
    expect(nextSun("sunrise", 0, 95, 0, 0)).toBeNull();
  });
});
