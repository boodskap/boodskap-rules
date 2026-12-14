// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { nextSun } from "./sun.js";
import { isTimeZone, secondsIntoDay, startOfDay } from "./formula.js";

/**
 * The "When" half of a Rule. It is data, described here once: `ConditionSchema` says what a
 * condition may be, `conditionSentence` reads one aloud, and `stepRule` decides when a Rule fires.
 * The same `stepRule` runs live and over stored values ("Try it on the last 24 hours"), so both
 * always agree. What a Rule then does (its actions) is not here: `stepRule` never looks at it.
 * Nothing here needs Node.
 */
const ThingName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/);
const WEEK = 7 * 86_400;

export const RULE_OPS = ["over", "under", "equal", "not_equal", "changes"] as const;
export type RuleOp = (typeof RULE_OPS)[number];
export type RuleValue = number | boolean | string;

export const ConditionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("signal"),
    thing: ThingName.optional().describe("The Thing that sends it. Left out: any Thing of the Space, each judged by itself."),
    signal: z.string().min(1).max(200).describe("The Signal to watch, by the name it is sent under."),
    op: z.enum(RULE_OPS).describe("over, under: numbers. equal, not_equal: any value. changes: every time the value is different from the one before."),
    value: z.union([z.number(), z.boolean(), z.string().max(256)]).optional().describe("What to compare with. Not for changes."),
    forSeconds: z.number().int().min(0).max(WEEK).optional().describe("Only when it stays so this long."),
  }),
  z.object({
    kind: z.literal("zone"),
    thing: ThingName.optional().describe("The Thing that moves. Left out: any Thing of the Space (or of the Rule's kind or group), each judged by itself."),
    zone: z.string().uuid().describe("The zone, by its id."),
    event: z.enum(["enters", "leaves"]).describe("enters: it was outside and is now inside. leaves: it was inside and is now outside. A Thing first seen on one side has not crossed."),
    forSeconds: z.number().int().min(0).max(WEEK).optional().describe("Only when it stays there this long."),
  }),
  z.object({
    kind: z.literal("silent"),
    thing: ThingName.optional().describe("The Thing that goes quiet. Left out (only with a zone): any Thing in that zone, each judged by itself."),
    zone: z.string().uuid().optional().describe("Only while the newest place the Thing sent is in this zone, by its id: \"a Thing in this zone stopped sending\"."),
    forSeconds: z.number().int().min(1).max(WEEK).describe("The Thing has sent nothing for this long."),
  }),
  z.object({ kind: z.literal("back"), thing: ThingName, afterSeconds: z.number().int().min(1).max(WEEK).default(300).describe("The Thing sends again after being quiet at least this long.") }),
  z.object({
    kind: z.literal("daily"),
    at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe("The time of day, as 07:30."),
    offsetMinutes: z.number().int().min(-840).max(840).optional().describe("A clock of its own: how far it is from UTC, in minutes (India: 330). Left out: the time zone."),
    timeZone: z.string().max(64).refine(isTimeZone, "That is not a time zone. Use one like Asia/Kolkata.").optional().describe("A time zone of its own, like Asia/Kolkata. Left out, and no offsetMinutes: the Space's time zone, which also follows summer time."),
  }),
  z.object({ kind: z.literal("every"), minutes: z.number().int().min(1).max(10_080) }),
  z.object({
    kind: z.literal("sun"),
    event: z.enum(["sunrise", "sunset"]),
    offsetMinutes: z.number().int().min(-720).max(720).default(0).describe("Minutes after it. Before it: a number under 0 (-15 is a quarter of an hour before)."),
    thing: ThingName.optional().describe("Where this Thing is (the newest place it sent). Left out: where the Space is."),
    lat: z.number().min(-90).max(90).optional().describe("A place of its own, with lon. Left out: the Thing's place, or the Space's."),
    lon: z.number().min(-180).max(180).optional(),
  }),
  z.object({ kind: z.literal("scene") }).describe("Someone runs it: from a button, the phone, the API or another Rule. A Rule with this condition is a scene, and has no other condition."),
]);
export type Condition = z.infer<typeof ConditionSchema>;

/** Conditions that are a moment, not a state: the Rule fires each time one happens. A Rule has at most one. */
export const isMoment = (c: Condition): boolean => c.kind === "back" || c.kind === "daily" || c.kind === "every" || c.kind === "sun" || c.kind === "scene" || (c.kind === "signal" && c.op === "changes");

/** The parts of a Rule that say when: whoever adds actions builds a Rule's schema from these. */
export const WhenSchema = z.array(ConditionSchema).min(1).max(5).describe("One condition, or several that must all be so.");
export const AndBackSchema = z.boolean().optional().describe("Also do the same when it is back to normal.");
export const AmongSchema = z
  .object({
    kind: z.string().uuid().optional().describe("Every Thing of this kind."), group: z.string().uuid().optional().describe("Every Thing of this group."),
    place: ThingName.optional().describe("Every Thing inside this Thing, however deep (spec 068)."),
  })
  .refine((a) => [a.kind, a.group, a.place].filter((x) => x !== undefined).length === 1, "Name a kind, a group or a place, one of the three.")
  .optional()
  .describe("For a Rule about \"any Thing\": only the Things of one kind, or of one group. Each is judged by itself, and what fires names the Thing.");
/** A Rule as far as `stepRule` reads it. A Rule with actions is one of these with more. */
export type RuleConditions = { when: Condition[]; andBack?: boolean | undefined; among?: z.infer<typeof AmongSchema> };

/** What is wrong with a Rule's conditions, each said with where it is. */
export function checkConditions(rule: RuleConditions, issue: (path: (string | number)[], message: string) => void): void {
  const say = (i: number, field: string, message: string) => issue(["when", i, field], message);
  rule.when.forEach((c, i) => {
    if (c.kind !== "signal") return;
    if (c.op === "changes") {
      if (c.value !== undefined) say(i, "value", "\"changes\" has nothing to compare with.");
      if (c.forSeconds) say(i, "forSeconds", "\"changes\" is a moment: it cannot last.");
    } else if (c.value === undefined) say(i, "value", "Say what to compare with.");
    else if ((c.op === "over" || c.op === "under") && typeof c.value !== "number") say(i, "value", "Over and under compare numbers.");
  });
  if (rule.when.filter(isMoment).length > 1) say(0, "kind", "A Rule can wait for one moment only (a change, a Thing coming back, or a time). Make a second Rule for the other.");
  // "Any Thing" is judged Thing by Thing, so it cannot be mixed with conditions about one named Thing.
  rule.when.forEach((c, i) => {
    if (c.kind === "silent" && c.thing === undefined && c.zone === undefined) say(i, "thing", "Say which Thing, or in which zone.");
  });
  const any = rule.when.some((c) => (c.kind === "signal" || c.kind === "zone" || c.kind === "silent") && c.thing === undefined);
  if (any && rule.when.some((c) => ((c.kind === "signal" || c.kind === "zone" || c.kind === "silent") && c.thing !== undefined) || c.kind === "back")) {
    say(0, "thing", "Name the Thing in every condition, or in none.");
  }
  if (rule.among && !any) issue(["among"], "A Rule for a kind or a group judges each Thing by itself: leave the Thing out of its conditions.");
  if (rule.when.some((c) => c.kind === "scene") && rule.when.length > 1) say(0, "kind", "A scene is run by someone: it has no other condition.");
  rule.when.forEach((c, i) => {
    if (c.kind === "sun" && (c.lat === undefined) !== (c.lon === undefined)) say(i, "lat", "A place is both lat and lon.");
  });
  if (rule.andBack && rule.when.some(isMoment)) issue(["andBack"], "A moment has no \"back to normal\".");
}
/** A Rule's conditions alone, checked: what `stepRule` needs and nothing of what the Rule then does. */
export const RuleConditionsSchema = z
  .object({ when: WhenSchema, andBack: AndBackSchema, among: AmongSchema })
  .superRefine((rule, ctx) => checkConditions(rule, (path, message) => ctx.addIssue({ code: "custom", path, message })));

/** A scene: a Rule that fires only when someone runs it. */
export const isScene = (rule: { when: readonly { kind: string }[] }): boolean => rule.when.some((c) => c.kind === "scene");

/** True when the Rule judges each Thing by itself (its Signal conditions name no Thing). */
export const perThing = (rule: RuleConditions): boolean => rule.when.some((c) => (c.kind === "signal" || c.kind === "zone" || c.kind === "silent") && c.thing === undefined);
/** The zones a Rule asks about: crossing one, or going quiet in one. */
export const ruleZones = (rule: { when: readonly Condition[] }): string[] => [...new Set(rule.when.flatMap((c) => (c.kind === "zone" || (c.kind === "silent" && c.zone !== undefined) ? [c.zone!] : [])))];
/**
 * The name under which "is it in this zone" reaches a Rule: the engine tries each place a Thing sends
 * against the zone and hands the answer over as a value of this name. No Thing can send a Signal of it.
 */
export const zoneSignal = (zoneId: string): string => `~zone:${zoneId}`;
/** The Signal names a Rule listens to, and the Things whose messages matter to it (null: any Thing). */
export function ruleListensTo(rule: RuleConditions): { signals: string[]; things: string[] | null } {
  const signals = new Set<string>();
  const things = new Set<string>();
  for (const c of rule.when) {
    if (c.kind === "signal") signals.add(c.signal);
    if (c.kind === "zone") signals.add(zoneSignal(c.zone));
    if (c.kind === "silent" && c.zone !== undefined) signals.add(zoneSignal(c.zone));
    if ("thing" in c && c.thing !== undefined) things.add(c.thing);
  }
  return { signals: [...signals], things: perThing(rule) ? null : [...things] };
}

// ---------- Reading a Rule aloud ----------

export function durationWords(seconds: number): string {
  const units: [number, string][] = [[86_400, "day"], [3_600, "hour"], [60, "minute"], [1, "second"]];
  for (const [size, word] of units) {
    if (seconds >= size && seconds % size === 0) return `${seconds / size} ${word}${seconds / size === 1 ? "" : "s"}`;
  }
  return `${seconds} seconds`;
}
const OP_WORDS: Record<RuleOp, string> = { over: "is over", under: "is under", equal: "is", not_equal: "is not", changes: "changes" };
export const valueWords = (v: RuleValue) => (typeof v === "boolean" ? (v ? "on" : "off") : typeof v === "string" ? `"${v}"` : String(v));
export type RuleNames = {
  thing?(name: string): string; signal?(thing: string | undefined, name: string): string; person?(id: string): string;
  /** The name of a kind, or of a group, that a Rule is for. */
  kind?(id: string): string; group?(id: string): string;
  zone?(id: string): string;
  /** The name of a scene, by its id. */
  scene?(id: string): string;
  /** The name of a WhatsApp contact, by its id. */
  contact?(id: string): string;
};
/** "any Thing", "any Soil sensor", "any Thing in North". */
export function anyWords(among: RuleConditions["among"], names: RuleNames = {}): string {
  if (among?.kind) return `any ${names.kind?.(among.kind) ?? "Thing of that kind"}`;
  if (among?.group) return `any Thing in ${names.group?.(among.group) ?? "that group"}`;
  if (among?.place) return `any Thing inside ${names.thing?.(among.place) ?? among.place}`;
  return "any Thing";
}

export function conditionSentence(c: Condition, names: RuleNames = {}, among?: RuleConditions["among"]): string {
  const thing = (name: string) => names.thing?.(name) ?? name;
  if (c.kind === "silent") {
    if (c.zone === undefined) return `${thing(c.thing!)} sends nothing for ${durationWords(c.forSeconds)}`;
    const where = names.zone?.(c.zone) ?? "the zone";
    const who = c.thing === undefined ? `${anyWords(among, names)} in ${where}` : `${thing(c.thing)}, in ${where},`;
    return `${who} sends nothing for ${durationWords(c.forSeconds)}`;
  }
  if (c.kind === "back") return `${thing(c.thing)} sends again`;
  if (c.kind === "zone") {
    const who = c.thing === undefined ? anyWords(among, names) : thing(c.thing);
    const stays = c.forSeconds ? ` and stays ${c.event === "enters" ? "there" : "away"} for ${durationWords(c.forSeconds)}` : "";
    return `${who} ${c.event} ${names.zone?.(c.zone) ?? "the zone"}${stays}`;
  }
  if (c.kind === "daily") return `it is ${c.at}`;
  if (c.kind === "scene") return "someone runs it";
  if (c.kind === "sun") {
    const away = Math.abs(c.offsetMinutes);
    const moment = c.offsetMinutes === 0 ? c.event : `${away === 1 ? "1 minute" : durationWords(away * 60)} ${c.offsetMinutes < 0 ? "before" : "after"} ${c.event}`;
    return `it is ${moment}${c.thing !== undefined ? ` where ${thing(c.thing)} is` : ""}`;
  }
  if (c.kind === "every") return `${c.minutes === 1 ? "a minute" : durationWords(c.minutes * 60)} ${c.minutes === 1 ? "has" : "have"} passed`;
  const signal = names.signal?.(c.thing, c.signal) ?? c.signal;
  const of = c.thing === undefined ? `${signal} of ${anyWords(among, names)}` : `${signal} of ${thing(c.thing)}`;
  if (c.op === "changes") return `${of} changes`;
  return `${of} ${OP_WORDS[c.op]} ${valueWords(c.value!)}${c.forSeconds ? ` for ${durationWords(c.forSeconds)}` : ""}`;
}
// ---------- Deciding when a Rule fires ----------

/**
 * What is remembered about one Rule between inputs (for a Rule that judges each Thing by itself: one of
 * these per Thing). Small, plain JSON: it lives in Valkey and survives a restart.
 */
export type RuleState = {
  /** One per condition, in order. `t`: is it so. `since`: since when (ms). `at`, `id`: the value that last changed that (for "changes": the newest value, `v`). */
  c: { t: boolean; since: number | null; v?: RuleValue; at?: number; id?: string }[];
  /** The Rule is "on": it fired and has not been back to normal since. */
  fired: boolean;
  /** When each Thing the Rule cares about last sent (ms). */
  seen: Record<string, number>;
  /** The next time of a daily or every condition (ms). */
  next: number | null;
};

export type RuleInput =
  /** A Thing sent a value of a Signal. `id` is the message's id: the same message twice changes nothing. */
  | { type: "value"; thing: string; signal: string; value: RuleValue; at: number; id: string }
  /** A Thing sent something (whatever it was). */
  | { type: "seen"; thing: string; at: number }
  /** Time passed. */
  | { type: "tick"; at: number };

export type RuleFire = {
  /** fired: the condition became so. back: it is back to normal (only with andBack). */
  kind: "fired" | "back";
  /** The moment it became so: not when it was noticed. The same inputs always give the same moment. */
  at: number;
  /** The Thing it was about, for a Rule that judges each Thing by itself. */
  thing: string | null;
};

const compare = (c: Extract<Condition, { kind: "signal" }>, value: RuleValue): boolean => {
  if (c.op === "over") return typeof value === "number" && value > (c.value as number);
  if (c.op === "under") return typeof value === "number" && value < (c.value as number);
  if (c.op === "equal") return value === c.value;
  if (c.op === "not_equal") return value !== c.value;
  return false;
};

/**
 * True when showing this value to the Rule would change nothing: `stepRule` would hand back the same
 * state and fire nothing. Cheap, and never wrong when it says true (it may say false when nothing would
 * happen). A Space with a thousand Rules asks this a thousand times for every value.
 */
export function ruleIgnores(rule: RuleConditions, state: RuleState, input: RuleInput, scope: string | null = null): boolean {
  if (input.type !== "value") return false;
  let allSo = true;
  for (let i = 0; i < rule.when.length; i++) {
    const c = rule.when[i]!;
    // Only Rules made of plain comparisons: the others also watch the clock.
    if (c.kind !== "signal" || c.op === "changes") return false;
    const s = state.c[i];
    if (!s) return false;
    if (input.signal === c.signal && input.thing === (c.thing ?? scope) && compare(c, input.value) !== s.t) return false;
    if (!s.t) allSo = false;
  }
  // All so and not fired yet: a duration is running, and this moment may be its end.
  return !allSo || state.fired;
}

/** The next time a daily or every condition happens, strictly after `after`. */
export function nextMoment(c: Extract<Condition, { kind: "daily" | "every" }>, after: number): number;
export function nextMoment(c: Extract<Condition, { kind: "daily" | "every" | "sun" }>, after: number): number | null;
export function nextMoment(c: Extract<Condition, { kind: "daily" | "every" | "sun" }>, after: number): number | null {
  // Where the sun is looked at is filled in by the engine (the Thing's place, or the Space's). Not known: never.
  if (c.kind === "sun") return c.lat === undefined || c.lon === undefined ? null : nextSun(c.event, c.offsetMinutes, c.lat, c.lon, after);
  if (c.kind === "every") {
    const step = c.minutes * 60_000;
    return (Math.floor(after / step) + 1) * step;
  }
  const [h, m] = c.at.split(":").map(Number) as [number, number];
  if (c.offsetMinutes === undefined) {
    // By the clock of a time zone (the Rule's own, or the Space's, filled in by the engine): right
    // also on the days the clocks change.
    const zone = c.timeZone ?? "UTC";
    const wanted = h * 3600 + m * 60;
    let start = startOfDay(after, zone);
    for (let i = 0; i < 3; i++) {
      let at = start + wanted * 1000;
      const shown = secondsIntoDay(at, zone);
      if (shown !== wanted && Math.abs(shown - wanted) <= 7200) at += (wanted - shown) * 1000;
      if (at > after) return at;
      // A day is 23 to 25 hours long: 30 hours on is always the next one.
      start = startOfDay(start + 30 * 3_600_000, zone);
    }
  }
  const offset = c.offsetMinutes ?? 0;
  const day = 86_400_000;
  // The person's midnight, in UTC milliseconds.
  const local = after + offset * 60_000;
  let at = Math.floor(local / day) * day + (h * 60 + m) * 60_000 - offset * 60_000;
  while (at <= after) at += day;
  return at;
}

const placeKey = (c: { lat?: number | undefined; lon?: number | undefined }): string => `${c.lat},${c.lon}`;
/** How often a Rule that follows the sun where a Thing is looks again at where that is. */
const SUN_LOOKS_AGAIN_MS = 30 * 60_000;

export function newRuleState(rule: RuleConditions, now: number): RuleState {
  const moment = rule.when.find((c) => c.kind === "daily" || c.kind === "every" || c.kind === "sun") as Extract<Condition, { kind: "daily" | "every" | "sun" }> | undefined;
  const seen: Record<string, number> = {};
  // A Thing that has been quiet since before the Rule existed is counted as quiet from now.
  // (Quiet in a zone keeps its own clock, in the condition: it runs only while the Thing is there.)
  for (const c of rule.when) if ((c.kind === "silent" && c.zone === undefined && c.thing !== undefined) || c.kind === "back") seen[c.thing!] = now;
  // A condition that follows the sun remembers the place its next time was worked out for (`v`).
  return { c: rule.when.map((c) => ({ t: false, since: null, ...(c.kind === "sun" && c.lat !== undefined ? { v: placeKey(c) } : {}) })), fired: false, seen, next: moment ? nextMoment(moment, now) : null };
}

/**
 * One input, one step. Pure: the same Rule, state and input always give the same answer, so an input
 * that is delivered twice fires nothing twice. Returns the new state, what fired (at most one thing),
 * and `due`: the next time a "tick" is needed even if nothing arrives (a duration ends, a Thing has
 * been quiet long enough, a time comes).
 *
 * @param scope For a Rule that judges each Thing by itself: the Thing this state is about. Else null.
 */
export function stepRule(rule: RuleConditions, before: RuleState | null, input: RuleInput, scope: string | null = null): { state: RuleState; fire: RuleFire | null; due: number | null } {
  const now = input.at;
  const state: RuleState = before
    ? { c: rule.when.map((_, i) => ({ ...(before.c[i] ?? { t: false, since: null }) })), fired: before.fired, seen: { ...before.seen }, next: before.next }
    : newRuleState(rule, now);
  let moment: number | null = null;

  rule.when.forEach((c, i) => {
    const s = state.c[i]!;
    if (c.kind === "signal") {
      if (input.type !== "value" || input.signal !== c.signal || input.thing !== (c.thing ?? scope)) return;
      // Older than what was already judged, or the very same message again: nothing new.
      if (s.at !== undefined && (input.at < s.at || (input.at === s.at && input.id === s.id))) return;
      if (c.op === "changes") {
        if (s.v !== undefined && s.v !== input.value) moment = input.at;
        s.v = input.value;
        s.at = input.at;
        s.id = input.id;
      } else {
        // Only a value that changes the answer is remembered: every value since then gave the same
        // answer, so one of them arriving again changes nothing, and a Rule that hears a thousand
        // values an hour and fires once a day is written down once a day.
        const so = compare(c, input.value);
        if (so !== s.t) {
          s.t = so;
          s.since = so ? input.at : null;
          s.at = input.at;
          s.id = input.id;
        }
      }
    } else if (c.kind === "zone") {
      if (input.type !== "value" || input.signal !== zoneSignal(c.zone) || input.thing !== (c.thing ?? scope) || typeof input.value !== "boolean") return;
      if (s.at !== undefined && (input.at < s.at || (input.at === s.at && input.id === s.id))) return;
      // `v`: which side it was seen on last. It is so once it has crossed to the side asked for:
      // a Thing first seen inside has not entered, and one first seen outside has not left.
      if (s.v === undefined) {
        s.v = input.value;
        s.at = input.at;
        s.id = input.id;
      } else if (input.value !== s.v) {
        s.v = input.value;
        s.t = input.value === (c.event === "enters");
        s.since = s.t ? input.at : null;
        s.at = input.at;
        s.id = input.id;
      }
    } else if (c.kind === "silent" && c.zone !== undefined) {
      // Quiet in a zone. `v`: is the Thing in it (the newest place it sent). `at`: when it was last
      // heard while there, which is where its silence is counted from. A Thing that is elsewhere
      // changes nothing here, so nothing is written down for it.
      if (input.type === "tick" || input.thing !== (c.thing ?? scope)) return;
      if (input.type === "value" && input.signal === zoneSignal(c.zone) && typeof input.value === "boolean") {
        if (s.at !== undefined && input.at < s.at) return;
        if (input.value !== s.v) s.v = input.value;
        if (input.value) s.at = input.at;
      } else if (s.v === true && input.at > (s.at ?? 0)) s.at = input.at;
    } else if (c.kind === "back") {
      if (input.type === "tick" || input.thing !== c.thing) return;
      const last = state.seen[c.thing];
      if (last !== undefined && input.at - last >= c.afterSeconds * 1000) moment = input.at;
    }
  });

  // Who sent, and when: after "back" has looked at how long it had been.
  if (input.type !== "tick" && input.thing in state.seen && input.at > state.seen[input.thing]!) state.seen[input.thing] = input.at;

  rule.when.forEach((c, i) => {
    const s = state.c[i]!;
    if (c.kind === "silent") {
      const last = c.zone !== undefined ? (s.at ?? now) : (state.seen[c.thing!] ?? now);
      const so = (c.zone === undefined || s.v === true) && now - last >= c.forSeconds * 1000;
      if (so !== s.t) {
        s.t = so;
        s.since = so ? last + c.forSeconds * 1000 : null;
      }
    } else if ((c.kind === "daily" || c.kind === "every" || c.kind === "sun") && state.next !== null && now >= state.next) {
      moment = state.next;
      // The next one after now: times missed while nothing ran are not made up for.
      state.next = nextMoment(c, now);
      if (c.kind === "sun") {
        s.at = moment;
        if (c.lat !== undefined) s.v = placeKey(c);
      }
    } else if (c.kind === "sun" && state.next === null) {
      // The place was not known when the Rule started (a Thing that had not said where it is).
      state.next = nextMoment(c, now);
      if (c.lat !== undefined) s.v = placeKey(c);
    } else if (c.kind === "sun" && c.lat !== undefined && s.v !== placeKey(c)) {
      // The place moved (the Thing it follows is somewhere else now): the next time is worked out
      // again for where it is. Not a second time for the same sunrise or sunset: one that would
      // come within half a day of the last is passed over.
      if (s.v !== undefined) {
        let next = nextMoment(c, now);
        if (next !== null && s.at !== undefined && next - s.at < 12 * 3_600_000) next = nextMoment(c, next);
        state.next = next;
      }
      s.v = placeKey(c);
    }
  });

  // A state condition holds once it has been so for as long as it must.
  const holdsAt = (c: Condition, i: number): number | null => {
    const s = state.c[i]!;
    if ((c.kind === "signal" && c.op !== "changes") || c.kind === "zone") return s.t && s.since !== null ? s.since + (c.forSeconds ?? 0) * 1000 : null;
    if (c.kind === "silent") return s.t ? s.since : null;
    return -Infinity;
  };
  const times = rule.when.map(holdsAt);
  const allSo = times.every((t) => t !== null);
  const heldAt = allSo ? Math.max(...(times as number[])) : null;
  const holds = heldAt !== null && heldAt <= now;
  const hasMoment = rule.when.some(isMoment);

  let fire: RuleFire | null = null;
  if (hasMoment) {
    if (moment !== null && holds) fire = { kind: "fired", at: moment, thing: scope };
  } else if (holds && !state.fired) {
    state.fired = true;
    fire = { kind: "fired", at: heldAt!, thing: scope };
  } else if (!allSo && state.fired) {
    state.fired = false;
    if (rule.andBack) fire = { kind: "back", at: now, thing: scope };
  }

  // When to look again without being told.
  const dues: number[] = [];
  if (!hasMoment && allSo && !holds) dues.push(heldAt!);
  rule.when.forEach((c, i) => {
    if (c.kind !== "silent" || state.c[i]!.t) return;
    if (c.zone === undefined) dues.push((state.seen[c.thing!] ?? now) + c.forSeconds * 1000);
    else if (state.c[i]!.v === true) dues.push((state.c[i]!.at ?? now) + c.forSeconds * 1000);
  });
  if (state.next !== null) dues.push(state.next);
  // Following a Thing: look again in a while, it may have moved.
  if (state.next !== null && rule.when.some((c) => c.kind === "sun" && c.thing !== undefined)) dues.push(now + SUN_LOOKS_AGAIN_MS);
  // The sun, and nobody has said where: look again in a while, the place may be known by then.
  else if (rule.when.some((c) => c.kind === "sun")) dues.push(now + 10 * 60_000);
  return { state, fire, due: dues.length > 0 ? Math.min(...dues) : null };
}

/**
 * Run a Rule over inputs in the order they happened, looking at the clock whenever the Rule asks to
 * (`due`), up to `until`. This is "Try it on the last 24 hours", and the reference for the live runner:
 * both must name the same moments.
 */
export function replayRule(rule: RuleConditions, inputs: readonly Exclude<RuleInput, { type: "tick" }>[], from: number, until: number): RuleFire[] {
  const replay = ruleReplay(rule, from);
  for (const input of [...inputs].sort((a, b) => a.at - b.at)) if (input.at <= until) replay.feed(input);
  return replay.end(until);
}

/**
 * The same, a piece at a time: `feed` each input in the order it happened, then `end`. So a long
 * stretch can be read in pages and never held whole (spec 039).
 */
export function ruleReplay(rule: RuleConditions, from: number): { feed(input: Exclude<RuleInput, { type: "tick" }>): void; end(until: number): RuleFire[] } {
  const fires: RuleFire[] = [];
  const states = new Map<string, { state: RuleState; due: number | null }>();
  const each = perThing(rule);
  const run = (scope: string | null, input: RuleInput) => {
    const key = scope ?? "";
    const was = states.get(key) ?? { state: newRuleState(rule, from), due: null };
    const next = stepRule(rule, was.state, input, scope);
    states.set(key, { state: next.state, due: next.due });
    if (next.fire) fires.push(next.fire);
  };
  const catchUp = (to: number) => {
    for (;;) {
      let soonest: [string, number] | null = null;
      for (const [key, s] of states) if (s.due !== null && s.due <= to && (soonest === null || s.due < soonest[1])) soonest = [key, s.due];
      if (!soonest) return;
      run(each ? soonest[0] : null, { type: "tick", at: soonest[1] });
    }
  };
  if (!each) run(null, { type: "tick", at: from });
  return {
    feed(input) {
      if (input.at < from) return;
      catchUp(input.at - 1);
      run(each ? input.thing : null, input);
    },
    end(until) {
      catchUp(until);
      return fires.sort((a, b) => a.at - b.at);
    },
  };
}
