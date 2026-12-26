import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../follower-checker.js', import.meta.url), 'utf8');
const context = vm.createContext({ URL, Date });

const EXPORTS = [
  'FOLLOWER_CHECKER_STORAGE_KEY',
  'FOLLOWER_SCAN_JOB_KEY',
  'normalizeHandle',
  'normalizeUserSnapshot',
  'normalizeFollowerCheckerState',
  'createDefaultFollowerCheckerState',
  'applyFollowersScan',
  'applyFollowingScan',
  'applyPartialFollowersScan',
  'applyPartialFollowingScan',
  'findPartialScanCutoffIndex',
  'computeNonMutuals',
  'getActiveUnfollowed',
  'dismissUnfollowEvent',
  'addToWhitelist',
  'removeFromWhitelist',
  'removeFromFollowing',
  'setSelfHandle',
  'classifyProfileRoute',
  'classifyScanRoute',
  'getProfileBadgeStatus',
  'loadFollowerCheckerState',
  'saveFollowerCheckerState',
  'updateFollowerCheckerState',
];

vm.runInContext(
  `${source}\nglobalThis.__fc = { ${EXPORTS.join(', ')} };`,
  context,
  { filename: 'follower-checker.js' }
);

const fc = context.__fc;

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function user(handle, overrides = {}) {
  return {
    handle,
    displayName: overrides.displayName ?? handle.toUpperCase(),
    avatarUrl: overrides.avatarUrl ?? `https://pbs.twimg.com/profile_images/${handle}.jpg`,
    bio: overrides.bio ?? null,
    ...overrides,
  };
}

test('normalizeHandle strips @, lowercases, and rejects invalid handles', () => {
  assert.equal(fc.normalizeHandle('  @DevTarlow '), 'devtarlow');
  assert.equal(fc.normalizeHandle('user_123'), 'user_123');
  assert.equal(fc.normalizeHandle(''), '');
  assert.equal(fc.normalizeHandle('toolonghandle12345'), '');
  assert.equal(fc.normalizeHandle('bad-handle!'), '');
});

test('first complete followers scan populates followers with zero unfollow alerts', () => {
  const initial = fc.createDefaultFollowerCheckerState();
  const scan = new Map([
    ['alice', user('alice')],
    ['bob', user('bob')],
  ]);

  const res = fc.applyFollowersScan(initial, scan, {
    complete: true,
    nowIso: '2026-12-22T10:00:00.000Z',
  });

  assert.equal(res.applied, true);
  assert.equal(res.unfollowedCount, 0);
  assert.equal(res.state.lastFollowersScanAt, '2026-12-22T10:00:00.000Z');
  assert.deepEqual(Object.keys(res.state.followers).sort(), ['alice', 'bob']);
  assert.deepEqual(plain(res.state.unfollowedHistory), []);
});

test('incomplete or canceled scans never alter state or generate unfollow diffs', () => {
  const s1 = fc.applyFollowersScan(fc.createDefaultFollowerCheckerState(), {
    alice: user('alice'),
    bob: user('bob'),
  }, { complete: true, nowIso: '2026-12-22T10:00:00.000Z' }).state;

  const partialFollowers = fc.applyFollowersScan(s1, {
    alice: user('alice'),
  }, { complete: false, nowIso: '2026-12-22T11:00:00.000Z' });

  assert.equal(partialFollowers.applied, false);
  assert.equal(partialFollowers.reason, 'incomplete');
  assert.deepEqual(Object.keys(partialFollowers.state.followers).sort(), ['alice', 'bob']);
  assert.deepEqual(plain(partialFollowers.state.unfollowedHistory), []);

  const partialFollowing = fc.applyFollowingScan(s1, {
    carol: user('carol'),
  }, { complete: false });
  assert.equal(partialFollowing.applied, false);
  assert.deepEqual(plain(partialFollowing.state.following), {});
});

test('subsequent complete followers scan detects churn without duplicate active alerts and clears re-follows', () => {
  const t1 = '2026-12-20T10:00:00.000Z';
  const t2 = '2026-12-21T10:00:00.000Z';
  const t3 = '2026-12-22T10:00:00.000Z';

  let state = fc.applyFollowersScan(fc.createDefaultFollowerCheckerState(), {
    alice: user('alice'),
    bob: user('bob'),
    carol: user('carol'),
  }, { complete: true, nowIso: t1 }).state;

  // Bob and Carol unfollow at t2
  const r2 = fc.applyFollowersScan(state, {
    alice: user('alice'),
  }, { complete: true, nowIso: t2 });
  state = r2.state;
  assert.equal(r2.unfollowedCount, 2);
  assert.deepEqual(
    plain(fc.getActiveUnfollowed(state).map((e) => e.user.handle).sort()),
    ['bob', 'carol']
  );

  // Manually verify duplicate prevention if an active alert already exists
  const withDupAttempt = fc.normalizeFollowerCheckerState({
    ...state,
    unfollowedHistory: [
      ...state.unfollowedHistory,
      { user: user('bob'), detectedAt: t3, dismissed: false },
    ],
  });
  assert.equal(
    withDupAttempt.unfollowedHistory.filter((e) => e.user.handle === 'bob' && !e.dismissed).length,
    1
  );

  // Bob re-follows at t3; Carol remains unfollowed
  const r3 = fc.applyFollowersScan(state, {
    alice: user('alice'),
    bob: user('bob'),
  }, { complete: true, nowIso: t3 });
  state = r3.state;
  assert.equal(r3.refollowedCount, 1);
  assert.deepEqual(
    plain(fc.getActiveUnfollowed(state).map((e) => e.user.handle)),
    ['carol']
  );
});

test('applyFollowingScan tracks firstSeenFollowing and prunes unfollowed accounts', () => {
  const t1 = '2026-12-20T10:00:00.000Z';
  const t2 = '2026-12-22T10:00:00.000Z';

  let state = fc.applyFollowingScan(fc.createDefaultFollowerCheckerState(), {
    alice: user('alice', { followsYouIndicator: true }),
    bob: user('bob', { followsYouIndicator: false }),
  }, { complete: true, nowIso: t1 }).state;

  assert.equal(state.firstSeenFollowing.alice, t1);
  assert.equal(state.firstSeenFollowing.bob, t1);

  // User unfollows bob and follows carol at t2; alice timestamp must stay t1
  state = fc.applyFollowingScan(state, {
    alice: user('alice', { followsYouIndicator: true }),
    carol: user('carol', { followsYouIndicator: false }),
  }, { complete: true, nowIso: t2 }).state;

  assert.equal(state.firstSeenFollowing.alice, t1);
  assert.equal(state.firstSeenFollowing.bob, undefined);
  assert.equal(state.firstSeenFollowing.carol, t2);
});

test('computeNonMutuals excludes whitelist, followers, and followsYouIndicator=true, and supports sorting', () => {
  let state = fc.createDefaultFollowerCheckerState();
  state = fc.applyFollowingScan(state, {
    zara: user('zara', { followsYouIndicator: false }),
    adam: user('adam', { followsYouIndicator: false }),
    vip: user('vip', { followsYouIndicator: false }),
    mutual_ind: user('mutual_ind', { followsYouIndicator: true }),
  }, { complete: true, nowIso: '2026-12-20T10:00:00.000Z' }).state;

  // Follow early_bird later, or tweak timestamps directly
  state = fc.normalizeFollowerCheckerState({
    ...state,
    firstSeenFollowing: {
      zara: '2026-12-10T00:00:00.000Z',
      adam: '2026-12-15T00:00:00.000Z',
      vip: '2026-12-01T00:00:00.000Z',
      mutual_ind: '2026-12-01T00:00:00.000Z',
    },
  });
  state = fc.addToWhitelist(state, 'vip');

  // Before followers scan, mutual_ind is excluded by followsYouIndicator
  let longest = fc.computeNonMutuals(state, { sortBy: 'longest' });
  assert.deepEqual(plain(longest.map((u) => u.handle)), ['zara', 'adam']);

  const alpha = fc.computeNonMutuals(state, { sortBy: 'alpha' });
  assert.deepEqual(plain(alpha.map((u) => u.handle)), ['adam', 'zara']);

  // Now run a followers scan that includes zara and mutual_ind
  state = fc.applyFollowersScan(state, {
    zara: user('zara'),
    mutual_ind: user('mutual_ind'),
  }, { complete: true, nowIso: '2026-12-22T10:00:00.000Z' }).state;

  longest = fc.computeNonMutuals(state, { sortBy: 'longest' });
  assert.deepEqual(plain(longest.map((u) => u.handle)), ['adam']);

  // If a newer complete followers scan drops mutual_ind, they become a non-mutual
  state = fc.applyFollowersScan(state, {
    zara: user('zara'),
  }, { complete: true, nowIso: '2026-12-22T12:00:00.000Z' }).state;

  longest = fc.computeNonMutuals(state, { sortBy: 'longest' });
  assert.deepEqual(plain(longest.map((u) => u.handle)), ['mutual_ind', 'adam']);
});

test('dismissUnfollowEvent and whitelist helpers update state immutably', () => {
  let state = fc.applyFollowersScan(fc.createDefaultFollowerCheckerState(), {
    alice: user('alice'),
  }, { complete: true, nowIso: '2026-12-20T00:00:00.000Z' }).state;

  state = fc.applyFollowersScan(state, {}, {
    complete: true,
    nowIso: '2026-12-21T00:00:00.000Z',
  }).state;
  assert.equal(fc.getActiveUnfollowed(state).length, 1);

  state = fc.dismissUnfollowEvent(state, '@Alice');
  assert.equal(fc.getActiveUnfollowed(state).length, 0);

  state = fc.addToWhitelist(state, '@NewsOrg');
  assert.deepEqual(plain(state.whitelist), ['newsorg']);
  state = fc.removeFromWhitelist(state, 'newsorg');
  assert.deepEqual(plain(state.whitelist), []);
});

test('removeFromFollowing removes manually unfollowed accounts from Not Back without whitelisting', () => {
  let state = fc.applyFollowingScan(fc.createDefaultFollowerCheckerState(), {
    alice: user('alice', { followsYouIndicator: false }),
    bob: user('bob', { followsYouIndicator: false }),
  }, { complete: true, nowIso: '2026-12-22T00:00:00.000Z' }).state;

  assert.deepEqual(plain(fc.computeNonMutuals(state).map((u) => u.handle)), ['alice', 'bob']);

  state = fc.removeFromFollowing(state, '@Alice');
  assert.deepEqual(plain(fc.computeNonMutuals(state).map((u) => u.handle)), ['bob']);
  assert.equal(state.following.alice, undefined);
  assert.equal(state.firstSeenFollowing.alice, undefined);
  assert.deepEqual(plain(state.whitelist), []);
});

test('classifyProfileRoute and classifyScanRoute distinguish profiles, scan pages, /verified_followers, and system routes', () => {
  assert.equal(fc.classifyProfileRoute('/DevTarlow'), 'devtarlow');
  assert.equal(fc.classifyProfileRoute('/DevTarlow/with_replies'), 'devtarlow');
  assert.equal(fc.classifyProfileRoute('/DevTarlow/media'), 'devtarlow');

  assert.equal(fc.classifyProfileRoute('/home'), null);
  assert.equal(fc.classifyProfileRoute('/explore'), null);
  assert.equal(fc.classifyProfileRoute('/notifications'), null);
  assert.equal(fc.classifyProfileRoute('/messages'), null);
  assert.equal(fc.classifyProfileRoute('/settings'), null);
  assert.equal(fc.classifyProfileRoute('/i/bookmarks'), null);
  assert.equal(fc.classifyProfileRoute('/DevTarlow/status/123456'), null);
  assert.equal(fc.classifyProfileRoute('/DevTarlow/followers'), null);
  assert.equal(fc.classifyProfileRoute('/DevTarlow/verified_followers'), null);

  assert.deepEqual(plain(fc.classifyScanRoute('/DevTarlow/followers', 'devtarlow', 'followers')), {
    handle: 'devtarlow',
    list: 'followers',
  });
  assert.deepEqual(plain(fc.classifyScanRoute('/DevTarlow/following', 'devtarlow', 'following')), {
    handle: 'devtarlow',
    list: 'following',
  });
  // Must explicitly reject /verified_followers
  assert.equal(fc.classifyScanRoute('/DevTarlow/verified_followers', 'devtarlow', 'followers'), null);
  assert.equal(fc.classifyScanRoute('/otheruser/followers', 'devtarlow', 'followers'), null);
});

test('getProfileBadgeStatus returns unfollowed, whitelisted, not-following-back, or null', () => {
  let state = fc.createDefaultFollowerCheckerState();
  state = fc.setSelfHandle(state, 'me');
  state = fc.applyFollowersScan(state, {
    churner: user('churner'),
    mutual: user('mutual'),
  }, { complete: true, nowIso: '2026-12-20T00:00:00.000Z' }).state;

  state = fc.applyFollowingScan(state, {
    churner: user('churner'),
    mutual: user('mutual'),
    nonmutual: user('nonmutual', { followsYouIndicator: false }),
    vip: user('vip', { followsYouIndicator: false }),
  }, { complete: true, nowIso: '2026-12-20T00:00:00.000Z' }).state;

  state = fc.applyFollowersScan(state, {
    mutual: user('mutual'),
  }, { complete: true, nowIso: '2026-12-21T00:00:00.000Z' }).state;

  state = fc.addToWhitelist(state, 'vip');

  assert.equal(fc.getProfileBadgeStatus(state, 'me'), null);
  assert.equal(fc.getProfileBadgeStatus(state, 'churner'), 'unfollowed');
  assert.equal(fc.getProfileBadgeStatus(state, 'vip'), 'whitelisted');
  assert.equal(fc.getProfileBadgeStatus(state, 'nonmutual'), 'not-following-back');
  assert.equal(fc.getProfileBadgeStatus(state, 'mutual'), null);
  assert.equal(fc.getProfileBadgeStatus(state, 'stranger'), null);
});

test('applyPartialFollowersScan detects recent drop-offs above cutoff and preserves older followers', () => {
  // No baseline -> rejected safely
  const emptyRes = fc.applyPartialFollowersScan(
    fc.createDefaultFollowerCheckerState(),
    new Map([['alice', user('alice')]])
  );
  assert.equal(emptyRes.applied, false);
  assert.equal(emptyRes.reason, 'no-baseline');

  // Establish ordered baseline of 10 followers (f0 newest .. f9 oldest)
  const baselineHandles = Array.from({ length: 10 }, (_, i) => `f${i}`);
  const baselineMap = new Map(baselineHandles.map((h) => [h, user(h)]));
  let state = fc.applyFollowersScan(
    fc.createDefaultFollowerCheckerState(),
    baselineMap,
    { complete: true, nowIso: '2026-12-20T00:00:00.000Z' }
  ).state;

  // User manually checks recent top followers: new1 followed, f1 unfollowed, stopped at f5
  const partialMap = new Map([
    ['new1', user('new1')],
    ['f0', user('f0')],
    // f1 missing!
    ['f2', user('f2')],
    ['f3', user('f3')],
    ['f4', user('f4')],
    ['f5', user('f5')],
  ]);

  const res = fc.applyPartialFollowersScan(state, partialMap, {
    nowIso: '2026-12-21T00:00:00.000Z',
  });
  state = res.state;

  assert.equal(res.applied, true);
  assert.equal(res.partial, true);
  assert.equal(res.addedCount, 1);
  assert.equal(res.unfollowedCount, 1);
  assert.deepEqual(
    plain(fc.getActiveUnfollowed(state).map((e) => e.user.handle)),
    ['f1']
  );
  // new1 added, f1 removed, f6..f9 below scroll cutoff preserved untouched!
  assert.equal(Boolean(state.followers.new1), true);
  assert.equal(state.followers.f1, undefined);
  for (const kept of ['f6', 'f7', 'f8', 'f9']) {
    assert.equal(Boolean(state.followers[kept]), true, `${kept} must stay in followers`);
  }
});

test('applyPartialFollowersScan ignores an out-of-order re-follower at the top instead of false-flagging', () => {
  const baselineHandles = Array.from({ length: 40 }, (_, i) => `u${i}`);
  const baselineMap = new Map(baselineHandles.map((h) => [h, user(h)]));
  const state = fc.applyFollowersScan(
    fc.createDefaultFollowerCheckerState(),
    baselineMap,
    { complete: true, nowIso: '2026-12-20T00:00:00.000Z' }
  ).state;

  // u39 re-followed and appears at the very top, followed by u0..u3
  const partialMap = new Map([
    ['u39', user('u39')],
    ['u0', user('u0')],
    ['u1', user('u1')],
    ['u2', user('u2')],
    ['u3', user('u3')],
  ]);

  const res = fc.applyPartialFollowersScan(state, partialMap, {
    nowIso: '2026-12-21T00:00:00.000Z',
  });

  assert.equal(res.applied, true);
  assert.equal(res.unfollowedCount, 0, 'outlier u39 at top must not trigger false unfollows on u4..u38');
  assert.equal(Object.keys(res.state.followers).length, 40);
});

test('applyPartialFollowingScan merges new follows, updates badges, and prunes only scrolled range', () => {
  const baselineMap = new Map([
    ['a0', user('a0', { followsYouIndicator: false })],
    ['a1', user('a1', { followsYouIndicator: false })],
    ['a2', user('a2', { followsYouIndicator: false })],
    ['a3', user('a3', { followsYouIndicator: false })],
    ['a4', user('a4', { followsYouIndicator: false })],
    ['a5', user('a5', { followsYouIndicator: false })],
  ]);
  let state = fc.applyFollowingScan(
    fc.createDefaultFollowerCheckerState(),
    baselineMap,
    { complete: true, nowIso: '2026-12-20T00:00:00.000Z' }
  ).state;

  // User followed new_acct, unfollowed a1, a0 now follows back, stopped at a3
  const partialMap = new Map([
    ['new_acct', user('new_acct', { followsYouIndicator: false })],
    ['a0', user('a0', { followsYouIndicator: true })],
    // a1 removed
    ['a2', user('a2', { followsYouIndicator: false })],
    ['a3', user('a3', { followsYouIndicator: false })],
  ]);

  const res = fc.applyPartialFollowingScan(state, partialMap, {
    nowIso: '2026-12-21T00:00:00.000Z',
  });
  state = res.state;

  assert.equal(res.applied, true);
  assert.equal(res.addedCount, 1);
  assert.equal(res.removedCount, 1);
  assert.equal(state.following.new_acct.followsYouIndicator, false);
  assert.equal(state.following.a0.followsYouIndicator, true);
  assert.equal(state.following.a1, undefined);
  // a4, a5 below cutoff preserved
  assert.ok(state.following.a4);
  assert.ok(state.following.a5);
  assert.equal(state.firstSeenFollowing.a0, '2026-12-20T00:00:00.000Z');
  assert.equal(state.firstSeenFollowing.new_acct, '2026-12-21T00:00:00.000Z');
});
