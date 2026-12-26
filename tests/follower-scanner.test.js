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
const scannerSource = readFileSync(new URL('../follower-scanner.js', import.meta.url), 'utf8');

function createScannerEnv({
  href = 'https://example.com/not-x',
  storage = {},
  scrollHeight = 2000,
  innerHeight = 800,
} = {}) {
  const dom = createFakeDom();
  const fakeChrome = createFakeChrome({ storage });
  const url = new URL(href);
  let scrollY = 0;

  dom.document.documentElement.scrollHeight = scrollHeight;
  dom.window.innerHeight = innerHeight;
  Object.defineProperty(dom.window, 'scrollY', {
    get: () => scrollY,
    set: (v) => { scrollY = v; },
    configurable: true,
  });
  dom.window.scrollBy = (_dx, dy) => {
    const maxScroll = Math.max(0, (dom.document.documentElement.scrollHeight || 0) - dom.window.innerHeight);
    scrollY = Math.min(maxScroll, Math.max(0, scrollY + dy));
  };

  const toasts = [];
  const context = vm.createContext(createVmContext({
    ...dom.globals,
    chrome: fakeChrome.chrome,
    setTimeout: dom.timers.setTimeout,
    clearTimeout: dom.timers.clearTimeout,
    setInterval: dom.timers.setInterval,
    clearInterval: dom.timers.clearInterval,
    showPageToast: (msg, type) => { toasts.push({ msg, type }); },
    location: {
      href: url.href,
      pathname: url.pathname,
      search: url.search,
    },
  }));

  vm.runInContext(fcSource, context, { filename: 'follower-checker.js' });
  vm.runInContext(scannerSource, context, { filename: 'follower-scanner.js' });

  return {
    context,
    hooks: context.__xbFollowerScannerTestHooks,
    fc: {
      applyFollowersScan: context.applyFollowersScan,
      applyFollowingScan: context.applyFollowingScan,
      createDefaultFollowerCheckerState: context.createDefaultFollowerCheckerState,
      addToWhitelist: context.addToWhitelist,
      setSelfHandle: context.setSelfHandle,
    },
    document: dom.document,
    window: dom.window,
    timers: dom.timers,
    toasts,
    setLocation: (nextHref) => {
      const next = new URL(nextHref);
      context.location.href = next.href;
      context.location.pathname = next.pathname;
      context.location.search = next.search;
    },
    setScrollY: (val) => { scrollY = val; },
    setScrollHeight: (val) => { dom.document.documentElement.scrollHeight = val; },
    ...fakeChrome,
  };
}

function makeUserCell(document, {
  handle,
  displayName,
  avatarUrl = `https://pbs.twimg.com/profile_images/${handle}.jpg`,
  bio = '',
  followsYou = false,
} = {}) {
  const cell = document.createElement('div');
  cell.setAttribute('data-testid', 'UserCell');

  const img = document.createElement('img');
  img.setAttribute('src', avatarUrl);
  img.src = avatarUrl;
  cell.appendChild(img);

  const nameLink = document.createElement('a');
  nameLink.setAttribute('href', `/${handle}`);
  nameLink.textContent = displayName;
  cell.appendChild(nameLink);

  const handleSpan = document.createElement('span');
  handleSpan.textContent = `@${handle}`;
  cell.appendChild(handleSpan);

  if (followsYou) {
    const ind = document.createElement('div');
    ind.setAttribute('data-testid', 'userFollowIndicator');
    ind.textContent = 'Follows you';
    cell.appendChild(ind);
  }

  if (bio) {
    const desc = document.createElement('div');
    desc.setAttribute('data-testid', 'UserDescription');
    desc.textContent = bio;
    cell.appendChild(desc);
  }

  return cell;
}

function mountPrimaryColumn(document) {
  const primary = document.createElement('div');
  primary.setAttribute('data-testid', 'primaryColumn');
  document.body.appendChild(primary);
  return primary;
}

test('extractUserFromCell captures handle, displayName, avatarUrl, bio, and followsYouIndicator', () => {
  const env = createScannerEnv();
  const cell = makeUserCell(env.document, {
    handle: 'Alice_Dev',
    displayName: 'Alice Builder',
    bio: 'Shipping things on X',
    followsYou: true,
  });

  const user = env.hooks.extractUserFromCell(cell);
  assert.deepEqual(JSON.parse(JSON.stringify(user)), {
    handle: 'alice_dev',
    displayName: 'Alice Builder',
    avatarUrl: 'https://pbs.twimg.com/profile_images/Alice_Dev.jpg',
    bio: 'Shipping things on X',
    followsYouIndicator: true,
  });
});

test('startListScan rejects /verified_followers so non-verified followers are never diffed', () => {
  const env = createScannerEnv({ href: 'https://x.com/me/verified_followers' });
  const res = env.hooks.startListScan({ selfHandle: 'me', listType: 'followers' });
  assert.equal(res.ok, false);
  assert.match(res.error, /verified_followers/);
  assert.equal(env.hooks.getActiveScan(), null);
});

test('detectRateLimitOrRetry catches retry prompts while ignoring user bio text', () => {
  const env = createScannerEnv({ href: 'https://x.com/me/followers' });
  const primary = mountPrimaryColumn(env.document);
  primary.appendChild(makeUserCell(env.document, {
    handle: 'alice',
    displayName: 'Alice',
    bio: 'If it fails, try again later!',
  }));

  assert.equal(env.hooks.detectRateLimitOrRetry(), null);

  const retryBtn = env.document.createElement('button');
  retryBtn.textContent = 'Retry';
  primary.appendChild(retryBtn);

  assert.equal(env.hooks.detectRateLimitOrRetry(), 'X showed a Retry prompt');
});

test('canceling or navigating away mid-scan discards partial results without touching unfollowedHistory', async () => {
  const initialState = envStateWithFollowers(['alice', 'bob']);
  const env = createScannerEnv({
    href: 'https://x.com/me/followers',
    storage: { xbuddy_follower_checker: initialState },
  });
  const primary = mountPrimaryColumn(env.document);
  primary.appendChild(makeUserCell(env.document, { handle: 'alice', displayName: 'Alice' }));

  const startRes = env.hooks.startListScan({ selfHandle: 'me', listType: 'followers' });
  assert.equal(startRes.ok, true);
  assert.ok(env.document.body.querySelector('.xb-scan-overlay'));

  // Navigate to home mid-scan
  env.setLocation('https://x.com/home');
  env.hooks.handleRouteChange();

  assert.equal(env.hooks.getActiveScan(), null);
  assert.equal(env.document.body.querySelector('.xb-scan-overlay'), null);
  assert.equal(env.setCalls.length, 0, 'canceled scan must not write follower state');
});

test('auto-scroll scan completes only after 3 consecutive idle cycles with no spinner', async () => {
  const initialState = envStateWithFollowers(['alice', 'bob']);
  const env = createScannerEnv({
    href: 'https://x.com/me/followers',
    storage: { xbuddy_follower_checker: initialState },
    scrollHeight: 800,
    innerHeight: 800,
  });
  const primary = mountPrimaryColumn(env.document);
  primary.appendChild(makeUserCell(env.document, { handle: 'alice', displayName: 'Alice' }));

  env.hooks.startListScan({ selfHandle: 'me', listType: 'followers', scrollMode: 'auto' });

  // Run scheduled timer cycles until completion
  env.timers.runAll();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(env.hooks.getActiveScan(), null);
  const saved = env.store.xbuddy_follower_checker;
  assert.ok(saved, 'completed scan should persist state');
  assert.deepEqual(Object.keys(saved.followers), ['alice']);
  assert.equal(saved.unfollowedHistory.length, 1);
  assert.equal(saved.unfollowedHistory[0].user.handle, 'bob');
});

test('manual scroll mode locks Save Scan until bottom is reached and saves only on explicit Save', async () => {
  const env = createScannerEnv({
    href: 'https://x.com/me/following',
    scrollHeight: 2000,
    innerHeight: 800,
  });
  const primary = mountPrimaryColumn(env.document);
  primary.appendChild(makeUserCell(env.document, { handle: 'charlie', displayName: 'Charlie' }));

  env.hooks.startListScan({ selfHandle: 'me', listType: 'following', scrollMode: 'manual' });
  const saveBtn = env.document.body.querySelector('.xb-scan-save-btn');
  assert.ok(saveBtn);
  assert.equal(saveBtn.hidden, false);
  assert.equal(saveBtn.disabled, true, 'Save Scan must stay disabled before reaching bottom');

  // Scroll to bottom and let settle timer fire
  env.setScrollY(1200);
  env.window.dispatchEvent({ type: 'scroll' });
  env.timers.runAll();

  assert.equal(saveBtn.disabled, false);
  assert.equal(saveBtn.textContent, 'Save Scan');

  saveBtn.click();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(env.hooks.getActiveScan(), null);
  assert.deepEqual(Object.keys(env.store.xbuddy_follower_checker.following), ['charlie']);
});

test('renderProfileBadge injects Unfollowed you, Not following back, and Whitelisted badges cleanly', () => {
  const env = createScannerEnv({ href: 'https://x.com/churner' });
  const primary = mountPrimaryColumn(env.document);
  const userName = env.document.createElement('div');
  userName.setAttribute('data-testid', 'UserName');
  primary.appendChild(userName);

  let state = env.fc.createDefaultFollowerCheckerState();
  state = env.fc.setSelfHandle(state, 'me');
  state = env.fc.applyFollowersScan(state, {
    churner: { handle: 'churner', displayName: 'Churner', avatarUrl: '', bio: null },
  }, { complete: true, nowIso: '2026-12-20T00:00:00.000Z' }).state;
  state = env.fc.applyFollowingScan(state, {
    churner: { handle: 'churner', displayName: 'Churner', avatarUrl: '', bio: null, followsYouIndicator: false },
    nonmutual: { handle: 'nonmutual', displayName: 'NonMutual', avatarUrl: '', bio: null, followsYouIndicator: false },
    vip: { handle: 'vip', displayName: 'VIP', avatarUrl: '', bio: null, followsYouIndicator: false },
  }, { complete: true, nowIso: '2026-12-20T00:00:00.000Z' }).state;
  state = env.fc.applyFollowersScan(state, {}, {
    complete: true,
    nowIso: '2026-12-21T00:00:00.000Z',
  }).state;
  state = env.fc.addToWhitelist(state, 'vip');

  env.hooks.renderProfileBadge(state);
  let badge = userName.querySelector('.xb-fc-profile-badge');
  assert.equal(badge?.textContent, 'Unfollowed you');
  assert.equal(badge?.classList.contains('is-unfollowed'), true);

  env.setLocation('https://x.com/nonmutual');
  env.hooks.handleRouteChange();
  env.hooks.renderProfileBadge(state);
  badge = userName.querySelector('.xb-fc-profile-badge');
  assert.equal(badge?.textContent, 'Not following back');

  env.setLocation('https://x.com/vip');
  env.hooks.handleRouteChange();
  env.hooks.renderProfileBadge(state);
  badge = userName.querySelector('.xb-fc-profile-badge');
  assert.equal(badge?.textContent, 'Whitelisted');

  // System route clears badge
  env.setLocation('https://x.com/home');
  env.hooks.handleRouteChange();
  env.hooks.renderProfileBadge(state);
  assert.equal(env.document.body.querySelector('.xb-fc-profile-badge'), null);
});

test('2026 X layout rows, profile link, Follows you indicator, and profile badge are extracted while ignoring aside', () => {
  const env = createScannerEnv({ href: 'https://x.com/mossaistudio/following' });

  const navLink = env.document.createElement('a');
  navLink.setAttribute('aria-label', 'Profile');
  navLink.setAttribute('href', '/MossAIStudio');
  env.document.body.appendChild(navLink);
  assert.equal(env.hooks.detectSelfHandleFromDom(), 'mossaistudio');

  const main = env.document.createElement('main');
  const ul = env.document.createElement('ul');
  const li = env.document.createElement('li');
  const row = env.document.createElement('div');
  row.setAttribute('role', 'link');
  row.setAttribute('data-href', '/ZaiqingNie');

  const avatarImg = env.document.createElement('img');
  avatarImg.setAttribute('src', 'https://pbs.twimg.com/profile_images/zaiqing.jpg');
  row.appendChild(avatarImg);

  const nameLink = env.document.createElement('a');
  nameLink.setAttribute('href', '/ZaiqingNie');
  const nameDiv = env.document.createElement('div');
  nameDiv.setAttribute('dir', 'auto');
  nameDiv.textContent = 'Zaiqing Nie';
  nameLink.appendChild(nameDiv);
  row.appendChild(nameLink);

  const handleLink = env.document.createElement('a');
  handleLink.setAttribute('href', '/ZaiqingNie');
  const handleSpan = env.document.createElement('span');
  handleSpan.textContent = '@ZaiqingNie';
  handleLink.appendChild(handleSpan);
  row.appendChild(handleLink);

  const followsYou = env.document.createElement('div');
  followsYou.textContent = 'Follows you';
  row.appendChild(followsYou);

  const bioDiv = env.document.createElement('div');
  bioDiv.setAttribute('dir', 'auto');
  bioDiv.textContent = 'Research: LLM, AI Agents';
  row.appendChild(bioDiv);

  li.appendChild(row);
  ul.appendChild(li);
  main.appendChild(ul);
  env.document.body.appendChild(main);

  // Sidebar "Who to follow" inside <aside> must be ignored
  const aside = env.document.createElement('aside');
  const asideUl = env.document.createElement('ul');
  const asideLi = env.document.createElement('li');
  const asideRow = env.document.createElement('div');
  asideRow.setAttribute('role', 'link');
  asideRow.setAttribute('data-href', '/SidebarSuggestion');
  asideLi.appendChild(asideRow);
  asideUl.appendChild(asideLi);
  aside.appendChild(asideUl);
  env.document.body.appendChild(aside);

  const collected = new Map();
  const added = env.hooks.harvestVisibleCells(collected);
  assert.equal(added, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(collected.get('zaiqingnie'))), {
    handle: 'zaiqingnie',
    displayName: 'Zaiqing Nie',
    avatarUrl: 'https://pbs.twimg.com/profile_images/zaiqing.jpg',
    bio: 'Research: LLM, AI Agents',
    followsYouIndicator: true,
  });
  assert.equal(collected.has('sidebarsuggestion'), false);

  // 2026 profile header badge placement without [data-testid="UserName"]
  const profileEnv = createScannerEnv({ href: 'https://x.com/ZaiqingNie' });
  const pMain = profileEnv.document.createElement('main');
  const pContainer = profileEnv.document.createElement('div');
  pContainer.className = 'min-w-0 flex flex-col items-start';
  const h1 = profileEnv.document.createElement('h1');
  h1.textContent = 'Zaiqing Nie';
  const pHandle = profileEnv.document.createElement('span');
  pHandle.textContent = '@ZaiqingNie';
  pContainer.appendChild(h1);
  pContainer.appendChild(pHandle);
  pMain.appendChild(pContainer);
  profileEnv.document.body.appendChild(pMain);

  let pState = profileEnv.fc.createDefaultFollowerCheckerState();
  pState = profileEnv.fc.applyFollowingScan(pState, {
    zaiqingnie: { handle: 'zaiqingnie', displayName: 'Zaiqing Nie', avatarUrl: '', bio: null, followsYouIndicator: false },
  }, { complete: true, nowIso: '2026-12-22T00:00:00.000Z' }).state;

  profileEnv.hooks.renderProfileBadge(pState);
  const badge = pContainer.querySelector('.xb-fc-profile-badge');
  assert.equal(badge?.textContent, 'Not following back');
});

test('empty scan without X empty-list copy aborts safely without wiping followers', async () => {
  const initialState = envStateWithFollowers(['alice', 'bob']);
  const env = createScannerEnv({
    href: 'https://x.com/me/followers',
    storage: { xbuddy_follower_checker: initialState },
    scrollHeight: 800,
    innerHeight: 800,
  });
  mountPrimaryColumn(env.document);

  env.hooks.startListScan({ selfHandle: 'me', listType: 'followers', scrollMode: 'auto' });
  env.timers.runAll();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(env.hooks.getActiveScan(), null);
  assert.equal(env.setCalls.length, 0, 'empty unexpected scan must not overwrite followers');
  assert.deepEqual(Object.keys(env.store.xbuddy_follower_checker.followers), ['alice', 'bob']);
});

test('randomScanDelayMs uses slower randomized 2.2s-4.5s steps and 5.7s-11.5s breathers', () => {
  const env = createScannerEnv();
  for (let i = 0; i < 30; i += 1) {
    const stepDelay = env.hooks.randomScanDelayMs(false);
    assert.ok(stepDelay >= 2200 && stepDelay <= 4500, `stepDelay=${stepDelay}`);
    const breatherDelay = env.hooks.randomScanDelayMs(true);
    assert.ok(breatherDelay >= 5700 && breatherDelay <= 11500, `breatherDelay=${breatherDelay}`);
  }
});

test('detectRateLimitOrRetry catches Get higher rate limits banner in 2026 main layout', () => {
  const env = createScannerEnv({ href: 'https://x.com/me/followers' });
  const main = env.document.createElement('main');
  const msg = env.document.createElement('span');
  msg.textContent = 'Get higher rate limits with Premium';
  main.appendChild(msg);
  env.document.body.appendChild(main);

  assert.equal(env.hooks.detectRateLimitOrRetry(), 'Get higher rate limits with Premium');
});

test('manual mode with an existing baseline unlocks Stop & Analyze before bottom and preserves older followers', async () => {
  const baseline = envStateWithFollowers(['f0', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7']);
  const env = createScannerEnv({
    href: 'https://x.com/me/followers',
    storage: { xbuddy_follower_checker: baseline },
    scrollHeight: 4000,
    innerHeight: 800,
  });
  const primary = mountPrimaryColumn(env.document);
  // Recent top rows: f1 dropped off, user only scrolled through f0, f2, f3, f4 (not bottom)
  for (const h of ['new_fan', 'f0', 'f2', 'f3', 'f4']) {
    primary.appendChild(makeUserCell(env.document, { handle: h, displayName: h.toUpperCase() }));
  }

  env.hooks.startListScan({ selfHandle: 'me', listType: 'followers', scrollMode: 'manual' });
  await new Promise((resolve) => setImmediate(resolve));

  const saveBtn = env.document.body.querySelector('.xb-scan-save-btn');
  assert.ok(saveBtn);
  assert.equal(saveBtn.hidden, false);
  assert.equal(saveBtn.disabled, false, 'Stop & Analyze should unlock once users are captured with a baseline');
  assert.equal(saveBtn.textContent, 'Stop & Analyze');

  saveBtn.click();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(env.hooks.getActiveScan(), null);
  const saved = env.store.xbuddy_follower_checker;
  assert.ok(saved.followers.new_fan);
  assert.equal(saved.followers.f1, undefined);
  assert.ok(saved.followers.f6, 'older unreached followers must remain intact');
  assert.ok(saved.followers.f7, 'older unreached followers must remain intact');
  assert.deepEqual([...saved.unfollowedHistory.map((e) => e.user.handle)], ['f1']);
});

function envStateWithFollowers(handles) {
  const followers = {};
  for (const h of handles) {
    followers[h] = { handle: h, displayName: h.toUpperCase(), avatarUrl: '', bio: null };
  }
  return {
    selfHandle: 'me',
    lastFollowersScanAt: '2026-12-20T00:00:00.000Z',
    lastFollowingScanAt: null,
    followers,
    following: {},
    firstSeenFollowing: {},
    unfollowedHistory: [],
    whitelist: [],
  };
}
