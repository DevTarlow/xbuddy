import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import {
  createFakeChrome,
  createFakeDom,
  createVmContext,
} from './helpers/fake-dom.js';

const fcSource = readFileSync(new URL('../follower-checker.js', import.meta.url), 'utf8');
const uiSource = readFileSync(new URL('../follower-checker-ui.js', import.meta.url), 'utf8');

function createUiEnv({ storage = {}, runtimeMessage = { ok: true } } = {}) {
  const dom = createFakeDom();
  const fakeChrome = createFakeChrome({ storage, runtimeMessage });
  const toasts = [];

  const context = vm.createContext(createVmContext({
    ...dom.globals,
    chrome: fakeChrome.chrome,
    showToast: (msg, type) => { toasts.push({ msg, type }); },
    setTimeout: dom.timers.setTimeout,
    clearTimeout: dom.timers.clearTimeout,
  }));

  vm.runInContext(fcSource, context, { filename: 'follower-checker.js' });
  vm.runInContext(uiSource, context, { filename: 'follower-checker-ui.js' });

  return {
    hooks: context.__xbFollowerUiTestHooks,
    document: dom.document,
    toasts,
    ...fakeChrome,
  };
}

async function settle(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test('Follower Checker UI renders counts, unfollowed churn, non-mutuals, and whitelist actions', async () => {
  const env = createUiEnv({
    storage: {
      xbuddy_follower_checker: {
        selfHandle: 'me',
        lastFollowersScanAt: '2026-12-22T10:00:00.000Z',
        lastFollowingScanAt: '2026-12-22T10:05:00.000Z',
        followers: {
          mutual: { handle: 'mutual', displayName: 'Mutual', avatarUrl: '', bio: null },
        },
        following: {
          mutual: { handle: 'mutual', displayName: 'Mutual', avatarUrl: '', bio: null, followsYouIndicator: true },
          churner: { handle: 'churner', displayName: 'Churner', avatarUrl: '', bio: null, followsYouIndicator: false },
          celeb: { handle: 'celeb', displayName: 'Celeb', avatarUrl: '', bio: null, followsYouIndicator: false },
        },
        firstSeenFollowing: {
          mutual: '2026-12-01T00:00:00.000Z',
          churner: '2026-12-02T00:00:00.000Z',
          celeb: '2026-12-03T00:00:00.000Z',
        },
        unfollowedHistory: [
          {
            user: { handle: 'churner', displayName: 'Churner', avatarUrl: '', bio: null },
            detectedAt: '2026-12-22T10:00:00.000Z',
            dismissed: false,
          },
        ],
        whitelist: [],
      },
    },
  });
  await settle();

  const { document } = env;
  assert.equal(document.getElementById('fc-handle-display').textContent, '@me');
  assert.equal(document.getElementById('fc-subtab-unfollowed').textContent, 'Unfollowed (1)');
  assert.equal(document.getElementById('fc-subtab-nonmutuals').textContent, 'Not Back (2)');
  assert.equal(document.getElementById('fc-subtab-whitelist').textContent, 'VIPs (0)');

  // Dismiss churner
  const unfollowedRow = document.getElementById('fc-unfollowed-list').querySelector('.fc-user-row');
  assert.ok(unfollowedRow);
  const dismissBtn = unfollowedRow.querySelector('.fc-row-btn');
  dismissBtn.click();
  await settle();
  assert.equal(document.getElementById('fc-subtab-unfollowed').textContent, 'Unfollowed (0)');

  // Switch to Not Back and whitelist celeb
  env.hooks.switchSubtab('nonmutuals');
  assert.equal(document.getElementById('fc-panel-nonmutuals').hidden, false);
  const nmRows = document.getElementById('fc-nonmutuals-list').querySelectorAll('.fc-user-row');
  assert.equal(nmRows.length, 2);

  // Second row is celeb (2026-12-03 after 2026-12-02) -> Whitelist
  nmRows[1].querySelector('.fc-row-btn').click();
  await settle();
  assert.equal(document.getElementById('fc-subtab-nonmutuals').textContent, 'Not Back (1)');
  assert.equal(document.getElementById('fc-subtab-whitelist').textContent, 'VIPs (1)');

  // Remaining row (churner) -> click × to remove after manually unfollowing
  const remainingRow = document.getElementById('fc-nonmutuals-list').querySelector('.fc-user-row');
  const removeBtn = remainingRow.querySelector('.fc-row-remove-btn');
  assert.ok(removeBtn);
  removeBtn.click();
  await settle();
  assert.equal(document.getElementById('fc-subtab-nonmutuals').textContent, 'Not Back (0)');
  assert.equal(document.getElementById('fc-subtab-whitelist').textContent, 'VIPs (1)');
});

test('Follower Checker UI sends scrollMode and mode when triggering scans', async () => {
  const env = createUiEnv({
    storage: {
      xbuddy_follower_checker: {
        selfHandle: 'devtarlow',
        lastFollowersScanAt: null,
        lastFollowingScanAt: null,
        followers: {},
        following: {},
        firstSeenFollowing: {},
        unfollowedHistory: [],
        whitelist: [],
      },
    },
    runtimeMessage: {
      ok: true,
      job: { active: true, mode: 'full', scrollMode: 'manual', step: 'followers', selfHandle: 'devtarlow' },
    },
  });
  await settle();

  const scrollSelect = env.document.getElementById('fc-scroll-mode-select');
  scrollSelect.value = 'manual';
  env.document.getElementById('fc-scan-full-btn').click();
  await settle();

  const startMsg = env.messageCalls.find((m) => m.type === 'xb:fc-start-scan');
  assert.ok(startMsg);
  assert.equal(startMsg.mode, 'full');
  assert.equal(startMsg.scrollMode, 'manual');
  assert.equal(startMsg.selfHandle, 'devtarlow');
  assert.equal(env.document.getElementById('fc-active-scan-box').hidden, false);
});
