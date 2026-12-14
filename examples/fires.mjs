// SPDX-License-Identifier: Apache-2.0
import { RuleConditionsSchema, conditionSentence, stepRule } from "@boodskap/rules";
import { inZone } from "@boodskap/rules/zones";
import { sunTimes } from "@boodskap/rules/sun";

const rule = RuleConditionsSchema.parse({ when: [{ kind: "signal", thing: "oven", signal: "temperature", op: "over", value: 30 }] });
console.log("When", conditionSentence(rule.when[0]));
let state = null;
const start = Date.UTC(2026, 0, 1, 10);
for (const [i, value] of [20, 31, 35, 25, 40].entries()) {
  const out = stepRule(rule, state, { type: "value", thing: "oven", signal: "temperature", value, at: start + i * 60_000, id: `m${i}` });
  state = out.state;
  if (out.fire) console.log(`fired at ${value}`);
}
console.log("in the zone:", inZone({ type: "circle", center: { lat: 13.08, lon: 80.27 }, radiusM: 200 }, { lat: 13.0801, lon: 80.2701 }));
console.log("sunrise found:", sunTimes(start, 13.08, 80.27) !== null);
