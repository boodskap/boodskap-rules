// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  checkFormula, dayOf, formulaDepth, formulaRefs, formulaSentence, formulaShape, formulaText, isTimeZone, parseFormula, nextMidnight, readsToday, renameZoneIn, replayFormula, shapeFormula, startOfDay, stepFormula,
  type FormulaInput, type FormulaNode, type FormulaState,
} from "./formula.js";

const read = (text: string): FormulaNode => {
  const parsed = parseFormula(text);
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.ast;
};
const problem = (text: string) => { const p = parseFormula(text); return p.ok ? null : p.problem; };
const facts = (known: Record<string, [string, string | null]>) => (r: { thing: string | null; signal: string }) => {
  const found = known[r.thing === null ? r.signal : `${r.thing}/${r.signal}`];
  return found ? { type: found[0], unit: found[1] } : undefined;
};
const ctx = { self: "tank-1", timeZone: "UTC" };
let n = 0;
const msg = (thing: string, at: number, values: Record<string, number | boolean>): FormulaInput => ({ thing, at, id: `m${n++}`, values });
const T0 = Date.UTC(2026, 5, 10, 12, 0, 0);
const MIN = 60_000;

describe("reading a formula", () => {
  it("reads arithmetic, brackets, Signals with and without a Thing, and writes it back the one way", () => {
    for (const [text, back] of [
      ["([tank-1 / level]+[tank-2 / level] + [level]) / 3", "([tank-1 / level] + [tank-2 / level] + [level]) / 3"],
      ["[a] - ([b] - [c])", "[a] - ([b] - [c])"],
      ["[a] - [b] - [c]", "[a] - [b] - [c]"],
      ["-[a] * 2 + 1", "-[a] * 2 + 1"],
      ["IF([temp] > 30 and [door] = off, 1, 0)", "if([temp] > 30 and [door] = off, 1, 0)"],
      ["round(max([a], [b], 3) / 2, 1)", "round(max([a], [b], 3) / 2, 1)"],
      ["average([level], 10 minutes)", "average([level], 10 minutes)"],
      ["total([pump / litres], today) + change([x], 120 minutes)", "total([pump / litres], today) + change([x], 2 hours)"],
      ["timeon([pump on], 1 hour)", "timeon([pump on], 1 hour)"],
    ] as const) {
      expect(formulaText(read(text))).toBe(back);
      expect(formulaText(read(back))).toBe(back);
    }
    expect(formulaRefs(read("[a] + [t / a] + [a] + total([a], today)"))).toEqual([{ thing: null, signal: "a" }, { thing: "t", signal: "a" }]);
  });

  it("says what is wrong in words", () => {
    expect(problem("")).toBe("The formula is empty.");
    expect(problem("[a")).toMatch(/must end with \]/);
    expect(problem("[a] +")).toBe("The formula ends too soon.");
    expect(problem("[a] [b]")).toMatch(/left over at the end/);
    expect(problem("sqrt([a])")).toMatch(/"sqrt" is not something a formula knows/);
    expect(problem("[a] ; [b]")).toBe("\";\" cannot be used in a formula.");
    expect(problem("average([a], 3 days)")).toMatch(/Say how long/);
    expect(problem("average([a], 48 hours)")).toMatch(/1 minute to 24 hours/);
    expect(problem("average([a] + 1, today)")).toMatch(/There should be a ","/);
    expect(problem("while(1)")).toMatch(/not something a formula knows/);
    expect(problem(`[a]${" + [a]".repeat(40)}`)).toMatch(/too long/);
    expect(problem("x".repeat(501))).toMatch(/up to 500 letters/);
    expect(problem("total([a],today)+total([b],today)+total([c],today)+total([d],today)+total([e],today)")).toMatch(/look back in time 4 times/);
  });
});

describe("checking a formula", () => {
  const known = facts({ temp: ["number", "°C"], "oven/temp": ["number", "°C"], humidity: ["number", "%"], door: ["boolean", null], note: ["text", null], litres: ["number", "L"] });
  const check = (text: string) => checkFormula(read(text), known);
  it("follows types and units", () => {
    expect(check("([temp] + [oven / temp]) / 2")).toEqual({ ok: true, type: "number", unit: "°C", hints: [] });
    expect(check("[temp] > 30 and [door]")).toMatchObject({ ok: true, type: "boolean", unit: null });
    expect(check("if([door], [temp], 0)")).toMatchObject({ ok: true, type: "number", unit: "°C" });
    expect(check("rate([litres], 10 minutes)")).toMatchObject({ ok: true, unit: "L/h" });
    expect(check("timeon([door], today)")).toMatchObject({ ok: true, type: "number", unit: "min" });
    expect(check("total([litres], today) * 2")).toMatchObject({ ok: true, unit: "L" });
    const mixed = check("[temp] + [humidity]");
    expect(mixed).toMatchObject({ ok: true, unit: null });
    expect(mixed.ok && mixed.hints).toEqual(["This adds °C and %: check that this is meant."]);
  });
  it("refuses what does not fit, and Signals that are not there", () => {
    const why = (text: string) => { const c = check(text); return c.ok ? null : c.problem; };
    expect(why("[nothing] + 1")).toBe("There is no Signal nothing.");
    expect(why("[pump / flow] + 1")).toBe("There is no Signal flow of pump.");
    expect(why("[note] + 1")).toMatch(/not a number or on\/off/);
    expect(why("[door] + 1")).toMatch(/needs a number, and got an on\/off/);
    expect(why("[temp] and [door]")).toMatch(/joins two yes-or-no parts/);
    expect(why("if([temp], 1, 2)")).toMatch(/first part of if must be a yes-or-no/);
    expect(why("if([door], 1, off)")).toMatch(/of one sort/);
    expect(why("timeon([temp], today)")).toMatch(/counts how long a Signal was on/);
    expect(why("average([door], today)")).toMatch(/needs a number/);
    expect(why("round([temp], 9)")).toMatch(/0 to 6/);
    expect(why("1 + 2")).toMatch(/made from other Signals/);
    expect(why("[temp] = [door]")).toMatch(/two of the same/);
  });
  it("refuses a circle and a fourth level", () => {
    const under: Record<string, string[]> = { a: ["b"], b: ["a"], d1: [], d2: ["d1"], d3: ["d2"], d4: ["d3"] };
    const depth = (of: string) => formulaDepth(of, (k) => under[k] ?? [], (k) => k);
    expect(depth("a")).toEqual({ ok: false, problem: "That would go in a circle: a → b → a. A calculated Signal cannot be made from itself." });
    expect(depth("d3")).toEqual({ ok: true, depth: 3 });
    expect(depth("d4")).toMatchObject({ ok: false, problem: expect.stringMatching(/4 calculated Signals deep. 3 is the most/) });
  });
});

describe("a formula in words", () => {
  it("knows the editor's sentences and makes their text again", () => {
    for (const [text, words] of [
      ["([a] + [t / b] + [c]) / 3", "The average of a, b of t and c"],
      ["max([a], [b])", "The biggest of a and b"],
      ["min([a], [b], [c])", "The smallest of a, b and c"],
      ["[a] * 1.8", "a times 1.8"],
      ["[a] - [b]", "a minus b"],
      ["average([a], 10 minutes)", "The average of a over 10 minutes"],
      ["total([a], today)", "The total of a today"],
      ["change([a], 1 hour)", "How much a changed over 1 hour"],
      ["rate([a], 30 minutes)", "How fast a changes in an hour, measured over 30 minutes"],
      ["timeon([a], today)", "How many minutes a was on today"],
    ] as const) {
      const ast = read(text);
      expect(formulaSentence(ast)).toBe(words);
      expect(shapeFormula(formulaShape(ast)!)).toBe(text);
    }
    expect(formulaShape(read("([a] + [b]) / 3"))).toBeNull();
    expect(formulaSentence(read("if([a] > 1, [a], 0)"))).toBe("if([a] > 1, [a], 0)");
  });
});

describe("a day that begins with nothing sent (spec 036)", () => {
  const zone = "Asia/Kolkata";
  const c = { self: "meter", timeZone: zone };
  const msg = (at: string, litres: number, id = at): FormulaInput => ({ thing: "meter", at: Date.parse(at), id, values: { litres } });
  it("writes a total's zero at midnight in the Space's time zone, once", () => {
    const ast = read("total([litres], today)");
    expect(readsToday(ast)).toBe(true);
    expect(readsToday(read("average([litres], 10 minutes)"))).toBe(false);
    let out = stepFormula(ast, null, msg("2026-03-01T10:00:00Z", 5), c);
    out = stepFormula(ast, out.state, msg("2026-03-01T11:00:00Z", 7), c);
    expect(out.value).toBe(12);
    // Midnight in India is 18:30 UTC.
    const midnight = nextMidnight(out.state.at, zone);
    expect(new Date(midnight).toISOString()).toBe("2026-03-01T18:30:00.000Z");
    // Before midnight the clock changes nothing.
    expect(stepFormula(ast, out.state, { thing: "meter", at: midnight - 1000, id: "early", values: {}, tick: true }, c).write).toBe(false);
    const turned = stepFormula(ast, out.state, { thing: "meter", at: midnight, id: "midnight", values: {}, tick: true }, c);
    expect([turned.value, turned.write]).toEqual([0, true]);
    // The clock again, and the same day again: nothing more.
    expect(stepFormula(ast, turned.state, { thing: "meter", at: midnight, id: "midnight", values: {}, tick: true }, c).write).toBe(false);
    expect(stepFormula(ast, turned.state, { thing: "meter", at: midnight + 60_000, id: "later", values: {}, tick: true }, c).write).toBe(false);
    // The new day counts from zero.
    expect(stepFormula(ast, turned.state, msg("2026-03-01T19:00:00Z", 3), c).value).toBe(3);
    // A formula that has heard nothing is not moved by the clock.
    expect(stepFormula(ast, null, { thing: "meter", at: midnight, id: "midnight", values: {}, tick: true }, c)).toMatchObject({ value: null, write: false });
  });
  it("finds the next midnight across a change of the clocks", () => {
    // Berlin, Mar 29, 2026: the day is 23 hours long.
    const start = startOfDay(Date.parse("2026-03-29T10:00:00Z"), "Europe/Berlin");
    expect(nextMidnight(start + 3_600_000, "Europe/Berlin") - start).toBe(23 * 3_600_000);
  });
});

describe("an average weighted by time (spec 036)", () => {
  const c = { self: "tank", timeZone: "UTC" };
  const at = (min: number, level: number): FormulaInput => ({ thing: "tank", at: T0 + min * MIN, id: `w${min}`, values: { level } });
  it("counts each value for as long as it lasted, over minutes and over today", () => {
    // 10 for 9 minutes, then 100 for 1 minute: 19 over time, where the plain average says 55.
    const inputs = [at(0, 10), at(9, 100), at(10, 100)];
    expect(replayFormula(read("average([level], 30 minutes)"), inputs.slice(0, 2), c).at(-1)!.value).toBe(55);
    expect(replayFormula(read("timeaverage([level], 30 minutes)"), inputs, c).map((p) => p.value)).toEqual([10, 19]);
    expect(replayFormula(read("timeaverage([level], today)"), inputs, c).map((p) => p.value)).toEqual([10, 19]);
    // What held before the window began counts from its start: 10 until minute 9, then 100, seen at minute 12 over 5 minutes.
    expect(replayFormula(read("timeaverage([level], 5 minutes)"), [at(0, 10), at(9, 100), at(12, 100)], c).at(-1)!.value).toBe(64);
    expect(formulaSentence(read("timeaverage([level], today)"))).toBe("The average of level today, each value counted for as long as it lasted");
    expect(checkFormula(read("timeaverage([door], today)"), facts({ door: ["boolean", null] }))).toMatchObject({ ok: false });
    expect(checkFormula(read("timeaverage([level], today)"), facts({ level: ["number", "cm"] }))).toMatchObject({ ok: true, type: "number", unit: "cm" });
  });
  it("carries yesterday's last value into today from midnight", () => {
    const day = Date.UTC(2026, 5, 11);
    const inputs: FormulaInput[] = [
      { thing: "tank", at: day - 60 * MIN, id: "y", values: { level: 10 } },
      { thing: "tank", at: day + 60 * MIN, id: "t", values: { level: 30 } },
      { thing: "tank", at: day + 120 * MIN, id: "u", values: { level: 30 } },
    ];
    // 10 for the first hour of the day, 30 for the second.
    expect(replayFormula(read("timeaverage([level], today)"), inputs, c).at(-1)!.value).toBe(20);
  });
});

describe("a zone that is renamed (spec 036)", () => {
  it("takes the formulas that ask about it along, and leaves the others", () => {
    const next = renameZoneIn(read("if(inzone([Depot]) and inzone([van / depot]), [speed] * 2, 0) + [depot]"), "depot", "Main yard");
    expect(next && formulaText(next)).toBe("if(inzone([Main yard]) and inzone([van / Main yard]), [speed] * 2, 0) + [depot]");
    expect(renameZoneIn(read("inzone([Field]) and [depot] > 1"), "Depot", "Yard")).toBeNull();
  });
});

describe("working a formula out", () => {
  const run = (text: string, inputs: FormulaInput[], zone = "UTC") => replayFormula(read(text), inputs, { ...ctx, timeZone: zone }).map((p) => p.value);

  it("writes when every Signal has a value, on each change, and not the same value twice", () => {
    const text = "([level] + [tank-2 / level] + [tank-2 / spare]) / 3";
    expect(run(text, [
      msg("tank-1", T0, { level: 30 }),
      msg("tank-2", T0 + 1, { level: 60 }),
      msg("tank-2", T0 + 2, { spare: 90 }),
      msg("tank-2", T0 + 3, { spare: 90, other: 1 }),
      msg("tank-3", T0 + 4, { level: 5 }),
      msg("tank-1", T0 + 5, { level: 0 }),
    ])).toEqual([60, 50]);
  });
  it("is safe to repeat: the same message again, or an older one, writes nothing", () => {
    const ast = read("[level] * 2");
    const first = msg("tank-1", T0, { level: 1 });
    const second = msg("tank-1", T0 + 10, { level: 2 });
    let state: FormulaState | null = null;
    const seen: (number | boolean | null)[] = [];
    for (const input of [first, first, second, first, second, { ...second, id: "other", values: { level: 3 } }]) {
      const out = stepFormula(ast, state, input, ctx);
      state = out.state;
      if (out.write) seen.push(out.value);
    }
    expect(seen).toEqual([2, 4, 6]);
  });
  it("does arithmetic, comparisons, if, min, max, abs and round, and gives nothing for a division by zero", () => {
    const one = (text: string, values: Record<string, number | boolean>) => run(text, [msg("tank-1", T0, values)])[0];
    expect(one("round([a] / 3, 2)", { a: 10 })).toBe(3.33);
    expect(one("abs([a] - 10) + min([a], 2) + max([a], 2)", { a: 4 })).toBe(12);
    expect(one("if([a] >= 4 and [on] = on, [a], 0 - 1)", { a: 4, on: true })).toBe(4);
    expect(one("if([a] > 4 or [on], 1, 0)", { a: 4, on: false })).toBe(0);
    expect(one("[a] != 4", { a: 4 })).toBe(false);
    expect(one("[a] / ([a] - 4)", { a: 4 })).toBeUndefined();
    expect(one("0.1 + [a]", { a: 0.2 })).toBe(0.3);
  });
  it("averages, totals, changes and rates over minutes", () => {
    const sent = [10, 20, 60, 30].map((level, i) => msg("tank-1", T0 + i * 4 * MIN, { level }));
    // At 12 minutes the window of 10 holds the values of 4, 8 and 12 minutes.
    expect(run("average([level], 10 minutes)", sent)).toEqual([10, 15, 30, 110 / 3].map((v) => Math.round(v * 1e6) / 1e6));
    expect(run("total([level], 10 minutes)", sent)).toEqual([10, 30, 90, 110]);
    // Change: from the value just before the window (10, at 0 minutes) to the newest.
    expect(run("change([level], 10 minutes)", sent)).toEqual([0, 10, 50, 20]);
    expect(run("rate([level], 1 hour)", sent)).toEqual([150, 375, 100]);
  });
  it("counts the minutes a Signal was on, over a time and today", () => {
    const sent = [[0, true], [5, false], [8, true], [20, true], [30, false]].map(([m, on]) => msg("tank-1", T0 + (m as number) * MIN, { on: on as boolean }));
    expect(run("timeon([on], today)", sent)).toEqual([0, 5, 17, 27]);
    // Over 10 minutes: at 8 still the 5 of before; at 20 it was on the whole window (on since 8), and at 30 too.
    expect(run("timeon([on], 10 minutes)", sent)).toEqual([0, 5, 10]);
  });
  it("starts \"today\" again at midnight in the time zone", () => {
    expect(dayOf(Date.UTC(2026, 5, 10, 18, 29), "Asia/Kolkata")).toBe("2026-06-10");
    expect(dayOf(Date.UTC(2026, 5, 10, 18, 30), "Asia/Kolkata")).toBe("2026-06-11");
    expect(startOfDay(Date.UTC(2026, 5, 10, 20, 0), "Asia/Kolkata")).toBe(Date.UTC(2026, 5, 10, 18, 30));
    // The clocks go forward in New York on March 8, 2026, and back on November 1: midnight is still midnight.
    expect(startOfDay(Date.UTC(2026, 2, 8, 15, 0), "America/New_York")).toBe(Date.UTC(2026, 2, 8, 5, 0));
    expect(startOfDay(Date.UTC(2026, 10, 1, 15, 0), "America/New_York")).toBe(Date.UTC(2026, 10, 1, 4, 0));
    expect([isTimeZone("Asia/Kolkata"), isTimeZone("Mars/Base")]).toEqual([true, false]);
    // Midnight in India is 18:30 UTC.
    const at = (h: number, m: number) => Date.UTC(2026, 5, 10, h, m);
    const sent = [msg("tank-1", at(18, 0), { litres: 5 }), msg("tank-1", at(18, 20), { litres: 7 }), msg("tank-1", at(18, 40), { litres: 2 }), msg("tank-1", at(19, 0), { litres: 4 })];
    expect(run("total([litres], today)", sent, "Asia/Kolkata")).toEqual([5, 12, 2, 6]);
    expect(run("total([litres], today)", sent, "UTC")).toEqual([5, 12, 14, 18]);
    // A counter: today's change starts from the last value of yesterday.
    expect(run("change([litres], today)", [msg("tank-1", at(18, 0), { litres: 100 }), msg("tank-1", at(18, 20), { litres: 130 }), msg("tank-1", at(18, 40), { litres: 135 }), msg("tank-1", at(19, 0), { litres: 150 })], "Asia/Kolkata")).toEqual([0, 30, 5, 20]);
    // On over midnight: counted from midnight.
    expect(run("timeon([on], today)", [msg("tank-1", at(18, 0), { on: true }), msg("tank-1", at(18, 40), { on: true }), msg("tank-1", at(18, 50), { on: false })], "Asia/Kolkata")).toEqual([0, 10, 20]);
  });
  it("lets the oldest go when a window holds more than a thousand values", () => {
    const sent = Array.from({ length: 1200 }, (_, i) => msg("tank-1", T0 + i * 100, { level: i }));
    const all = run("total([level], 10 minutes)", sent);
    expect(all[all.length - 1]).toBe(Array.from({ length: 1000 }, (_, i) => 200 + i).reduce((a, b) => a + b, 0));
  });
});
