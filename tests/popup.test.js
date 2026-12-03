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
  updateToneEditor,
  getState: () => ({
    activeTab,
    setupBannerDismissed,
    keywords,
  }),
  getElements: () => ({
    mainTabFeed,
    mainTabVoice,
    mainTabSetup,
    tabPanelFeed,
    tabPanelVoice,
    tabPanelSetup,
    aiSetupBanner,
    deleteToneBtn,
  }),
};
`;

function createPopup({ storage = {} } = {}) {
  const dom = createFakeDom();
  const fakeChrome = createFakeChrome({ storage });
  const context = vm.createContext(createVmContext({
    ...dom.globals,
    chrome: fakeChrome.chrome,
    setTimeout: dom.timers.setTimeout,
    clearTimeout: dom.timers.clearTimeout,
    setInterval: dom.timers.setInterval,
    clearInterval: dom.timers.clearInterval,
    location: { href: 'chrome-extension://test/popup.html' },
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
