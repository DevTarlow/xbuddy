// ===== X Buddy — Follower Checker Storage, Diff Engine & Route Helpers =====
// Pure local-first data layer for tracking X followers, following, churn,
// non-mutuals, and whitelist state in chrome.storage.local.

const FOLLOWER_CHECKER_STORAGE_KEY = 'xbuddy_follower_checker';
const FOLLOWER_SCAN_JOB_KEY = 'xbuddy_follower_scan_job';

const FOLLOWER_HANDLE_PATTERN = /^[a-z0-9_]{1,15}$/;

// Top-level X routes that are never user profiles.
const FOLLOWER_SYSTEM_ROUTES = new Set([
  'home',
  'explore',
  'notifications',
  'messages',
  'settings',
  'i',
  'search',
  'compose',
  'intent',
  'tos',
  'privacy',
  'jobs',
  'lists',
  'bookmarks',
  'communities',
  'premium',
  'analytics',
  'ads',
  'login',
  'logout',
  'signup',
  'account',
  'about',
  'help',
  'download',
  'hashtag',
]);

// Profile sub-tabs where X still displays the user's [data-testid="UserName"] header.
const FOLLOWER_PROFILE_SUBTABS = new Set([
  'with_replies',
  'highlights',
  'articles',
  'media',
  'likes',
]);

/**
 * Normalize an X handle to lowercase without a leading '@'.
 * Returns '' if invalid.
 */
function normalizeHandle(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/^@+/, '').toLowerCase();
  return FOLLOWER_HANDLE_PATTERN.test(cleaned) ? cleaned : '';
}

function isValidIsoTimestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  return !Number.isNaN(Date.parse(value));
}

/**
 * Normalize a captured XUserSnapshot record.
 * @returns {{ handle: string, displayName: string, avatarUrl: string, bio: string | null, followsYouIndicator?: boolean } | null}
 */
function normalizeUserSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const handle = normalizeHandle(raw.handle);
  if (!handle) return null;

  const displayName = typeof raw.displayName === 'string'
    ? raw.displayName.replace(/\s+/g, ' ').trim()
    : '';
  const avatarUrl = typeof raw.avatarUrl === 'string' ? raw.avatarUrl.trim() : '';
  const bio = typeof raw.bio === 'string' && raw.bio.trim()
    ? raw.bio.replace(/\r\n?/g, '\n').trim()
    : null;

  const snapshot = {
    handle,
    displayName,
    avatarUrl,
    bio,
  };
  if (typeof raw.followsYouIndicator === 'boolean') {
    snapshot.followsYouIndicator = raw.followsYouIndicator;
  }
  return snapshot;
}

function normalizeUserMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const isMapLike = raw instanceof Map
    || (typeof raw.entries === 'function' && typeof raw.get === 'function' && typeof raw.has === 'function');
  const entries = isMapLike
    ? raw.entries()
    : Object.entries(raw);

  for (const [key, value] of entries) {
    const candidate = value && typeof value === 'object'
      ? { ...value, handle: value.handle || key }
      : null;
    const normalized = normalizeUserSnapshot(candidate);
    if (!normalized) continue;

    const existing = out[normalized.handle];
    if (existing) {
      out[normalized.handle] = {
        handle: normalized.handle,
        displayName: normalized.displayName || existing.displayName,
        avatarUrl: normalized.avatarUrl || existing.avatarUrl,
        bio: normalized.bio || existing.bio,
        ...((typeof normalized.followsYouIndicator === 'boolean' || typeof existing.followsYouIndicator === 'boolean')
          ? {
            followsYouIndicator: Boolean(
              normalized.followsYouIndicator ?? existing.followsYouIndicator
            ),
          }
          : {}),
      };
    } else {
      out[normalized.handle] = normalized;
    }
  }
  return out;
}

function normalizeHandleOrder(rawOrder, userMap) {
  const seen = new Set();
  const out = [];
  if (Array.isArray(rawOrder)) {
    for (const item of rawOrder) {
      const handle = normalizeHandle(item);
      if (handle && Object.prototype.hasOwnProperty.call(userMap, handle) && !seen.has(handle)) {
        seen.add(handle);
        out.push(handle);
      }
    }
  }
  for (const handle of Object.keys(userMap)) {
    if (!seen.has(handle)) {
      seen.add(handle);
      out.push(handle);
    }
  }
  return out;
}

function createDefaultFollowerCheckerState() {
  return {
    selfHandle: null,
    lastFollowersScanAt: null,
    lastFollowingScanAt: null,
    followers: {},
    following: {},
    followersOrder: [],
    followingOrder: [],
    firstSeenFollowing: {},
    unfollowedHistory: [],
    whitelist: [],
  };
}

function normalizeFollowerCheckerState(raw) {
  const defaults = createDefaultFollowerCheckerState();
  if (!raw || typeof raw !== 'object') return defaults;

  const selfHandle = normalizeHandle(raw.selfHandle) || null;
  const lastFollowersScanAt = isValidIsoTimestamp(raw.lastFollowersScanAt)
    ? raw.lastFollowersScanAt
    : null;
  const lastFollowingScanAt = isValidIsoTimestamp(raw.lastFollowingScanAt)
    ? raw.lastFollowingScanAt
    : null;

  const followers = normalizeUserMap(raw.followers);
  const following = normalizeUserMap(raw.following);
  const followersOrder = normalizeHandleOrder(raw.followersOrder, followers);
  const followingOrder = normalizeHandleOrder(raw.followingOrder, following);

  const firstSeenFollowing = {};
  if (raw.firstSeenFollowing && typeof raw.firstSeenFollowing === 'object') {
    for (const [rawHandle, ts] of Object.entries(raw.firstSeenFollowing)) {
      const handle = normalizeHandle(rawHandle);
      if (handle && isValidIsoTimestamp(ts)) {
        firstSeenFollowing[handle] = ts;
      }
    }
  }

  const unfollowedHistory = [];
  const activeSeen = new Set();
  const rawHistory = Array.isArray(raw.unfollowedHistory) ? raw.unfollowedHistory : [];
  for (const entry of rawHistory) {
    if (!entry || typeof entry !== 'object') continue;
    const user = normalizeUserSnapshot(entry.user);
    if (!user) continue;
    const detectedAt = isValidIsoTimestamp(entry.detectedAt)
      ? entry.detectedAt
      : new Date(0).toISOString();
    const dismissed = Boolean(entry.dismissed);
    if (!dismissed) {
      if (activeSeen.has(user.handle)) continue;
      activeSeen.add(user.handle);
    }
    unfollowedHistory.push({ user, detectedAt, dismissed });
  }

  const whitelistSet = new Set();
  if (Array.isArray(raw.whitelist)) {
    for (const item of raw.whitelist) {
      const handle = normalizeHandle(item);
      if (handle) whitelistSet.add(handle);
    }
  }

  return {
    selfHandle,
    lastFollowersScanAt,
    lastFollowingScanAt,
    followers,
    following,
    followersOrder,
    followingOrder,
    firstSeenFollowing,
    unfollowedHistory,
    whitelist: Array.from(whitelistSet),
  };
}

/**
 * Apply a completed followers scan to state.
 * Never diffs or mutates state when `complete !== true`.
 */
function applyFollowersScan(state, scannedUsers, {
  complete = false,
  nowIso = new Date().toISOString(),
} = {}) {
  const current = normalizeFollowerCheckerState(state);
  if (complete !== true) {
    return {
      state: current,
      applied: false,
      reason: 'incomplete',
      unfollowedCount: 0,
      refollowedCount: 0,
    };
  }

  const now = isValidIsoTimestamp(nowIso) ? nowIso : new Date().toISOString();
  const nextFollowers = normalizeUserMap(scannedUsers);
  const isFirstScan = !current.lastFollowersScanAt
    && Object.keys(current.followers).length === 0;

  let refollowedCount = 0;
  const nextHistory = [];
  for (const entry of current.unfollowedHistory) {
    if (!entry.dismissed && Object.prototype.hasOwnProperty.call(nextFollowers, entry.user.handle)) {
      refollowedCount += 1;
      continue;
    }
    nextHistory.push({ ...entry, user: { ...entry.user } });
  }

  let unfollowedCount = 0;
  if (!isFirstScan) {
    const activeHandles = new Set(
      nextHistory.filter((entry) => !entry.dismissed).map((entry) => entry.user.handle)
    );
    for (const [handle, prevUser] of Object.entries(current.followers)) {
      if (!Object.prototype.hasOwnProperty.call(nextFollowers, handle)
          && !activeHandles.has(handle)) {
        nextHistory.push({
          user: { ...prevUser },
          detectedAt: now,
          dismissed: false,
        });
        activeHandles.add(handle);
        unfollowedCount += 1;
      }
    }
  }

  // Keep followsYouIndicator on cached following records aligned with the fresh
  // complete followers snapshot so Non-Mutuals stays accurate without forcing a
  // second scan.
  const nextFollowing = {};
  for (const [handle, user] of Object.entries(current.following)) {
    nextFollowing[handle] = {
      ...user,
      followsYouIndicator: Object.prototype.hasOwnProperty.call(nextFollowers, handle),
    };
  }

  return {
    state: {
      ...current,
      lastFollowersScanAt: now,
      followers: nextFollowers,
      followersOrder: Object.keys(nextFollowers),
      following: nextFollowing,
      unfollowedHistory: nextHistory,
    },
    applied: true,
    reason: '',
    unfollowedCount,
    refollowedCount,
  };
}

/**
 * Find the deepest safe cutoff index in a previous reverse-chronological
 * baseline list that was reliably covered by a partial top-of-list scan.
 * Stops before large outlier jumps (e.g. an old follower who re-followed at
 * the top of the list) and leaves a small safety tail at the stop boundary.
 * Returns -1 when no reliable baseline overlap was reached.
 */
function findPartialScanCutoffIndex(baselineOrder, capturedSet) {
  if (!Array.isArray(baselineOrder) || baselineOrder.length === 0) return -1;
  if (!capturedSet || capturedSet.size === 0) return -1;

  const maxGap = Math.max(15, capturedSet.size);
  const cluster = [];
  let prevIndex = -1;

  for (let i = 0; i < baselineOrder.length; i += 1) {
    if (!capturedSet.has(baselineOrder[i])) continue;
    const gap = i - prevIndex - 1;
    if (gap > maxGap) break;
    cluster.push(i);
    prevIndex = i;
  }

  if (cluster.length === 0) return -1;
  const tailSkip = cluster.length >= 4 ? 2 : (cluster.length >= 2 ? 1 : 0);
  return cluster[cluster.length - 1 - tailSkip];
}

function mergeSnapshotWithPrevious(fresh, previous) {
  if (!previous) return fresh;
  return {
    handle: fresh.handle,
    displayName: fresh.displayName || previous.displayName,
    avatarUrl: fresh.avatarUrl || previous.avatarUrl,
    bio: fresh.bio || previous.bio,
    ...(typeof fresh.followsYouIndicator === 'boolean'
      ? { followsYouIndicator: fresh.followsYouIndicator }
      : (typeof previous.followsYouIndicator === 'boolean'
        ? { followsYouIndicator: previous.followsYouIndicator }
        : {})),
  };
}

/**
 * Apply a partial top-of-list followers scan against an existing baseline.
 * Merges newly captured recent followers, clears re-follows, and only flags
 * unfollows among baseline accounts strictly above the verified scroll cutoff
 * so accounts below where the user stopped scrolling are never falsely flagged.
 */
function applyPartialFollowersScan(state, scannedUsers, {
  nowIso = new Date().toISOString(),
} = {}) {
  const current = normalizeFollowerCheckerState(state);
  const hasBaseline = Boolean(current.lastFollowersScanAt)
    || Object.keys(current.followers).length > 0;
  if (!hasBaseline) {
    return {
      state: current,
      applied: false,
      partial: true,
      reason: 'no-baseline',
      scannedCount: 0,
      addedCount: 0,
      unfollowedCount: 0,
      refollowedCount: 0,
      checkedRangeCount: 0,
    };
  }

  const capturedMap = normalizeUserMap(scannedUsers);
  const capturedOrder = Object.keys(capturedMap);
  if (capturedOrder.length === 0) {
    return {
      state: current,
      applied: false,
      partial: true,
      reason: 'empty',
      scannedCount: 0,
      addedCount: 0,
      unfollowedCount: 0,
      refollowedCount: 0,
      checkedRangeCount: 0,
    };
  }

  const now = isValidIsoTimestamp(nowIso) ? nowIso : new Date().toISOString();
  const capturedSet = new Set(capturedOrder);
  const baselineOrder = current.followersOrder;
  const cutoff = findPartialScanCutoffIndex(baselineOrder, capturedSet);

  const detectedUnfollowed = new Set();
  if (cutoff > 0) {
    for (let i = 0; i < cutoff; i += 1) {
      const handle = baselineOrder[i];
      if (!capturedSet.has(handle)) {
        detectedUnfollowed.add(handle);
      }
    }
  }

  const nextFollowers = {};
  let addedCount = 0;

  // Insert newly captured prefix first (newest-first order)
  for (const handle of capturedOrder) {
    const prev = current.followers[handle];
    if (!prev) addedCount += 1;
    nextFollowers[handle] = mergeSnapshotWithPrevious(capturedMap[handle], prev);
  }

  // Keep every baseline follower outside capturedSet and not detected as unfollowed
  for (const handle of baselineOrder) {
    if (capturedSet.has(handle) || detectedUnfollowed.has(handle)) continue;
    if (current.followers[handle]) {
      nextFollowers[handle] = { ...current.followers[handle] };
    }
  }

  let refollowedCount = 0;
  const nextHistory = [];
  for (const entry of current.unfollowedHistory) {
    if (!entry.dismissed && capturedSet.has(entry.user.handle)) {
      refollowedCount += 1;
      continue;
    }
    nextHistory.push({ ...entry, user: { ...entry.user } });
  }

  let unfollowedCount = 0;
  const activeHandles = new Set(
    nextHistory.filter((entry) => !entry.dismissed).map((entry) => entry.user.handle)
  );
  for (const handle of detectedUnfollowed) {
    const prevUser = current.followers[handle];
    if (prevUser && !activeHandles.has(handle)) {
      nextHistory.push({
        user: { ...prevUser },
        detectedAt: now,
        dismissed: false,
      });
      activeHandles.add(handle);
      unfollowedCount += 1;
    }
  }

  // Update followsYouIndicator on cached following records only for handles
  // observed or confirmed unfollowed in this partial range.
  const nextFollowing = {};
  for (const [handle, user] of Object.entries(current.following)) {
    if (capturedSet.has(handle)) {
      nextFollowing[handle] = { ...user, followsYouIndicator: true };
    } else if (detectedUnfollowed.has(handle)) {
      nextFollowing[handle] = { ...user, followsYouIndicator: false };
    } else {
      nextFollowing[handle] = { ...user };
    }
  }

  return {
    state: {
      ...current,
      lastFollowersScanAt: now,
      followers: nextFollowers,
      followersOrder: Object.keys(nextFollowers),
      following: nextFollowing,
      unfollowedHistory: nextHistory,
    },
    applied: true,
    partial: true,
    reason: '',
    scannedCount: capturedOrder.length,
    addedCount,
    unfollowedCount,
    refollowedCount,
    checkedRangeCount: cutoff > 0 ? cutoff : 0,
  };
}

/**
 * Apply a completed following scan to state.
 * Never mutates state when `complete !== true`.
 */
function applyFollowingScan(state, scannedUsers, {
  complete = false,
  nowIso = new Date().toISOString(),
} = {}) {
  const current = normalizeFollowerCheckerState(state);
  if (complete !== true) {
    return {
      state: current,
      applied: false,
      reason: 'incomplete',
      addedCount: 0,
      removedCount: 0,
    };
  }

  const now = isValidIsoTimestamp(nowIso) ? nowIso : new Date().toISOString();
  const nextFollowing = normalizeUserMap(scannedUsers);
  const nextFirstSeen = {};

  let addedCount = 0;
  for (const handle of Object.keys(nextFollowing)) {
    if (current.firstSeenFollowing[handle]) {
      nextFirstSeen[handle] = current.firstSeenFollowing[handle];
    } else {
      nextFirstSeen[handle] = now;
      addedCount += 1;
    }
  }

  let removedCount = 0;
  for (const handle of Object.keys(current.firstSeenFollowing)) {
    if (!Object.prototype.hasOwnProperty.call(nextFollowing, handle)) {
      removedCount += 1;
    }
  }

  return {
    state: {
      ...current,
      lastFollowingScanAt: now,
      following: nextFollowing,
      followingOrder: Object.keys(nextFollowing),
      firstSeenFollowing: nextFirstSeen,
    },
    applied: true,
    reason: '',
    addedCount,
    removedCount,
  };
}

/**
 * Apply a partial top-of-list following scan against an existing baseline.
 * Merges newly captured recent follows (and updated followsYouIndicator badges)
 * and only prunes accounts strictly above the verified scroll cutoff so older
 * follows below where the user stopped scrolling are preserved.
 */
function applyPartialFollowingScan(state, scannedUsers, {
  nowIso = new Date().toISOString(),
} = {}) {
  const current = normalizeFollowerCheckerState(state);
  const hasBaseline = Boolean(current.lastFollowingScanAt)
    || Object.keys(current.following).length > 0;
  if (!hasBaseline) {
    return {
      state: current,
      applied: false,
      partial: true,
      reason: 'no-baseline',
      scannedCount: 0,
      addedCount: 0,
      removedCount: 0,
      checkedRangeCount: 0,
    };
  }

  const capturedMap = normalizeUserMap(scannedUsers);
  const capturedOrder = Object.keys(capturedMap);
  if (capturedOrder.length === 0) {
    return {
      state: current,
      applied: false,
      partial: true,
      reason: 'empty',
      scannedCount: 0,
      addedCount: 0,
      removedCount: 0,
      checkedRangeCount: 0,
    };
  }

  const now = isValidIsoTimestamp(nowIso) ? nowIso : new Date().toISOString();
  const capturedSet = new Set(capturedOrder);
  const baselineOrder = current.followingOrder;
  const cutoff = findPartialScanCutoffIndex(baselineOrder, capturedSet);

  const detectedRemoved = new Set();
  if (cutoff > 0) {
    for (let i = 0; i < cutoff; i += 1) {
      const handle = baselineOrder[i];
      if (!capturedSet.has(handle)) {
        detectedRemoved.add(handle);
      }
    }
  }

  const nextFollowing = {};
  const nextFirstSeen = {};
  let addedCount = 0;

  for (const handle of capturedOrder) {
    const prev = current.following[handle];
    nextFollowing[handle] = mergeSnapshotWithPrevious(capturedMap[handle], prev);
    if (current.firstSeenFollowing[handle]) {
      nextFirstSeen[handle] = current.firstSeenFollowing[handle];
    } else {
      nextFirstSeen[handle] = now;
      if (!prev) addedCount += 1;
    }
  }

  for (const handle of baselineOrder) {
    if (capturedSet.has(handle) || detectedRemoved.has(handle)) continue;
    if (current.following[handle]) {
      nextFollowing[handle] = { ...current.following[handle] };
      if (current.firstSeenFollowing[handle]) {
        nextFirstSeen[handle] = current.firstSeenFollowing[handle];
      }
    }
  }

  return {
    state: {
      ...current,
      lastFollowingScanAt: now,
      following: nextFollowing,
      followingOrder: Object.keys(nextFollowing),
      firstSeenFollowing: nextFirstSeen,
    },
    applied: true,
    partial: true,
    reason: '',
    scannedCount: capturedOrder.length,
    addedCount,
    removedCount: detectedRemoved.size,
    checkedRangeCount: cutoff > 0 ? cutoff : 0,
  };
}

/**
 * Return accounts the user follows that do not follow back and are not whitelisted.
 */
function computeNonMutuals(state, { sortBy = 'longest' } = {}) {
  const current = normalizeFollowerCheckerState(state);
  const whitelistSet = new Set(current.whitelist);
  const hasFollowersScan = Boolean(current.lastFollowersScanAt);

  const nonMutuals = [];
  for (const user of Object.values(current.following)) {
    if (whitelistSet.has(user.handle)) continue;
    if (hasFollowersScan && Object.prototype.hasOwnProperty.call(current.followers, user.handle)) {
      continue;
    }
    if (user.followsYouIndicator === true) continue;
    nonMutuals.push({
      ...user,
      firstSeenAt: current.firstSeenFollowing[user.handle] || null,
    });
  }

  nonMutuals.sort((a, b) => {
    if (sortBy === 'alpha') {
      return a.handle.localeCompare(b.handle);
    }
    const ta = a.firstSeenAt ? Date.parse(a.firstSeenAt) : Number.POSITIVE_INFINITY;
    const tb = b.firstSeenAt ? Date.parse(b.firstSeenAt) : Number.POSITIVE_INFINITY;
    if (ta !== tb) return ta - tb;
    return a.handle.localeCompare(b.handle);
  });

  return nonMutuals;
}

/**
 * Return undismissed unfollow events sorted newest-first.
 */
function getActiveUnfollowed(state) {
  const current = normalizeFollowerCheckerState(state);
  return current.unfollowedHistory
    .filter((entry) => !entry.dismissed)
    .map((entry) => ({
      ...entry,
      stillFollowing: Object.prototype.hasOwnProperty.call(current.following, entry.user.handle),
    }))
    .sort((a, b) => {
      const tb = Date.parse(b.detectedAt) || 0;
      const ta = Date.parse(a.detectedAt) || 0;
      if (tb !== ta) return tb - ta;
      return a.user.handle.localeCompare(b.user.handle);
    });
}

function dismissUnfollowEvent(state, rawHandle) {
  const current = normalizeFollowerCheckerState(state);
  const handle = normalizeHandle(rawHandle);
  if (!handle) return current;

  const nextHistory = current.unfollowedHistory.map((entry) => (
    entry.user.handle === handle && !entry.dismissed
      ? { ...entry, dismissed: true }
      : entry
  ));

  return {
    ...current,
    unfollowedHistory: nextHistory,
  };
}

function addToWhitelist(state, rawHandle) {
  const current = normalizeFollowerCheckerState(state);
  const handle = normalizeHandle(rawHandle);
  if (!handle || current.whitelist.includes(handle)) return current;

  return {
    ...current,
    whitelist: [...current.whitelist, handle],
  };
}

function removeFromWhitelist(state, rawHandle) {
  const current = normalizeFollowerCheckerState(state);
  const handle = normalizeHandle(rawHandle);
  if (!handle) return current;

  return {
    ...current,
    whitelist: current.whitelist.filter((item) => item !== handle),
  };
}

function removeFromFollowing(state, rawHandle) {
  const current = normalizeFollowerCheckerState(state);
  const handle = normalizeHandle(rawHandle);
  if (!handle) return current;

  const nextFollowing = { ...current.following };
  const nextFirstSeen = { ...current.firstSeenFollowing };
  delete nextFollowing[handle];
  delete nextFirstSeen[handle];

  return {
    ...current,
    following: nextFollowing,
    followingOrder: current.followingOrder.filter((item) => item !== handle),
    firstSeenFollowing: nextFirstSeen,
  };
}

function setSelfHandle(state, rawHandle) {
  const current = normalizeFollowerCheckerState(state);
  const handle = normalizeHandle(rawHandle);
  return {
    ...current,
    selfHandle: handle || null,
  };
}

/**
 * Extract a profile handle from an x.com pathname, or null for system/status routes.
 */
function classifyProfileRoute(pathname) {
  if (typeof pathname !== 'string') return null;
  const clean = pathname.split('?')[0].split('#')[0];
  const segments = clean.split('/').filter(Boolean);
  if (segments.length === 0 || segments.length > 2) return null;

  const firstLower = segments[0].toLowerCase();
  if (FOLLOWER_SYSTEM_ROUTES.has(firstLower)) return null;

  const handle = normalizeHandle(segments[0]);
  if (!handle) return null;

  if (segments.length === 2) {
    const sub = segments[1].toLowerCase();
    if (!FOLLOWER_PROFILE_SUBTABS.has(sub)) return null;
  }

  return handle;
}

/**
 * Verify that `pathname` is the exact /<selfHandle>/followers or /<selfHandle>/following
 * route for a scan. Explicitly rejects /verified_followers and any other page.
 */
function classifyScanRoute(pathname, expectedHandle = '', expectedList = '') {
  if (typeof pathname !== 'string') return null;
  const clean = pathname.split('?')[0].split('#')[0];
  const segments = clean.split('/').filter(Boolean);
  if (segments.length !== 2) return null;

  const handle = normalizeHandle(segments[0]);
  if (!handle) return null;

  const list = segments[1].toLowerCase();
  if (list !== 'followers' && list !== 'following') return null;

  const targetHandle = normalizeHandle(expectedHandle);
  if (targetHandle && handle !== targetHandle) return null;

  const targetList = typeof expectedList === 'string' ? expectedList.toLowerCase() : '';
  if (targetList && list !== targetList) return null;

  return { handle, list };
}

/**
 * Determine the profile badge status for a visited X profile from cached state.
 * @returns {'unfollowed' | 'whitelisted' | 'not-following-back' | null}
 */
function getProfileBadgeStatus(state, rawProfileHandle) {
  const current = normalizeFollowerCheckerState(state);
  const handle = normalizeHandle(rawProfileHandle);
  if (!handle || handle === current.selfHandle) return null;

  if (current.unfollowedHistory.some((entry) => !entry.dismissed && entry.user.handle === handle)) {
    return 'unfollowed';
  }
  if (current.whitelist.includes(handle)) {
    return 'whitelisted';
  }

  const followingUser = current.following[handle];
  if (!followingUser) return null;

  const hasFollowersScan = Boolean(current.lastFollowersScanAt);
  const inFollowers = Object.prototype.hasOwnProperty.call(current.followers, handle);
  if (hasFollowersScan && inFollowers) return null;
  if (followingUser.followsYouIndicator === true) return null;

  return 'not-following-back';
}

// ===== Storage wrapper =====

async function loadFollowerCheckerState() {
  if (typeof chrome === 'undefined' || !chrome?.storage?.local) {
    return createDefaultFollowerCheckerState();
  }
  try {
    const stored = await chrome.storage.local.get(FOLLOWER_CHECKER_STORAGE_KEY);
    return normalizeFollowerCheckerState(stored[FOLLOWER_CHECKER_STORAGE_KEY]);
  } catch (err) {
    console.warn('[X Buddy] Could not load follower checker state:', err);
    return createDefaultFollowerCheckerState();
  }
}

async function saveFollowerCheckerState(state) {
  const normalized = normalizeFollowerCheckerState(state);
  await chrome.storage.local.set({ [FOLLOWER_CHECKER_STORAGE_KEY]: normalized });
  return normalized;
}

async function updateFollowerCheckerState(updater) {
  const current = await loadFollowerCheckerState();
  const next = typeof updater === 'function' ? updater(current) : current;
  return saveFollowerCheckerState(next);
}
