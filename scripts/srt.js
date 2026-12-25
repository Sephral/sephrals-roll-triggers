import { GenericRollAdapter } from "./adapters/generic-adapter.js";
import { debugTrace, registerDebug } from "./debug.js";
import { registerDebugMenu, saveDebugFile } from "./debug-file.mjs";
import { registerHubModule } from "./hub.mjs";
import { registerTools } from "./menu.mjs";
import { RollTriggerService } from "./roll-trigger-service.js";
import { getInternalProfiles } from "./default-presets.js";
import { CombatTriggerService } from "./combat-service.js";
import { openRuleGallery } from "./gallery-window.js";
import { sampleWindows } from "./sample-windows.js";
import { registerTemplateHelpers } from "./templates.js";
import { getSelfTestMenuClass, getSettingsMenuClass, openTriggerManager, openTriggerTestBench, refreshTriggerManager, toggleTriggerManager } from "./trigger-manager.js";
import { TESTED_VERSIONS, noticeNewVersions, runSelfTest } from "./selftest.js";
import {
  createSettingsFacade,
  ensureModuleTranslationsLoaded,
  localize,
  MODULE_ID,
  getProfileStore,
  registerManagerMenu,
  registerSelfTestMenu,
  registerSettings,
  SETTINGS
} from "./settings.js";
import { registerTips } from "./tips.mjs";
import { registerUsage } from "./usage.mjs";

let service = null;
let combatService = null;
const DEFAULT_SCENE_CONTROL = "tokens";
const TRIGGER_MANAGER_CONTROL = "rollTriggers";

function hydrateRenderedChatMessages() {
  if (!service) return;

  for (const element of document.querySelectorAll(".message[data-message-id], li.message[data-message-id], li.chat-message[data-message-id]")) {
    const messageId = element.dataset.messageId;
    if (!messageId) continue;

    const message = game.messages?.get?.(messageId) ?? null;
    if (!message) continue;

    service.renderChatMessage(message, element);
  }
}

function scheduleChatHydration() {
  for (const delay of [0, 50, 150]) {
    globalThis.setTimeout?.(() => {
      hydrateRenderedChatMessages();
    }, delay);
  }
}

async function ensureProfileStoreInitialized() {
  const current = getProfileStore();
  if (current.length > 0) return;
  await game.settings.set(MODULE_ID, SETTINGS.PROFILES, getInternalProfiles());
}

Hooks.once("init", () => {
  registerHubModule({ moduleId: MODULE_ID, tested: TESTED_VERSIONS });
  registerTools(MODULE_ID, { tools: [{ control: `${TRIGGER_MANAGER_CONTROL}.*`, category: "tech", order: 40 }] });
  registerTips(MODULE_ID, [
    { key: "previewExamples", text: "SRT.Tips.galleryPreview", show: () => void openRuleGallery(), highlight: "[data-action='openGallery']" },
    { key: "testBench", text: "SRT.Tips.testBench", highlight: "[data-action='openTestBench']" },
    { key: "chatButtonRun", text: "SRT.Tips.chatButtonRun" },
    { key: "fileExport", text: "SRT.Tips.fileExport", highlight: "[data-action='exportTriggers']" },
    { key: "combatTriggerCreate", text: "SRT.Tips.combatTriggerCreate", highlight: "[data-action='createTrigger']" },
    { key: "profileImport", text: "SRT.Tips.profileImport", highlight: "[data-action='importProfile']" }
  ]);
  registerSettings();
  registerTemplateHelpers();
  registerManagerMenu(getSettingsMenuClass());
  registerSelfTestMenu(getSelfTestMenuClass());
  registerDebugMenu(MODULE_ID, { name: localize("Debug.Title"), label: localize("Debug.Save"), hint: localize("Debug.Hint") });
  registerDebug(() => service);
  registerUsage(MODULE_ID, {
    features: ["triggerFired", "chatButtonRun", "triggerCreate", "triggerEdit", "profileImport", "fileImport", "fileExport", "testBench", "galleryOpen", "galleryAdd", "combatTriggerCreate", "combatTriggerFired", "previewExamples", "previewEditor"],
    settings: [SETTINGS.UI_THEME, SETTINGS.DEFAULT_EXECUTION_MODE, SETTINGS.ALLOW_PLAYER_BUTTONS]
  });
});

Hooks.once("ready", async () => {
  await ensureModuleTranslationsLoaded();
  await ensureProfileStoreInitialized();
  service = new RollTriggerService({
    adapter: new GenericRollAdapter(),
    settings: createSettingsFacade(),
    trace: debugTrace
  });

  combatService = new CombatTriggerService({
    settings: createSettingsFacade(),
    trace: debugTrace
  });

  scheduleChatHydration();

  const module = game.modules.get(MODULE_ID);
  if (module) {
    module.api = {
      openManager: openTriggerManager,
      toggleManager: toggleTriggerManager,
      openTestBench: openTriggerTestBench,
      openGallery: openRuleGallery,
      runSelfTest,
      // The windows and chat cards filled with made-up rules, nothing saved (translators, testing; see samples.mjs)
      samples: () => sampleWindows(),
      // One file for all of Sephral's modules, without a message id about their latest picture
      saveDebugFile: (messageId) => saveDebugFile(messageId ?? null, { moduleId: MODULE_ID })
    };
  }
  noticeNewVersions();
});

Hooks.on("getSceneControlButtons", (controls) => {
  if (!game.user?.isGM) return;

  controls[TRIGGER_MANAGER_CONTROL] = {
    name: TRIGGER_MANAGER_CONTROL,
    title: localize("Controls.Title"),
    icon: "fa-solid fa-burst",
    visible: true,
    order: Object.keys(controls).length,
    activeTool: "toggle",
    onChange: (_event, active) => {
      if (active) toggleTriggerManagerFromSceneControl();
    },
    tools: {
      toggle: {
        name: "toggle",
        title: localize("Controls.Toggle"),
        icon: "fa-solid fa-burst",
        order: 0,
        button: true,
        visible: true,
        onChange: (_event, active) => {
          if (active) toggleTriggerManagerFromSceneControl();
        }
      }
    }
  };
});

Hooks.on("canvasReady", () => {
  installSceneControlClickFallback();
});

Hooks.on("renderSceneControls", () => {
  installSceneControlClickFallback();
});

function installSceneControlClickFallback() {
  const button = document.querySelector(`[data-control='${TRIGGER_MANAGER_CONTROL}']`);
  if (!button || button.dataset.srtClickFallbackInstalled === "true") return;

  button.dataset.srtClickFallbackInstalled = "true";
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    void toggleTriggerManagerFromSceneControl();
  });
}

function toggleTriggerManagerFromSceneControl() {
  const result = toggleTriggerManager();
  scheduleSceneControlRestore();
  return result;
}

function scheduleSceneControlRestore() {
  if (typeof ui?.controls?.activate !== "function") return;
  if (!ui.controls.controls?.[DEFAULT_SCENE_CONTROL]) return;

  window.setTimeout(() => {
    if (ui.controls.control?.name === DEFAULT_SCENE_CONTROL) return;
    ui.controls.activate({ control: DEFAULT_SCENE_CONTROL });
  }, 25);
}

function getFoundryGeneration() {
  const releaseGeneration = Number(game.release?.generation ?? NaN);
  if (Number.isFinite(releaseGeneration)) return releaseGeneration;

  const versionGeneration = Number.parseInt(String(game.version ?? "").split(".")[0] ?? "", 10);
  return Number.isFinite(versionGeneration) ? versionGeneration : 0;
}

Hooks.on("createChatMessage", async (message) => {
  if (!service) return;
  if (await service.handleDeferredRequestMessage(message)) return;
  await service.processChatMessage(message);
});

// Ready Set Roll and MidiQOL post a card first and add its rolls by an update.
Hooks.on("updateChatMessage", async (message, changed) => {
  if (!service || !service.adapter?.rollsChanged?.(changed)) return;
  await service.processChatMessage(message);
});

// Combat triggers. The hooks fire on every client, the service lets only the active GM act and counts an event once.
Hooks.on("combatTurnChange", (combat, previous, current) => {
  void combatService?.handleTurnChange(combat, previous, current);
});

Hooks.on("deleteCombat", (combat) => {
  void combatService?.handleCombatDeleted(combat);
});

Hooks.on("deleteActiveEffect", (effect) => {
  void combatService?.handleEffectDeleted(effect);
});

// The manager follows changes of the triggers made elsewhere (the gallery, another GM).
for (const hookName of ["createSetting", "updateSetting"]) {
  Hooks.on(hookName, (setting) => {
    if (setting?.key === `${MODULE_ID}.triggers`) refreshTriggerManager();
  });
}

Hooks.on("renderChatMessageHTML", (message, html) => {
  if (!service) return;
  service.renderChatMessage(message, html);
});

// dnd5e 6 fills its roll cards after the core hook and drops what was added there, so the buttons follow its hook too.
Hooks.on("dnd5e.renderChatMessage", (message, html) => {
  if (!service) return;
  service.renderChatMessage(message, html);
});

Hooks.on("renderChatLog", () => {
  scheduleChatHydration();
});

export const __test__ = {
  DEFAULT_SCENE_CONTROL,
  TRIGGER_MANAGER_CONTROL,
  getFoundryGeneration,
  installSceneControlClickFallback,
  toggleTriggerManagerFromSceneControl,
  scheduleSceneControlRestore
};