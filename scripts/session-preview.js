import { escapeHtml, TRIGGER_OUTPUT_FLAG } from "./actions.js";
import { GenericRollAdapter } from "./adapters/generic-adapter.js";
import { format, localize, MODULE_ID } from "./settings.js";
import { allowsRepeatedMatches, matchTrigger } from "./triggers.js";

// "Try a rule against the last session": how often a rule would have fired on the roll messages of the last session.
// Nothing runs: the rolls are read from the chat log, turned into roll events like the live processing does and
// checked with the same matching (matchTrigger). No action is executed, nothing is posted or written.
// The pure helpers (which messages are the last session, counting, the words) come first, the reading of the chat log
// and the HTML at the end.

// A pause of more than this between two roll messages ends a session.
export const SESSION_GAP_MS = 6 * 60 * 60 * 1000;
// Never look at more roll messages than this, however long the session ran.
export const SESSION_MAX_MESSAGES = 300;
export const MAX_EXAMPLES = 3;

/**
 * The roll messages of the last session: the newest ones that follow each other without a pause of more than gapMs,
 * at most max of them.
 * @param {{timestamp: number}[]} entries   Roll messages in any order
 * @returns {object[]}                      The last session, oldest first
 */
export function selectSessionMessages(entries, { gapMs = SESSION_GAP_MS, max = SESSION_MAX_MESSAGES } = {}) {
  const sorted = (entries ?? [])
    .filter((entry) => Number.isFinite(Number(entry?.timestamp)))
    .sort((left, right) => Number(left.timestamp) - Number(right.timestamp));
  const picked = [];
  for (let index = sorted.length - 1; index >= 0 && picked.length < max; index -= 1) {
    const entry = sorted[index];
    const newer = picked.at(-1);
    if (newer && Number(newer.timestamp) - Number(entry.timestamp) > gapMs) break;
    picked.push(entry);
  }
  return picked.reverse();
}

/**
 * How often one rule would have fired on the events, and the newest examples. A rule fires once per roll message
 * unless it opts out of that (oncePerMessage). Disabled does not matter here, a rule not added yet is checked as well.
 * The combat state filter is left out: whether a combat ran back then is not known.
 * @returns {{count: number, examples: object[], ignoredCombatFilter: boolean}}
 */
export function countRuleMatches(trigger, events, { respectPrivateRolls = false, defaultExecutionMode = "confirm-gm" } = {}) {
  const filters = { ...(trigger?.filters ?? {}) };
  const ignoredCombatFilter = Boolean(filters.combatState) && filters.combatState !== "any";
  if (ignoredCombatFilter) filters.combatState = "any";
  const probe = { ...trigger, enabled: true, filters };
  const repeated = allowsRepeatedMatches(trigger);
  const fired = new Set();
  const hits = [];
  for (const event of events ?? []) {
    let match = null;
    try {
      match = matchTrigger(probe, event, { respectPrivateRolls, defaultExecutionMode });
    } catch {
      match = null;
    }
    if (!match) continue;
    const key = event.messageId ?? event.rawMessage?.id ?? null;
    if (!repeated && key != null) {
      if (fired.has(key)) continue;
      fired.add(key);
    }
    hits.push(event);
  }
  return { count: hits.length, examples: hits.slice(-MAX_EXAMPLES), ignoredCombatFilter };
}

/** What an example shows: who rolled, the roll, its result and the time. */
export function describeExample(event) {
  const message = event?.rawMessage ?? null;
  const speaker = event?.actorName ?? message?.alias ?? message?.speaker?.alias ?? event?.user?.name ?? "";
  const dice = (event?.diceResults ?? []).slice(0, 8).map((entry) => `d${entry.faces}: ${entry.value}`).join(", ");
  return {
    speaker: String(speaker),
    formula: String(event?.formula ?? ""),
    total: event?.total ?? null,
    dice,
    timestamp: Number(message?.timestamp ?? event?.timestamp ?? 0) || null
  };
}

/** Reads the roll messages of a chat log: supported by the adapter, not a card a rule posted itself. */
export function collectRollMessages(messages, adapter = new GenericRollAdapter()) {
  const found = [];
  for (const message of messages ?? []) {
    try {
      if (!adapter.supportsMessage(message)) continue;
      if (message.getFlag?.(MODULE_ID, TRIGGER_OUTPUT_FLAG)) continue;
      found.push(message);
    } catch {
      // A message of an unknown shape is simply not part of the preview
    }
  }
  return found;
}

const nextTurn = () => new Promise((resolve) => globalThis.setTimeout?.(resolve, 0) ?? resolve());

/**
 * The index of the last session: its roll events, read once and checked as often as needed.
 * @returns {Promise<{messageCount: number, rollCount: number, from: number|null, to: number|null, events: object[], capped: boolean}>}
 */
export async function buildSessionIndex({ messages = globalThis.game?.messages?.contents ?? [], adapter = new GenericRollAdapter(), gapMs = SESSION_GAP_MS, max = SESSION_MAX_MESSAGES, chunk = 40, yieldFn = nextTurn } = {}) {
  const rollMessages = collectRollMessages(messages, adapter);
  const session = selectSessionMessages(rollMessages, { gapMs, max });
  const events = [];
  let done = 0;
  for (const message of session) {
    try {
      events.push(...adapter.extractRollEvents(message));
    } catch {
      // Same: a message that cannot be read is left out
    }
    done += 1;
    if (done % chunk === 0) await yieldFn();
  }
  return {
    messageCount: session.length,
    rollCount: events.length,
    from: session[0]?.timestamp ?? null,
    to: session.at(-1)?.timestamp ?? null,
    events,
    capped: rollMessages.length > session.length && session.length >= max
  };
}

/* -------------------------------------------- */
/*  Words and HTML                              */
/* -------------------------------------------- */

function stamp(value) {
  if (!Number.isFinite(Number(value)) || !value) return "";
  const lang = globalThis.game?.i18n?.lang ?? "en";
  try {
    return new Date(Number(value)).toLocaleString(lang, { dateStyle: "short", timeStyle: "short" });
  } catch {
    return new Date(Number(value)).toISOString();
  }
}

/** The line over the gallery: what the preview looked at. */
export function describeSession(index) {
  if (!index?.rollCount) return localize("Preview.NoRolls");
  const key = index.capped ? "Preview.SessionCapped" : "Preview.Session";
  return format(key, { rolls: index.rollCount, from: stamp(index.from), to: stamp(index.to), max: SESSION_MAX_MESSAGES });
}

/** The view of one result: the count in words and the examples. */
export function buildPreviewView(result, index) {
  const count = result?.count ?? 0;
  const noRolls = !index?.rollCount;
  const countText = noRolls
    ? localize("Preview.NoRollsShort")
    : count === 0 ? localize("Preview.None")
      : count === 1 ? localize("Preview.One")
        : format("Preview.Many", { count });
  return {
    count,
    countText,
    noRolls,
    hint: result?.ignoredCombatFilter ? localize("Preview.CombatFilter") : "",
    examples: (result?.examples ?? []).map((event) => {
      const example = describeExample(event);
      return {
        speaker: example.speaker || localize("Preview.Unknown"),
        roll: [example.formula, example.dice ? `(${example.dice})` : ""].filter(Boolean).join(" "),
        total: example.total == null ? "" : format("Preview.Result", { total: example.total }),
        time: stamp(example.timestamp)
      };
    })
  };
}

/** The preview as HTML: the count line, and with matches a fold-out list of up to three examples. */
export function renderPreviewHtml(view) {
  const hint = view.hint ? `<p class="srt-preview__hint">${escapeHtml(view.hint)}</p>` : "";
  const icon = `<i class="fa-solid ${view.count ? "fa-clock-rotate-left" : "fa-circle-minus"} srt-preview__icon" aria-hidden="true"></i>`;
  if (!view.examples.length) {
    return `<div class="srt-preview srt-preview--empty${view.noRolls ? " is-muted" : ""}"><p class="srt-preview__line">${icon}<span>${escapeHtml(view.countText)}</span></p>${hint}</div>`;
  }
  const items = view.examples.map((example) => `<li><strong>${escapeHtml(example.speaker)}</strong> <span>${escapeHtml(example.roll)}</span> <span class="srt-preview__total">${escapeHtml(example.total)}</span>${example.time ? ` <span class="srt-preview__time">${escapeHtml(example.time)}</span>` : ""}</li>`).join("");
  return `<details class="srt-preview"><summary class="srt-preview__line">${icon}<span>${escapeHtml(view.countText)}</span><span class="srt-preview__more">${escapeHtml(localize("Preview.Examples"))}</span></summary><ul class="srt-preview__examples">${items}</ul>${hint}</details>`;
}

/** The "being calculated" state before the result is there. */
export function renderPreviewPending() {
  return `<div class="srt-preview srt-preview--pending"><p class="srt-preview__line"><i class="fa-solid fa-spinner fa-spin-pulse srt-preview__icon" aria-hidden="true"></i><span>${escapeHtml(localize("Preview.Pending"))}</span></p></div>`;
}

/** Combat rules cannot be tried against chat rolls, the card says so. */
export function renderPreviewCombat() {
  return `<div class="srt-preview srt-preview--combat is-muted"><p class="srt-preview__line"><i class="fa-solid fa-circle-info srt-preview__icon" aria-hidden="true"></i><span>${escapeHtml(localize("Preview.Combat"))}</span></p></div>`;
}

export const __test__ = { stamp };
