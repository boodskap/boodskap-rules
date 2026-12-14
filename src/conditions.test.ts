// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
// The same tests the whole Rule has where its actions live; here a Rule is its conditions, and what
// it "then" does is left out by the schema, as `stepRule` leaves it out.
import { RuleConditionsSchema as RuleSchema, nextMoment, replayRule, ruleListensTo, stepRule, type RuleConditions as RuleDefinition, type RuleFire, type RuleInput, type RuleState } from "./conditions.js";

const rule = (r: unknown): RuleDefinition => RuleSchema.parse(r);
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 9, 10, 0, 0);
let n = 0;
const value = (thing: string, signal: string, v: number | boolean | string, at: number, id = `m${n++}`): RuleInput => ({ type: "value", thing, signal, value: v, at, id });

/** Feed inputs one by one; collect what fired. */
function run(r: RuleDefinition, inputs: RuleInput[], scope: string | null = null, start: RuleState | null = null) {
  let state = start;
  const fires: RuleFire[] = [];
  let due: number | null = null;
  for (const input of inputs) {
    const out = stepRule(r, state, input, scope);
    state = out.state;
    due = out.due;
    if (out.fire) fires.push(out.fire);
  }
  return { state: state!, fires, due };
}
const HOT = rule({ when: [{ kind: "signal", thing: "oven", signal: "temperature", op: "over", value: 30 }], then: [{ do: "alert" }] });
const HOT_5 = rule({ when: [{ kind: "signal", thing: "oven", signal: "temperature", op: "over", value: 30, forSeconds: 300 }], then: [{ do: "email" }] });

describe("what a Rule listens to", () => {
  it("says which Signals and Things it listens to", () => {
    expect(ruleListensTo(HOT)).toEqual({ signals: ["temperature"], things: ["oven"] });
    expect(ruleListensTo(rule({ when: [{ kind: "signal", signal: "t", op: "over", value: 1 }], then: [{ do: "alert" }] }))).toEqual({ signals: ["t"], things: null });
    expect(ruleListensTo(rule({ when: [{ kind: "silent", thing: "a", forSeconds: 60 }], then: [{ do: "alert" }] }))).toEqual({ signals: [], things: ["a"] });
  });

});
describe("a threshold", () => {
  it("fires once when it becomes so, and again only after it has not been", () => {
    const { fires } = run(HOT, [value("oven", "temperature", 25, T0), value("oven", "temperature", 31, T0 + 1000), value("oven", "temperature", 35, T0 + 2000), value("oven", "temperature", 29, T0 + 3000), value("oven", "temperature", 40, T0 + 4000)]);
    expect(fires).toEqual([{ kind: "fired", at: T0 + 1000, thing: null }, { kind: "fired", at: T0 + 4000, thing: null }]);
  });

  it("is not moved by another Thing, another Signal, text where a number is meant, or the same message again", () => {
    const hot = value("oven", "temperature", 31, T0 + 1000, "same");
    const { fires } = run(HOT, [value("fridge", "temperature", 99, T0), value("oven", "humidity", 99, T0), value("oven", "temperature", "hot", T0 + 500), hot, hot, value("oven", "temperature", 29, T0 + 2000, "cool"), hot, value("oven", "temperature", 29, T0 + 2000, "cool")]);
    // The repeat of "hot" after "cool" is older than what was judged last: it does not fire again.
    expect(fires).toEqual([{ kind: "fired", at: T0 + 1000, thing: null }]);
  });

  it("says when it is back to normal, if asked", () => {
    const back = rule({ ...HOT, andBack: true });
    const { fires } = run(back, [value("oven", "temperature", 31, T0), value("oven", "temperature", 20, T0 + 5000), value("oven", "temperature", 19, T0 + 6000)]);
    expect(fires.map((f) => [f.kind, f.at - T0])).toEqual([["fired", 0], ["back", 5000]]);
  });
});

describe("a threshold with a duration", () => {
  it("fires at the moment it has lasted long enough, whenever that is noticed, and not if it stopped before", () => {
    const first = run(HOT_5, [value("oven", "temperature", 31, T0)]);
    expect(first.fires).toEqual([]);
    expect(first.due).toBe(T0 + 5 * MIN);
    // Looked at too early, then late: one firing, at the five-minute mark.
    const later = run(HOT_5, [{ type: "tick", at: T0 + 4 * MIN }, { type: "tick", at: T0 + 7 * MIN }, { type: "tick", at: T0 + 8 * MIN }, value("oven", "temperature", 33, T0 + 9 * MIN)], null, first.state);
    expect(later.fires).toEqual([{ kind: "fired", at: T0 + 5 * MIN, thing: null }]);
    expect(later.due).toBeNull();
    // Cooled after three minutes: the clock starts again from the next time it is hot.
    const cooled = run(HOT_5, [value("oven", "temperature", 25, T0 + 3 * MIN), { type: "tick", at: T0 + 6 * MIN }, value("oven", "temperature", 32, T0 + 7 * MIN), { type: "tick", at: T0 + 12 * MIN }], null, first.state);
    expect(cooled.fires).toEqual([{ kind: "fired", at: T0 + 12 * MIN, thing: null }]);
  });

  it("with two conditions, fires when both have been so long enough", () => {
    const both = rule({ when: [{ kind: "signal", thing: "tank", signal: "level", op: "under", value: 20, forSeconds: 60 }, { kind: "signal", thing: "tank", signal: "pump_on", op: "equal", value: false }], then: [{ do: "alert" }] });
    const { fires, due } = run(both, [value("tank", "level", 10, T0), { type: "tick", at: T0 + 2 * MIN }, value("tank", "pump_on", true, T0 + 3 * MIN), value("tank", "pump_on", false, T0 + 4 * MIN), value("tank", "level", 50, T0 + 5 * MIN), value("tank", "level", 5, T0 + 6 * MIN)]);
    expect(fires.map((f) => f.at - T0)).toEqual([4 * MIN]);
    expect(due).toBe(T0 + 7 * MIN);
  });
});

describe("a Thing that stops sending, and one that starts again", () => {
  const QUIET = rule({ when: [{ kind: "silent", thing: "pump", forSeconds: 600 }], then: [{ do: "alert" }], andBack: true });
  it("fires once it has been quiet long enough, counted from its last message", () => {
    const started = run(QUIET, [{ type: "tick", at: T0 }, { type: "seen", thing: "pump", at: T0 + MIN }]);
    expect(started.due).toBe(T0 + 11 * MIN);
    const { fires, due } = run(QUIET, [{ type: "tick", at: T0 + 10 * MIN }, { type: "tick", at: T0 + 12 * MIN }, { type: "tick", at: T0 + 30 * MIN }, { type: "seen", thing: "other", at: T0 + 31 * MIN }, { type: "seen", thing: "pump", at: T0 + 40 * MIN }, { type: "tick", at: T0 + 45 * MIN }], null, started.state);
    expect(fires.map((f) => [f.kind, f.at - T0])).toEqual([["fired", 11 * MIN], ["back", 40 * MIN]]);
    expect(due).toBe(T0 + 50 * MIN);
  });
  it("a Thing that was already quiet when the Rule was made is counted from then", () => {
    const { fires } = run(QUIET, [{ type: "tick", at: T0 }, { type: "tick", at: T0 + 9 * MIN }, { type: "tick", at: T0 + 10 * MIN }]);
    expect(fires.map((f) => f.at - T0)).toEqual([10 * MIN]);
  });
  it("\"sends again\" fires on the first message after a long quiet, and not on the ones that follow", () => {
    const again = rule({ when: [{ kind: "back", thing: "pump", afterSeconds: 300 }], then: [{ do: "alert" }] });
    const { fires } = run(again, [{ type: "seen", thing: "pump", at: T0 }, { type: "seen", thing: "pump", at: T0 + MIN }, { type: "seen", thing: "pump", at: T0 + 10 * MIN }, value("pump", "flow", 3, T0 + 10 * MIN), { type: "seen", thing: "pump", at: T0 + 11 * MIN }, { type: "seen", thing: "other", at: T0 + 30 * MIN }, { type: "seen", thing: "pump", at: T0 + 30 * MIN }]);
    expect(fires.map((f) => f.at - T0)).toEqual([10 * MIN, 30 * MIN]);
  });
});

describe("a time", () => {
  it("every N minutes fires on the mark, once, and does not make up for marks it missed", () => {
    const every = rule({ when: [{ kind: "every", minutes: 15 }], then: [{ do: "alert" }] });
    const first = run(every, [{ type: "tick", at: T0 + MIN }]);
    expect(first.due).toBe(T0 + 15 * MIN);
    const { fires, due } = run(every, [{ type: "tick", at: T0 + 14 * MIN }, { type: "tick", at: T0 + 15 * MIN + 400 }, { type: "tick", at: T0 + 15 * MIN + 900 }, { type: "tick", at: T0 + 62 * MIN }], null, first.state);
    expect(fires.map((f) => f.at - T0)).toEqual([15 * MIN, 30 * MIN]);
    expect(due).toBe(T0 + 75 * MIN);
  });
  it("every day at a time is the person's time, not UTC", () => {
    const india = { kind: "daily" as const, at: "07:30", offsetMinutes: 330 };
    expect(new Date(nextMoment(india, T0)).toISOString()).toBe("2026-12-10T02:00:00.000Z");
    expect(new Date(nextMoment(india, Date.UTC(2026, 11, 10, 2, 0, 0))).toISOString()).toBe("2026-12-11T02:00:00.000Z");
    expect(new Date(nextMoment({ kind: "daily", at: "23:00", offsetMinutes: -480 }, T0)).toISOString()).toBe("2026-12-10T07:00:00.000Z");
    expect(new Date(nextMoment({ kind: "daily", at: "10:30", offsetMinutes: 0 }, T0)).toISOString()).toBe("2026-12-09T10:30:00.000Z");
  });
  it("every day at a time follows a time zone, also across the days its clocks change", () => {
    const iso = (c: { at: string; timeZone?: string }, after: number) => new Date(nextMoment({ kind: "daily", ...c }, after)).toISOString();
    expect(iso({ at: "07:30", timeZone: "Asia/Kolkata" }, T0)).toBe("2026-12-10T02:00:00.000Z");
    // Neither a zone nor an offset: UTC, as before.
    expect(iso({ at: "10:30" }, T0)).toBe("2026-12-09T10:30:00.000Z");
    // Dallas moves its clocks on 8 March 2026 (to UTC-5) and on 1 November 2026 (back to UTC-6): 07:00 stays 07:00 there.
    const dallas = { at: "07:00", timeZone: "America/Chicago" };
    expect(iso(dallas, Date.UTC(2026, 2, 7, 0))).toBe("2026-03-07T13:00:00.000Z");
    expect(iso(dallas, Date.UTC(2026, 2, 7, 13))).toBe("2026-03-08T12:00:00.000Z");
    expect(iso(dallas, Date.UTC(2026, 9, 31, 13))).toBe("2026-11-01T13:00:00.000Z");
    // Once a day, every day, through both changes.
    for (const from of [Date.UTC(2026, 2, 5), Date.UTC(2026, 9, 29)]) {
      const fires = replayRule(rule({ when: [{ kind: "daily", ...dallas }], then: [{ do: "alert" }] }), [], from, from + 7 * 86_400_000);
      expect(fires).toHaveLength(7);
    }
    expect(RuleSchema.safeParse({ when: [{ kind: "daily", at: "07:00", timeZone: "Mars/Olympus" }], then: [{ do: "alert" }] }).success).toBe(false);
  });
  it("a time with a condition fires only if the condition is so at that time", () => {
    const night = rule({ when: [{ kind: "every", minutes: 10 }, { kind: "signal", thing: "door", signal: "open", op: "equal", value: true }], then: [{ do: "alert" }] });
    const { fires } = run(night, [{ type: "tick", at: T0 }, { type: "tick", at: T0 + 10 * MIN }, value("door", "open", true, T0 + 15 * MIN), { type: "tick", at: T0 + 20 * MIN }, value("door", "open", false, T0 + 25 * MIN), { type: "tick", at: T0 + 30 * MIN }]);
    expect(fires.map((f) => f.at - T0)).toEqual([20 * MIN]);
  });
});

describe("a value that changes", () => {
  it("fires each time it is different from the one before, and not for the first one", () => {
    const mode = rule({ when: [{ kind: "signal", thing: "a", signal: "mode", op: "changes" }], then: [{ do: "alert" }] });
    const { fires } = run(mode, [value("a", "mode", "idle", T0), value("a", "mode", "idle", T0 + 1), value("a", "mode", "run", T0 + 2), value("a", "mode", "run", T0 + 3), value("a", "mode", "idle", T0 + 4)]);
    expect(fires.map((f) => f.at - T0)).toEqual([2, 4]);
  });
});

describe("any Thing", () => {
  it("judges each Thing by itself", () => {
    const any = rule({ when: [{ kind: "signal", signal: "temperature", op: "over", value: 30 }], then: [{ do: "alert" }] });
    const a = run(any, [value("a", "temperature", 31, T0), value("b", "temperature", 10, T0 + 1)], "a");
    const b = run(any, [value("a", "temperature", 31, T0), value("b", "temperature", 10, T0 + 1), value("b", "temperature", 40, T0 + 2)], "b");
    expect(a.fires).toEqual([{ kind: "fired", at: T0, thing: "a" }]);
    expect(b.fires).toEqual([{ kind: "fired", at: T0 + 2, thing: "b" }]);
  });
});

describe("trying a Rule on what was sent", () => {
  it("names the same moments as feeding the same values one by one, in any order they are handed over", () => {
    const sent = [
      value("oven", "temperature", 31, T0 + MIN), value("oven", "temperature", 33, T0 + 3 * MIN), value("oven", "temperature", 20, T0 + 9 * MIN),
      value("oven", "temperature", 35, T0 + 20 * MIN), value("oven", "temperature", 36, T0 + 22 * MIN), value("oven", "temperature", 10, T0 + 24 * MIN),
      value("oven", "temperature", 34, T0 + 40 * MIN),
    ] as Exclude<RuleInput, { type: "tick" }>[];
    const tried = replayRule(HOT_5, sent, T0, T0 + 60 * MIN);
    expect(tried.map((f) => (f.at - T0) / MIN)).toEqual([6, 45]);
    expect(replayRule(HOT_5, [...sent].reverse(), T0, T0 + 60 * MIN)).toEqual(tried);
    // Cut off before the last one has lasted: it has not fired yet.
    expect(replayRule(HOT_5, sent, T0, T0 + 44 * MIN).map((f) => (f.at - T0) / MIN)).toEqual([6]);
    // Live: the same values, with the clock looked at only now and then.
    const live = run(HOT_5, [sent[0]!, sent[1]!, { type: "tick", at: T0 + 7 * MIN + 123 }, sent[2]!, sent[3]!, sent[4]!, sent[5]!, sent[6]!, { type: "tick", at: T0 + 59 * MIN }]);
    expect(live.fires).toEqual(tried);
  });
  it("tries any-Thing Rules, quiet Things and times too", () => {
    const any = rule({ when: [{ kind: "signal", signal: "t", op: "over", value: 30, forSeconds: 60 }], then: [{ do: "alert" }] });
    expect(replayRule(any, [value("a", "t", 31, T0), value("b", "t", 32, T0 + 30_000), value("a", "t", 1, T0 + 40_000)] as never, T0, T0 + 10 * MIN)).toEqual([{ kind: "fired", at: T0 + 90_000, thing: "b" }]);
    const quiet = rule({ when: [{ kind: "silent", thing: "p", forSeconds: 300 }], then: [{ do: "alert" }] });
    expect(replayRule(quiet, [{ type: "seen", thing: "p", at: T0 + MIN }, { type: "seen", thing: "p", at: T0 + 20 * MIN }], T0, T0 + 30 * MIN).map((f) => (f.at - T0) / MIN)).toEqual([6, 25]);
    const hourly = rule({ when: [{ kind: "every", minutes: 60 }], then: [{ do: "alert" }] });
    expect(replayRule(hourly, [], T0 + 1, T0 + 24 * 60 * MIN)).toHaveLength(24);
  });
});

describe("a value that changes nothing", () => {
  it("is told apart cheaply, and never wrongly", async () => {
    const { ruleIgnores } = await import("./conditions.js");
    const rules = [
      HOT, HOT_5,
      rule({ ...HOT, andBack: true }),
      rule({ when: [{ kind: "signal", signal: "temperature", op: "under", value: 25 }, { kind: "signal", signal: "humidity", op: "over", value: 50, forSeconds: 60 }], then: [{ do: "alert" }] }),
      rule({ when: [{ kind: "signal", thing: "oven", signal: "temperature", op: "changes" }], then: [{ do: "alert" }] }),
      rule({ when: [{ kind: "signal", thing: "oven", signal: "temperature", op: "over", value: 30 }, { kind: "every", minutes: 1 }], then: [{ do: "alert" }] }),
      rule({ when: [{ kind: "signal", thing: "oven", signal: "temperature", op: "over", value: 30 }, { kind: "silent", thing: "fridge", forSeconds: 30 }], then: [{ do: "alert" }] }),
    ];
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    let ignored = 0;
    for (const r of rules) {
      const scope = r.when.some((c) => c.kind === "signal" && c.thing === undefined) ? "oven" : null;
      let state = stepRule(r, null, { type: "tick", at: T0 }, scope).state;
      for (let i = 1; i < 600; i++) {
        const input = value(random() < 0.8 ? "oven" : "fridge", random() < 0.7 ? "temperature" : "humidity", Math.round(20 + random() * 40), T0 + i * 7000);
        const out = stepRule(r, state, input, scope);
        if (ruleIgnores(r, state, input, scope)) {
          ignored++;
          expect(out.fire).toBeNull();
          expect(out.state).toEqual(state);
        }
        state = out.state;
      }
    }
    expect(ignored).toBeGreaterThan(600);
  });
});
