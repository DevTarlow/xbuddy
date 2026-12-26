import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import {
  createFakeChrome,
  createFakeDom,
  createVmContext,
} from './helpers/fake-dom.js';

const sharedSource = readFileSync(new URL('../shared.js', import.meta.url), 'utf8');
const popupSource = readFileSync(new URL('../popup.js', import.meta.url), 'utf8');

// popup.js is a document script, not a module. Evaluate shared.js and popup.js
// in a small DOM/chrome sandbox, then expose the handful of functions these
// regression tests drive.
const EXPORTS = `
globalThis.__popup = {
  switchMainTab,
  consumeConfirmArm,
  resetConfirmArm,
  importFullConfig,
  buildConfig,
  addFeedRule,
  updateFeedRuleMetricUI,
  updateFeedRuleRangeUI,
  updateToneEditor,
  readPopupQueryParam,
  getImportHandoffTarget,
  getState: () => ({
    activeTab,
    setupBannerDismissed,
    keywords,
    feedRules,
    isTabMode,
    importHandoffTarget,
  }),
  getElements: () => ({
    mainTabFeed,
    mainTabFollowers,
    mainTabVoice,
    mainTabSetup,
    tabPanelFeed,
    tabPanelFollowers,
    tabPanelVoice,
    tabPanelSetup,
    feedRuleAction,
    feedRuleMetric,
    feedRulePresets,
    feedRuleOp,
    feedRuleThreshold,
    feedRuleMaxRow,
    feedRuleThresholdMax,
    feedRuleMinFollowersRow,
    feedRuleMinFollowers,
    feedRulePreview,
    feedRuleAddBtn,
    feedRuleListEl,
    aiSetupBanner,
    deleteToneBtn,
    importHandoffBanner,
    importHandoffText,
    importHandoffChooseBtn,
    dismissImportHandoffBtn,
    voiceRulesImportBtn,
    voiceRulesImportInput,
    importBtn,
    importInput,
  }),
};
`;

function createPopup({ storage = {}, search = '', supportsUrlSearchParams = true } = {}) {
  const dom = createFakeDom();
  const fakeChrome = createFakeChrome({ storage });
  const context = vm.createContext(createVmContext({
    ...dom.globals,
    chrome: fakeChrome.chrome,
    URLSearchParams: supportsUrlSearchParams ? URLSearchParams : undefined,
    setTimeout: dom.timers.setTimeout,
    clearTimeout: dom.timers.clearTimeout,
    setInterval: dom.timers.setInterval,
    clearInterval: dom.timers.clearInterval,
    location: { href: `chrome-extension://test/popup.html${search}`, search },
  }));

  vm.runInContext(sharedSource, context, { filename: 'shared.js' });
  vm.runInContext(`${popupSource}\n${EXPORTS}`, context, { filename: 'popup.js' });

  return {
    context,
    popup: context.__popup,
    elements: context.__popup.getElements(),
    document: dom.document,
    timers: dom.timers,
    ...fakeChrome,
  };
}

// popup.js init() runs asynchronously. Storage and runtime stubs resolve on the
// next microtask, so a few turns let it settle before assertions.
async function settle(rounds = 12) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function flattenSetCalls(setCalls) {
  return setCalls.flatMap((items) => Object.keys(items));
}

test('the active popup tab restores from storage and switches panels', async () => {
  const env = createPopup({ storage: { xbBuddyActiveTab: 'voice' } });
  await settle();

  const { popup, elements } = env;
  assert.equal(popup.getState().activeTab, 'voice');
  assert.equal(elements.tabPanelVoice.hidden, false);
  assert.equal(elements.tabPanelFeed.hidden, true);
  assert.equal(elements.tabPanelSetup.hidden, true);
  assert.equal(elements.mainTabVoice.getAttribute('aria-selected'), 'true');
  assert.equal(elements.mainTabVoice.tabIndex, 0);
  assert.equal(elements.mainTabFeed.getAttribute('aria-selected'), 'false');
  assert.equal(elements.mainTabFeed.tabIndex, -1);

  await popup.switchMainTab('followers');
  assert.equal(popup.getState().activeTab, 'followers');
  assert.equal(elements.tabPanelFollowers.hidden, false);
  assert.equal(elements.tabPanelFeed.hidden, true);
  assert.equal(elements.mainTabFollowers.getAttribute('aria-selected'), 'true');

  await popup.switchMainTab('setup');
  assert.equal(popup.getState().activeTab, 'setup');
  assert.equal(elements.tabPanelSetup.hidden, false);
  assert.equal(elements.tabPanelFeed.hidden, true);
  assert.equal(elements.tabPanelVoice.hidden, true);
  assert.equal(elements.mainTabSetup.getAttribute('aria-selected'), 'true');
  assert.equal(elements.mainTabFeed.getAttribute('aria-selected'), 'false');

  const tabWrites = env.setCalls.filter((items) => 'xbBuddyActiveTab' in items);
  assert.equal(tabWrites.at(-1).xbBuddyActiveTab, 'setup');
});

test('an unknown tab id is ignored and a non-persisted switch does not write', async () => {
  const env = createPopup({ storage: { xbBuddyActiveTab: 'feed' } });
  await settle();

  const before = env.setCalls.length;
  await env.popup.switchMainTab('bogus');
  assert.equal(env.popup.getState().activeTab, 'feed');
  assert.equal(env.setCalls.length, before);

  await env.popup.switchMainTab('voice', false);
  assert.equal(env.popup.getState().activeTab, 'voice');
  assert.equal(env.setCalls.length, before, 'persist=false must not write storage');
});

test('inline confirmation arms on the first click and runs on the second', async () => {
  const env = createPopup();
  await settle();
  const btn = env.document.createElement('button');
  btn.textContent = 'Clear all';

  assert.equal(env.popup.consumeConfirmArm(btn, 'Click again to clear'), false);
  assert.equal(btn.textContent, 'Click again to clear');
  assert.equal(btn.classList.contains('btn-confirm-armed'), true);
  assert.equal(env.timers.pending.size, 1);

  assert.equal(env.popup.consumeConfirmArm(btn, 'Click again to clear'), true);
  assert.equal(btn.textContent, 'Clear all');
  assert.equal(btn.classList.contains('btn-confirm-armed'), false);
  assert.equal(env.timers.pending.size, 0, 'acting must clear the timer');
});

test('an armed confirmation disarms after the timeout or an explicit reset', async () => {
  const env = createPopup();
  await settle();
  const btn = env.document.createElement('button');
  btn.textContent = 'Delete';
  env.popup.consumeConfirmArm(btn, 'Confirm delete');

  env.timers.runAll();
  assert.equal(btn.textContent, 'Delete');
  assert.equal(btn.classList.contains('btn-confirm-armed'), false);

  env.popup.consumeConfirmArm(btn, 'Confirm delete');
  assert.equal(btn.classList.contains('btn-confirm-armed'), true);
  env.popup.resetConfirmArm(btn);
  assert.equal(btn.textContent, 'Delete');
  assert.equal(btn.classList.contains('btn-confirm-armed'), false);
  assert.equal(env.timers.pending.size, 0);
});

test('switching the tone editor disarms the delete confirmation', async () => {
  const env = createPopup();
  await settle();

  const { deleteToneBtn } = env.elements;
  deleteToneBtn.textContent = 'Delete tone';
  env.popup.consumeConfirmArm(deleteToneBtn, 'Confirm delete');
  assert.equal(deleteToneBtn.classList.contains('btn-confirm-armed'), true);

  env.popup.updateToneEditor();
  assert.equal(deleteToneBtn.classList.contains('btn-confirm-armed'), false);
  assert.equal(deleteToneBtn.textContent, 'Delete tone');
});

test('the dismissed AI setup banner survives a config import', async () => {
  const env = createPopup({ storage: { xbBuddySetupBannerDismissed: true } });
  await settle();

  assert.equal(env.popup.getState().setupBannerDismissed, true);
  assert.equal(env.elements.aiSetupBanner.hidden, true);

  await env.popup.importFullConfig({
    version: 8,
    positive: ['ai'],
    llm: { provider: 'openai', model: 'gpt-4o-mini' },
    // A config must not be able to flip this local-only preference.
    setupBannerDismissed: false,
    xbBuddySetupBannerDismissed: false,
  });
  await settle();

  assert.equal(env.popup.getState().setupBannerDismissed, true);
  assert.equal(env.elements.aiSetupBanner.hidden, true);
  assert.equal(flattenSetCalls(env.setCalls).includes('xbBuddySetupBannerDismissed'), false);
  assert.deepEqual([...env.popup.getState().keywords], ['ai']);
});

test('a config import does not dismiss an undismissed AI setup banner', async () => {
  const env = createPopup();
  await settle();

  assert.equal(env.popup.getState().setupBannerDismissed, false);

  await env.popup.importFullConfig({
    version: 8,
    llm: { provider: 'openai', model: 'gpt-4o-mini' },
    xbBuddySetupBannerDismissed: true,
  });
  await settle();

  assert.equal(env.popup.getState().setupBannerDismissed, false);
  assert.equal(env.elements.aiSetupBanner.hidden, false);
  assert.equal(flattenSetCalls(env.setCalls).includes('xbBuddySetupBannerDismissed'), false);
});

test('readPopupQueryParam decodes the popup handoff parameters', async () => {
  const search = '?mode=tab&tab=voice&handoff=import&label=voice%20rules&bad=%E0%A4%A';
  for (const supportsUrlSearchParams of [true, false]) {
    const env = createPopup({ search, supportsUrlSearchParams });
    await settle();

    assert.equal(env.popup.readPopupQueryParam('mode'), 'tab');
    assert.equal(env.popup.readPopupQueryParam('tab'), 'voice');
    assert.equal(env.popup.readPopupQueryParam('handoff'), 'import');
    assert.equal(env.popup.readPopupQueryParam('label'), 'voice rules');
    assert.equal(env.popup.readPopupQueryParam('missing'), '');
    assert.equal(env.popup.readPopupQueryParam('tab'), 'voice');
    assert.equal(typeof env.popup.readPopupQueryParam('bad'), 'string');
  }
});

test('the import handoff highlights the target Import button until it is clicked', async () => {
  const env = createPopup({ search: '?mode=tab&tab=voice&handoff=import' });
  await settle();

  const { popup, elements, document } = env;
  assert.equal(popup.getState().isTabMode, true);
  assert.equal(document.body.classList.contains('tab-mode'), true);
  assert.equal(popup.getImportHandoffTarget(), 'voice');
  assert.equal(popup.getState().importHandoffTarget, 'voice');
  assert.equal(elements.importHandoffBanner.hidden, false);
  assert.match(elements.importHandoffText.textContent, /\.md or \.txt/);
  assert.equal(elements.voiceRulesImportBtn.classList.contains('btn-import-awaiting'), true);
  assert.equal(elements.importBtn.classList.contains('btn-import-awaiting'), false);

  elements.voiceRulesImportBtn.click();
  assert.equal(popup.getState().importHandoffTarget, '');
  assert.equal(elements.importHandoffBanner.hidden, true);
  assert.equal(elements.voiceRulesImportBtn.classList.contains('btn-import-awaiting'), false);
});

test('the import handoff Choose file button opens the matching picker', async () => {
  const voiceEnv = createPopup({ search: '?mode=tab&tab=voice&handoff=import' });
  await settle();
  let voiceInputClicks = 0;
  voiceEnv.elements.voiceRulesImportInput.addEventListener('click', () => {
    voiceInputClicks += 1;
  });

  voiceEnv.elements.importHandoffChooseBtn.click();
  assert.equal(voiceInputClicks, 1);
  assert.equal(voiceEnv.popup.getState().importHandoffTarget, '');
  assert.equal(voiceEnv.elements.importHandoffBanner.hidden, true);

  const setupEnv = createPopup({ search: '?mode=tab&tab=setup&handoff=import' });
  await settle();
  let setupInputClicks = 0;
  setupEnv.elements.importInput.addEventListener('click', () => {
    setupInputClicks += 1;
  });

  setupEnv.elements.importHandoffChooseBtn.click();
  assert.equal(setupInputClicks, 1);
  assert.equal(setupEnv.popup.getState().importHandoffTarget, '');
  assert.equal(setupEnv.elements.importHandoffBanner.hidden, true);
});

test('the import handoff banner follows the target tab and can be dismissed', async () => {
  const env = createPopup({ search: '?mode=tab&tab=setup&handoff=import' });
  await settle();

  const { popup, elements } = env;
  assert.equal(popup.getState().importHandoffTarget, 'setup');
  assert.equal(elements.importHandoffBanner.hidden, false);
  assert.equal(elements.importBtn.classList.contains('btn-import-awaiting'), true);
  assert.equal(elements.voiceRulesImportBtn.classList.contains('btn-import-awaiting'), false);

  await popup.switchMainTab('feed');
  assert.equal(elements.importHandoffBanner.hidden, true);
  assert.equal(elements.importBtn.classList.contains('btn-import-awaiting'), false);

  await popup.switchMainTab('followers');
  assert.equal(popup.getState().activeTab, 'followers');
  assert.equal(elements.tabPanelFollowers.hidden, false);
  assert.equal(elements.tabPanelFeed.hidden, true);
  assert.equal(elements.mainTabFollowers.getAttribute('aria-selected'), 'true');

  await popup.switchMainTab('setup');
  assert.equal(elements.importHandoffBanner.hidden, false);
  assert.equal(elements.importBtn.classList.contains('btn-import-awaiting'), true);

  elements.dismissImportHandoffBtn.click();
  assert.equal(popup.getState().importHandoffTarget, '');
  assert.equal(elements.importHandoffBanner.hidden, true);
  assert.equal(elements.importBtn.classList.contains('btn-import-awaiting'), false);
});

test('a missing or invalid tab query leaves the saved tab selected', async () => {
  const cases = [
    { search: '?mode=tab&handoff=import', storage: { xbBuddyActiveTab: 'voice' }, expected: 'voice' },
    { search: '?mode=tab&tab=bogus&handoff=import', storage: { xbBuddyActiveTab: 'setup' }, expected: 'setup' },
    { search: '?mode=tab&tab=&handoff=import', storage: {}, expected: 'feed' },
  ];

  for (const { search, storage, expected } of cases) {
    const env = createPopup({ search, storage });
    await settle();
    assert.equal(env.popup.getState().activeTab, expected, search);
    assert.equal(env.popup.getState().importHandoffTarget, '');
    assert.equal(env.elements.importHandoffBanner.hidden, true);
  }
});

test('a valid tab query overrides the saved tab', async () => {
  const env = createPopup({
    storage: { xbBuddyActiveTab: 'feed' },
    search: '?mode=tab&tab=setup&handoff=import',
  });
  await settle();

  assert.equal(env.popup.getState().activeTab, 'setup');
  assert.equal(env.elements.tabPanelSetup.hidden, false);
  assert.equal(env.elements.tabPanelFeed.hidden, true);
  assert.equal(env.elements.mainTabSetup.getAttribute('aria-selected'), 'true');
});

test('ratio feed rule UI adapts operators, presets, minFollowers, and export/import', async () => {
  const env = createPopup();
  await settle();

  const { popup, elements } = env;
  // Default metric is count-based: presets and minFollowers are hidden, no "outside" op
  assert.equal(elements.feedRulePresets.hidden, true);
  assert.equal(elements.feedRuleMinFollowersRow.style.display, 'none');
  assert.deepEqual(
    elements.feedRuleOp.children.map((opt) => opt.value),
    ['lt', 'gt', 'between']
  );

  // Switch to Following / Followers %
  elements.feedRuleMetric.value = 'followRatio';
  popup.updateFeedRuleMetricUI();

  assert.equal(elements.feedRulePresets.hidden, false);
  assert.equal(elements.feedRuleMinFollowersRow.style.display, '');
  assert.deepEqual(
    elements.feedRuleOp.children.map((opt) => opt.value),
    ['lt', 'gt', 'between', 'outside']
  );
  assert.equal(elements.feedRuleOp.children[0].textContent, 'under');

  // Click 1:1 (±20%) preset while Action = Hide -> outside 80%–120%
  elements.feedRuleAction.value = 'hide';
  const bandPreset = elements.feedRulePresets.children.find(
    (btn) => btn.dataset.preset === '1to1-band'
  );
  assert.ok(bandPreset);
  bandPreset.click();

  assert.equal(elements.feedRuleOp.value, 'outside');
  assert.equal(elements.feedRuleThreshold.value, '80');
  assert.equal(elements.feedRuleThresholdMax.value, '120');
  assert.equal(elements.feedRuleMaxRow.style.display, '');
  assert.equal(
    elements.feedRulePreview.textContent,
    'Preview: Hide posts from accounts with following outside 80%–120% of followers'
  );

  // Add optional min followers and save rule
  elements.feedRuleMinFollowers.value = '1k';
  await popup.addFeedRule();

  assert.equal(popup.getState().feedRules.length, 1);
  assert.deepEqual({ ...popup.getState().feedRules[0] }, {
    metric: 'followRatio',
    op: 'outside',
    threshold: 80,
    thresholdMax: 120,
    minFollowers: 1000,
    action: 'hide',
  });

  // Clicking 1:1 (±20%) with Highlight switches op to between
  elements.feedRuleAction.value = 'highlight';
  bandPreset.click();
  assert.equal(elements.feedRuleOp.value, 'between');

  // Switching back to a count metric removes "outside" and resets op to "lt"
  elements.feedRuleOp.value = 'outside';
  elements.feedRuleMetric.value = 'followers';
  popup.updateFeedRuleMetricUI();
  assert.equal(elements.feedRulePresets.hidden, true);
  assert.equal(elements.feedRuleMinFollowersRow.style.display, 'none');
  assert.equal(elements.feedRuleOp.value, 'lt');
  assert.equal(elements.feedRuleThreshold.value, '');

  // Export/import round-trips ratio rules cleanly
  const exported = popup.buildConfig();
  const importEnv = createPopup();
  await settle();
  await importEnv.popup.importFullConfig(exported);
  await settle();
  assert.equal(importEnv.popup.getState().feedRules.length, 1);
  assert.deepEqual({ ...importEnv.popup.getState().feedRules[0] }, {
    metric: 'followRatio',
    op: 'outside',
    threshold: 80,
    thresholdMax: 120,
    minFollowers: 1000,
    action: 'hide',
  });
});

test('Follows you and You follow boolean rules hide numeric inputs, preview immediately, and export/import', async () => {
  const env = createPopup();
  await settle();

  const { popup, elements } = env;
  elements.feedRuleAction.value = 'hide';
  elements.feedRuleMetric.value = 'followsYou';
  popup.updateFeedRuleMetricUI();

  assert.equal(elements.feedRulePresets.hidden, true);
  assert.equal(elements.feedRuleThreshold.style.display, 'none');
  assert.equal(elements.feedRuleMaxRow.style.display, 'none');
  assert.equal(elements.feedRuleMinFollowersRow.style.display, 'none');
  assert.deepEqual(
    elements.feedRuleOp.children.map((opt) => opt.value),
    ['is', 'isNot']
  );
  assert.equal(elements.feedRuleOp.children[0].textContent, 'Yes (follows you)');
  assert.equal(
    elements.feedRulePreview.textContent,
    'Preview: Hide posts from accounts that follow you'
  );

  await popup.addFeedRule();
  assert.equal(popup.getState().feedRules.length, 1);
  assert.deepEqual({ ...popup.getState().feedRules[0] }, {
    metric: 'followsYou',
    op: 'is',
    action: 'hide',
  });

  // Switching back to a count metric restores the threshold input and count ops
  elements.feedRuleMetric.value = 'followers';
  popup.updateFeedRuleMetricUI();
  assert.equal(elements.feedRuleThreshold.style.display, '');
  assert.deepEqual(
    elements.feedRuleOp.children.map((opt) => opt.value),
    ['lt', 'gt', 'between']
  );

  // Export/import preserves boolean rules
  const exported = popup.buildConfig();
  const importEnv = createPopup();
  await settle();
  await importEnv.popup.importFullConfig(exported);
  await settle();
  assert.deepEqual({ ...importEnv.popup.getState().feedRules[0] }, {
    metric: 'followsYou',
    op: 'is',
    action: 'hide',
  });
});
