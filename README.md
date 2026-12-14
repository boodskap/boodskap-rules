# @boodskap/rules

The Rule and formula languages of Boodskap, with one pure evaluator each. The same code decides
when a Rule fires on a live value and when you try it on yesterday's values, so the two always
agree.

```
npm install @boodskap/rules
```

## When

A Rule's conditions are data. `stepRule` is handed what is remembered, and one thing that
happened (a value, a Thing being seen, time passing); it hands back what to remember and whether
the Rule fired.

```js
import { RuleConditionsSchema, conditionSentence, stepRule } from "@boodskap/rules";

const rule = RuleConditionsSchema.parse({
  when: [{ kind: "signal", thing: "oven", signal: "temperature", op: "over", value: 30, forSeconds: 300 }],
});
conditionSentence(rule.when[0]);   // "temperature of oven is over 30 for 5 minutes"

let state = null;
for (const input of inputs) {
  const out = stepRule(rule, state, input);
  state = out.state;                 // small, plain JSON: keep it anywhere
  if (out.fire) console.log("fired at", new Date(out.fire.at));
}
```

Conditions: a Signal over, under, equal to or different from a value, or changing; for a while;
a Thing going quiet, or sending again; entering or leaving a zone; a time of day, every N
minutes, sunrise and sunset. What a Rule then does is not here: `stepRule` never looks at it.

## Formulas

```js
import { parseFormula, stepFormula } from "@boodskap/rules/formula";
```

`parseFormula("avg(temperature, 10m)")` reads a formula, `checkFormula` says what is wrong with
one in a sentence, and `stepFormula` is its evaluator: averages, sums, counts, rates and totals
over a window or since midnight in a time zone.

## Zones and the sun

`@boodskap/rules/zones`: a circle or a polygon, what is wrong with one, and `inZone`.
`@boodskap/rules/sun`: `sunTimes` and `nextSun` for a place.

Pure TypeScript: no network, nothing kept. The clock is always handed in. Browser and Node 18 or
newer. Apache-2.0.
