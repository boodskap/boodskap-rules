// SPDX-License-Identifier: Apache-2.0
/**
 * Calculated Signals (spec 026): the formula language, described once. A formula is a line of text
 * ("([tank-1 / level] + [tank-2 / level]) / 2", "total([litres], today)"); here it is read, checked,
 * said in words, and worked out, value by value. Nothing here needs Node: the browser imports it as
 * `@boodskap/core/formula`. There are no loops and nothing but numbers and on/off, so a formula always
 * ends, and what it costs is known before it runs.
 */

export const MAX_FORMULA_LENGTH = 500;
export const MAX_FORMULA_PARTS = 60;
export const MAX_FORMULA_SIGNALS = 10;
export const MAX_FORMULA_WINDOWS = 4;
/** A calculated Signal may be made from another, this many deep. */
export const MAX_FORMULA_DEPTH = 3;
/** The longest "over ..." a formula may look back, in minutes. */
export const MAX_WINDOW_MINUTES = 24 * 60;
/** How many values one "over ..." remembers. More than this in the window: the oldest are let go. */
export const MAX_WINDOW_SAMPLES = 1000;

/** A Signal a formula reads. `thing` null: the Thing the calculated Signal belongs to. */
export type FormulaRef = { thing: string | null; signal: string };
export type FormulaWindow = { minutes: number } | "today";
export const WINDOW_FUNCTIONS = ["average", "timeaverage", "total", "change", "rate", "timeon"] as const;
export type WindowFunction = (typeof WINDOW_FUNCTIONS)[number];
const PLAIN_FUNCTIONS = ["min", "max", "abs", "round", "if"] as const;
type PlainFunction = (typeof PLAIN_FUNCTIONS)[number];
type Op = "+" | "-" | "*" | "/" | "<" | "<=" | ">" | ">=" | "=" | "!=" | "and" | "or";

export type FormulaNode =
  | { t: "num"; v: number }
  | { t: "bool"; v: boolean }
  /** `zone`: this is not a Signal that is sent but "is the Thing in this zone" (`inzone`), read like an on/off Signal named `zoneRef(zone)`. */
  | { t: "ref"; thing: string | null; signal: string; zone?: string }
  | { t: "neg"; a: FormulaNode }
  | { t: "op"; op: Op; a: FormulaNode; b: FormulaNode }
  | { t: "call"; fn: PlainFunction; args: FormulaNode[] }
  /** `n`: which of the formula's "over ..." parts this is, in reading order: where its memory is kept. */
  | { t: "win"; fn: WindowFunction; thing: string | null; signal: string; window: FormulaWindow; n: number };

/** The name under which "is it in the zone called this" is handed to a formula, like a Signal's value. No Thing can send one. */
export const zoneRef = (zoneName: string): string => `~zone:${zoneName.trim().toLowerCase()}`;
export const isZoneRef = (signal: string): boolean => signal.startsWith("~zone:");
export type FormulaParsed = { ok: true; ast: FormulaNode } | { ok: false; problem: string };

// ---------- Reading ----------

type Token = { k: "num"; v: number } | { k: "ref"; thing: string | null; signal: string } | { k: "word"; v: string } | { k: "sym"; v: string };

function tokens(text: string): Token[] | string {
  const out: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === "[") {
      const end = text.indexOf("]", i);
      if (end < 0) return "A Signal's name starts with [ and must end with ].";
      const inside = text.slice(i + 1, end).trim();
      const cut = inside.indexOf(" / ");
      const thing = cut < 0 ? null : inside.slice(0, cut).trim();
      const signal = (cut < 0 ? inside : inside.slice(cut + 3)).trim();
      if (signal === "" || thing === "") return "There is an empty [ ] in the formula. Put a Signal's name in it.";
      out.push({ k: "ref", thing, signal });
      i = end + 1;
      continue;
    }
    const num = /^\d+(\.\d+)?/.exec(text.slice(i));
    if (num) { out.push({ k: "num", v: Number(num[0]) }); i += num[0].length; continue; }
    const word = /^[A-Za-z]+/.exec(text.slice(i));
    if (word) { out.push({ k: "word", v: word[0].toLowerCase() }); i += word[0].length; continue; }
    const two = text.slice(i, i + 2);
    if (two === "<=" || two === ">=" || two === "!=") { out.push({ k: "sym", v: two }); i += 2; continue; }
    if ("+-*/()<>=,".includes(ch)) { out.push({ k: "sym", v: ch }); i++; continue; }
    return `"${ch}" cannot be used in a formula.`;
  }
  return out;
}

/** Read a formula. What is wrong is said in words a person can act on. */
export function parseFormula(text: string): FormulaParsed {
  if (text.trim() === "") return { ok: false, problem: "The formula is empty." };
  if (text.length > MAX_FORMULA_LENGTH) return { ok: false, problem: `A formula may be up to ${MAX_FORMULA_LENGTH} letters long.` };
  const list = tokens(text);
  if (typeof list === "string") return { ok: false, problem: list };
  let at = 0;
  let parts = 0;
  let windows = 0;
  class Wrong extends Error {}
  const fail = (problem: string): never => { throw new Wrong(problem); };
  const peek = () => list[at];
  const sym = (v: string) => { const t = peek(); return t?.k === "sym" && t.v === v; };
  const word = (v: string) => { const t = peek(); return t?.k === "word" && t.v === v; };
  const need = (v: string, after: string) => { if (!sym(v)) fail(`There should be a "${v}" ${after}.`); at++; };
  const made = <N extends FormulaNode>(node: N): N => {
    if (++parts > MAX_FORMULA_PARTS) fail("This formula is too long. Make two calculated Signals, and use the first in the second.");
    return node;
  };

  const windowOf = (): FormulaWindow => {
    const t = peek();
    if (t?.k === "word" && t.v === "today") { at++; return "today"; }
    if (t?.k === "num") {
      at++;
      const unit = peek();
      if (unit?.k !== "word" || !/^(minutes?|hours?)$/.test(unit.v)) fail("Say how long: for example 10 minutes, 2 hours, or today.");
      at++;
      const minutes = t.v * ((unit as { v: string }).v.startsWith("hour") ? 60 : 1);
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_WINDOW_MINUTES) fail("A formula can look back from 1 minute to 24 hours, or over today.");
      return { minutes };
    }
    return fail("Say how long: for example 10 minutes, 2 hours, or today.");
  };

  function primary(): FormulaNode {
    const t = peek();
    if (!t) return fail("The formula ends too soon.");
    if (t.k === "num") { at++; return made({ t: "num", v: t.v }); }
    if (t.k === "ref") { at++; return made({ t: "ref", thing: t.thing, signal: t.signal }); }
    if (t.k === "sym" && t.v === "(") {
      at++;
      const inner = either();
      need(")", "to close the bracket");
      return inner;
    }
    if (t.k === "sym" && t.v === "-") { at++; return made({ t: "neg", a: primary() }); }
    if (t.k === "word") {
      at++;
      if (t.v === "on" || t.v === "true") return made({ t: "bool", v: true });
      if (t.v === "off" || t.v === "false") return made({ t: "bool", v: false });
      const name = t.v;
      if ((WINDOW_FUNCTIONS as readonly string[]).includes(name)) {
        need("(", `after ${name}`);
        const ref = peek();
        if (ref?.k !== "ref") return fail(`${name} needs one Signal: ${name}([a Signal], 10 minutes).`);
        at++;
        need(",", `after the Signal in ${name}`);
        const window = windowOf();
        need(")", `to close ${name}`);
        if (windows >= MAX_FORMULA_WINDOWS) fail(`A formula can look back in time ${MAX_FORMULA_WINDOWS} times at most.`);
        return made({ t: "win", fn: name as WindowFunction, thing: ref.thing, signal: ref.signal, window, n: windows++ });
      }
      if (name === "inzone") {
        need("(", "after inzone");
        const ref = peek();
        if (ref?.k !== "ref") return fail("inzone needs a zone's name: inzone([Depot]), or for another Thing inzone([van / Depot]).");
        at++;
        need(")", "to close inzone");
        return made({ t: "ref", thing: ref.thing, signal: zoneRef(ref.signal), zone: ref.signal });
      }
      if ((PLAIN_FUNCTIONS as readonly string[]).includes(name)) {
        need("(", `after ${name}`);
        const args: FormulaNode[] = [either()];
        while (sym(",")) { at++; args.push(either()); }
        need(")", `to close ${name}`);
        return made({ t: "call", fn: name as PlainFunction, args });
      }
      return fail(`"${name}" is not something a formula knows. It knows min, max, abs, round, if, average, timeaverage, total, change, rate, timeon and inzone.`);
    }
    return fail(`"${t.v}" is in a place where a number or a Signal should be.`);
  }
  const chain = (next: () => FormulaNode, ops: readonly string[], once = false) => (): FormulaNode => {
    let left = next();
    for (;;) {
      const t = peek();
      const op = t && ((t.k === "sym" && ops.includes(t.v)) || (t.k === "word" && ops.includes(t.v))) ? t.v : null;
      if (op === null) return left;
      at++;
      left = made({ t: "op", op: op as Op, a: left, b: next() });
      if (once) return left;
    }
  };
  const times = chain(primary, ["*", "/"]);
  const plus = chain(times, ["+", "-"]);
  const compare = chain(plus, ["<", "<=", ">", ">=", "=", "!="], true);
  const both = chain(compare, ["and"]);
  const either: () => FormulaNode = chain(both, ["or"]);

  try {
    const ast = either();
    const left = peek();
    if (left) fail(`"${left.k === "ref" ? `[${left.signal}]` : left.v}" is left over at the end. Is a + or a comma missing?`);
    return { ok: true, ast };
  } catch (error) {
    if (error instanceof Wrong) return { ok: false, problem: error.message };
    throw error;
  }
}

// ---------- Writing it back ----------

const refText = (r: FormulaRef) => (r.thing === null ? `[${r.signal}]` : `[${r.thing} / ${r.signal}]`);
export const windowText = (w: FormulaWindow) => (w === "today" ? "today" : w.minutes % 60 === 0 ? `${w.minutes / 60} ${w.minutes === 60 ? "hour" : "hours"}` : `${w.minutes} ${w.minutes === 1 ? "minute" : "minutes"}`);
const RANK: Record<Op, number> = { or: 1, and: 2, "<": 3, "<=": 3, ">": 3, ">=": 3, "=": 3, "!=": 3, "+": 4, "-": 4, "*": 5, "/": 5 };

/** The formula as text, the one way it is written (what "Show the code" shows). */
export function formulaText(node: FormulaNode, above = 0, right = false): string {
  switch (node.t) {
    case "num": return String(node.v);
    case "bool": return node.v ? "on" : "off";
    case "ref": return node.zone === undefined ? refText(node) : `inzone(${refText({ thing: node.thing, signal: node.zone })})`;
    case "neg": return `-${formulaText(node.a, 9)}`;
    case "call": return `${node.fn}(${node.args.map((a) => formulaText(a)).join(", ")})`;
    case "win": return `${node.fn}(${refText(node)}, ${windowText(node.window)})`;
    case "op": {
      const rank = RANK[node.op];
      const text = `${formulaText(node.a, rank)} ${node.op} ${formulaText(node.b, rank, true)}`;
      return rank < above || (rank === above && right) ? `(${text})` : text;
    }
  }
}

/**
 * The formula with a zone called by its new name, or null when it does not ask about that zone.
 * A formula names a zone in words, so a zone that is renamed takes its formulas along.
 */
export function renameZoneIn(ast: FormulaNode, from: string, to: string): FormulaNode | null {
  const old = zoneRef(from);
  let found = false;
  const go = (node: FormulaNode): FormulaNode => {
    switch (node.t) {
      case "ref":
        if (node.zone === undefined || node.signal !== old) return node;
        found = true;
        return { ...node, signal: zoneRef(to), zone: to };
      case "neg": return { ...node, a: go(node.a) };
      case "op": return { ...node, a: go(node.a), b: go(node.b) };
      case "call": return { ...node, args: node.args.map(go) };
      default: return node;
    }
  };
  const next = go(ast);
  return found ? next : null;
}

function walk(node: FormulaNode, see: (n: FormulaNode) => void): void {
  see(node);
  if (node.t === "neg") walk(node.a, see);
  else if (node.t === "op") { walk(node.a, see); walk(node.b, see); }
  else if (node.t === "call") node.args.forEach((a) => walk(a, see));
}

/** Every Signal the formula reads, each once. */
export function formulaRefs(ast: FormulaNode): FormulaRef[] {
  const found = new Map<string, FormulaRef>();
  walk(ast, (n) => { if (n.t === "ref" || n.t === "win") found.set(`${n.thing ?? ""}\n${n.signal}`, { thing: n.thing, signal: n.signal }); });
  return [...found.values()];
}
const windowsOf = (ast: FormulaNode) => { const found: (FormulaNode & { t: "win" })[] = []; walk(ast, (n) => { if (n.t === "win") found[n.n] = n; }); return found; };

// ---------- Checking ----------

export type FormulaType = "number" | "boolean";
/** What is known of a Signal a formula names: its type and unit. Undefined: there is no such Signal. */
export type SignalFacts = (ref: FormulaRef) => { type: string; unit: string | null } | undefined;
export type FormulaChecked = { ok: true; type: FormulaType; unit: string | null; hints: string[] } | { ok: false; problem: string };

/**
 * Do the parts fit together: numbers where numbers are needed, on/off where a yes or no is needed, and
 * every Signal there. Units are followed where that is plain (adding, taking the smallest, an average),
 * and adding two different units is said as a hint, not refused: only the person knows if it is meant.
 */
export function checkFormula(ast: FormulaNode, facts: SignalFacts): FormulaChecked {
  const hints: string[] = [];
  class Wrong extends Error {}
  const fail = (problem: string): never => { throw new Wrong(problem); };
  const refs = formulaRefs(ast);
  if (refs.length === 0) return { ok: false, problem: "A calculated Signal is made from other Signals. Put at least one in: [its name]." };
  if (refs.length > MAX_FORMULA_SIGNALS) return { ok: false, problem: `A formula can read up to ${MAX_FORMULA_SIGNALS} Signals.` };
  const said = (r: FormulaRef) => (r.thing === null ? r.signal : `${r.signal} of ${r.thing}`);
  const signal = (r: FormulaRef): { type: FormulaType; unit: string | null } => {
    const found = facts(r);
    if (!found) return fail(`There is no Signal ${said(r)}.`);
    if (found.type !== "number" && found.type !== "boolean") return fail(`${said(r)} is not a number or on/off, so a formula cannot use it.`);
    return { type: found.type, unit: found.unit };
  };
  type Kind = { type: FormulaType; unit: string | null };
  const same = (units: (string | null)[], what: string): string | null => {
    const known = [...new Set(units.filter((u): u is string => u !== null && u !== ""))];
    if (known.length > 1) hints.push(`${what} ${known.slice(0, -1).join(", ")} and ${known[known.length - 1]}: check that this is meant.`);
    return known.length === 1 ? known[0]! : null;
  };
  const number = (k: Kind, where: string): Kind => (k.type === "number" ? k : fail(`${where} needs a number, and got an on/off.`));
  function of(node: FormulaNode): Kind {
    switch (node.t) {
      case "num": return { type: "number", unit: null };
      case "bool": return { type: "boolean", unit: null };
      case "ref":
        if (node.zone !== undefined) return facts(node) ? { type: "boolean", unit: null } : fail(`There is no zone called ${node.zone}.`);
        return signal(node);
      case "neg": return number(of(node.a), "A minus sign");
      case "win": {
        const s = signal(node);
        if (node.fn === "timeon") {
          if (s.type !== "boolean") fail(`timeon counts how long a Signal was on, and ${said(node)} is a number. Compare it first in another calculated Signal, or pick an on/off Signal.`);
          return { type: "number", unit: "min" };
        }
        if (s.type !== "number") fail(`${node.fn} needs a number, and ${said(node)} is on/off.`);
        return { type: "number", unit: node.fn === "rate" ? (s.unit ? `${s.unit}/h` : null) : s.unit };
      }
      case "op": {
        const [a, b] = [of(node.a), of(node.b)];
        if (node.op === "and" || node.op === "or") {
          if (a.type !== "boolean" || b.type !== "boolean") fail(`"${node.op}" joins two yes-or-no parts, like [a] > 1 ${node.op} [b] > 2.`);
          return { type: "boolean", unit: null };
        }
        if (node.op === "=" || node.op === "!=") {
          if (a.type !== b.type) fail(`"${node.op}" compares two of the same: two numbers, or two on/offs.`);
          return { type: "boolean", unit: null };
        }
        number(a, `"${node.op}"`); number(b, `"${node.op}"`);
        if (node.op === "+" || node.op === "-") return { type: "number", unit: same([a.unit, b.unit], node.op === "+" ? "This adds" : "This takes away between") };
        if (node.op === "*" || node.op === "/") return { type: "number", unit: b.unit === null ? a.unit : a.unit === null && node.op === "*" ? b.unit : null };
        return { type: "boolean", unit: null };
      }
      case "call": {
        const args = node.args.map(of);
        if (node.fn === "if") {
          if (args.length !== 3) fail("if needs three parts: if(a yes-or-no, the value when yes, the value when no).");
          if (args[0]!.type !== "boolean") fail("The first part of if must be a yes-or-no, like [temperature] > 30.");
          if (args[1]!.type !== args[2]!.type) fail("The two values of if must be of one sort: both numbers, or both on/off.");
          return { type: args[1]!.type, unit: same([args[1]!.unit, args[2]!.unit], "if gives") };
        }
        args.forEach((a) => number(a, node.fn));
        if (node.fn === "abs" && args.length !== 1) fail("abs needs one number: abs([a]).");
        if (node.fn === "round") {
          if (args.length < 1 || args.length > 2) fail("round needs a number, and maybe how many decimals: round([a], 1).");
          const digits = node.args[1];
          if (digits && (digits.t !== "num" || !Number.isInteger(digits.v) || digits.v > 6)) fail("round's second part is how many decimals: a whole number from 0 to 6.");
          return { type: "number", unit: args[0]!.unit };
        }
        return { type: "number", unit: same(args.map((a) => a.unit), node.fn === "abs" ? "abs has" : `${node.fn} compares`) };
      }
    }
  }
  try {
    const kind = of(ast);
    return { ok: true, type: kind.type, unit: kind.unit, hints: [...new Set(hints)] };
  } catch (error) {
    if (error instanceof Wrong) return { ok: false, problem: error.message };
    throw error;
  }
}

/**
 * How deep a calculated Signal is: 1 when it reads only what Things send, one more for each calculated
 * Signal under it. `under` gives the formulas of the calculated Signals that a formula reads (none for
 * a Signal a Thing sends). A circle, or more than `MAX_FORMULA_DEPTH`, is said in words.
 */
export function formulaDepth<K>(start: K, under: (of: K) => K[], nameOf: (of: K) => string): { ok: true; depth: number } | { ok: false; problem: string } {
  const path: K[] = [];
  let circle: string | null = null;
  const depth = (of: K): number => {
    if (path.includes(of)) {
      circle = [...path.slice(path.indexOf(of)), of].map(nameOf).join(" → ");
      return 0;
    }
    path.push(of);
    const below = under(of).map(depth);
    path.pop();
    return 1 + Math.max(0, ...below);
  };
  const found = depth(start);
  if (circle !== null) return { ok: false, problem: `That would go in a circle: ${circle}. A calculated Signal cannot be made from itself.` };
  if (found > MAX_FORMULA_DEPTH) return { ok: false, problem: `That would be ${found} calculated Signals deep. ${MAX_FORMULA_DEPTH} is the most: make this one from Signals nearer to what the Things send.` };
  return { ok: true, depth: found };
}

// ---------- In words, and the shapes the editor knows ----------

export type FormulaOperand = FormulaRef | number;
/** The sentences the editor can make with blanks. Any other formula is shown as its text. */
export type FormulaShape =
  /** Whether a Thing (null: the Thing itself) is in the zone of this name. */
  | { shape: "zone"; thing: string | null; zone: string }
  | { shape: "mean" | "min" | "max"; refs: FormulaRef[] }
  | { shape: "math"; op: "+" | "-" | "*" | "/"; a: FormulaRef; b: FormulaOperand }
  | { shape: "over"; fn: WindowFunction; ref: FormulaRef; window: FormulaWindow };

const isRef = (n: FormulaNode): n is FormulaNode & { t: "ref" } => n.t === "ref" && n.zone === undefined;
const asRef = (n: FormulaRef): FormulaRef => ({ thing: n.thing, signal: n.signal });

/** Which of the editor's sentences a formula is, if it is one. */
export function formulaShape(ast: FormulaNode): FormulaShape | null {
  if (ast.t === "ref" && ast.zone !== undefined) return { shape: "zone", thing: ast.thing, zone: ast.zone };
  if (ast.t === "win") return { shape: "over", fn: ast.fn, ref: asRef(ast), window: ast.window };
  if (ast.t === "call" && (ast.fn === "min" || ast.fn === "max") && ast.args.length >= 2 && ast.args.every(isRef)) return { shape: ast.fn, refs: ast.args.filter(isRef).map(asRef) };
  if (ast.t === "op" && ast.op === "/" && ast.b.t === "num") {
    // (a + b + c) / 3
    const refs: FormulaRef[] = [];
    const sum = (n: FormulaNode): boolean => (isRef(n) ? (refs.push(asRef(n)), true) : n.t === "op" && n.op === "+" && sum(n.a) && sum(n.b));
    if (ast.a.t === "op" && sum(ast.a) && refs.length === ast.b.v) return { shape: "mean", refs };
  }
  if (ast.t === "op" && (ast.op === "+" || ast.op === "-" || ast.op === "*" || ast.op === "/") && isRef(ast.a) && (isRef(ast.b) || ast.b.t === "num")) {
    return { shape: "math", op: ast.op, a: asRef(ast.a), b: isRef(ast.b) ? asRef(ast.b) : (ast.b as { v: number }).v };
  }
  return null;
}
/** The formula text of one of the editor's sentences. */
export function shapeFormula(s: FormulaShape): string {
  if (s.shape === "zone") return `inzone(${refText({ thing: s.thing, signal: s.zone })})`;
  if (s.shape === "over") return `${s.fn}(${refText(s.ref)}, ${windowText(s.window)})`;
  if (s.shape === "math") return `${refText(s.a)} ${s.op} ${typeof s.b === "number" ? String(s.b) : refText(s.b)}`;
  if (s.shape === "mean") return `(${s.refs.map(refText).join(" + ")}) / ${s.refs.length}`;
  return `${s.shape}(${s.refs.map(refText).join(", ")})`;
}

const list = (parts: string[]) => (parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`);
const OP_WORDS = { "+": "plus", "-": "minus", "*": "times", "/": "divided by" } as const;
export const overWords = (w: FormulaWindow) => (w === "today" ? "today" : `over ${windowText(w)}`);

/** A formula as a person would say it. One the editor has no sentence for is said as its text. */
export function formulaSentence(ast: FormulaNode, nameOf: (ref: FormulaRef) => string = (r) => (r.thing === null ? r.signal : `${r.signal} of ${r.thing}`)): string {
  const s = formulaShape(ast);
  if (s === null) return formulaText(ast);
  if (s.shape === "zone") return `Whether ${s.thing ?? "it"} is in ${s.zone}`;
  if (s.shape !== "over" && s.shape !== "math") return `The ${s.shape === "mean" ? "average" : s.shape === "min" ? "smallest" : "biggest"} of ${list(s.refs.map(nameOf))}`;
  if (s.shape === "math") return `${nameOf(s.a)} ${OP_WORDS[s.op]} ${typeof s.b === "number" ? String(s.b) : nameOf(s.b)}`;
  const name = nameOf(s.ref);
  if (s.fn === "average") return `The average of ${name} ${overWords(s.window)}`;
  if (s.fn === "timeaverage") return `The average of ${name} ${overWords(s.window)}, each value counted for as long as it lasted`;
  if (s.fn === "total") return `The total of ${name} ${overWords(s.window)}`;
  if (s.fn === "change") return `How much ${name} changed ${overWords(s.window)}`;
  if (s.fn === "rate") return `How fast ${name} changes in an hour, measured ${overWords(s.window)}`;
  return `How many minutes ${name} was on ${overWords(s.window)}`;
}

// ---------- Working it out ----------

export type FormulaValue = number | boolean;
type Sample = [at: number, v: number];
/** What one "over ..." remembers. For "today": sums that start again each day. Otherwise: the values in the window. */
type DayState = {
  d: string; sum: number; n: number; first: number | null; firstAt: number | null; last: number | null; lastAt: number | null; on: number | null; onMs: number;
  /** For an average weighted by time: value x milliseconds so far, since when the newest value holds, and since when the day's values count. */
  ws?: number; wAt?: number | null; w0?: number | null;
};
type WindowState = DayState | { s: Sample[]; b: Sample | null };
/** What is remembered about one calculated Signal of one Thing between inputs. Plain JSON, kept in Valkey. */
export type FormulaState = {
  /** The newest value of each Signal read, by "thing\nsignal". */
  last: Record<string, FormulaValue>;
  w: (WindowState | null)[];
  /** The time of the newest input, and the messages seen at that very time: the same one again changes nothing. */
  at: number;
  ids: string[];
  /** The value written last. The same result again is not written. */
  out?: FormulaValue;
};
/** One message of one Thing: the values it carried, by Signal. */
export type FormulaInput = {
  thing: string; at: number; id: string; values: Record<string, FormulaValue>;
  /** The clock, not a message: a new day began at `at` though nothing was sent. `values` is empty. */
  tick?: true;
};
export type FormulaContext = {
  /** The Thing the calculated Signal belongs to: `[signal]` without a Thing means this one. */
  self: string;
  /** IANA time zone in which "today" starts at midnight. */
  timeZone: string;
};

const formats = new Map<string, Intl.DateTimeFormat>();
function clock(timeZone: string): Intl.DateTimeFormat {
  let f = formats.get(timeZone);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    } catch {
      f = clock("UTC");
    }
    formats.set(timeZone, f);
  }
  return f;
}
/** Is this a time zone the runtime knows ("Asia/Kolkata", "UTC")? */
export function isTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
    return true;
  } catch {
    return false;
  }
}
function local(at: number, timeZone: string): { day: string; seconds: number } {
  const p: Record<string, string> = {};
  for (const part of clock(timeZone).formatToParts(at)) p[part.type] = part.value;
  return { day: `${p.year}-${p.month}-${p.day}`, seconds: Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second) };
}
/** How many seconds into its day a moment is, on the clock of a time zone. */
export const secondsIntoDay = (at: number, timeZone: string): number => local(at, timeZone).seconds;
/** The day a moment falls on in a time zone, as YYYY-MM-DD. */
export const dayOf = (at: number, timeZone: string): string => local(at, timeZone).day;
/** When that moment's day began in the time zone (ms). Right also on a day the clocks change. */
export function startOfDay(at: number, timeZone: string): number {
  const now = local(at, timeZone);
  let start = Math.floor(at / 1000) * 1000 - now.seconds * 1000;
  // On the day the clocks change, the guess lands an hour off: on the day before, or an hour into this one.
  for (let i = 0; i < 2; i++) {
    const there = local(start, timeZone);
    if (there.day !== now.day) start += (86_400 - there.seconds) * 1000;
    else if (there.seconds > 0 && local(start - there.seconds * 1000, timeZone).day === now.day) start -= there.seconds * 1000;
    else break;
  }
  return start;
}

/** The next midnight after a moment, in a time zone (ms). Right also on a day the clocks change. */
export const nextMidnight = (at: number, timeZone: string): number => startOfDay(startOfDay(at, timeZone) + 36 * 3_600_000, timeZone);
/** Does the formula look over "today"? Such a one changes at midnight by itself. */
export const readsToday = (ast: FormulaNode): boolean => windowsOf(ast).some((w) => w.window === "today");

const key = (thing: string, signal: string) => `${thing}\n${signal}`;
const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

function newDay(was: DayState | null, at: number, timeZone: string): DayState {
  // What was on at midnight is on from midnight; the last value of yesterday is where today's change starts.
  const held = was && was.last !== null ? startOfDay(at, timeZone) : null;
  return { ws: 0, wAt: held, w0: held, d: dayOf(at, timeZone), sum: 0, n: 0, first: was?.last ?? null, firstAt: was?.last === null || !was ? null : startOfDay(at, timeZone), last: was?.last ?? null, lastAt: was?.lastAt ?? null, on: was && was.on !== null ? startOfDay(at, timeZone) : null, onMs: 0 };
}

/**
 * Show one message to a formula. Returns what is remembered now, and `value`: what the calculated
 * Signal is worth after it, or null when that cannot be said yet (a Signal has not sent, a division by
 * zero). `write` is true when the value is new: only then is it written. The same message twice, or one
 * older than what was already seen, changes nothing and writes nothing.
 */
export function stepFormula(ast: FormulaNode, state: FormulaState | null, input: FormulaInput, ctx: FormulaContext): { state: FormulaState; value: FormulaValue | null; write: boolean } {
  const was: FormulaState = state ?? { last: {}, w: [], at: 0, ids: [] };
  if (input.at < was.at || (input.at === was.at && was.ids.includes(input.id))) return { state: was, value: was.out ?? null, write: false };
  // The clock moves only a formula that has heard something, and only into a day it is not in yet.
  if (input.tick && (state === null || !was.w.some((w) => w !== null && "d" in w && w.d !== dayOf(input.at, ctx.timeZone)))) return { state: was, value: was.out ?? null, write: false };
  const wins = windowsOf(ast);
  const next: FormulaState = { last: { ...was.last }, w: wins.map((_, n) => was.w[n] ?? null), at: input.at, ids: input.at === was.at ? [...was.ids, input.id].slice(-50) : [input.id] };
  if (was.out !== undefined) next.out = was.out;
  const thingOf = (thing: string | null) => thing ?? ctx.self;
  let heard = false;
  for (const r of formulaRefs(ast)) {
    if (thingOf(r.thing) !== input.thing) continue;
    const v = input.values[r.signal];
    if (v === undefined) continue;
    heard = true;
    next.last[key(input.thing, r.signal)] = v;
  }
  if (!heard && !input.tick) return { state: was, value: was.out ?? null, write: false };

  wins.forEach((win, n) => {
    const mine = thingOf(win.thing) === input.thing ? input.values[win.signal] : undefined;
    if (win.window === "today") {
      let s = next.w[n] as DayState | null;
      if (!s || !("d" in s) || s.d !== dayOf(input.at, ctx.timeZone)) s = newDay(s && "d" in s ? s : null, input.at, ctx.timeZone);
      else s = { ...s };
      if (mine !== undefined) {
        if (typeof mine === "boolean") {
          if (mine && s.on === null) s.on = input.at;
          else if (!mine && s.on !== null) { s.onMs += input.at - s.on; s.on = null; }
          s.last = mine ? 1 : 0;
        } else {
          // What held until now is counted for as long as it held.
          if (s.wAt != null && s.last !== null) s.ws = (s.ws ?? 0) + s.last * (input.at - s.wAt);
          if (s.w0 == null) s.w0 = input.at;
          s.wAt = input.at;
          s.sum += mine; s.n += 1;
          if (s.first === null) { s.first = mine; s.firstAt = input.at; }
          s.last = mine;
        }
        s.lastAt = input.at;
      }
      next.w[n] = s;
      return;
    }
    const from = input.at - win.window.minutes * 60_000;
    const old = next.w[n] && "s" in next.w[n]! ? (next.w[n] as { s: Sample[]; b: Sample | null }) : { s: [], b: null };
    let b = old.b;
    const s = old.s.filter((sample) => (sample[0] > from ? true : ((b = sample), false)));
    if (mine !== undefined) s.push([input.at, typeof mine === "boolean" ? (mine ? 1 : 0) : mine]);
    while (s.length > MAX_WINDOW_SAMPLES) b = s.shift()!;
    next.w[n] = { s, b };
  });

  const over = (win: FormulaNode & { t: "win" }): number | null => {
    const s = next.w[win.n];
    if (!s) return null;
    if ("d" in s) {
      if (win.fn === "total") return s.sum;
      if (win.fn === "average") return s.n === 0 ? null : s.sum / s.n;
      if (win.fn === "timeaverage") {
        if (s.last === null || s.w0 == null || s.wAt == null) return null;
        const ms = input.at - s.w0;
        return ms <= 0 ? s.last : ((s.ws ?? 0) + s.last * (input.at - s.wAt)) / ms;
      }
      if (win.fn === "timeon") return (s.onMs + (s.on !== null ? input.at - s.on : 0)) / 60_000;
      if (s.first === null || s.last === null) return null;
      if (win.fn === "change") return s.last - s.first;
      const hours = ((s.lastAt ?? input.at) - (s.firstAt ?? input.at)) / 3_600_000;
      return hours <= 0 ? null : (s.last - s.first) / hours;
    }
    const from = input.at - (win.window as { minutes: number }).minutes * 60_000;
    if (win.fn === "timeon") {
      // On at the start of the window if the value before it was on; then every change inside it.
      let on = s.b !== null && s.b[1] === 1 ? from : null;
      let ms = 0;
      for (const [at, v] of s.s) {
        if (v === 1 && on === null) on = at;
        else if (v === 0 && on !== null) { ms += at - on; on = null; }
      }
      return (ms + (on !== null ? input.at - on : 0)) / 60_000;
    }
    if (win.fn === "total") return s.s.reduce((sum, sample) => sum + sample[1], 0);
    if (s.s.length === 0) return null;
    if (win.fn === "average") return s.s.reduce((sum, sample) => sum + sample[1], 0) / s.s.length;
    if (win.fn === "timeaverage") {
      // The value before the window holds from its start; then each value until the next, the newest until now.
      let [held, since] = s.b !== null ? [s.b[1], from] : [s.s[0]![1], s.s[0]![0]];
      const began = since;
      let area = 0;
      for (const [at, v] of s.s) {
        area += held * (at - since);
        [held, since] = [v, at];
      }
      const ms = input.at - began;
      return ms <= 0 ? held : (area + held * (input.at - since)) / ms;
    }
    const start = s.b ?? s.s[0]!;
    const end = s.s[s.s.length - 1]!;
    if (win.fn === "change") return end[1] - start[1];
    const hours = (end[0] - start[0]) / 3_600_000;
    return hours <= 0 ? null : (end[1] - start[1]) / hours;
  };
  function of(node: FormulaNode): FormulaValue | null {
    switch (node.t) {
      case "num": case "bool": return node.v;
      case "ref": return next.last[key(thingOf(node.thing), node.signal)] ?? null;
      case "win": return over(node);
      case "neg": { const a = of(node.a); return typeof a === "number" ? -a : null; }
      case "op": {
        const [a, b] = [of(node.a), of(node.b)];
        if (a === null || b === null) return null;
        if (node.op === "and") return a === true && b === true;
        if (node.op === "or") return a === true || b === true;
        if (node.op === "=") return a === b;
        if (node.op === "!=") return a !== b;
        if (typeof a !== "number" || typeof b !== "number") return null;
        switch (node.op) {
          case "+": return a + b;
          case "-": return a - b;
          case "*": return a * b;
          case "/": return b === 0 ? null : a / b;
          case "<": return a < b;
          case "<=": return a <= b;
          case ">": return a > b;
          default: return a >= b;
        }
      }
      case "call": {
        if (node.fn === "if") {
          const yes = of(node.args[0]!);
          return yes === null ? null : of(node.args[yes === true ? 1 : 2]!);
        }
        const args = node.args.map(of);
        if (args.some((a) => typeof a !== "number")) return null;
        const n = args as number[];
        if (node.fn === "min") return Math.min(...n);
        if (node.fn === "max") return Math.max(...n);
        if (node.fn === "abs") return Math.abs(n[0]!);
        const p = 10 ** (n[1] ?? 0);
        return Math.round(n[0]! * p) / p;
      }
    }
  }
  const raw = of(ast);
  const value = typeof raw === "number" ? (Number.isFinite(raw) ? round6(raw) : null) : raw;
  const write = value !== null && value !== next.out;
  if (write) next.out = value;
  return { state: next, value, write };
}

/** "Try it": what a formula would have written for these messages, oldest first. */
export function replayFormula(ast: FormulaNode, inputs: readonly FormulaInput[], ctx: FormulaContext): { at: number; value: FormulaValue }[] {
  const written: { at: number; value: FormulaValue }[] = [];
  let state: FormulaState | null = null;
  for (const input of inputs) {
    const out = stepFormula(ast, state, input, ctx);
    state = out.state;
    if (out.write) written.push({ at: input.at, value: out.value! });
  }
  return written;
}
