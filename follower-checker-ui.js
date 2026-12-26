// ===== X Buddy — Follower Checker Popup UI =====
// Self-contained UI controller for the Followers tab in popup.html.

(function () {
  const FC_PAGE_SIZE = 25;

  const handleDisplay = document.getElementById('fc-handle-display');
  const openTabBtn = document.getElementById('fc-open-tab-btn');
  const handleInput = document.getElementById('fc-handle-input');
  const handleDetectBtn = document.getElementById('fc-handle-detect-btn');
  const handleSaveBtn = document.getElementById('fc-handle-save-btn');
  const lastFollowersEl = document.getElementById('fc-last-followers');
  const lastFollowingEl = document.getElementById('fc-last-following');
  const scanFollowingBtn = document.getElementById('fc-scan-following-btn');
  const scanFollowersBtn = document.getElementById('fc-scan-followers-btn');
  const scanFullBtn = document.getElementById('fc-scan-full-btn');
  const scrollModeSelect = document.getElementById('fc-scroll-mode-select');
  const activeScanBox = document.getElementById('fc-active-scan-box');
  const activeScanText = document.getElementById('fc-active-scan-text');
  const scanStopBtn = document.getElementById('fc-scan-stop-btn');

  const searchInput = document.getElementById('fc-search');
  const searchClearBtn = document.getElementById('fc-search-clear');

  const subtabUnfollowed = document.getElementById('fc-subtab-unfollowed');
  const subtabNonmutuals = document.getElementById('fc-subtab-nonmutuals');
  const subtabWhitelist = document.getElementById('fc-subtab-whitelist');

  const panelUnfollowed = document.getElementById('fc-panel-unfollowed');
  const panelNonmutuals = document.getElementById('fc-panel-nonmutuals');
  const panelWhitelist = document.getElementById('fc-panel-whitelist');

  const unfollowedListEl = document.getElementById('fc-unfollowed-list');
  const unfollowedPagination = document.getElementById('fc-unfollowed-pagination');
  const unfollowedPrevBtn = document.getElementById('fc-unfollowed-prev');
  const unfollowedNextBtn = document.getElementById('fc-unfollowed-next');
  const unfollowedPageInfo = document.getElementById('fc-unfollowed-page-info');
  const unfollowedEmptyEl = document.getElementById('fc-unfollowed-empty');

  const nonmutualSortSelect = document.getElementById('fc-nonmutual-sort');
  const nonmutualsListEl = document.getElementById('fc-nonmutuals-list');
  const nonmutualsPagination = document.getElementById('fc-nonmutuals-pagination');
  const nonmutualsPrevBtn = document.getElementById('fc-nonmutuals-prev');
  const nonmutualsNextBtn = document.getElementById('fc-nonmutuals-next');
  const nonmutualsPageInfo = document.getElementById('fc-nonmutuals-page-info');
  const nonmutualsEmptyEl = document.getElementById('fc-nonmutuals-empty');

  const whitelistInput = document.getElementById('fc-whitelist-input');
  const whitelistAddBtn = document.getElementById('fc-whitelist-add-btn');
  const whitelistListEl = document.getElementById('fc-whitelist-list');
  const whitelistPagination = document.getElementById('fc-whitelist-pagination');
  const whitelistPrevBtn = document.getElementById('fc-whitelist-prev');
  const whitelistNextBtn = document.getElementById('fc-whitelist-next');
  const whitelistPageInfo = document.getElementById('fc-whitelist-page-info');
  const whitelistEmptyEl = document.getElementById('fc-whitelist-empty');

  let fcState = createDefaultFollowerCheckerState();
  let scanJob = null;
  let activeSubtab = 'unfollowed';
  let searchQuery = '';
  let nonmutualSort = 'longest';
  const pages = {
    unfollowed: 1,
    nonmutuals: 1,
    whitelist: 1,
  };

  function notifyUser(msg, type = 'info') {
    if (typeof showToast === 'function') {
      showToast(msg, type);
    }
  }

  function formatScanTimestamp(iso, count) {
    const countSuffix = typeof count === 'number' && iso ? ` (${count.toLocaleString()})` : '';
    if (!iso) return 'Never';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return 'Never';
    const month = date.toLocaleString('en-US', { month: 'short' });
    const day = date.getDate();
    const time = date.toLocaleString('en-US', { hour: 'numeric', minute: '2-digit' });
    return `${month} ${day}, ${time}${countSuffix}`;
  }

  function formatShortDate(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function isSafeAvatarUrl(url) {
    return typeof url === 'string' && /^https?:\/\//i.test(url.trim());
  }

  function createAvatarNode(user) {
    if (isSafeAvatarUrl(user?.avatarUrl)) {
      const img = document.createElement('img');
      img.className = 'fc-avatar';
      img.src = user.avatarUrl;
      img.alt = '';
      img.loading = 'lazy';
      return img;
    }
    const fallback = document.createElement('div');
    fallback.className = 'fc-avatar';
    const label = (user?.displayName || user?.handle || '?').trim();
    fallback.textContent = label.slice(0, 1).toUpperCase();
    return fallback;
  }

  function createUserRow(user, {
    metaText = '',
    pillText = '',
    pillClass = '',
    actionLabel = '',
    actionDanger = false,
    onAction = null,
    removeTitle = '',
    onRemove = null,
  } = {}) {
    const li = document.createElement('li');
    li.className = 'fc-user-row';

    li.appendChild(createAvatarNode(user));

    const info = document.createElement('div');
    info.className = 'fc-user-info';

    const profileUrl = `https://x.com/${encodeURIComponent(user.handle)}`;

    const nameLink = document.createElement('a');
    nameLink.className = 'fc-user-name';
    nameLink.href = profileUrl;
    nameLink.target = '_blank';
    nameLink.rel = 'noopener noreferrer';
    nameLink.textContent = user.displayName || `@${user.handle}`;
    info.appendChild(nameLink);

    const handleLink = document.createElement('a');
    handleLink.className = 'fc-user-handle';
    handleLink.href = profileUrl;
    handleLink.target = '_blank';
    handleLink.rel = 'noopener noreferrer';
    handleLink.textContent = `@${user.handle}`;
    info.appendChild(handleLink);

    if (metaText || pillText) {
      const meta = document.createElement('div');
      meta.className = 'fc-user-meta';
      if (metaText) {
        const span = document.createElement('span');
        span.textContent = metaText;
        meta.appendChild(span);
      }
      if (pillText) {
        const pill = document.createElement('span');
        pill.className = pillClass ? `fc-pill ${pillClass}` : 'fc-pill';
        pill.textContent = pillText;
        meta.appendChild(pill);
      }
      info.appendChild(meta);
    }

    li.appendChild(info);

    if ((actionLabel && typeof onAction === 'function') || typeof onRemove === 'function') {
      const actions = document.createElement('div');
      actions.className = 'fc-row-actions';
      if (actionLabel && typeof onAction === 'function') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = actionDanger ? 'fc-row-btn danger' : 'fc-row-btn';
        btn.textContent = actionLabel;
        btn.addEventListener('click', onAction);
        actions.appendChild(btn);
      }
      if (typeof onRemove === 'function') {
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'fc-row-remove-btn';
        removeBtn.textContent = '×';
        removeBtn.title = removeTitle || `Remove @${user.handle}`;
        removeBtn.setAttribute('aria-label', removeTitle || `Remove @${user.handle}`);
        removeBtn.addEventListener('click', onRemove);
        actions.appendChild(removeBtn);
      }
      li.appendChild(actions);
    }

    return li;
  }

  function matchesSearch(user) {
    if (!searchQuery) return true;
    const handle = (user?.handle || '').toLowerCase();
    const name = (user?.displayName || '').toLowerCase();
    return handle.includes(searchQuery) || name.includes(searchQuery);
  }

  function renderPagedList({
    items,
    pageKey,
    listEl,
    emptyEl,
    emptyText,
    paginationEl,
    prevBtn,
    nextBtn,
    pageInfoEl,
    buildRow,
  }) {
    listEl.innerHTML = '';
    const total = items.length;
    if (total === 0) {
      if (emptyEl) {
        emptyEl.textContent = searchQuery ? 'No matching accounts.' : emptyText;
        emptyEl.hidden = false;
      }
      if (paginationEl) paginationEl.style.display = 'none';
      return;
    }

    if (emptyEl) emptyEl.hidden = true;
    const totalPages = Math.max(1, Math.ceil(total / FC_PAGE_SIZE));
    pages[pageKey] = Math.min(Math.max(1, pages[pageKey]), totalPages);
    const start = (pages[pageKey] - 1) * FC_PAGE_SIZE;
    const slice = items.slice(start, start + FC_PAGE_SIZE);

    for (const item of slice) {
      listEl.appendChild(buildRow(item));
    }

    if (paginationEl) {
      if (totalPages > 1) {
        paginationEl.style.display = 'flex';
        if (pageInfoEl) pageInfoEl.textContent = `Page ${pages[pageKey]} of ${totalPages}`;
        if (prevBtn) prevBtn.disabled = pages[pageKey] <= 1;
        if (nextBtn) nextBtn.disabled = pages[pageKey] >= totalPages;
      } else {
        paginationEl.style.display = 'none';
      }
    }
  }

  function renderHeader() {
    if (handleDisplay) {
      handleDisplay.textContent = fcState.selfHandle ? `@${fcState.selfHandle}` : '@not-set';
    }
    if (handleInput && document.activeElement !== handleInput) {
      handleInput.value = fcState.selfHandle || '';
    }
    if (lastFollowersEl) {
      lastFollowersEl.textContent = formatScanTimestamp(
        fcState.lastFollowersScanAt,
        Object.keys(fcState.followers).length
      );
    }
    if (lastFollowingEl) {
      lastFollowingEl.textContent = formatScanTimestamp(
        fcState.lastFollowingScanAt,
        Object.keys(fcState.following).length
      );
    }

    const isScanning = Boolean(scanJob?.active);
    if (scanFollowingBtn) scanFollowingBtn.disabled = isScanning;
    if (scanFollowersBtn) scanFollowersBtn.disabled = isScanning;
    if (scanFullBtn) scanFullBtn.disabled = isScanning;
    if (activeScanBox) activeScanBox.hidden = !isScanning;
    if (activeScanText && isScanning) {
      const modeLabel = scanJob.scrollMode === 'manual' ? 'Manual capture' : 'Scanning';
      const stepLabel = scanJob.step === 'following' ? 'following' : 'followers';
      activeScanText.textContent = `${modeLabel}: ${stepLabel} (@${scanJob.selfHandle})…`;
    }
    if (scanStopBtn) {
      const canAnalyze = isScanning && scanJob.scrollMode === 'manual' && (
        scanJob.step === 'following'
          ? Boolean(fcState.lastFollowingScanAt)
          : Boolean(fcState.lastFollowersScanAt)
      );
      scanStopBtn.textContent = canAnalyze ? 'Stop & Analyze' : 'Stop';
    }
  }

  function renderLists() {
    const activeUnfollowed = getActiveUnfollowed(fcState);
    const nonMutuals = computeNonMutuals(fcState, { sortBy: nonmutualSort });
    const whitelistUsers = fcState.whitelist.map((handle) => (
      fcState.following[handle]
      || fcState.followers[handle]
      || { handle, displayName: '', avatarUrl: '', bio: null }
    ));

    if (subtabUnfollowed) subtabUnfollowed.textContent = `Unfollowed (${activeUnfollowed.length})`;
    if (subtabNonmutuals) subtabNonmutuals.textContent = `Not Back (${nonMutuals.length})`;
    if (subtabWhitelist) subtabWhitelist.textContent = `VIPs (${whitelistUsers.length})`;

    const filteredUnfollowed = activeUnfollowed.filter((entry) => matchesSearch(entry.user));
    renderPagedList({
      items: filteredUnfollowed,
      pageKey: 'unfollowed',
      listEl: unfollowedListEl,
      emptyEl: unfollowedEmptyEl,
      emptyText: 'No recent unfollows detected. Run two Followers scans over time to track churn.',
      paginationEl: unfollowedPagination,
      prevBtn: unfollowedPrevBtn,
      nextBtn: unfollowedNextBtn,
      pageInfoEl: unfollowedPageInfo,
      buildRow: (entry) => createUserRow(entry.user, {
        metaText: `Detected ${formatShortDate(entry.detectedAt)}`,
        pillText: entry.stillFollowing ? 'Still following' : 'Not following',
        pillClass: entry.stillFollowing ? 'following' : '',
        actionLabel: 'Dismiss',
        onAction: async () => {
          fcState = await updateFollowerCheckerState((s) => dismissUnfollowEvent(s, entry.user.handle));
          renderAll();
          notifyUser(`Dismissed @${entry.user.handle}`);
        },
      }),
    });

    const filteredNonMutuals = nonMutuals.filter((user) => matchesSearch(user));
    renderPagedList({
      items: filteredNonMutuals,
      pageKey: 'nonmutuals',
      listEl: nonmutualsListEl,
      emptyEl: nonmutualsEmptyEl,
      emptyText: 'No non-mutuals found. Run Scan Following (and Scan Followers) to check.',
      paginationEl: nonmutualsPagination,
      prevBtn: nonmutualsPrevBtn,
      nextBtn: nonmutualsNextBtn,
      pageInfoEl: nonmutualsPageInfo,
      buildRow: (user) => createUserRow(user, {
        metaText: user.firstSeenAt ? `Seen ${formatShortDate(user.firstSeenAt)}` : '',
        actionLabel: 'Whitelist',
        onAction: async () => {
          fcState = await updateFollowerCheckerState((s) => addToWhitelist(s, user.handle));
          renderAll();
          notifyUser(`Whitelisted @${user.handle}`);
        },
        removeTitle: `Remove @${user.handle} (unfollowed)`,
        onRemove: async () => {
          fcState = await updateFollowerCheckerState((s) => removeFromFollowing(s, user.handle));
          renderAll();
          notifyUser(`Removed @${user.handle}`);
        },
      }),
    });

    const filteredWhitelist = whitelistUsers.filter((user) => matchesSearch(user));
    renderPagedList({
      items: filteredWhitelist,
      pageKey: 'whitelist',
      listEl: whitelistListEl,
      emptyEl: whitelistEmptyEl,
      emptyText: 'No whitelisted accounts yet.',
      paginationEl: whitelistPagination,
      prevBtn: whitelistPrevBtn,
      nextBtn: whitelistNextBtn,
      pageInfoEl: whitelistPageInfo,
      buildRow: (user) => createUserRow(user, {
        actionLabel: 'Remove',
        actionDanger: true,
        onAction: async () => {
          fcState = await updateFollowerCheckerState((s) => removeFromWhitelist(s, user.handle));
          renderAll();
          notifyUser(`Removed @${user.handle} from VIPs`);
        },
      }),
    });
  }

  function applySubtabState() {
    const tabs = [
      { id: 'unfollowed', btn: subtabUnfollowed, panel: panelUnfollowed },
      { id: 'nonmutuals', btn: subtabNonmutuals, panel: panelNonmutuals },
      { id: 'whitelist', btn: subtabWhitelist, panel: panelWhitelist },
    ];
    for (const tab of tabs) {
      const selected = tab.id === activeSubtab;
      tab.btn?.setAttribute('aria-selected', String(selected));
      if (tab.btn) tab.btn.tabIndex = selected ? 0 : -1;
      if (tab.panel) tab.panel.hidden = !selected;
    }
  }

  function switchSubtab(tabId) {
    if (!['unfollowed', 'nonmutuals', 'whitelist'].includes(tabId)) return;
    activeSubtab = tabId;
    applySubtabState();
  }

  function renderAll() {
    renderHeader();
    renderLists();
    applySubtabState();
  }

  async function saveHandleFromInput() {
    const handle = normalizeHandle(handleInput?.value || '');
    if (!handle) {
      notifyUser('Enter a valid X @handle (letters, numbers, _)', 'error');
      handleInput?.focus();
      return;
    }
    fcState = await updateFollowerCheckerState((s) => setSelfHandle(s, handle));
    renderAll();
    notifyUser(`Saved @${handle}`);
  }

  async function detectHandle() {
    if (handleDetectBtn) handleDetectBtn.disabled = true;
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'xb:fc-detect-handle' });
      if (!resp?.ok || !resp.selfHandle) {
        notifyUser(resp?.error || 'Could not detect @handle', 'error');
        return;
      }
      fcState = await loadFollowerCheckerState();
      renderAll();
      notifyUser(`Detected @${resp.selfHandle}`);
    } catch (err) {
      notifyUser(err?.message || 'Could not detect @handle', 'error');
    } finally {
      if (handleDetectBtn) handleDetectBtn.disabled = false;
    }
  }

  async function triggerScan(mode) {
    const typedHandle = normalizeHandle(handleInput?.value || '');
    const handle = typedHandle || fcState.selfHandle || '';
    const scrollMode = scrollModeSelect?.value === 'manual' ? 'manual' : 'auto';

    try {
      const resp = await chrome.runtime.sendMessage({
        type: 'xb:fc-start-scan',
        mode,
        scrollMode,
        selfHandle: handle,
      });
      if (!resp?.ok) {
        notifyUser(resp?.error || 'Could not start scan', 'error');
        return;
      }
      scanJob = resp.job || null;
      fcState = await loadFollowerCheckerState();
      renderAll();
      notifyUser(`Starting ${mode === 'full' ? 'full sync' : mode} scan…`);
    } catch (err) {
      notifyUser(err?.message || 'Could not start scan', 'error');
    }
  }

  async function stopScan() {
    const canAnalyze = Boolean(scanJob?.active) && scanJob.scrollMode === 'manual' && (
      scanJob.step === 'following'
        ? Boolean(fcState.lastFollowingScanAt)
        : Boolean(fcState.lastFollowersScanAt)
    );
    try {
      await chrome.runtime.sendMessage({ type: 'xb:fc-stop-scan', analyze: canAnalyze });
      scanJob = null;
      fcState = await loadFollowerCheckerState();
      renderAll();
      notifyUser(canAnalyze ? 'Analyzed captured accounts' : 'Scan stopped');
    } catch (err) {
      notifyUser(err?.message || 'Could not stop scan', 'error');
    }
  }

  async function addWhitelistFromInput() {
    const handle = normalizeHandle(whitelistInput?.value || '');
    if (!handle) {
      notifyUser('Enter a valid @handle to whitelist', 'error');
      whitelistInput?.focus();
      return;
    }
    if (fcState.whitelist.includes(handle)) {
      notifyUser(`@${handle} is already whitelisted`);
      if (whitelistInput) whitelistInput.value = '';
      return;
    }
    fcState = await updateFollowerCheckerState((s) => addToWhitelist(s, handle));
    if (whitelistInput) whitelistInput.value = '';
    renderAll();
    notifyUser(`Whitelisted @${handle}`);
  }

  function wireEvents() {
    handleSaveBtn?.addEventListener('click', saveHandleFromInput);
    handleInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') saveHandleFromInput();
    });
    handleDetectBtn?.addEventListener('click', detectHandle);

    openTabBtn?.addEventListener('click', () => {
      if (typeof chrome?.tabs?.create === 'function' && typeof chrome?.runtime?.getURL === 'function') {
        chrome.tabs.create({ url: chrome.runtime.getURL('popup.html?mode=tab&tab=followers') });
      }
    });

    scanFollowingBtn?.addEventListener('click', () => triggerScan('following'));
    scanFollowersBtn?.addEventListener('click', () => triggerScan('followers'));
    scanFullBtn?.addEventListener('click', () => triggerScan('full'));
    scanStopBtn?.addEventListener('click', stopScan);

    searchInput?.addEventListener('input', () => {
      searchQuery = searchInput.value.trim().toLowerCase().replace(/^@+/, '');
      searchClearBtn?.classList.toggle('visible', searchInput.value.length > 0);
      pages.unfollowed = 1;
      pages.nonmutuals = 1;
      pages.whitelist = 1;
      renderLists();
    });

    searchClearBtn?.addEventListener('click', () => {
      if (searchInput) searchInput.value = '';
      searchQuery = '';
      searchClearBtn.classList.remove('visible');
      pages.unfollowed = 1;
      pages.nonmutuals = 1;
      pages.whitelist = 1;
      renderLists();
      searchInput?.focus();
    });

    [
      [subtabUnfollowed, 'unfollowed'],
      [subtabNonmutuals, 'nonmutuals'],
      [subtabWhitelist, 'whitelist'],
    ].forEach(([btn, id]) => {
      btn?.addEventListener('click', () => switchSubtab(id));
    });

    nonmutualSortSelect?.addEventListener('change', () => {
      nonmutualSort = nonmutualSortSelect.value === 'alpha' ? 'alpha' : 'longest';
      pages.nonmutuals = 1;
      renderLists();
    });

    whitelistAddBtn?.addEventListener('click', addWhitelistFromInput);
    whitelistInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') addWhitelistFromInput();
    });

    unfollowedPrevBtn?.addEventListener('click', () => { pages.unfollowed -= 1; renderLists(); });
    unfollowedNextBtn?.addEventListener('click', () => { pages.unfollowed += 1; renderLists(); });
    nonmutualsPrevBtn?.addEventListener('click', () => { pages.nonmutuals -= 1; renderLists(); });
    nonmutualsNextBtn?.addEventListener('click', () => { pages.nonmutuals += 1; renderLists(); });
    whitelistPrevBtn?.addEventListener('click', () => { pages.whitelist -= 1; renderLists(); });
    whitelistNextBtn?.addEventListener('click', () => { pages.whitelist += 1; renderLists(); });

    if (typeof chrome !== 'undefined' && chrome?.storage?.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes[FOLLOWER_CHECKER_STORAGE_KEY] !== undefined) {
          fcState = normalizeFollowerCheckerState(
            changes[FOLLOWER_CHECKER_STORAGE_KEY].newValue
          );
          renderAll();
        }
        if (changes[FOLLOWER_SCAN_JOB_KEY] !== undefined) {
          scanJob = changes[FOLLOWER_SCAN_JOB_KEY].newValue || null;
          renderHeader();
        }
      });
    }
  }

  async function initFollowerCheckerUi() {
    wireEvents();
    fcState = await loadFollowerCheckerState();
    try {
      const stored = await chrome.storage.local.get(FOLLOWER_SCAN_JOB_KEY);
      scanJob = stored[FOLLOWER_SCAN_JOB_KEY] || null;
    } catch {
      scanJob = null;
    }
    renderAll();

    // Best-effort auto-detect if selfHandle is unset.
    if (!fcState.selfHandle && typeof chrome?.runtime?.sendMessage === 'function') {
      try {
        const resp = await chrome.runtime.sendMessage({ type: 'xb:fc-detect-handle' });
        if (resp?.ok && resp.selfHandle) {
          fcState = await loadFollowerCheckerState();
          renderAll();
        }
      } catch {
        // Silent when no X tab is open.
      }
    }
  }

  initFollowerCheckerUi();

  if (typeof globalThis !== 'undefined') {
    globalThis.__xbFollowerUiTestHooks = {
      switchSubtab,
      triggerScan,
      stopScan,
      saveHandleFromInput,
      addWhitelistFromInput,
      getState: () => ({
        fcState,
        scanJob,
        activeSubtab,
        nonmutualSort,
      }),
    };
  }
})();
