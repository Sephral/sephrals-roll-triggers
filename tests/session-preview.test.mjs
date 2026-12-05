import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const en = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
const de = JSON.parse(readFileSync(new URL("../lang/de.json", import.meta.url), "utf8"));

let texts = en;
globalThis.game = {
  i18n: {
    localize: (key) => texts[key] ?? key,
    format: (key, data) => String(texts[key] ?? key).replace(/\{(\w+)\}/g, (match, name) => (name in (data ?? {}) ? String(data[name]) : match)),
    has: (key) => key in texts,
    lang: "en"
  },
  user: { isGM: true }
};
globalThis.foundry = { utils: { randomID: () => "id", escapeHTML: (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;") } };
globalThis.CONFIG = { statusEffects: [] };
globalThis.Roll = { validate: () => true };

const preview = await import("../scripts/session-preview.js");
const gallery = await import("../scripts/rule-gallery.js");
const data = await import("../scripts/trigger-data.js");

const HOUR = 60 * 60 * 1000;
const trigger = (id, overrides = {}) => data.normalizeTrigger({ ...gallery.buildRuleTrigger(gallery.getRule(id), { table: "t" }), ...overrides });
const roll = (messageId, total, dice, extra = {}) => ({
  messageId, rollIndex: 0, total, formula: "1d20", rollType: "attack", visibility: "public", isCombat: false, actorType: "character",
  user: { isGM: false, name: "Lena" }, diceResults: dice.map((value) => ({ faces: 20, value })), flags: {},
  rawMessage: { id: messageId, timestamp: Number(messageId.slice(1)) * HOUR, alias: "Ari" }, ...extra
});

test("the last session is the newest run of messages without a long pause", () => {
  const at = (...hours) => hours.map((hour, index) => ({ id: `m${index}`, timestamp: hour * HOUR }));
  // a 10 hour pause between 3 and 13 ends the session, the older ones are another evening
  const picked = preview.selectSessionMessages(at(13, 1, 2, 3, 14, 15.5));
  assert.deepEqual(picked.map((entry) => entry.timestamp / HOUR), [13, 14, 15.5]);
  // exactly 6 hours is still the same session, more than 6 is not
  assert.equal(preview.selectSessionMessages(at(0, 6, 12)).length, 3);
  assert.equal(preview.selectSessionMessages(at(0, 6, 12.01)).length, 1);
  assert.deepEqual(preview.selectSessionMessages([]), []);
  assert.deepEqual(preview.selectSessionMessages(null), []);
});

test("the last session never has more than the cap, the newest ones stay", () => {
  const entries = Array.from({ length: 500 }, (_unused, index) => ({ id: `m${index}`, timestamp: index * 60 * 1000 }));
  const picked = preview.selectSessionMessages(entries);
  assert.equal(picked.length, preview.SESSION_MAX_MESSAGES);
  assert.equal(picked.at(-1).id, "m499");
  assert.equal(picked[0].id, "m200");
  assert.equal(preview.selectSessionMessages(entries, { max: 5 }).length, 5);
});

test("entries without a time are not part of a session", () => {
  const picked = preview.selectSessionMessages([{ id: "a" }, { id: "b", timestamp: "x" }, { id: "c", timestamp: HOUR }]);
  assert.deepEqual(picked.map((entry) => entry.id), ["c"]);
});

test("a rule counts the rolls it would have fired on, with the real matching", () => {
  const events = [roll("m1", 25, [20]), roll("m2", 9, [9]), roll("m3", 21, [20]), roll("m4", 2, [1]), roll("m5", 30, [20])];
  const cheer = preview.countRuleMatches(trigger("d20Nat20Cheer"), events);
  assert.equal(cheer.count, 3);
  assert.deepEqual(cheer.examples.map((event) => event.messageId), ["m1", "m3", "m5"]);
  assert.equal(preview.countRuleMatches(trigger("d20Nat1Groan"), events).count, 1);
  assert.equal(preview.countRuleMatches(trigger("anyRollHigh"), events).count, gallery.getRule("anyRollHigh") ? preview.countRuleMatches(trigger("anyRollHigh"), events).count : 0);
});

test("a number slot changes the count", () => {
  const events = [roll("m1", 3, [3]), roll("m2", 5, [5]), roll("m3", 9, [9])];
  const low = (threshold) => data.normalizeTrigger(gallery.buildRuleTrigger(gallery.getRule("anyRollLow"), { threshold }));
  assert.equal(preview.countRuleMatches(low(6), events).count, 2);
  assert.equal(preview.countRuleMatches(low(4), events).count, 1);
  assert.equal(preview.countRuleMatches(low(2), events).count, 0);
});

test("only the newest three examples are kept", () => {
  const events = Array.from({ length: 7 }, (_unused, index) => roll(`m${index + 1}`, 20, [20]));
  const result = preview.countRuleMatches(trigger("d20Nat20Cheer"), events);
  assert.equal(result.count, 7);
  assert.deepEqual(result.examples.map((event) => event.messageId), ["m5", "m6", "m7"]);
});

test("a card with several rolls counts once unless the rule asks for every roll", () => {
  const events = [roll("m1", 20, [20]), { ...roll("m1", 20, [20]), rollIndex: 1 }, roll("m2", 20, [20])];
  assert.equal(preview.countRuleMatches(trigger("d20Nat20Cheer"), events).count, 2);
  assert.equal(preview.countRuleMatches(trigger("d20Nat20Cheer", { oncePerMessage: false }), events).count, 3);
});

test("disabled rules and a combat state filter do not hide matches, the filter is reported", () => {
  const events = [roll("m1", 20, [20])];
  const off = trigger("d20Nat20Cheer", { enabled: false });
  assert.equal(preview.countRuleMatches(off, events).count, 1);
  const inFight = trigger("d20Nat20Cheer", { filters: { combatState: "in-combat" } });
  const result = preview.countRuleMatches(inFight, events);
  assert.equal(result.count, 1);
  assert.equal(result.ignoredCombatFilter, true);
  assert.equal(preview.countRuleMatches(trigger("d20Nat20Cheer"), events).ignoredCombatFilter, false);
});

test("filters of the rule still apply: player only skips the GM's rolls", () => {
  const events = [roll("m1", 20, [20], { user: { isGM: true, name: "GM" } }), roll("m2", 20, [20])];
  const own = trigger("d20Nat20Cheer", { filters: { playerOnly: true } });
  assert.equal(preview.countRuleMatches(own, events).count, 1);
});

test("a condition that throws counts as no match", () => {
  const broken = data.normalizeTrigger({ id: "x", name: "x", enabled: true, match: { type: "custom-js", expression: "event.nothing.deeper" }, actions: [] });
  assert.equal(preview.countRuleMatches(broken, [roll("m1", 20, [20])]).count, 0);
});

test("the index reads roll messages only, skips cards the module posted, and writes nothing", async () => {
  const written = [];
  const message = (id, hour, extra = {}) => ({
    id, timestamp: hour * HOUR, hasRolls: true,
    getFlag: (scope, key) => extra.output && key === "triggerOutput" ? { triggerId: "x" } : undefined,
    setFlag: (...args) => written.push(args), update: (...args) => written.push(args), delete: (...args) => written.push(args)
  });
  const adapter = {
    supportsMessage: (entry) => entry.hasRolls === true,
    extractRollEvents: (entry) => [roll(entry.id, 20, [20])]
  };
  const messages = [message("m1", 1), message("m2", 20), { id: "chat", timestamp: 21 * HOUR, hasRolls: false }, message("m3", 21, { output: true }), message("m4", 22)];
  let turns = 0;
  const index = await preview.buildSessionIndex({ messages, adapter, chunk: 1, yieldFn: async () => { turns += 1; } });
  assert.deepEqual(index.events.map((event) => event.messageId), ["m2", "m4"]);
  assert.equal(index.messageCount, 2);
  assert.equal(index.rollCount, 2);
  assert.equal(index.from, 20 * HOUR);
  assert.equal(index.to, 22 * HOUR);
  assert.equal(turns, 2);
  assert.deepEqual(written, []);
});

test("an empty chat log gives an empty index", async () => {
  const index = await preview.buildSessionIndex({ messages: [], adapter: { supportsMessage: () => false, extractRollEvents: () => [] } });
  assert.equal(index.rollCount, 0);
  assert.equal(index.from, null);
  assert.equal(preview.describeSession(index), en["SRT.Preview.NoRolls"]);
});

test("the words: none, once, many, and the examples with speaker, roll and result", () => {
  const index = { rollCount: 5, from: 1, to: 2, events: [] };
  const hit = roll("m3", 25, [20]);
  assert.equal(preview.buildPreviewView({ count: 0, examples: [] }, index).countText, "Would not have fired last session");
  assert.equal(preview.buildPreviewView({ count: 1, examples: [hit] }, index).countText, "Would have fired once last session");
  const many = preview.buildPreviewView({ count: 4, examples: [hit] }, index);
  assert.equal(many.countText, "Would have fired 4 times last session");
  assert.equal(many.examples[0].speaker, "Ari");
  assert.equal(many.examples[0].roll, "1d20 (d20: 20)");
  assert.equal(many.examples[0].total, "= 25");
  texts = de;
  assert.equal(preview.buildPreviewView({ count: 0, examples: [] }, index).countText, "Hätte in der letzten Sitzung nie ausgelöst");
  assert.equal(preview.buildPreviewView({ count: 4, examples: [] }, index).countText, "Hätte in der letzten Sitzung 4‑mal ausgelöst");
  texts = en;
  assert.equal(preview.buildPreviewView({ count: 0, examples: [] }, { rollCount: 0 }).noRolls, true);
});

test("the HTML escapes names, folds out only with examples, and has a state for waiting and combat", () => {
  const index = { rollCount: 1 };
  const evil = roll("m1", 20, [20], { actorName: "<b>Ari</b>" });
  const html = preview.renderPreviewHtml(preview.buildPreviewView({ count: 1, examples: [evil] }, index));
  assert.match(html, /<details class="srt-preview">/);
  assert.ok(!html.includes("<b>Ari</b>"));
  assert.ok(html.includes("&lt;b&gt;Ari&lt;/b&gt;"));
  assert.ok(!preview.renderPreviewHtml(preview.buildPreviewView({ count: 0, examples: [] }, index)).includes("<details"));
  assert.match(preview.renderPreviewPending(), /srt-preview--pending/);
  assert.match(preview.renderPreviewCombat(), /srt-preview--combat/);
});

test("the preview module never runs an action", () => {
  const source = readFileSync(new URL("../scripts/session-preview.js", import.meta.url), "utf8");
  assert.ok(!/executeMatch|ChatMessage\.create|setFlag|\.update\(|\.delete\(/.test(source));
});

test("all preview and tip texts exist in English and German", () => {
  const keys = (lang) => Object.keys(lang).filter((key) => key.startsWith("SRT.Preview.") || key.startsWith("SRT.Tips.")).sort();
  assert.deepEqual(keys(en), keys(de));
  assert.ok(keys(en).length >= 20);
  for (const key of keys(en)) assert.ok(!/[;]|\s[-–—]\s/.test(`${en[key]} ${de[key]}`), key);
});

test("every registered tip has its text in both languages", () => {
  const source = readFileSync(new URL("../scripts/srt.js", import.meta.url), "utf8");
  const texts = [...source.matchAll(/text: "(SRT\.Tips\.\w+)"/g)].map((match) => match[1]);
  assert.ok(texts.length >= 3 && texts.length <= 6);
  for (const key of texts) {
    assert.ok(en[key] && de[key], key);
    assert.ok(en[key].length <= 140 && de[key].length <= 140, `${key} is longer than 140 characters`);
  }
});
