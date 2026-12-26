// ===== X Buddy — X.com Follower Scanner & Profile Badge =====
// Runs in the content-script context on x.com / twitter.com.
// Supports both X's classic data-testid layout and the 2026 layout.
// Harvests user rows incrementally during auto or manual scrolling, renders the
// floating progress/stop overlay, and injects cached relationship badges.

(function () {
  const IS_X_ORIGIN = typeof location !== 'undefined'
    && /^https?:\/\/([a-z0-9-]+\.)?(x\.com|twitter\.com)\//.test(location.href);

  // Human-paced randomized scroll timing to avoid X rate limits.
  const SCAN_MIN_DELAY_MS = 2200;
  const SCAN_MAX_DELAY_MS = 4500;
  const SCAN_BREATHER_MIN_MS = 3500;
  const SCAN_BREATHER_MAX_MS = 7000;
  const SCAN_BREATHER_MIN_STEPS = 6;
  const SCAN_BREATHER_MAX_STEPS = 11;
  const SCAN_IDLE_CYCLES_REQUIRED = 4;
  const SCAN_INITIAL_WAIT_MS = 10000;
  const SCAN_MANUAL_SETTLE_MS = 1200;
  const BADGE_CLASS = 'xb-fc-profile-badge';
  const OVERLAY_CLASS = 'xb-scan-overlay';

  const RATE_LIMIT_TEXT_PATTERNS = [
    /rate limit/i,
    /get higher rate/i,
    /too many requests/i,
    /something went wrong/i,
    /try reloading/i,
    /try again/i,
  ];

  const EMPTY_LIST_TEXT_PATTERNS = [
    /isn['’]t followed by anyone/i,
    /doesn['’]t follow anyone/i,
    /looking for followers/i,
    /when you follow people/i,
    /no followers yet/i,
    /not following anyone/i,
  ];

  let fcEnabled = true;
  let activeScan = null;
  let badgeObserver = null;
  let badgeSyncQueued = false;
  let lastObservedHref = typeof location !== 'undefined' ? location.href : '';
  let cachedState = null;

  // ===================================================================
  //  DOM EXTRACTION HELPERS (CLASSIC + 2026 X LAYOUT)
  // ===================================================================

  function getPrimaryColumnScope(root = document) {
    return root.querySelector?.('[data-testid="primaryColumn"]')
      || root.querySelector?.('main')
      || root.body
      || root;
  }

  function detectSelfHandleFromDom() {
    const selectors = [
      'a[data-testid="AppTabBar_Profile_Link"]',
      'a[aria-label="Profile"]',
      'nav a',
    ];

    for (const selector of selectors) {
      const links = document.querySelectorAll(selector);
      for (const link of links) {
        const href = link.getAttribute('href') || '';
        if (!href) continue;
        if (selector === 'nav a') {
          const label = (link.getAttribute('aria-label') || link.textContent || '').trim();
          const hasProfileLabel = Boolean(link.querySelector('[data-label="Profile"]'));
          if (!hasProfileLabel && !/^profile$/i.test(label)) continue;
        }
        const pathname = href.startsWith('http')
          ? (() => { try { return new URL(href).pathname; } catch { return ''; } })()
          : href;
        const handle = classifyProfileRoute(pathname);
        if (handle) return handle;
      }
    }

    return null;
  }

  function queryUserCells(root = document) {
    const scope = getPrimaryColumnScope(root);
    if (!scope || typeof scope.querySelectorAll !== 'function') return [];

    const seen = new Set();
    const out = [];

    // Classic X layout
    for (const cell of scope.querySelectorAll('[data-testid="UserCell"]')) {
      if (cell.closest('aside, nav')) continue;
      if (!seen.has(cell)) {
        seen.add(cell);
        out.push(cell);
      }
    }

    // 2026 X layout: main ul li div[role="link"][data-href="/<handle>"]
    for (const row of scope.querySelectorAll('ul li div[role="link"][data-href]')) {
      if (row.closest('aside, nav')) continue;
      const dataHref = row.getAttribute('data-href') || '';
      if (!classifyProfileRoute(dataHref)) continue;
      if (!seen.has(row)) {
        seen.add(row);
        out.push(row);
      }
    }

    return out;
  }

  function extractHandleFromCell(cell) {
    if (!cell) return '';

    // Strategy 1: 2026 row attribute data-href="/<handle>"
    const dataHref = cell.getAttribute?.('data-href') || '';
    if (dataHref) {
      const fromDataHref = classifyProfileRoute(dataHref);
      if (fromDataHref) return fromDataHref;
    }

    // Strategy 2: Explicit @handle span inside the cell
    for (const span of cell.querySelectorAll('span')) {
      const text = (span.textContent || '').trim();
      if (/^@[A-Za-z0-9_]{1,15}$/.test(text)) {
        const handle = normalizeHandle(text);
        if (handle) return handle;
      }
    }

    // Strategy 3: Profile anchor href (/username)
    for (const link of cell.querySelectorAll('a[href]')) {
      const href = link.getAttribute('href') || '';
      const path = href.startsWith('http')
        ? (() => { try { return new URL(href).pathname; } catch { return ''; } })()
        : href;
      const candidate = classifyProfileRoute(path);
      if (candidate) return candidate;
    }

    return '';
  }

  function extractDisplayNameFromCell(cell, handle) {
    if (!cell || !handle) return '';

    // Prefer a profile link matching /<handle> that holds the display name (not @handle)
    for (const link of cell.querySelectorAll('a[href]')) {
      const href = link.getAttribute('href') || '';
      const path = href.startsWith('http')
        ? (() => { try { return new URL(href).pathname; } catch { return ''; } })()
        : href;
      const linkHandle = classifyProfileRoute(path);
      if (linkHandle !== handle) continue;

      const text = (link.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      if (text.toLowerCase() === `@${handle}`) continue;
      return text;
    }

    // Fallback: first non-empty span that isn't @handle or UI chrome
    for (const span of cell.querySelectorAll('span')) {
      if (span.closest('[data-testid="userFollowIndicator"]')) continue;
      if (span.closest('button, [role="button"]')) continue;
      const text = (span.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      if (text.toLowerCase() === `@${handle}`) continue;
      if (/^follows you$/i.test(text)) continue;
      return text;
    }

    return '';
  }

  function extractAvatarFromCell(cell) {
    if (!cell) return '';
    const img = cell.querySelector(
      '[data-testid^="UserAvatar-Container-"] img, img[src*="profile_images"], img'
    );
    return img?.getAttribute('src') || img?.src || '';
  }

  function extractBioFromCell(cell, handle, displayName) {
    if (!cell) return null;

    const explicit = cell.querySelector('[data-testid="UserDescription"]');
    if (explicit) {
      const text = (explicit.textContent || '').trim();
      if (text) return text;
    }

    // 2026 & fallback: dir="auto" blocks not inside links (displayName), buttons, or badges
    for (const block of cell.querySelectorAll('[dir="auto"]')) {
      if (block.closest('a[href], button, [role="button"], [data-testid="userFollowIndicator"]')) {
        continue;
      }
      if (block.closest('[data-testid="User-Name"]')) continue;
      const text = (block.textContent || '').trim();
      if (!text) continue;
      if (text.toLowerCase() === `@${handle}`) continue;
      if (displayName && text === displayName) continue;
      if (/^(follows you|following|follow|follow back|unfollow)$/i.test(text)) continue;
      return text;
    }

    return null;
  }

  function hasFollowsYouIndicator(cell) {
    if (!cell) return false;
    if (cell.querySelector('[data-testid="userFollowIndicator"]')) return true;

    for (const el of cell.querySelectorAll('div, span')) {
      if (el.closest('button, [role="button"]')) continue;
      if (el.children && el.children.length > 0) continue;
      const text = (el.textContent || '').trim();
      if (/^follows you$/i.test(text)) return true;
    }
    return false;
  }

  function extractUserFromCell(cell) {
    if (!cell) return null;
    const handle = extractHandleFromCell(cell);
    if (!handle) return null;

    const displayName = extractDisplayNameFromCell(cell, handle);
    const avatarUrl = extractAvatarFromCell(cell);
    const bio = extractBioFromCell(cell, handle, displayName);
    const followsYouIndicator = hasFollowsYouIndicator(cell);

    return normalizeUserSnapshot({
      handle,
      displayName,
      avatarUrl,
      bio,
      followsYouIndicator,
    });
  }

  function mergeUserIntoMap(map, user) {
    if (!user || !user.handle) return false;
    const prev = map.get(user.handle);
    if (!prev) {
      map.set(user.handle, user);
      return true;
    }
    map.set(user.handle, {
      handle: user.handle,
      displayName: user.displayName || prev.displayName,
      avatarUrl: user.avatarUrl || prev.avatarUrl,
      bio: user.bio || prev.bio,
      followsYouIndicator: Boolean(user.followsYouIndicator || prev.followsYouIndicator),
    });
    return false;
  }

  function harvestVisibleCells(map, root = document) {
    const cells = queryUserCells(root);
    let added = 0;
    for (const cell of cells) {
      const snapshot = extractUserFromCell(cell);
      if (snapshot && mergeUserIntoMap(map, snapshot)) {
        added += 1;
      }
    }
    return added;
  }

  function hasActiveSpinner(root = document) {
    const scope = getPrimaryColumnScope(root);
    return Boolean(scope?.querySelector?.('[role="progressbar"]'));
  }

  function hasEmptyListMessage(root = document) {
    const scope = getPrimaryColumnScope(root);
    const text = (scope?.textContent || '').slice(0, 4000);
    return EMPTY_LIST_TEXT_PATTERNS.some((re) => re.test(text));
  }

  /**
   * Detect X rate-limit or retry/error prompts without false-triggering on
   * user bios, tweet bodies, or sidebar cards.
   */
  function detectRateLimitOrRetry(root = document) {
    const toast = root.querySelector?.('[data-testid="toast"]');
    if (toast) {
      const toastText = (toast.textContent || '').trim();
      if (RATE_LIMIT_TEXT_PATTERNS.some((re) => re.test(toastText))) {
        return toastText || 'Rate limit or error toast detected';
      }
    }

    const primary = getPrimaryColumnScope(root);
    if (!primary || typeof primary.querySelectorAll !== 'function') return null;

    const rowSkipSelector = '[data-testid="UserCell"], div[role="link"][data-href], article, .xb-scan-overlay, aside, nav';

    // Look for retry buttons outside user rows and tweets
    for (const btn of primary.querySelectorAll('button, [role="button"]')) {
      if (btn.closest(rowSkipSelector)) continue;
      const label = (btn.textContent || '').trim();
      if (/^(retry|try again)$/i.test(label)) {
        return 'X showed a Retry prompt';
      }
    }

    // Check standalone status/error text outside user rows and tweets
    for (const el of primary.querySelectorAll('span, div[dir="ltr"], div[dir="auto"], p')) {
      if (el.closest(rowSkipSelector)) continue;
      if (el.children && el.children.length > 0) continue;
      const text = (el.textContent || '').trim();
      if (!text || text.length > 200) continue;
      if (RATE_LIMIT_TEXT_PATTERNS.some((re) => re.test(text))) {
        return text;
      }
    }

    return null;
  }

  // ===================================================================
  //  FLOATING PROGRESS OVERLAY
  // ===================================================================

  function removeScanOverlay() {
    document.querySelectorAll(`.${OVERLAY_CLASS}`).forEach((el) => el.remove());
  }

  function createScanOverlay(scan) {
    removeScanOverlay();
    const box = document.createElement('div');
    box.className = OVERLAY_CLASS;
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');

    const dot = document.createElement('span');
    dot.className = 'xb-scan-dot';
    box.appendChild(dot);

    const status = document.createElement('span');
    status.className = 'xb-scan-status';
    box.appendChild(status);

    const modeBtn = document.createElement('button');
    modeBtn.type = 'button';
    modeBtn.className = 'xb-scan-btn xb-scan-mode-btn';
    modeBtn.textContent = 'Manual';
    modeBtn.title = 'Switch to manual scroll mode';
    modeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (activeScan === scan) switchActiveScanToManual();
    });
    box.appendChild(modeBtn);

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'xb-scan-btn xb-scan-save-btn';
    saveBtn.textContent = 'Scroll to bottom…';
    saveBtn.hidden = true;
    saveBtn.disabled = true;
    saveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (activeScan === scan) completeManualScan();
    });
    box.appendChild(saveBtn);

    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'xb-scan-btn xb-scan-stop-btn';
    stopBtn.textContent = 'Stop';
    stopBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      cancelActiveScan('Stopped by user');
    });
    box.appendChild(stopBtn);

    document.body?.appendChild(box);
    scan.overlayEl = box;
    scan.statusEl = status;
    scan.modeBtn = modeBtn;
    scan.saveBtn = saveBtn;
    scan.stopBtn = stopBtn;
    updateScanOverlay(scan);
    return box;
  }

  function hasBaselineForList(state, listType) {
    if (!state || typeof state !== 'object') return false;
    if (listType === 'followers') {
      return Boolean(state.lastFollowersScanAt)
        || Object.keys(state.followers || {}).length > 0;
    }
    return Boolean(state.lastFollowingScanAt)
      || Object.keys(state.following || {}).length > 0;
  }

  function updateScanOverlay(scan, { pausing = false } = {}) {
    if (!scan || !scan.statusEl) return;
    const count = scan.collected.size;
    const targetLabel = scan.listType === 'followers' ? 'followers' : 'following';

    if (scan.scrollMode === 'manual') {
      const canSaveFull = Boolean(scan.manualReachedEnd);
      const canSavePartial = Boolean(!canSaveFull && scan.hasBaseline && count > 0);
      scan.statusEl.textContent = canSaveFull
        ? `xbuddy: ${count} ${targetLabel} captured — ready to save`
        : `xbuddy: Scroll ${targetLabel}… ${count} found`;
      if (scan.modeBtn) scan.modeBtn.hidden = true;
      if (scan.saveBtn) {
        scan.saveBtn.hidden = false;
        scan.saveBtn.disabled = !(canSaveFull || canSavePartial);
        scan.saveBtn.textContent = canSaveFull
          ? 'Save Scan'
          : (canSavePartial ? 'Stop & Analyze' : 'Scroll to end…');
        scan.saveBtn.title = canSaveFull
          ? 'Save full scan'
          : (canSavePartial
            ? 'Stop scrolling and analyze recent changes against your saved baseline'
            : 'Scroll to the bottom to save your first baseline');
      }
      if (scan.stopBtn) scan.stopBtn.textContent = 'Cancel';
    } else {
      const pauseNote = pausing ? ' (pausing…)' : '';
      scan.statusEl.textContent = `xbuddy: Scanning ${targetLabel}… ${count} found${pauseNote}`;
      if (scan.modeBtn) scan.modeBtn.hidden = false;
      if (scan.saveBtn) scan.saveBtn.hidden = true;
      if (scan.stopBtn) scan.stopBtn.textContent = 'Stop';
    }
  }

  // ===================================================================
  //  SCANNER ENGINE (AUTO + MANUAL)
  // ===================================================================

  function nextBreatherThreshold() {
    return SCAN_BREATHER_MIN_STEPS
      + Math.floor(Math.random() * (SCAN_BREATHER_MAX_STEPS - SCAN_BREATHER_MIN_STEPS + 1));
  }

  function randomScanDelayMs(withBreather = false) {
    const base = SCAN_MIN_DELAY_MS
      + Math.floor(Math.random() * (SCAN_MAX_DELAY_MS - SCAN_MIN_DELAY_MS + 1));
    if (!withBreather) return base;
    const extra = SCAN_BREATHER_MIN_MS
      + Math.floor(Math.random() * (SCAN_BREATHER_MAX_MS - SCAN_BREATHER_MIN_MS + 1));
    return base + extra;
  }

  function getScrollStepPx() {
    const vh = typeof window.innerHeight === 'number' && window.innerHeight > 0
      ? window.innerHeight
      : 800;
    const ratio = 0.55 + Math.random() * 0.27;
    return Math.max(220, Math.round(vh * ratio));
  }

  function isScrolledNearBottom() {
    const doc = document.documentElement;
    if (!doc) return false;
    const scrollHeight = doc.scrollHeight || 0;
    const innerHeight = window.innerHeight || 0;
    const scrollY = window.scrollY || doc.scrollTop || 0;
    if (scrollHeight <= innerHeight + 40) return true;
    return (innerHeight + scrollY) >= (scrollHeight - 60);
  }

  function cleanupScanResources(scan) {
    if (!scan) return;
    if (scan.timerId) {
      clearTimeout(scan.timerId);
      scan.timerId = null;
    }
    if (scan.manualSettleTimer) {
      clearTimeout(scan.manualSettleTimer);
      scan.manualSettleTimer = null;
    }
    if (scan.observer) {
      scan.observer.disconnect();
      scan.observer = null;
    }
    if (scan.scrollHandler) {
      window.removeEventListener('scroll', scan.scrollHandler, true);
      scan.scrollHandler = null;
    }
    if (scan.pageHideHandler) {
      window.removeEventListener('pagehide', scan.pageHideHandler);
      scan.pageHideHandler = null;
    }
    removeScanOverlay();
  }

  function notifyBackgroundScanFinished(payload) {
    try {
      const pending = chrome.runtime.sendMessage({
        type: 'xb:fc-scan-finished',
        ...payload,
      });
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch {
      // Ignore if background is sleeping/unreachable.
    }
  }

  function showScannerToast(message, type = 'info') {
    if (typeof showPageToast === 'function') {
      showPageToast(message, type);
    }
  }

  function cancelActiveScan(reason = 'Scan canceled') {
    const scan = activeScan;
    if (!scan || scan.finished) return false;
    scan.finished = true;
    activeScan = null;
    cleanupScanResources(scan);
    showScannerToast(reason, /rate|limit|retry|error|no user/i.test(reason) ? 'error' : 'info');
    notifyBackgroundScanFinished({
      complete: false,
      canceled: true,
      listType: scan.listType,
      selfHandle: scan.selfHandle,
      reason,
    });
    return true;
  }

  async function finalizeCompletedScan(scan) {
    if (!scan || scan.finished) return { applied: false };

    // Safety guard: never save an empty scan unless X explicitly indicates the
    // account has zero followers/following, so transient load errors or selector
    // mismatches can never wipe a saved list and trigger false unfollows.
    if (scan.collected.size === 0 && !hasEmptyListMessage()) {
      cancelActiveScan('Scan aborted — no users loaded (try Manual scroll or refresh X)');
      return { applied: false, reason: 'empty-guard' };
    }

    scan.finished = true;
    activeScan = null;
    cleanupScanResources(scan);

    const nowIso = new Date().toISOString();
    let result;
    const updated = await updateFollowerCheckerState((state) => {
      const nextBase = scan.selfHandle && !state.selfHandle
        ? setSelfHandle(state, scan.selfHandle)
        : state;
      if (scan.listType === 'followers') {
        result = applyFollowersScan(nextBase, scan.collected, { complete: true, nowIso });
        return result.state;
      }
      result = applyFollowingScan(nextBase, scan.collected, { complete: true, nowIso });
      return result.state;
    });

    cachedState = updated;
    const count = scan.collected.size;
    const label = scan.listType === 'followers' ? 'followers' : 'following';
    const extra = scan.listType === 'followers' && result?.unfollowedCount > 0
      ? ` (${result.unfollowedCount} unfollow${result.unfollowedCount === 1 ? '' : 's'} detected)`
      : '';
    showScannerToast(`✓ Saved ${count} ${label}${extra}`, 'success');

    notifyBackgroundScanFinished({
      complete: true,
      partial: false,
      canceled: false,
      listType: scan.listType,
      selfHandle: scan.selfHandle,
      count,
      unfollowedCount: result?.unfollowedCount || 0,
    });

    return { applied: true, count, result };
  }

  async function finalizePartialScan(scan) {
    if (!scan || scan.finished) return { applied: false };

    if (scan.collected.size === 0) {
      cancelActiveScan('Scan stopped — no users captured');
      return { applied: false, reason: 'empty' };
    }

    scan.finished = true;
    activeScan = null;
    cleanupScanResources(scan);

    const nowIso = new Date().toISOString();
    let result;
    const updated = await updateFollowerCheckerState((state) => {
      const nextBase = scan.selfHandle && !state.selfHandle
        ? setSelfHandle(state, scan.selfHandle)
        : state;
      if (scan.listType === 'followers') {
        result = applyPartialFollowersScan(nextBase, scan.collected, { nowIso });
        return result.state;
      }
      result = applyPartialFollowingScan(nextBase, scan.collected, { nowIso });
      return result.state;
    });

    cachedState = updated;
    if (!result?.applied) {
      showScannerToast('Run one full scan first to establish a baseline', 'info');
      notifyBackgroundScanFinished({
        complete: false,
        partial: false,
        canceled: true,
        listType: scan.listType,
        selfHandle: scan.selfHandle,
        reason: result?.reason || 'no-baseline',
      });
      return { applied: false, reason: result?.reason || 'no-baseline' };
    }

    const count = scan.collected.size;
    const label = scan.listType === 'followers' ? 'followers' : 'following';
    let detail = '';
    if (scan.listType === 'followers') {
      if (result.unfollowedCount > 0) {
        detail = ` (${result.unfollowedCount} unfollow${result.unfollowedCount === 1 ? '' : 's'} detected)`;
      } else if (result.addedCount > 0) {
        detail = ` (+${result.addedCount} new, 0 unfollows)`;
      } else {
        detail = ' (no drops in range)';
      }
    } else {
      const parts = [];
      if (result.addedCount > 0) parts.push(`+${result.addedCount} new`);
      if (result.removedCount > 0) parts.push(`${result.removedCount} removed`);
      detail = parts.length > 0 ? ` (${parts.join(', ')})` : ' (up to date)';
    }

    showScannerToast(`✓ Checked ${count} recent ${label}${detail}`, 'success');

    notifyBackgroundScanFinished({
      complete: false,
      partial: true,
      canceled: false,
      listType: scan.listType,
      selfHandle: scan.selfHandle,
      count,
      unfollowedCount: result?.unfollowedCount || 0,
    });

    return { applied: true, partial: true, count, result };
  }

  function evaluateManualBottom(scan) {
    if (!scan || scan.finished || scan.scrollMode !== 'manual') return;

    const rateIssue = detectRateLimitOrRetry();
    if (rateIssue) {
      cancelActiveScan(`Scan aborted: ${rateIssue}`);
      return;
    }

    harvestVisibleCells(scan.collected);

    if (isScrolledNearBottom() && !hasActiveSpinner()) {
      if (!scan.manualSettleTimer && !scan.manualReachedEnd) {
        const snapshotCount = scan.collected.size;
        const snapshotScrollY = window.scrollY || 0;
        scan.manualSettleTimer = setTimeout(() => {
          scan.manualSettleTimer = null;
          if (!activeScan || activeScan !== scan || scan.finished) return;
          harvestVisibleCells(scan.collected);
          if (isScrolledNearBottom()
              && !hasActiveSpinner()
              && scan.collected.size === snapshotCount
              && Math.abs((window.scrollY || 0) - snapshotScrollY) < 2) {
            scan.manualReachedEnd = true;
            updateScanOverlay(scan);
          } else {
            evaluateManualBottom(scan);
          }
        }, SCAN_MANUAL_SETTLE_MS);
      }
    } else {
      if (scan.manualSettleTimer) {
        clearTimeout(scan.manualSettleTimer);
        scan.manualSettleTimer = null;
      }
      if (scan.manualReachedEnd && !isScrolledNearBottom()) {
        scan.manualReachedEnd = false;
      }
    }

    updateScanOverlay(scan);
  }

  function switchActiveScanToManual() {
    const scan = activeScan;
    if (!scan || scan.finished || scan.scrollMode === 'manual') return;
    if (scan.timerId) {
      clearTimeout(scan.timerId);
      scan.timerId = null;
    }
    scan.scrollMode = 'manual';
    scan.manualReachedEnd = false;
    updateScanOverlay(scan);
    evaluateManualBottom(scan);
  }

  async function completeManualScan() {
    const scan = activeScan;
    if (!scan || scan.finished || scan.scrollMode !== 'manual') {
      return { applied: false };
    }
    if (scan.manualReachedEnd) {
      return finalizeCompletedScan(scan);
    }
    if (scan.hasBaseline && scan.collected.size > 0) {
      return finalizePartialScan(scan);
    }
    return { applied: false };
  }

  function scheduleAutoStep(scan, delayMs) {
    if (!scan || scan.finished || scan.scrollMode !== 'auto') return;
    scan.timerId = setTimeout(() => runAutoStep(scan), delayMs);
  }

  async function runAutoStep(scan) {
    if (!scan || scan.finished || activeScan !== scan) return;

    if (!fcEnabled) {
      cancelActiveScan('Scan canceled — X Buddy paused');
      return;
    }

    if (!classifyScanRoute(location.pathname, scan.selfHandle, scan.listType)) {
      cancelActiveScan('Scan canceled — navigated away from list');
      return;
    }

    const rateIssue = detectRateLimitOrRetry();
    if (rateIssue) {
      cancelActiveScan(`Scan aborted: ${rateIssue}`);
      return;
    }

    harvestVisibleCells(scan.collected);
    updateScanOverlay(scan);

    const spinnerActive = hasActiveSpinner();
    // Wait for initial render before counting idle end-of-list cycles.
    if (!scan.initialSettled) {
      scan.initialWaitCycles += 1;
      const elapsed = Date.now() - scan.startedAt;
      if (scan.collected.size > 0
          || hasEmptyListMessage()
          || (!spinnerActive && (elapsed >= SCAN_INITIAL_WAIT_MS || scan.initialWaitCycles >= 3))) {
        scan.initialSettled = true;
      }
      if (!scan.initialSettled) {
        scheduleAutoStep(scan, randomScanDelayMs(false));
        return;
      }
    }

    const beforeCount = scan.collected.size;
    const beforeScrollY = window.scrollY || 0;

    if (typeof window.scrollBy === 'function') {
      window.scrollBy(0, getScrollStepPx());
    }

    scan.stepsSinceBreather += 1;
    const takeBreather = scan.stepsSinceBreather >= scan.nextBreatherAt;
    if (takeBreather) {
      scan.stepsSinceBreather = 0;
      scan.nextBreatherAt = nextBreatherThreshold();
    }

    const delay = randomScanDelayMs(takeBreather);
    if (takeBreather) updateScanOverlay(scan, { pausing: true });

    scan.timerId = setTimeout(() => {
      if (!scan || scan.finished || activeScan !== scan) return;
      if (scan.scrollMode !== 'auto') return;

      if (!classifyScanRoute(location.pathname, scan.selfHandle, scan.listType)) {
        cancelActiveScan('Scan canceled — navigated away from list');
        return;
      }

      const postRateIssue = detectRateLimitOrRetry();
      if (postRateIssue) {
        cancelActiveScan(`Scan aborted: ${postRateIssue}`);
        return;
      }

      harvestVisibleCells(scan.collected);
      updateScanOverlay(scan);

      const afterCount = scan.collected.size;
      const afterScrollY = window.scrollY || 0;
      const scrollUnchanged = Math.abs(afterScrollY - beforeScrollY) < 2;
      const countUnchanged = afterCount === beforeCount;
      const loading = hasActiveSpinner();

      if (scrollUnchanged && countUnchanged && !loading) {
        scan.idleCycles += 1;
      } else {
        scan.idleCycles = 0;
      }

      if (scan.idleCycles >= SCAN_IDLE_CYCLES_REQUIRED) {
        finalizeCompletedScan(scan);
        return;
      }

      runAutoStep(scan);
    }, delay);
  }

  function startListScan({ selfHandle, listType, scrollMode = 'auto' } = {}) {
    if (!fcEnabled) {
      return { ok: false, error: 'Enable X Buddy before scanning' };
    }

    const normalizedHandle = normalizeHandle(selfHandle) || detectSelfHandleFromDom() || '';
    const targetList = listType === 'followers' || listType === 'following' ? listType : '';
    if (!normalizedHandle || !targetList) {
      return { ok: false, error: 'Missing handle or scan list type' };
    }

    const routeMatch = classifyScanRoute(location.pathname, normalizedHandle, targetList);
    if (!routeMatch) {
      return {
        ok: false,
        error: `Open https://x.com/${normalizedHandle}/${targetList} (not /verified_followers) to scan`,
      };
    }

    if (activeScan && !activeScan.finished) {
      if (activeScan.selfHandle === normalizedHandle && activeScan.listType === targetList) {
        return { ok: true, alreadyRunning: true, count: activeScan.collected.size };
      }
      cancelActiveScan('Restarting scan');
    }

    const scan = {
      selfHandle: normalizedHandle,
      listType: targetList,
      scrollMode: scrollMode === 'manual' ? 'manual' : 'auto',
      hasBaseline: hasBaselineForList(cachedState, targetList),
      collected: new Map(),
      startedAt: Date.now(),
      initialSettled: false,
      initialWaitCycles: 0,
      idleCycles: 0,
      stepsSinceBreather: 0,
      nextBreatherAt: nextBreatherThreshold(),
      manualReachedEnd: false,
      manualSettleTimer: null,
      timerId: null,
      finished: false,
      observer: null,
      scrollHandler: null,
      pageHideHandler: null,
      overlayEl: null,
      statusEl: null,
      modeBtn: null,
      saveBtn: null,
      stopBtn: null,
    };

    activeScan = scan;
    createScanOverlay(scan);
    harvestVisibleCells(scan.collected);
    updateScanOverlay(scan);

    loadFollowerCheckerState().then((state) => {
      cachedState = state;
      if (activeScan !== scan || scan.finished) return;
      const nextHasBaseline = hasBaselineForList(state, targetList);
      if (nextHasBaseline !== scan.hasBaseline) {
        scan.hasBaseline = nextHasBaseline;
        updateScanOverlay(scan);
      }
    }).catch(() => {});

    const observeTarget = getPrimaryColumnScope(document) || document.body;
    if (observeTarget && typeof MutationObserver === 'function') {
      scan.observer = new MutationObserver(() => {
        if (activeScan !== scan || scan.finished) return;
        const added = harvestVisibleCells(scan.collected);
        if (added > 0) {
          scan.idleCycles = 0;
          updateScanOverlay(scan);
        }
        if (scan.scrollMode === 'manual') {
          evaluateManualBottom(scan);
        }
      });
      scan.observer.observe(observeTarget, { childList: true, subtree: true });
    }

    scan.scrollHandler = () => {
      if (activeScan !== scan || scan.finished) return;
      harvestVisibleCells(scan.collected);
      if (scan.scrollMode === 'manual') {
        evaluateManualBottom(scan);
      } else {
        updateScanOverlay(scan);
      }
    };
    window.addEventListener('scroll', scan.scrollHandler, true);

    scan.pageHideHandler = () => {
      if (activeScan === scan && !scan.finished) {
        cancelActiveScan('Scan canceled — page closed or reloaded');
      }
    };
    window.addEventListener('pagehide', scan.pageHideHandler);

    if (scan.scrollMode === 'manual') {
      evaluateManualBottom(scan);
    } else {
      scheduleAutoStep(scan, 1000);
    }

    return { ok: true, count: scan.collected.size };
  }

  // ===================================================================
  //  SPA-SAFE PROFILE PAGE BADGE (CLASSIC + 2026 X LAYOUT)
  // ===================================================================

  const BADGE_COPY = Object.freeze({
    unfollowed: { text: 'Unfollowed you', cls: 'is-unfollowed' },
    'not-following-back': { text: 'Not following back', cls: 'is-not-following' },
    whitelisted: { text: 'Whitelisted', cls: 'is-whitelisted' },
  });

  function removeProfileBadges() {
    document.querySelectorAll(`.${BADGE_CLASS}`).forEach((el) => el.remove());
  }

  function findProfileHeaderTarget(profileHandle) {
    // Classic X layout
    const classic = document.querySelector('[data-testid="primaryColumn"] [data-testid="UserName"]')
      || document.querySelector('[data-testid="UserName"]');
    if (classic) return classic;

    // 2026 X layout: main header block containing <h1> and @<profileHandle>
    const main = document.querySelector('main');
    if (!main) return null;

    const targetHandleText = `@${profileHandle}`.toLowerCase();
    for (const h1 of main.querySelectorAll('h1')) {
      const container = h1.closest('div.min-w-0') || h1.parentElement?.parentElement;
      if (!container) continue;
      const text = (container.textContent || '').toLowerCase();
      if (text.includes(targetHandleText)) {
        return container;
      }
    }

    return null;
  }

  function renderProfileBadge(state) {
    if (!fcEnabled) {
      removeProfileBadges();
      return;
    }

    const profileHandle = classifyProfileRoute(location.pathname);
    if (!profileHandle) {
      removeProfileBadges();
      return;
    }

    const status = getProfileBadgeStatus(state, profileHandle);
    if (!status || !BADGE_COPY[status]) {
      removeProfileBadges();
      return;
    }

    const header = findProfileHeaderTarget(profileHandle);
    if (!header) return;

    const existing = header.querySelector(`.${BADGE_CLASS}`);
    if (existing
        && existing.dataset.xbFcHandle === profileHandle
        && existing.dataset.xbFcStatus === status) {
      return;
    }

    removeProfileBadges();

    const badge = document.createElement('span');
    badge.className = `${BADGE_CLASS} ${BADGE_COPY[status].cls}`;
    badge.textContent = BADGE_COPY[status].text;
    badge.dataset.xbFcHandle = profileHandle;
    badge.dataset.xbFcStatus = status;
    badge.title = 'X Buddy Follower Checker';
    header.appendChild(badge);
  }

  async function syncProfileBadgeFromStorage() {
    if (!fcEnabled) {
      removeProfileBadges();
      return;
    }
    const profileHandle = classifyProfileRoute(location.pathname);
    if (!profileHandle) {
      removeProfileBadges();
      return;
    }
    if (!cachedState) {
      cachedState = await loadFollowerCheckerState();
    }
    renderProfileBadge(cachedState);
  }

  function scheduleProfileBadgeSync() {
    if (badgeSyncQueued) return;
    badgeSyncQueued = true;
    const raf = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame
      : (fn) => setTimeout(fn, 16);
    raf(() => {
      badgeSyncQueued = false;
      syncProfileBadgeFromStorage().catch((err) => {
        console.warn('[X Buddy] Profile badge sync failed:', err);
      });
    });
  }

  function handleRouteChange() {
    const currentHref = typeof location !== 'undefined' ? location.href : '';
    if (currentHref !== lastObservedHref) {
      lastObservedHref = currentHref;
      if (activeScan && !activeScan.finished) {
        if (!classifyScanRoute(location.pathname, activeScan.selfHandle, activeScan.listType)) {
          cancelActiveScan('Scan canceled — navigated away from list');
        }
      }
      removeProfileBadges();
    }
    scheduleProfileBadgeSync();
  }

  function startProfileAndRouteWatcher() {
    if (!document.body || typeof MutationObserver !== 'function') return;
    if (badgeObserver) badgeObserver.disconnect();

    badgeObserver = new MutationObserver(() => {
      handleRouteChange();
    });
    badgeObserver.observe(document.body, { childList: true, subtree: true });

    window.addEventListener('popstate', handleRouteChange);
    window.addEventListener('hashchange', handleRouteChange);
  }

  // ===================================================================
  //  INIT & MESSAGE LISTENERS
  // ===================================================================

  if (typeof chrome !== 'undefined' && chrome?.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type === 'xb:fc-read-self-handle') {
        sendResponse({ ok: true, selfHandle: detectSelfHandleFromDom() });
        return false;
      }

      if (message?.type === 'xb:fc-run-scan') {
        const res = startListScan({
          selfHandle: message.selfHandle,
          listType: message.listType,
          scrollMode: message.scrollMode,
        });
        sendResponse(res);
        return false;
      }

      if (message?.type === 'xb:fc-abort-scan') {
        if (message.analyze && activeScan && !activeScan.finished
            && activeScan.scrollMode === 'manual'
            && (activeScan.manualReachedEnd || (activeScan.hasBaseline && activeScan.collected.size > 0))) {
          completeManualScan()
            .then((result) => sendResponse({ ok: true, stopped: true, analyzed: Boolean(result?.applied) }))
            .catch(() => sendResponse({ ok: true, stopped: false }));
          return true;
        }
        const stopped = cancelActiveScan(message.reason || 'Scan stopped');
        sendResponse({ ok: true, stopped });
        return false;
      }

      return false;
    });
  }

  if (typeof chrome !== 'undefined' && chrome?.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.xbBuddyEnabled !== undefined) {
        fcEnabled = changes.xbBuddyEnabled.newValue !== false;
        if (!fcEnabled) {
          cancelActiveScan('Scan canceled — X Buddy paused');
          removeProfileBadges();
        } else {
          scheduleProfileBadgeSync();
        }
      }
      if (changes[FOLLOWER_CHECKER_STORAGE_KEY] !== undefined) {
        cachedState = normalizeFollowerCheckerState(
          changes[FOLLOWER_CHECKER_STORAGE_KEY].newValue
        );
        renderProfileBadge(cachedState);
      }
    });
  }

  async function initFollowerScanner() {
    if (!IS_X_ORIGIN) return;

    try {
      const stored = await chrome.storage.local.get([
        'xbBuddyEnabled',
        FOLLOWER_CHECKER_STORAGE_KEY,
        FOLLOWER_SCAN_JOB_KEY,
      ]);
      fcEnabled = stored.xbBuddyEnabled !== false;
      cachedState = normalizeFollowerCheckerState(stored[FOLLOWER_CHECKER_STORAGE_KEY]);

      // Auto-cache selfHandle the first time we see the profile link.
      if (fcEnabled && !cachedState.selfHandle) {
        const detected = detectSelfHandleFromDom();
        if (detected) {
          cachedState = await saveFollowerCheckerState(setSelfHandle(cachedState, detected));
        }
      }

      startProfileAndRouteWatcher();
      scheduleProfileBadgeSync();

      // Resume a pending scan job if this tab just navigated to /<handle>/<list>
      const job = stored[FOLLOWER_SCAN_JOB_KEY];
      if (fcEnabled && job && job.active && job.selfHandle && job.step) {
        if (classifyScanRoute(location.pathname, job.selfHandle, job.step)) {
          startListScan({
            selfHandle: job.selfHandle,
            listType: job.step,
            scrollMode: job.scrollMode || 'auto',
          });
        }
      }
    } catch (err) {
      console.warn('[X Buddy] Follower scanner init error:', err);
    }
  }

  if (IS_X_ORIGIN) {
    initFollowerScanner();
  }

  // Expose internal hooks on globalThis for unit testing inside the VM harness.
  if (typeof globalThis !== 'undefined') {
    globalThis.__xbFollowerScannerTestHooks = {
      detectSelfHandleFromDom,
      extractUserFromCell,
      harvestVisibleCells,
      detectRateLimitOrRetry,
      startListScan,
      cancelActiveScan,
      switchActiveScanToManual,
      completeManualScan,
      renderProfileBadge,
      handleRouteChange,
      randomScanDelayMs,
      getActiveScan: () => activeScan,
      setEnabled: (val) => { fcEnabled = Boolean(val); },
      setCachedState: (state) => { cachedState = normalizeFollowerCheckerState(state); },
    };
  }
})();
