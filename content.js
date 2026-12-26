// ===== X Buddy — Content Script =====
// Injects keyword highlighting and Magic Reply into x.com (Twitter)

// The service worker checks this marker before injecting the content scripts
// into a tab that was already open when the extension started. Set it
// synchronously, before the async init, so a tab that is still starting is
// never injected twice.
const LOADED_MARKER_ATTR = 'data-xb-buddy-loaded';
if (document.documentElement) {
  document.documentElement.setAttribute(LOADED_MARKER_ATTR, '1');
}

// Answer the service worker's liveness check. A response also proves this
// document is running the current extension instance, not an orphaned content
// script from before an extension reload.
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'xb:ping') {
    sendResponse({ ok: true });
  }
});

// Keep these storage keys in sync with popup.js and background.js.
const STORAGE_KEY = 'xbBuddyKeywords';
const NEGATIVE_STORAGE_KEY = 'xbBuddyNegativeKeywords';
const ENABLED_KEY = 'xbBuddyEnabled';
const POSITIVE_ENABLED_KEY = 'xbBuddyPositiveEnabled';
const NEGATIVE_ENABLED_KEY = 'xbBuddyNegativeEnabled';
const GLOW_KEY = 'xbBuddyGlowColor';
const NOTIFICATION_KEY = 'xbBuddyNotification';
const DEFAULT_GLOW_COLOR = '#00ff41';
const PROCESSED_ATTR = 'data-xb-processed';
const MAGIC_REPLY_ATTR = 'data-magic-reply';
const DRAFT_POST_ATTR = 'data-draft-post';

// Feed-rule effects use their own classes so rule changes can be reverted
// without touching keyword glow/hide state.
const RULE_GLOW_CLASS = 'xb-rule-glow-post';
const RULE_HIDDEN_CLASS = 'xb-rule-hidden-post';
const METRICS_REQUEST_ATTR = 'data-xb-metrics-req';
const METRICS_RETRIED_ATTR = 'data-xb-rules-retried';
const METRICS_CHANNEL = 'xb-buddy-metrics';
const METRICS_TIMEOUT_MS = 400;
const METRICS_RETRY_MS = 500;

// --- Selectors (cascading — first match wins) ---
// X/Twitter uses data-testid attributes on tweet articles.
// Feed items: article[data-testid="tweet"]
// Thread detail: same article[data-testid="tweet"] in a detail context
const POST_SELECTORS = [
  'article[data-testid="tweet"]',      // Primary: every tweet on X
  'div[data-testid="tweet"]',           // Fallback: some tweet containers
  '[role="article"]',                    // ARIA fallback
  'article',                             // Widest semantic fallback
];

const DIALOG_SELECTORS = [
  'div[role="dialog"]',
  '[data-testid="sheetDialog"]',
];

// X's 2026 composer is a real <textarea> (no data-testid, no Draft.js
// contenteditable), while older builds still use the contenteditable editor.
// The labels cover the current English UI; findComposerEditor() also has a
// localized fallback for an unlabelled textarea inside a composer form.
const COMPOSER_EDITOR_SELECTORS = [
  'div[contenteditable="true"]',
  'textarea[aria-label="Post your reply"]',
  'textarea[aria-label="What\'s happening?"]',
  'textarea[placeholder="Post your reply"]',
  'textarea[placeholder="What\'s happening?"]',
];
const COMPOSER_EDITOR_SELECTOR = COMPOSER_EDITOR_SELECTORS.join(', ');

// The 2026 timeline build no longer exposes data-testid="tweetText". Its tweet
// body uses Tailwind's whitespace-pre-wrap utility with dir="auto".
const TWEET_TEXT_SELECTORS = [
  '[data-testid="tweetText"]',
  '[dir="auto"].whitespace-pre-wrap',
];
const TWEET_TEXT_SELECTOR = TWEET_TEXT_SELECTORS.join(', ');

// --- State ---
let keywordList = [];                  // positive keywords, original casing
let negativeKeywordList = [];          // negative keywords, original casing
let positiveEnabled = true;
let negativeEnabled = true;
let enabled = true;
let glowColor = DEFAULT_GLOW_COLOR;
let feedRules = [];                    // normalized feed rules
let feedRulesEnabled = true;
let rulesGeneration = 0;               // drops late metrics replies after a reset
let metricsCache = new WeakMap();      // article -> metrics
let metricsPending = new WeakMap();    // article -> in-flight metrics promise
let processedPosts = new WeakSet();    // prevent re-processing
let observer = null;
let safetyInterval = null;
let reprocessTimer = null;
let pageToastEl = null;
let pageToastTimer = null;
let activeMenuEl = null;
let activeWrapper = null;
let toneMenuCloseHandler = null;
let toneMenuKeyHandler = null;
let activeTones = [...TONES];
let nudgeBar = null;
let draftPromptEl = null;

// Debug logging toggle — set to true to see what the extension is doing
const DEBUG = false;
function debug(...args) {
  if (DEBUG) console.log('[X Buddy]', ...args);
}

// ===================================================================
//  ERROR BOUNDARY
// ===================================================================

window.addEventListener('error', (e) => {
  console.error('[X Buddy] Unhandled error:', e.error || e.message);
});

window.addEventListener('unhandledrejection', (e) => {
  console.error('[X Buddy] Unhandled promise rejection:', e.reason);
});

// ===================================================================
//  INIT
// ===================================================================

(async function init() {
  // Defense-in-depth: only run on X/Twitter domains
  if (!/^https?:\/\/([a-z0-9-]+\.)?(x\.com|twitter\.com)\//.test(location.href)) {
    debug('Not on X/Twitter — exiting content script');
    return;
  }

  try {
    await loadSettings();
    listenForStorageChanges();
    await consumePendingNotification();

    if (!enabled) {
      debug('Extension disabled on load');
      return;
    }

    // Initial pass — the page may already have content
    debug('Initial scan starting...');
    debug(`Positive keywords: ${keywordList.join(', ') || '(none)'}`);
    debug(`Negative keywords: ${negativeKeywordList.join(', ') || '(none)'}`);

    startMutationObserver();
    startSafetyChecks();
    scanAllPosts();
    scanAllDialogs();
    scanInlineComposers();
  } catch (err) {
    console.error('[X Buddy] Initialization failed:', err);
  }
})();

// ===================================================================
//  SETTINGS LOADING
// ===================================================================

function normalizeKeywordList(arr) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    if (typeof item !== 'string') continue;
    const keyword = item.trim();
    if (!keyword) continue;
    const lower = keyword.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(keyword);
  }
  return out;
}

function normalizeGlowColor(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
    ? value
    : DEFAULT_GLOW_COLOR;
}

function applyGlowColor(hex) {
  const color = normalizeGlowColor(hex);
  const r = parseInt(color.slice(1, 3), 16);
  const g = parseInt(color.slice(3, 5), 16);
  const b = parseInt(color.slice(5, 7), 16);
  document.documentElement.style.setProperty('--xb-glow-rgb', `${r}, ${g}, ${b}`);
}

// Expose what the content script loaded and sees. These attributes are used
// by the troubleshooting docs to tell a stale tab from a missing rule.
function syncDebugAttributes() {
  try {
    const root = document.documentElement;
    if (!root) return;
    root.setAttribute('data-xb-buddy', chrome.runtime.getManifest().version);
    root.setAttribute('data-xb-buddy-rules', String(feedRules.length));
    root.setAttribute('data-xb-buddy-rules-enabled', String(feedRulesEnabled));
  } catch (err) {
    debug('Could not sync debug attributes', err);
  }
}

async function loadSettings() {
  enabled = true;
  positiveEnabled = true;
  negativeEnabled = true;
  glowColor = DEFAULT_GLOW_COLOR;
  feedRules = [];
  feedRulesEnabled = true;
  try {
    const result = await chrome.storage.local.get([
      STORAGE_KEY,
      NEGATIVE_STORAGE_KEY,
      ENABLED_KEY,
      POSITIVE_ENABLED_KEY,
      NEGATIVE_ENABLED_KEY,
      GLOW_KEY,
      FEED_RULES_KEY,
      FEED_RULES_ENABLED_KEY,
    ]);
    keywordList = normalizeKeywordList(result[STORAGE_KEY] || []);
    negativeKeywordList = normalizeKeywordList(result[NEGATIVE_STORAGE_KEY] || []);
    enabled = result[ENABLED_KEY] !== false;
    positiveEnabled = result[POSITIVE_ENABLED_KEY] !== false;
    negativeEnabled = result[NEGATIVE_ENABLED_KEY] !== false;
    glowColor = normalizeGlowColor(result[GLOW_KEY]);
    feedRules = normalizeFeedRules(result[FEED_RULES_KEY]);
    feedRulesEnabled = result[FEED_RULES_ENABLED_KEY] !== false;
  } catch (err) {
    console.warn('[X Buddy] Could not load settings:', err);
    keywordList = [];
    negativeKeywordList = [];
    feedRules = [];
  }
  applyGlowColor(glowColor);
  syncDebugAttributes();
  await loadTones();
}

// Custom tones and hidden ids live in shared storage; resolve the visible list
// once here so the menu and the reply handler agree.
async function loadTones() {
  try {
    const stored = await chrome.storage.local.get([CUSTOM_TONES_KEY, HIDDEN_TONES_KEY]);
    activeTones = resolveVisibleTones(stored[CUSTOM_TONES_KEY], stored[HIDDEN_TONES_KEY]);
  } catch (err) {
    console.warn('[X Buddy] Could not load reply tones:', err);
    activeTones = [...TONES];
  }
}

function listenForStorageChanges() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;

    if (changes[ENABLED_KEY] !== undefined) {
      const now = changes[ENABLED_KEY].newValue !== false;
      if (now !== enabled) {
        enabled = now;
        debug('Extension', enabled ? 'enabled' : 'disabled');
        if (enabled) {
          enableExtension();
        } else {
          disableExtension();
        }
        return;
      }
    }

    if (changes[GLOW_KEY] !== undefined) {
      glowColor = normalizeGlowColor(changes[GLOW_KEY].newValue);
      applyGlowColor(glowColor);
      debug('Glow color updated:', glowColor);
    }

    if (changes[NOTIFICATION_KEY] !== undefined) {
      consumeNotification(changes[NOTIFICATION_KEY].newValue);
    }

    if (!enabled) return;

    if (changes[CUSTOM_TONES_KEY] !== undefined || changes[HIDDEN_TONES_KEY] !== undefined) {
      loadTones()
        .then(() => closeToneMenu())
        .catch((err) => console.warn('[X Buddy] Could not reload reply tones:', err));
    }

    if (changes[POSITIVE_ENABLED_KEY] !== undefined) {
      positiveEnabled = changes[POSITIVE_ENABLED_KEY].newValue !== false;
      debug('Positive highlighting', positiveEnabled ? 'enabled' : 'disabled');
      scheduleReprocess();
    }

    if (changes[NEGATIVE_ENABLED_KEY] !== undefined) {
      negativeEnabled = changes[NEGATIVE_ENABLED_KEY].newValue !== false;
      debug('Negative filtering', negativeEnabled ? 'enabled' : 'disabled');
      scheduleReprocess();
    }

    if (changes[STORAGE_KEY] !== undefined) {
      keywordList = normalizeKeywordList(changes[STORAGE_KEY].newValue || []);
      scheduleReprocess();
    }

    if (changes[NEGATIVE_STORAGE_KEY] !== undefined) {
      negativeKeywordList = normalizeKeywordList(changes[NEGATIVE_STORAGE_KEY].newValue || []);
      scheduleReprocess();
    }

    if (changes[FEED_RULES_ENABLED_KEY] !== undefined) {
      feedRulesEnabled = changes[FEED_RULES_ENABLED_KEY].newValue !== false;
      debug('Feed rules', feedRulesEnabled ? 'enabled' : 'disabled');
      syncDebugAttributes();
      scheduleReprocess();
    }

    if (changes[FEED_RULES_KEY] !== undefined) {
      feedRules = normalizeFeedRules(changes[FEED_RULES_KEY].newValue);
      debug('Feed rules updated:', feedRules);
      syncDebugAttributes();
      scheduleReprocess();
    }
  });
}

async function enableExtension() {
  await loadSettings();
  if (!enabled) return;
  resetPostProcessing();
  startMutationObserver();
  startSafetyChecks();
  scanAllPosts();
  scanAllDialogs();
  scanInlineComposers();
}

function disableExtension() {
  debug('disableExtension');

  if (observer) {
    observer.disconnect();
    observer = null;
  }
  if (safetyInterval) {
    clearInterval(safetyInterval);
    safetyInterval = null;
  }
  if (reprocessTimer) {
    clearTimeout(reprocessTimer);
    reprocessTimer = null;
  }

  resetPostProcessing();

  closeToneMenu();
  removeNudgeBar();
  removeDraftPrompt();
  document.querySelectorAll('.magic-reply-wrapper, .draft-post-wrapper').forEach((el) => el.remove());
  document.querySelectorAll('.magic-reply-btn, .draft-post-btn').forEach((el) => el.remove());
  document.querySelectorAll(`[${MAGIC_REPLY_ATTR}], [${DRAFT_POST_ATTR}]`).forEach((el) => {
    el.removeAttribute(MAGIC_REPLY_ATTR);
    el.removeAttribute(DRAFT_POST_ATTR);
  });
}

function scheduleReprocess() {
  if (!enabled) return;
  if (reprocessTimer) clearTimeout(reprocessTimer);
  reprocessTimer = setTimeout(() => {
    reprocessTimer = null;
    if (!enabled) return;
    resetPostProcessing();
    scanAllPosts();
  }, 100);
}

// ===================================================================
//  PAGE TOAST / CONTEXT MENU FEEDBACK
// ===================================================================

function showPageToast(message, type = 'info', durationMs = 2500) {
  if (!document.body) return;
  if (pageToastTimer) {
    clearTimeout(pageToastTimer);
    pageToastTimer = null;
  }
  if (pageToastEl) {
    pageToastEl.remove();
    pageToastEl = null;
  }

  const el = document.createElement('div');
  el.className = `xb-toast ${type}`;
  el.textContent = message;
  el.setAttribute('role', 'status');
  document.body.appendChild(el);
  pageToastEl = el;

  void el.offsetHeight;
  el.classList.add('visible');

  pageToastTimer = setTimeout(() => {
    pageToastTimer = null;
    el.classList.add('fade-out');
    setTimeout(() => {
      if (el.parentNode) el.remove();
      if (pageToastEl === el) pageToastEl = null;
    }, 300);
  }, durationMs);
}

function consumeNotification(notification) {
  if (!notification) return;

  if (notification.error) {
    showPageToast(notification.error, 'error');
  } else if (notification.keyword && notification.listType) {
    const label = notification.listType === 'negative' ? 'muted' : 'highlighted';
    showPageToast(
      notification.duplicate
        ? `"${notification.keyword}" is already in ${label} words`
        : `✓ Added "${notification.keyword}" to ${label} words`,
      notification.duplicate ? 'info' : 'success'
    );
  }

  try {
    const pending = chrome.storage.local.remove(NOTIFICATION_KEY);
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  } catch (err) {
    console.warn('[X Buddy] Could not clear notification:', err);
  }
}

async function consumePendingNotification() {
  try {
    const result = await chrome.storage.local.get(NOTIFICATION_KEY);
    consumeNotification(result[NOTIFICATION_KEY]);
  } catch (err) {
    console.warn('[X Buddy] Could not read pending notification:', err);
  }
}

// Right-clicking a hashtag normally leaves selectionText empty. Selecting the
// anchor contents lets the background context menu receive the hashtag text.
document.addEventListener('contextmenu', (e) => {
  let el = e.target;
  if (el.nodeType === Node.TEXT_NODE) el = el.parentElement;
  if (!el || !el.closest) return;

  const anchor = el.closest('a');
  if (!anchor) return;

  const text = (anchor.textContent || '').trim();
  if (!text.startsWith('#') || text.length < 2) return;

  try {
    const range = document.createRange();
    range.selectNodeContents(anchor);
    const selection = window.getSelection();
    if (!selection) return;
    selection.removeAllRanges();
    selection.addRange(range);
  } catch (err) {
    console.warn('[X Buddy] Could not select hashtag:', err);
  }
});

// ===================================================================
//  MUTATION OBSERVER
// ===================================================================

function startMutationObserver() {
  if (!enabled) return;
  if (observer) observer.disconnect();

  let pending = false;
  let hasRelevantMutation = false;
  let postScanCooldown = false;
  const MIN_POST_SCAN_INTERVAL = 200;
  const postSelectorAll = POST_SELECTORS.join(',');

  function hasNewTweetNodes(mutations) {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches?.(postSelectorAll) ||
            node.matches?.(TWEET_TEXT_SELECTOR) ||
            node.querySelector?.(`${postSelectorAll}, ${TWEET_TEXT_SELECTOR}`)) {
          return true;
        }
      }
    }
    return false;
  }

  function schedulePostScan() {
    if (postScanCooldown) return;
    postScanCooldown = true;
    setTimeout(() => {
      postScanCooldown = false;
      scanAllPosts();
    }, MIN_POST_SCAN_INTERVAL);
  }

  observer = new MutationObserver((mutations) => {
    if (!enabled) return;
    if (!hasRelevantMutation) {
      hasRelevantMutation = hasNewTweetNodes(mutations);
    }

    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;

      // Always scan dialogs/composers — cheap ops, need fast response
      cleanupStaleComposerActions();
      scanAllDialogs();
      scanInlineComposers();

      // Throttle post scan via cooldown timer, not RAF timing
      if (hasRelevantMutation) {
        hasRelevantMutation = false;
        schedulePostScan();
      }
    });
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
  });
}

function startSafetyChecks() {
  if (!enabled) return;
  if (safetyInterval) {
    clearInterval(safetyInterval);
    safetyInterval = null;
  }

  // Re-scan periodically for the first ~15 seconds. This catches posts that
  // React mounts after our initial pass.
  let checks = 0;
  safetyInterval = setInterval(() => {
    if (!enabled) {
      clearInterval(safetyInterval);
      safetyInterval = null;
      return;
    }
    checks++;
    scanAllPosts();
    cleanupStaleComposerActions();
    scanAllDialogs();
    scanInlineComposers();
    if (checks >= 5) {
      clearInterval(safetyInterval);
      safetyInterval = null;
    }
  }, 3000);
}

// ===================================================================
//  POST SCANNING & HIGHLIGHTING
// ===================================================================

function resetPostProcessing() {
  // Invalidate in-flight metrics requests so a late reply cannot apply old rules.
  rulesGeneration++;
  metricsCache = new WeakMap();
  metricsPending = new WeakMap();

  for (const el of document.querySelectorAll(`[${PROCESSED_ATTR}]`)) {
    el.removeAttribute(PROCESSED_ATTR);
  }
  for (const el of document.querySelectorAll('.xb-glow-post')) {
    el.classList.remove('xb-glow-post');
  }
  for (const el of document.querySelectorAll('.xb-hidden-post')) {
    el.classList.remove('xb-hidden-post');
  }
  for (const el of document.querySelectorAll(`.${RULE_GLOW_CLASS}`)) {
    el.classList.remove(RULE_GLOW_CLASS);
  }
  for (const el of document.querySelectorAll(`.${RULE_HIDDEN_CLASS}`)) {
    el.classList.remove(RULE_HIDDEN_CLASS);
  }
  for (const el of document.querySelectorAll(`[${METRICS_REQUEST_ATTR}]`)) {
    el.removeAttribute(METRICS_REQUEST_ATTR);
  }
  for (const el of document.querySelectorAll(`[${METRICS_RETRIED_ATTR}]`)) {
    el.removeAttribute(METRICS_RETRIED_ATTR);
  }
  processedPosts = new WeakSet();
}

function scanAllPosts() {
  if (!enabled) return;
  const allSelectors = POST_SELECTORS.join(',');
  const containers = document.querySelectorAll(allSelectors);
  let totalFound = 0;

  for (const el of containers) {
    if (processedPosts.has(el)) continue;
    if (el.hasAttribute(PROCESSED_ATTR)) {
      processedPosts.add(el);
      continue;
    }
    // On the 2026 X layout, div[role="article"] wraps an inner <article role="none">
    // (and quote tweets nest a second <article>). Process only the outermost post node.
    if (el.parentElement?.closest(allSelectors)) {
      processedPosts.add(el);
      continue;
    }
    totalFound++;
    processPost(el);
  }

  // Fallback: classic tweet-text elements outside known containers. Only use
  // [data-testid="tweetText"] when walking up — generic Tailwind
  // [dir="auto"].whitespace-pre-wrap also appears in bios, headers, and cards,
  // where walking up 8 parents can land on the whole timeline wrapper.
  const postTextNodes = document.querySelectorAll(TWEET_TEXT_SELECTOR);
  for (const textNode of postTextNodes) {
    if (textNode.closest(`[${PROCESSED_ATTR}]`)) continue;

    let container = textNode.closest(allSelectors);
    if (container && container.parentElement?.closest(allSelectors)) {
      container = container.parentElement.closest(allSelectors);
    }
    if (!container && textNode.matches('[data-testid="tweetText"]')) {
      container = textNode;
      for (let i = 0; i < 8; i++) {
        const parent = container.parentElement;
        if (!parent || parent === document.body || parent.tagName === 'MAIN' || parent.tagName === 'UL') break;
        if (parent.querySelectorAll(allSelectors).length > 1) break;
        container = parent;
      }
    }

    if (container && !container.hasAttribute(PROCESSED_ATTR)) {
      totalFound++;
      processPost(container);
    }
  }

  if (totalFound > 0) debug(`scanAllPosts: found ${totalFound} new posts`);
}

function isWholeWordMatch(text, keyword) {
  // Escape regex special characters in the keyword
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    // \b only works when the keyword starts/ends with a word character.
    // Hashtags and terms like "C++" need an open boundary on that side.
    const lead = /^\w/.test(keyword) ? '\\b' : '';
    const trail = /\w$/.test(keyword) ? '\\b' : '';
    return new RegExp(`${lead}${escaped}${trail}`, 'iu').test(text);
  } catch {
    // Fallback to substring if regex is somehow invalid
    return text.toLowerCase().includes(keyword.toLowerCase());
  }
}

function findKeywordMatch(text, list) {
  for (const kw of list) {
    if (isWholeWordMatch(text, kw)) return kw;
  }
  return null;
}

function extractPostBodyText(container) {
  // Extract text content — try multiple strategies
  let postText = '';
  const textEl = container.querySelector(TWEET_TEXT_SELECTOR);
  if (textEl) {
    postText = textEl.textContent || '';
  }
  if (!postText.trim()) {
    // Fallback 1: look for any paragraph elements
    const paras = container.querySelectorAll('p');
    if (paras.length > 0) {
      postText = Array.from(paras).map(p => p.textContent).join(' ').trim();
    }
  }
  if (postText.trim()) {
    return { text: postText.trim(), fromBody: true };
  }
  // Fallback 2: get all text content (ignore very short results). This can
  // include author names and UI labels, so negative matching ignores it.
  const allText = container.textContent.trim();
  if (allText.length > 30) return { text: allText, fromBody: false };
  return { text: '', fromBody: false };
}

function getHideTarget(container) {
  const post = container.matches('article, [data-testid="tweet"], [role="article"]')
    ? container
    : container.closest('article, [data-testid="tweet"], [role="article"]') || container;

  // Hide the whole timeline cell so no empty row is left behind.
  const cell = post.closest('div[data-testid="cellInnerDiv"]');
  if (cell && !cell.querySelector(COMPOSER_EDITOR_SELECTOR)) return cell;

  // On the 2026 layout, standalone posts sit inside an <li> row (multi-tweet
  // threads share one <li> with multiple [role="article"] items, so hide only
  // the individual article wrapper there).
  const outerArticle = post.closest('[role="article"]') || post;
  const li = outerArticle.closest('li');
  if (
    li
    && !li.querySelector(COMPOSER_EDITOR_SELECTOR)
    && li.querySelectorAll('[role="article"]').length <= 1
  ) {
    return li;
  }

  return outerArticle;
}

function processPost(container) {
  if (!enabled) return;

  const { text: postText, fromBody } = extractPostBodyText(container);
  if (!postText.trim()) {
    // Do not mark this one: X may still be mounting the tweet text. Feed rules
    // do not need text, so image-only posts can still be filtered.
    debug('processPost: could not extract text from', container);
    scheduleFeedRules(container);
    return;
  }

  // Mark as processed only once we have text, so a post whose body renders
  // late can be picked up by a later scan.
  container.setAttribute(PROCESSED_ATTR, 'true');
  processedPosts.add(container);

  // Negative filter runs first: a post that matches both lists stays hidden.
  if (negativeEnabled && fromBody && negativeKeywordList.length > 0) {
    const matchedNegative = findKeywordMatch(postText, negativeKeywordList);
    if (matchedNegative) {
      container.classList.remove('xb-glow-post');
      const hideTarget = getHideTarget(container);
      if (hideTarget) hideTarget.classList.add('xb-hidden-post');
      debug(`Hid post matching "${matchedNegative}": "${postText.substring(0, 60)}..."`);
      return;
    }
  }

  if (positiveEnabled && keywordList.length > 0) {
    const matchedPositive = findKeywordMatch(postText, keywordList);
    if (matchedPositive) {
      container.classList.add('xb-glow-post');
      debug(`Highlighted post matching "${matchedPositive}": "${postText.substring(0, 60)}..."`);
    }
  }

  scheduleFeedRules(container);
}

// ===================================================================
//  FEED RULES (follower / following / engagement thresholds)
//  Metrics come from page-metrics.js in the MAIN world. If that bridge does
//  not answer, comments/likes/reposts fall back to page-visible counts and
//  followers/following stay unknown. Unknown counts never match a rule.
// ===================================================================

const ENGAGEMENT_BUTTON_SELECTORS = {
  reply: ['[data-testid="reply"]', '[aria-label*="Reply" i]'],
  retweet: [
    '[data-testid="retweet"]',
    '[data-testid="unretweet"]',
    '[aria-label*="Repost" i]',
    '[aria-label*="Retweet" i]',
  ],
  like: ['[data-testid="like"]', '[data-testid="unlike"]', '[aria-label*="Like" i]'],
};

const ENGAGEMENT_LABEL_PATTERNS = {
  reply: /(\d[\d.,]*\s*[KMB]?)\s+repl(?:y|ies)/i,
  retweet: /(\d[\d.,]*\s*[KMB]?)\s+(?:reposts?|retweets?)/i,
  like: /(\d[\d.,]*\s*[KMB]?)\s+likes?/i,
};

const ENGAGEMENT_ZERO_LABELS = {
  reply: /^(?:reply|replies)$/i,
  retweet: /^(?:repost|retweet|reposts|retweets)$/i,
  like: /^(?:like|likes)$/i,
};

function scheduleFeedRules(container) {
  if (!enabled || !feedRulesEnabled || feedRules.length === 0) return;

  const article = container.matches('[role="article"], article, [data-testid="tweet"]')
    ? container
    : container.closest('[role="article"], article, [data-testid="tweet"]');
  if (!article) return;

  // Quoted/nested articles are judged together with the outer post.
  if (article.parentElement?.closest('[role="article"], article, [data-testid="tweet"]')) return;

  const generation = rulesGeneration;

  getPageMetrics(article).then((metrics) => {
    if (!enabled || !feedRulesEnabled) return;
    if (generation !== rulesGeneration) return;
    if (!container.isConnected || !article.isConnected) return;

    debug('Feed rule metrics', metrics);
    applyRuleResult(container, metrics);

    // X may not have mounted the post data on the first request. Retry once
    // so a rule is not skipped for a post that is still rendering.
    const needsRetry = feedRules.some((rule) => !hasMetricsForFeedRule(rule, metrics));
    if (!needsRetry || article.hasAttribute(METRICS_RETRIED_ATTR)) return;

    article.setAttribute(METRICS_RETRIED_ATTR, '1');
    setTimeout(() => {
      if (!enabled || !feedRulesEnabled) return;
      if (generation !== rulesGeneration) return;
      if (!container.isConnected) return;
      metricsCache.delete(article);
      metricsPending.delete(article);
      scheduleFeedRules(container);
    }, METRICS_RETRY_MS);
  }).catch((err) => {
    console.warn('[X Buddy] Feed rule evaluation failed:', err);
  });
}

function getPageMetrics(article) {
  const cache = metricsCache;
  const pendingMap = metricsPending;

  const cached = cache.get(article);
  if (cached) return Promise.resolve(cached);

  const pending = pendingMap.get(article);
  if (pending) return pending;

  const promise = requestPageMetrics(article).then((metrics) => {
    // Write through the maps captured at request time so a reset cannot be
    // polluted by a response that belongs to the previous settings generation.
    cache.set(article, metrics);
    pendingMap.delete(article);
    return metrics;
  });

  pendingMap.set(article, promise);
  return promise;
}

function requestPageMetrics(article) {
  return new Promise((resolve) => {
    if (!article || !article.isConnected || typeof window.postMessage !== 'function') {
      resolve(readDomEngagement(article));
      return;
    }

    const token = `xb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    let settled = false;
    let timer = null;

    const finish = (metrics) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      if (article.isConnected) article.removeAttribute(METRICS_REQUEST_ATTR);

      const normalized = normalizeMetrics(metrics);
      fillMissingMetricsFromDom(article, normalized);
      resolve(normalized);
    };

    const onMessage = (event) => {
      if (event.source && event.source !== window) return;

      const data = event.data;
      if (!data || data.channel !== METRICS_CHANNEL || data.type !== 'result') return;
      if (data.token !== token) return;

      finish(data.metrics);
    };

    timer = setTimeout(() => finish(readDomEngagement(article)), METRICS_TIMEOUT_MS);
    window.addEventListener('message', onMessage);
    article.setAttribute(METRICS_REQUEST_ATTR, token);
    window.postMessage({ channel: METRICS_CHANNEL, type: 'request', token }, location.origin);
  });
}

function normalizeMetrics(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    followers: normalizeMetricValue(source.followers),
    following: normalizeMetricValue(source.following),
    followsYou: normalizeMetricBoolean(source.followsYou),
    youFollow: normalizeMetricBoolean(source.youFollow),
    comments: normalizeMetricValue(source.comments),
    likes: normalizeMetricValue(source.likes),
    reposts: normalizeMetricValue(source.reposts),
  };
}

function normalizeMetricBoolean(value) {
  return typeof value === 'boolean' ? value : null;
}

function normalizeMetricValue(value) {
  if (value == null || value === '' || typeof value === 'boolean') return null;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.round(num);
}

// The page helper may not expose every count (for example, a fiber shape
// without reply_count). Fill gaps from the counts visible on the post so
// comment/like/repost rules still work. Follower and following counts have no
// timeline fallback.
function fillMissingMetricsFromDom(article, metrics) {
  if (metrics.comments != null && metrics.likes != null && metrics.reposts != null) return;

  const dom = readDomEngagement(article);
  if (metrics.comments == null && dom.comments != null) metrics.comments = dom.comments;
  if (metrics.likes == null && dom.likes != null) metrics.likes = dom.likes;
  if (metrics.reposts == null && dom.reposts != null) metrics.reposts = dom.reposts;
}

function readDomEngagement(article) {
  const metrics = {
    followers: null,
    following: null,
    followsYou: null,
    youFollow: null,
    comments: null,
    likes: null,
    reposts: null,
  };
  if (!article || typeof article.querySelector !== 'function') return metrics;

  const group = findEngagementGroup(article);
  const fromGroupLabel = parseEngagementGroupLabel(group?.getAttribute('aria-label') || '');
  if (fromGroupLabel.comments != null) metrics.comments = fromGroupLabel.comments;
  if (fromGroupLabel.reposts != null) metrics.reposts = fromGroupLabel.reposts;
  if (fromGroupLabel.likes != null) metrics.likes = fromGroupLabel.likes;

  if (metrics.comments == null) metrics.comments = readEngagementButton(article, 'reply');
  if (metrics.reposts == null) metrics.reposts = readEngagementButton(article, 'retweet');
  if (metrics.likes == null) metrics.likes = readEngagementButton(article, 'like');

  return metrics;
}

function findEngagementGroup(article) {
  const groups = article.querySelectorAll('[role="group"]');

  for (const group of groups) {
    if (group.querySelector(
      '[data-testid="reply"], [data-testid="like"], [aria-label*="Reply" i], [aria-label*="Like" i]'
    )) {
      return group;
    }
  }

  return article.querySelector('[role="group"]');
}

function parseEngagementGroupLabel(label) {
  const out = { comments: null, likes: null, reposts: null };
  if (!label) return out;

  if (ENGAGEMENT_LABEL_PATTERNS.reply.test(label)) {
    out.comments = parseCountText(label.match(ENGAGEMENT_LABEL_PATTERNS.reply)[1]);
  }
  if (ENGAGEMENT_LABEL_PATTERNS.retweet.test(label)) {
    out.reposts = parseCountText(label.match(ENGAGEMENT_LABEL_PATTERNS.retweet)[1]);
  }
  if (ENGAGEMENT_LABEL_PATTERNS.like.test(label)) {
    out.likes = parseCountText(label.match(ENGAGEMENT_LABEL_PATTERNS.like)[1]);
  }

  return out;
}

function readEngagementButton(scope, kind) {
  for (const selector of ENGAGEMENT_BUTTON_SELECTORS[kind] || []) {
    const button = scope.querySelector(selector);
    if (!button) continue;

    // The visible counter is the least ambiguous signal when present. Fall back
    // to the aria-label only when there is no numeric span (for example zero).
    const visible = readVisibleCount(button);
    if (visible != null) return visible;

    const label = button.getAttribute('aria-label') || '';
    const fromLabel = parseEngagementButtonLabel(label, kind);
    if (fromLabel != null) return fromLabel;
  }

  return null;
}

function parseEngagementButtonLabel(label, kind) {
  const text = String(label || '').trim();
  if (!text) return null;

  const pattern = ENGAGEMENT_LABEL_PATTERNS[kind];
  const match = text.match(pattern);
  if (match) return parseCountText(match[1]);

  if (ENGAGEMENT_ZERO_LABELS[kind].test(text)) return 0;
  return null;
}

function readVisibleCount(button) {
  for (const span of button.querySelectorAll('span')) {
    const text = (span.textContent || '').trim();
    if (!text || !/^\d[\d.,]*\s*[KMB]?$/i.test(text)) continue;
    const value = parseCountText(text);
    if (value != null) return value;
  }

  // Some layouts render the counter in a div rather than a span. The action
  // button itself only contains its icon and this number.
  const text = (button.textContent || '').trim();
  const match = text.match(/(\d[\d.,]*\s*[KMB]?)/i);
  return match ? parseCountText(match[1]) : null;
}

function parseCountText(text) {
  if (typeof text !== 'string') return null;

  const normalized = text.trim().replace(/\s+/g, '').replace(/,/g, '');
  const match = normalized.match(/^(\d+(?:\.\d+)?)([KMB])?$/i);
  if (!match) return null;

  const base = Number(match[1]);
  if (!Number.isFinite(base)) return null;

  const suffix = (match[2] || '').toUpperCase();
  const multiplier = suffix === 'K' ? 1e3 : suffix === 'M' ? 1e6 : suffix === 'B' ? 1e9 : 1;
  return Math.round(base * multiplier);
}

function applyRuleResult(container, metrics) {
  let hideRule = null;
  let highlightRule = null;

  for (const rule of feedRules) {
    if (!evaluateFeedRule(rule, metrics)) continue;

    if (rule.action === 'hide') {
      hideRule = rule;
      break;
    }
    if (!highlightRule) highlightRule = rule;
  }

  const hideTarget = getHideTarget(container);

  container.classList.remove(RULE_GLOW_CLASS);
  if (hideTarget) hideTarget.classList.remove(RULE_HIDDEN_CLASS);
  if (container !== hideTarget) container.classList.remove(RULE_HIDDEN_CLASS);

  if (hideRule && hideTarget) {
    hideTarget.classList.add(RULE_HIDDEN_CLASS);
    debug('Hid post by feed rule', hideRule, metrics);
    return;
  }

  if (highlightRule) {
    container.classList.add(RULE_GLOW_CLASS);
    debug('Highlighted post by feed rule', highlightRule, metrics);
  } else if (!hideRule) {
    debug('No feed rule matched', metrics);
  }
}

// ===================================================================
//  COMPOSER SURFACE CLASSIFICATION
//  Reply surfaces get Magic Reply; new-post surfaces get Draft Post.
// ===================================================================

function findTweetTextIn(container) {
  if (!container || typeof container.querySelector !== 'function') return '';
  const el = container.querySelector(TWEET_TEXT_SELECTOR);
  return (el?.textContent || '').trim();
}

function isComposerTextControl(node) {
  const tag = node?.tagName;
  return tag === 'TEXTAREA' || tag === 'INPUT';
}

// Return the editable node for a composer. New X uses a real <textarea>;
// older X uses a Draft.js contenteditable. The localized fallback looks for a
// textarea inside a form that also holds a Reply/Post send button.
function findComposerEditor(container) {
  if (!container || typeof container.querySelector !== 'function') return null;

  const known = container.querySelector(COMPOSER_EDITOR_SELECTOR);
  if (known) return known;

  for (const editor of container.querySelectorAll('textarea')) {
    if (editor.closest('.xb-draft-prompt, .xb-nudge-bar')) continue;
    const form = editor.closest('form');
    if (form && findSendButtonWithin(form)) return editor;
  }
  return null;
}

// New X keeps the editor and send button in a <form>. Older builds use a
// contenteditable without a form, so fall back to walking up a few levels.
function findComposerContainer(editor) {
  if (!editor) return null;

  const form = editor.closest('form');
  if (form && getSendButton(form)) return form;

  let container = editor;
  for (let i = 0; i < 12; i++) {
    const parent = container.parentElement;
    if (!parent || parent === document.body) break;
    if (parent.matches('main, [role="main"], [data-testid="primaryColumn"]')) break;
    container = parent;
    if (getSendButton(container)) return container;
  }
  return null;
}

// Prefer the send button's own label: it distinguishes a reply from a new post
// even when a quote or reply modal embeds another tweet's text.
function getComposerMode(container, { isDialog = false } = {}) {
  if (!findComposerEditor(container)) return null;

  const sendButton = getSendButton(container);
  if (!sendButton) return null;

  const label = `${sendButton.getAttribute('aria-label') || ''} ${sendButton.textContent || ''}`;
  return classifyComposerSurface({
    label,
    pathname: location.pathname,
    search: location.search,
    isDialog,
    hasReplyContext: Boolean(
      container.querySelector('[data-testid="reply"]')
      || findTweetTextIn(container)
      || container.querySelector('article, [role="article"]')
    ),
  });
}

function ensureComposerAction(container, mode) {
  const marker = mode === 'reply' ? MAGIC_REPLY_ATTR : DRAFT_POST_ATTR;
  const buttonSelector = mode === 'reply' ? '.magic-reply-btn' : '.draft-post-btn';

  if (container.hasAttribute(marker) && container.querySelector(buttonSelector)) return true;

  // React can drop the button but leave the marker, and SPA navigation can
  // reuse a composer across reply/post surfaces. Clear both modes before
  // injecting the right one.
  container.querySelectorAll('.magic-reply-wrapper, .draft-post-wrapper').forEach((wrapper) => {
    wrapper.remove();
  });
  container.removeAttribute(MAGIC_REPLY_ATTR);
  container.removeAttribute(DRAFT_POST_ATTR);

  return injectComposerAction(container, mode);
}

// Removing a composer or reusing it for another surface can leave an action
// button behind. Drop any wrapper whose container no longer classifies as a
// composer; the next scan re-injects into a live one.
function cleanupStaleComposerActions() {
  if (!enabled) return;

  for (const wrapper of document.querySelectorAll('.magic-reply-wrapper, .draft-post-wrapper')) {
    const container = wrapper.closest(`[${MAGIC_REPLY_ATTR}], [${DRAFT_POST_ATTR}]`);
    const isDialog = Boolean(container?.closest('div[role="dialog"], [data-testid="sheetDialog"]'));
    if (container && getComposerMode(container, { isDialog })) continue;

    wrapper.remove();
    if (container) {
      container.removeAttribute(MAGIC_REPLY_ATTR);
      container.removeAttribute(DRAFT_POST_ATTR);
    }
  }

  if (nudgeBar) {
    const container = nudgeBar._container;
    const isDialog = Boolean(container?.closest('div[role="dialog"], [data-testid="sheetDialog"]'));
    const mode = container && container.isConnected
      ? getComposerMode(container, { isDialog })
      : null;
    if (!mode || mode !== nudgeBar._state.mode) removeNudgeBar();
  }

  if (activeWrapper && !activeWrapper.isConnected) closeToneMenu();
  if (draftPromptEl && !draftPromptEl._trigger?.isConnected) removeDraftPrompt();
}

function scanAllDialogs() {
  if (!enabled) return;
  for (const sel of DIALOG_SELECTORS) {
    const dialogs = document.querySelectorAll(sel);
    for (const dialog of dialogs) {
      const mode = getComposerMode(dialog, { isDialog: true });
      if (!mode) continue;
      ensureComposerAction(dialog, mode);
    }
  }
}

// ===================================================================
//  INLINE COMPOSER SCANNING
//  X's tweet detail page shows the reply composer inline (not in a dialog),
//  and the home/profile "Post" box is also inline.
// ===================================================================

function scanInlineComposers() {
  if (!enabled) return;
  // DM composers are not tweet surfaces.
  if (/\/messages(?:\/|$)/.test(location.pathname) || /\/i\/chat/.test(location.pathname)) return;

  // Scan every editable candidate so the form/button check can handle a
  // localized textarea whose aria-label is not in the English selector list.
  const editors = document.querySelectorAll('div[contenteditable="true"], textarea');
  for (const editor of editors) {
    // Skip if inside a dialog (handled by scanAllDialogs)
    if (editor.closest('div[role="dialog"], [data-testid="sheetDialog"]')) continue;
    if (editor.closest('.xb-draft-prompt, .xb-nudge-bar')) continue;

    const container = findComposerContainer(editor);
    if (!container) continue;

    const mode = getComposerMode(container);
    if (!mode) continue;
    ensureComposerAction(container, mode);
  }
}

function createComposerActionWrapper(container, mode) {
  const wrapper = document.createElement('div');

  const btn = document.createElement('button');
  btn.type = 'button';
  btn._resetTimer = null;

  if (mode === 'reply') {
    wrapper.className = 'magic-reply-wrapper';
    btn.className = 'magic-reply-btn';
    btn.textContent = '✨ Magic Reply';
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', 'false');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleToneMenu(wrapper, container, btn);
    });
  } else {
    wrapper.className = 'draft-post-wrapper';
    btn.className = 'draft-post-btn';
    btn.textContent = '✨ Draft Post';
    btn.title = 'Write a rough idea in the composer, then click to draft it in your voice';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      handleDraftPostClick(btn, container);
    });
  }

  wrapper.appendChild(btn);
  return wrapper;
}

function toggleToneMenu(wrapper, dialog, trigger) {
  if (activeWrapper === wrapper && activeMenuEl) {
    closeToneMenu();
  } else {
    openToneMenu(wrapper, dialog, trigger);
  }
}

function openToneMenu(wrapper, dialog, trigger) {
  closeToneMenu();
  activeWrapper = wrapper;
  trigger.setAttribute('aria-expanded', 'true');

  const menu = createToneMenu(dialog, trigger);
  document.body.appendChild(menu);
  activeMenuEl = menu;
  if (menu._reposition) menu._reposition();

  toneMenuCloseHandler = (e) => {
    if (!wrapper.contains(e.target) && !menu.contains(e.target)) {
      closeToneMenu();
    }
  };
  setTimeout(() => {
    if (toneMenuCloseHandler) {
      document.addEventListener('click', toneMenuCloseHandler);
    }
  }, 0);

  toneMenuKeyHandler = (e) => {
    if (e.key === 'Escape') {
      closeToneMenu();
      trigger.focus();
      return;
    }

    const items = Array.from(menu.querySelectorAll('.magic-reply-dropdown-item:not(:disabled)'));
    if (items.length === 0) return;

    const currentIndex = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = currentIndex >= 0 ? (currentIndex + 1) % items.length : 0;
      items[next].focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = currentIndex >= 0 ? (currentIndex - 1 + items.length) % items.length : items.length - 1;
      items[prev].focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0].focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1].focus();
    }
  };
  document.addEventListener('keydown', toneMenuKeyHandler);
}

function closeToneMenu() {
  if (toneMenuCloseHandler) {
    document.removeEventListener('click', toneMenuCloseHandler);
    toneMenuCloseHandler = null;
  }
  if (toneMenuKeyHandler) {
    document.removeEventListener('keydown', toneMenuKeyHandler);
    toneMenuKeyHandler = null;
  }

  if (activeWrapper) {
    const trigger = activeWrapper.querySelector('.magic-reply-btn');
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
  }

  if (activeMenuEl) {
    if (activeMenuEl._reposition) {
      window.removeEventListener('scroll', activeMenuEl._reposition, true);
      window.removeEventListener('resize', activeMenuEl._reposition);
    }
    activeMenuEl.remove();
    activeMenuEl = null;
  }

  activeWrapper = null;
}

// The Magic Reply menu starts with these draft actions, then a divider, then
// the tones. They are actions, not tones: no prompt key, hidden id, or export
// field. The menu and the handler read the same list so their labels cannot
// drift apart.
const DRAFT_ACTIONS = [
  {
    id: 'rewrite',
    label: 'Rewrite my draft',
    title: 'Rewrite the reply you already typed in your voice',
    progress: 'Rewriting…',
    done: 'Rewritten ✓',
    nudges: true,
  },
  {
    id: 'correct',
    label: 'Correct my draft',
    title: 'Fix spelling and grammar only, without changing your wording',
    progress: 'Correcting…',
    done: 'Corrected ✓',
    nudges: false,
  },
];

function createToneMenu(dialog, trigger) {
  const rect = trigger.getBoundingClientRect();
  const textarea = findComposerEditor(dialog);
  const hasDraft = Boolean(textarea && readComposerText(textarea));

  const menu = document.createElement('div');
  menu.className = 'magic-reply-dropdown open';
  menu.setAttribute('role', 'menu');
  menu.style.position = 'fixed';
  menu.style.left = `${rect.left}px`;
  menu.style.top = `${rect.bottom + 4}px`;
  menu.style.zIndex = '2147483647';

  for (const action of DRAFT_ACTIONS) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'magic-reply-dropdown-item';
    item.textContent = action.label;
    item.setAttribute('role', 'menuitem');

    if (!hasDraft) {
      item.disabled = true;
      item.setAttribute('aria-disabled', 'true');
      item.title = 'Type a reply in the box first';
      const note = document.createElement('span');
      note.className = 'magic-reply-dropdown-note';
      note.textContent = 'Type a draft first';
      item.appendChild(note);
    } else {
      item.title = action.title;
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        closeToneMenu();
        handleDraftActionClick(trigger, dialog, action.id);
      });
    }
    menu.appendChild(item);
  }

  const divider = document.createElement('div');
  divider.className = 'magic-reply-dropdown-divider';
  divider.setAttribute('role', 'separator');
  menu.appendChild(divider);

  for (const tone of activeTones) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'magic-reply-dropdown-item';
    item.textContent = tone.label;
    if (tone.hint) item.title = tone.hint;
    item.setAttribute('role', 'menuitem');
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      closeToneMenu();
      handleMagicReplyClick(trigger, dialog, tone.id);
    });
    menu.appendChild(item);
  }

  const reposition = () => {
    if (!trigger.isConnected) {
      closeToneMenu();
      return;
    }
    const r = trigger.getBoundingClientRect();
    menu.style.left = `${r.left}px`;
    menu.style.top = `${r.bottom + 4}px`;
    if (r.bottom + menu.offsetHeight + 4 > window.innerHeight) {
      menu.style.top = `${Math.max(8, r.top - menu.offsetHeight - 4)}px`;
    }
  };
  menu._reposition = reposition;
  window.addEventListener('scroll', reposition, true);
  window.addEventListener('resize', reposition);

  return menu;
}

const SEND_BUTTON_SELECTOR = '[data-testid="tweetButtonInline"], [data-testid="tweetButton"]';
const SEND_BUTTON_FALLBACK = 'button[aria-label="Reply"], button[aria-label="Post"]';
const SEND_BUTTON_TEXT = /^(?:reply|post)$/i;

function findSendButtonWithin(container) {
  const direct = container.querySelector(SEND_BUTTON_SELECTOR);
  if (direct) return direct;

  const labelled = container.querySelector(SEND_BUTTON_FALLBACK);
  if (labelled) return labelled;

  // New X has no testid or aria-label on the send button. It is a normal
  // <button> whose only text is Reply or Post. Require the label, when
  // present, to agree so a "Schedule post" or engagement button cannot match.
  for (const button of container.querySelectorAll('button')) {
    if (button.getAttribute('aria-haspopup') === 'menu') continue;
    const aria = (button.getAttribute('aria-label') || '').trim();
    if (aria && !SEND_BUTTON_TEXT.test(aria)) continue;
    if (SEND_BUTTON_TEXT.test((button.textContent || '').trim())) return button;
  }

  return null;
}

function getSendButton(container) {
  return findSendButtonWithin(container);
}

function injectComposerAction(container, mode) {
  const textarea = findComposerEditor(container);
  if (!textarea) return false;

  const wrapper = createComposerActionWrapper(container, mode);
  const sendButton = getSendButton(container);

  if (sendButton && sendButton.parentElement) {
    // Insert before the send button in its container
    sendButton.parentElement.insertBefore(wrapper, sendButton);
  } else {
    // Fallback: insert next to the textarea
    const next = textarea.nextElementSibling;
    if (next) {
      textarea.parentElement.insertBefore(wrapper, next);
    } else {
      textarea.parentElement.appendChild(wrapper);
    }
  }

  container.setAttribute(mode === 'reply' ? MAGIC_REPLY_ATTR : DRAFT_POST_ATTR, 'true');
  return true;
}

// ===================================================================
//  MAGIC REPLY HANDLER
// ===================================================================

function showComposerFailure(btn, originalText, err) {
  const message = err?.message || 'Something went wrong';
  const needsSetup = /No model selected|No API key saved|Add an API URL/i.test(message);
  btn.textContent = needsSetup ? '✨ Setup needed' : '✨ Failed';
  btn.classList.add('failed');
  showPageToast(message, 'error', 5000);
  scheduleReset(btn, originalText, 3000);
}

async function handleMagicReplyClick(btn, dialog, toneId) {
  if (!enabled) return;
  removeNudgeBar();
  if (btn._resetTimer) {
    clearTimeout(btn._resetTimer);
    btn._resetTimer = null;
  }

  const tone = activeTones.find((t) => t.id === toneId)
    || activeTones.find((t) => t.id === DEFAULT_TONE_ID)
    || activeTones[0];
  const originalText = btn.textContent;

  // 1. Extract post text. Prefer a tweet body inside the container (reply
  // dialog); otherwise use the tweet that precedes an inline composer. The
  // generic text walker is last because a composer container also contains
  // UI labels ("Reply", counts) that are not post content.
  let postText = findTweetTextIn(dialog);
  if (!postText) postText = findTweetTextBefore(dialog);
  if (!postText) postText = extractPostText(dialog);

  if (!postText || postText.trim().length === 0) {
    btn.textContent = '✨ No text found';
    btn.classList.add('failed');
    setTimeout(() => {
      btn.textContent = originalText;
      btn.classList.remove('failed');
    }, 2000);
    return;
  }

  // 2. Update button state
  btn.textContent = `✨ ${tone.label}…`;
  btn.disabled = true;
  btn.classList.remove('failed');

  try {
    // 3. Call the selected LLM provider
    console.log(`[X Buddy] Post text for ${tone.label} reply:`, postText);
    const reply = await generateReply(postText, tone.id);

    // The master toggle may have paused the extension while the LLM was working.
    if (!enabled) return;

    if (!reply || reply.trim().length === 0) {
      throw new Error('Empty response from LLM');
    }

    // 4. Find or activate the reply textarea
    let textarea = findComposerEditor(dialog);

    if (!textarea) {
      // Auto-click the reply button to open composer
      const replyBtn = dialog.querySelector('[data-testid="reply"]');
      if (replyBtn) {
        replyBtn.click();
        // Wait briefly for the composer to appear
        textarea = await waitForComposerEditor(dialog, 2000);
      }
    }

    if (!textarea) {
      throw new Error('Reply box not found');
    }

    const previousText = textarea ? readComposerText(textarea) : '';
    const filled = await insertTextIntoComposer(textarea, reply);
    if (!filled) {
      throw new Error('Could not fill reply box');
    }

    showNudgeBar(dialog, { mode: 'reply', toneId: tone.id, sourceText: postText, previousText });

    // 5. Done — reset button after delay
    btn.textContent = '✨ Reply Injected ✓';
    scheduleReset(btn, originalText, 2000);
  } catch (err) {
    console.warn('[X Buddy] Magic Reply error:', err);
    showComposerFailure(btn, originalText, err);
  } finally {
    btn.disabled = false;
  }
}

// ===================================================================
//  DRAFT ACTION HANDLER
//  The two Magic Reply menu actions polish or correct the reply the user
//  already typed instead of writing a new reply from the post.
// ===================================================================

async function handleDraftActionClick(btn, dialog, actionId) {
  const action = DRAFT_ACTIONS.find((item) => item.id === actionId) || DRAFT_ACTIONS[0];
  if (!enabled) return;
  removeNudgeBar();
  if (btn._resetTimer) {
    clearTimeout(btn._resetTimer);
    btn._resetTimer = null;
  }

  const originalText = btn.textContent;
  const textarea = findComposerEditor(dialog);
  const draft = textarea ? readComposerText(textarea) : '';

  if (!draft) {
    btn.textContent = '✨ Write a draft first';
    btn.classList.add('failed');
    if (textarea) textarea.focus();
    scheduleReset(btn, originalText, 2000);
    return;
  }

  // Nothing to spell or punctuate in an emoji-only or numeric draft; skip the
  // request instead of asking the model to change it.
  if (action.id === 'correct' && !/[\p{L}\p{N}]/u.test(draft)) {
    btn.classList.remove('failed');
    btn.textContent = '✨ No fixes needed';
    scheduleReset(btn, originalText, 2000);
    return;
  }

  // Post context is optional for a rewrite and deliberately absent from a
  // correction, where the draft is the whole task.
  const postText = action.id === 'rewrite' ? findReplyContextText(dialog) : '';

  btn.textContent = `✨ ${action.progress}`;
  btn.disabled = true;
  btn.classList.remove('failed');

  try {
    let resultText;
    let changed = true;

    if (action.id === 'correct') {
      const result = await correctDraft(draft);
      resultText = result.reply;
      changed = result.changed;
    } else {
      resultText = await generateReplyRewrite(draft, postText);
    }

    // The master toggle may have paused the extension while the LLM was working.
    if (!enabled) return;

    if (!changed) {
      btn.textContent = '✨ No fixes needed';
      scheduleReset(btn, originalText, 2000);
      return;
    }

    // React may have replaced the composer while the request was in flight.
    const current = findComposerEditor(dialog) || textarea;
    if (!current.isConnected) throw new Error('Composer closed — try again');

    const filled = await insertTextIntoComposer(current, resultText);
    if (!filled) throw new Error('Could not fill the reply box');

    if (action.nudges) {
      // Store the original draft so every nudge rewrites that, not the output.
      showNudgeBar(dialog, {
        mode: 'reply',
        toneId: null,
        sourceText: postText,
        rewriteDraft: draft,
        previousText: draft,
      });
    }

    btn.textContent = `✨ ${action.done}`;
    scheduleReset(btn, originalText, 2000);
  } catch (err) {
    console.warn(`[X Buddy] ${action.label} error:`, err);
    showComposerFailure(btn, originalText, err);
  } finally {
    btn.disabled = false;
  }
}

function readComposerText(textarea) {
  if (!textarea) return '';
  if (isComposerTextControl(textarea)) return (textarea.value || '').trim();
  const textNode = textarea.querySelector('[data-text="true"]') || textarea;
  return (textNode.innerText || textNode.textContent || '').trim();
}

// Only the tweet text that belongs to the composer's reply target. The generic
// extractPostText() fallback can pick up dialog UI labels, which would confuse a
// rewrite, so it is intentionally not used here.
function findReplyContextText(dialog) {
  const direct = findTweetTextIn(dialog);
  if (direct) return direct;
  return findTweetTextBefore(dialog).trim();
}

// ===================================================================
//  DRAFT POST HANDLER
// ===================================================================

function removeDraftPrompt() {
  if (!draftPromptEl) return;
  if (draftPromptEl._docClick) {
    document.removeEventListener('click', draftPromptEl._docClick, true);
  }
  if (draftPromptEl._keyHandler) {
    document.removeEventListener('keydown', draftPromptEl._keyHandler);
  }
  if (draftPromptEl._reposition) {
    window.removeEventListener('scroll', draftPromptEl._reposition, true);
    window.removeEventListener('resize', draftPromptEl._reposition);
  }
  draftPromptEl.remove();
  draftPromptEl = null;
}

function positionDraftPrompt(box, trigger) {
  if (!box.isConnected || !trigger || !trigger.isConnected) {
    removeDraftPrompt();
    return;
  }
  const rect = trigger.getBoundingClientRect();
  const margin = 8;
  const width = box.offsetWidth;
  const height = box.offsetHeight;

  let left = Math.min(Math.max(margin, rect.left), window.innerWidth - width - margin);
  left = Math.max(margin, left);

  let top = rect.bottom + 6;
  if (top + height > window.innerHeight - margin) {
    top = Math.max(margin, rect.top - height - 6);
  }
  box.style.left = `${left}px`;
  box.style.top = `${top}px`;
}

function openDraftPrompt(btn, container) {
  if (draftPromptEl && draftPromptEl._trigger === btn) {
    removeDraftPrompt();
    return;
  }
  removeDraftPrompt();

  const box = document.createElement('div');
  box.className = 'xb-draft-prompt';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', 'Draft a post');
  box._trigger = btn;

  const title = document.createElement('div');
  title.className = 'xb-draft-prompt-title';
  title.textContent = 'What do you want to post about?';

  const input = document.createElement('textarea');
  input.className = 'xb-draft-prompt-input';
  input.placeholder = 'Share a rough idea, win, or quick thought…';

  const hint = document.createElement('div');
  hint.className = 'xb-draft-prompt-hint';
  hint.textContent = 'Press Ctrl+Enter (or Cmd+Enter) to draft in your voice.';

  const actions = document.createElement('div');
  actions.className = 'xb-draft-prompt-actions';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'xb-draft-prompt-btn cancel';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    removeDraftPrompt();
  });

  const submitBtn = document.createElement('button');
  submitBtn.type = 'button';
  submitBtn.className = 'xb-draft-prompt-btn submit';
  submitBtn.textContent = '✨ Draft Post';

  const submit = () => {
    const idea = input.value.trim();
    if (!idea) {
      hint.textContent = 'Add an idea first.';
      hint.classList.add('error');
      input.focus();
      return;
    }
    removeDraftPrompt();
    runDraftPost(btn, container, idea, '');
  };

  submitBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    submit();
  });

  input.addEventListener('input', () => {
    hint.textContent = 'Press Ctrl+Enter (or Cmd+Enter) to draft in your voice.';
    hint.classList.remove('error');
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      removeDraftPrompt();
      btn.focus();
    }
  });

  actions.appendChild(cancelBtn);
  actions.appendChild(submitBtn);
  box.appendChild(title);
  box.appendChild(input);
  box.appendChild(hint);
  box.appendChild(actions);

  document.body.appendChild(box);
  draftPromptEl = box;
  positionDraftPrompt(box, btn);
  input.focus();

  const reposition = () => positionDraftPrompt(box, btn);
  box._reposition = reposition;
  window.addEventListener('scroll', reposition, true);
  window.addEventListener('resize', reposition);

  const onDocClick = (e) => {
    if (box.contains(e.target) || btn.contains(e.target)) return;
    removeDraftPrompt();
  };
  box._docClick = onDocClick;
  setTimeout(() => {
    if (draftPromptEl === box) document.addEventListener('click', onDocClick, true);
  }, 0);

  const onKey = (e) => {
    if (e.key === 'Escape') {
      removeDraftPrompt();
      btn.focus();
    }
  };
  box._keyHandler = onKey;
  document.addEventListener('keydown', onKey);
}

async function handleDraftPostClick(btn, container) {
  if (!enabled) return;
  removeNudgeBar();
  if (btn._resetTimer) {
    clearTimeout(btn._resetTimer);
    btn._resetTimer = null;
  }

  const originalText = '✨ Draft Post';
  const textarea = findComposerEditor(container);
  if (!textarea) {
    btn.textContent = '✨ Composer not found';
    btn.classList.add('failed');
    scheduleReset(btn, originalText, 2000);
    return;
  }

  // X's Draft.js composer puts the typed text in [data-text="true"]; reading
  // that node avoids picking up the empty-composer placeholder.
  const note = readComposerText(textarea);
  if (!note) {
    openDraftPrompt(btn, container);
    return;
  }

  removeDraftPrompt();
  await runDraftPost(btn, container, note, note);
}

async function runDraftPost(btn, container, note, previousText) {
  const originalText = '✨ Draft Post';
  let textarea = findComposerEditor(container);
  if (!textarea) {
    btn.textContent = '✨ Composer not found';
    btn.classList.add('failed');
    scheduleReset(btn, originalText, 2000);
    return;
  }

  btn.textContent = '✨ Drafting…';
  btn.disabled = true;
  btn.classList.remove('failed');

  try {
    const post = await generatePost(note);

    // The master toggle may have paused the extension while the LLM was working.
    if (!enabled) return;
    if (!btn.isConnected) return;

    // React may have replaced the composer while the request was in flight.
    textarea = findComposerEditor(container) || textarea;
    if (!textarea.isConnected) throw new Error('Composer closed — try again');

    const filled = await insertTextIntoComposer(textarea, post);
    if (!filled) throw new Error('Could not fill the composer');

    const characters = countPostCharacters(post);
    if (characters > POST_SOFT_LIMIT) {
      showPageToast(`Draft is ${characters} characters — check the counter before posting`, 'info');
    }

    showNudgeBar(container, { mode: 'post', sourceText: note, previousText });

    btn.textContent = '✨ Drafted ✓';
    scheduleReset(btn, originalText, 2000);
  } catch (err) {
    console.warn('[X Buddy] Draft Post error:', err);
    showComposerFailure(btn, originalText, err);
  } finally {
    btn.disabled = false;
  }
}

// ===================================================================
//  NUDGE PILLS
//  After a draft lands, show one-click steering without touching settings.
// ===================================================================
const NUDGE_DISMISS_MS = 30000;

function removeNudgeBar() {
  if (!nudgeBar) return;

  if (nudgeBar._dismissTimer) clearTimeout(nudgeBar._dismissTimer);
  if (nudgeBar._docClick) {
    document.removeEventListener('click', nudgeBar._docClick, true);
  }
  if (nudgeBar._keyHandler) {
    document.removeEventListener('keydown', nudgeBar._keyHandler);
  }
  if (nudgeBar._reposition) {
    window.removeEventListener('scroll', nudgeBar._reposition, true);
    window.removeEventListener('resize', nudgeBar._reposition);
  }
  if (nudgeBar._composer && nudgeBar._inputHandler) {
    nudgeBar._composer.removeEventListener('input', nudgeBar._inputHandler, true);
    nudgeBar._composer.removeEventListener('beforeinput', nudgeBar._inputHandler, true);
  }

  nudgeBar.remove();
  nudgeBar = null;
}

function positionNudgeBar(bar, container) {
  if (!bar.isConnected || !container || !container.isConnected) {
    removeNudgeBar();
    return;
  }

  const rect = container.getBoundingClientRect();
  const margin = 8;
  const width = bar.offsetWidth;
  const height = bar.offsetHeight;

  let left = Math.min(Math.max(margin, rect.left), window.innerWidth - width - margin);
  left = Math.max(margin, left);

  let top = rect.bottom + 6;
  if (top + height > window.innerHeight - margin) {
    top = rect.top - height - 6;
  }
  top = Math.max(margin, Math.min(top, window.innerHeight - height - margin));

  bar.style.left = `${left}px`;
  bar.style.top = `${top}px`;
}

function setNudgeBusy(bar, busy, activeId = '') {
  if (!bar) return;
  bar._busy = busy;

  for (const pill of bar.querySelectorAll('.xb-nudge-pill')) {
    pill.disabled = busy;
    if (busy && pill.dataset.nudge === activeId) {
      if (!pill._originalText) pill._originalText = pill.textContent;
      pill.textContent = `${pill._originalText}…`;
    } else if (pill._originalText) {
      pill.textContent = pill._originalText;
    }
  }
}

function showNudgeBar(container, state) {
  removeNudgeBar();
  if (!container || !state) return;

  const bar = document.createElement('div');
  bar.className = 'xb-nudge-bar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Refine draft');
  bar._container = container;
  bar._state = state;
  bar._busy = false;

  for (const nudge of NUDGE_INSTRUCTIONS) {
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'xb-nudge-pill';
    pill.dataset.nudge = nudge.id;
    pill.textContent = nudge.label;
    pill.addEventListener('click', (e) => {
      e.stopPropagation();
      handleNudgeClick(nudge.id);
    });
    bar.appendChild(pill);
  }

  const undoBtn = document.createElement('button');
  undoBtn.type = 'button';
  undoBtn.className = 'xb-nudge-pill';
  undoBtn.dataset.nudge = 'undo';
  undoBtn.textContent = '↩ Undo';
  undoBtn.title = 'Restore the text from before this draft';
  undoBtn.hidden = !state.previousText;
  undoBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    handleNudgeUndo();
  });
  bar.appendChild(undoBtn);
  bar._undoBtn = undoBtn;

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'xb-nudge-close';
  close.textContent = '×';
  close.title = 'Dismiss';
  close.setAttribute('aria-label', 'Dismiss draft suggestions');
  close.addEventListener('click', (e) => {
    e.stopPropagation();
    removeNudgeBar();
  });
  bar.appendChild(close);

  document.body.appendChild(bar);
  nudgeBar = bar;
  positionNudgeBar(bar, container);

  const reposition = () => positionNudgeBar(bar, container);
  bar._reposition = reposition;
  window.addEventListener('scroll', reposition, true);
  window.addEventListener('resize', reposition);

  const onDocClick = (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('[data-testid="tweetButtonInline"], [data-testid="tweetButton"]')) {
      removeNudgeBar();
      return;
    }
    if (bar.contains(e.target) || container.contains(e.target)) return;
    removeNudgeBar();
  };
  bar._docClick = onDocClick;
  setTimeout(() => {
    if (nudgeBar === bar) document.addEventListener('click', onDocClick, true);
  }, 0);

  const onKey = (e) => {
    if (e.key === 'Escape') removeNudgeBar();
  };
  bar._keyHandler = onKey;
  document.addEventListener('keydown', onKey);

  // Every nudge regenerates from the stored source, not from what is in the
  // composer now. A manual edit would be overwritten by the next pill, so drop
  // the pills as soon as the draft changes. The nudge's own insert runs while
  // the bar is busy and must not dismiss it.
  const onComposerInput = () => {
    if (bar._busy) return;
    removeNudgeBar();
  };
  bar._composer = container;
  bar._inputHandler = onComposerInput;
  container.addEventListener('input', onComposerInput, true);
  container.addEventListener('beforeinput', onComposerInput, true);

  bar._dismissTimer = setTimeout(() => {
    if (nudgeBar === bar) removeNudgeBar();
  }, NUDGE_DISMISS_MS);
}

async function handleNudgeUndo() {
  const bar = nudgeBar;
  if (!bar || bar._busy || !enabled) return;

  const state = bar._state;
  const container = bar._container;
  if (!state?.previousText || !container) return;

  const textarea = findComposerEditor(container);
  if (!textarea) {
    removeNudgeBar();
    return;
  }

  setNudgeBusy(bar, true, 'undo');
  try {
    const restored = await insertTextIntoComposer(textarea, state.previousText);
    if (!restored) throw new Error('Could not restore previous text');
    removeNudgeBar();
    showPageToast('Restored previous text', 'info');
  } catch (err) {
    console.warn('[X Buddy] Undo error:', err);
    showPageToast(err.message || 'Could not restore previous text', 'error');
    if (nudgeBar === bar) setNudgeBusy(bar, false);
  }
}

async function handleNudgeClick(nudgeId) {
  const bar = nudgeBar;
  if (!bar || bar._busy || !enabled) return;

  const state = bar._state;
  const container = bar._container;
  if (!state || !container) return;

  const textarea = findComposerEditor(container);
  if (!textarea) {
    removeNudgeBar();
    return;
  }

  const previousText = readComposerText(textarea);
  setNudgeBusy(bar, true, nudgeId);

  try {
    let text;
    if (state.rewriteDraft) {
      text = await generateReplyRewrite(state.rewriteDraft, state.sourceText, nudgeId);
    } else if (state.mode === 'reply') {
      text = await generateReply(state.sourceText, state.toneId, nudgeId);
    } else {
      text = await generatePost(state.sourceText, nudgeId);
    }

    // The master toggle may have paused the extension while the LLM worked.
    if (!enabled) return;
    if (!bar.isConnected || !container.isConnected) return;

    // React may have replaced the composer while the request was in flight.
    const current = findComposerEditor(container) || textarea;
    if (!current.isConnected) throw new Error('Composer closed — try again');

    const filled = await insertTextIntoComposer(current, text);
    if (!filled) throw new Error('Could not fill the composer');

    if (previousText) {
      state.previousText = previousText;
      if (bar._undoBtn) bar._undoBtn.hidden = false;
    }

    if (state.mode === 'post') {
      const characters = countPostCharacters(text);
      if (characters > POST_SOFT_LIMIT) {
        showPageToast(`Draft is ${characters} characters — check the counter before posting`, 'info');
      }
    }

    positionNudgeBar(bar, container);
  } catch (err) {
    console.warn('[X Buddy] Nudge error:', err);
    showPageToast(`Could not refine: ${err.message || 'Error'}`, 'error');
  } finally {
    if (nudgeBar === bar) setNudgeBusy(bar, false);
  }
}

function findTweetTextBefore(container) {
  const texts = document.querySelectorAll(TWEET_TEXT_SELECTOR);
  let best = '';
  for (const el of texts) {
    if (container.contains(el)) continue;
    // DOCUMENT_POSITION_PRECEDING: el comes before the composer in the page.
    if (container.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING) {
      best = (el.textContent || '').trim();
    }
  }
  return best;
}

function extractPostText(dialog) {
  // Strategy 1: Current or classic tweet body inside the dialog
  const direct = findTweetTextIn(dialog);
  if (direct) return direct;

  // Strategy 2: Walk all text nodes in the dialog, skipping the composer
  // textarea subtree. This catches post text rendered in <span>, <div>, <p>, etc.
  const textarea = findComposerEditor(dialog);
  const textParts = [];
  const seen = new Set();

  const walker = document.createTreeWalker(
    dialog,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode: (node) => {
        // Skip text inside the reply textarea
        if (textarea && textarea.contains(node)) return NodeFilter.FILTER_REJECT;
        // Skip empty/whitespace-only nodes
        const text = node.textContent.trim();
        if (!text) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    }
  );

  let node;
  while (node = walker.nextNode()) {
    const text = node.textContent.trim();
    // Deduplicate: parent elements often contain the same text in multiple nodes
    if (!seen.has(text)) {
      seen.add(text);
      textParts.push(text);
    }
  }

  if (textParts.length > 0) return textParts.join(' ').trim();

  return '';
}

async function generateReply(postText, toneId, nudgeId) {
  // The request is proxied through background.js. A content script request to
  // http://localhost is blocked by Chrome's Local Network Access policy.
  let response;
  try {
    response = await chrome.runtime.sendMessage({
      type: 'xb:generate-reply',
      postText,
      toneId,
      nudge: nudgeId,
    });
  } catch {
    throw new Error('Background unavailable — reload the extension');
  }
  if (!response || !response.ok) {
    throw new Error(response?.error || 'LLM request failed');
  }
  const reply = String(response.reply || '').trim();
  if (!reply) throw new Error('Empty response from LLM');
  return reply;
}

async function generatePost(note, nudgeId) {
  // Same proxying reason as generateReply: localhost is reachable from the
  // service worker, not from the page's content script.
  let response;
  try {
    response = await chrome.runtime.sendMessage({ type: 'xb:generate-post', note, nudge: nudgeId });
  } catch {
    throw new Error('Background unavailable — reload the extension');
  }
  if (!response || !response.ok) {
    throw new Error(response?.error || 'LLM request failed');
  }
  const post = String(response.post || '').trim();
  if (!post) throw new Error('Empty response from LLM');
  return post;
}

async function generateReplyRewrite(draft, postText, nudgeId) {
  // Same proxying reason as generateReply: localhost is reachable from the
  // service worker, not from the page's content script.
  let response;
  try {
    response = await chrome.runtime.sendMessage({
      type: 'xb:rewrite-reply',
      draft,
      postText,
      nudge: nudgeId,
    });
  } catch {
    throw new Error('Background unavailable — reload the extension');
  }
  if (!response || !response.ok) {
    throw new Error(response?.error || 'LLM request failed');
  }
  const reply = String(response.reply || '').trim();
  if (!reply) throw new Error('Empty response from LLM');
  return reply;
}

async function correctDraft(draft) {
  // Same proxying reason as generateReply: localhost is reachable from the
  // service worker, not from the page's content script. The background returns
  // `changed: false` when the draft was already correct.
  let response;
  try {
    response = await chrome.runtime.sendMessage({ type: 'xb:correct-reply', draft });
  } catch {
    throw new Error('Background unavailable — reload the extension');
  }
  if (!response || !response.ok) {
    throw new Error(response?.error || 'Correction failed');
  }
  const reply = String(response.reply || '').trim();
  if (!reply) throw new Error('Empty response from LLM');
  return { reply, changed: response.changed !== false };
}

function waitForComposerEditor(parent, timeoutMs) {
  return new Promise((resolve, reject) => {
    const existing = findComposerEditor(parent);
    if (existing) return resolve(existing);

    const startTime = Date.now();
    const poll = setInterval(() => {
      const el = findComposerEditor(parent);
      if (el) {
        clearInterval(poll);
        resolve(el);
      } else if (Date.now() - startTime > timeoutMs) {
        clearInterval(poll);
        resolve(null);  // timed out
      }
    }, 100);
  });
}

function scheduleReset(btn, originalText, delayMs) {
  if (btn._resetTimer) clearTimeout(btn._resetTimer);
  btn._resetTimer = setTimeout(() => {
    btn.textContent = originalText;
    btn.classList.remove('failed');
    btn._resetTimer = null;
  }, delayMs);
}

function placeCaretAtEnd(el) {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

function findReactFiber(element) {
  let el = element;
  while (el && el !== document.body) {
    const key = Object.keys(el).find(
      (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')
    );
    if (key) return el[key];
    el = el.parentElement;
  }
  return null;
}

function setTextControlValue(editor, text) {
  const prototype = editor.tagName === 'TEXTAREA'
    ? window.HTMLTextAreaElement?.prototype
    : window.HTMLInputElement?.prototype;
  const setter = prototype && Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (setter) setter.call(editor, text);
  else editor.value = text;
}

async function insertTextIntoComposer(textarea, text) {
  const needle = text.slice(0, Math.min(12, text.length));

  // New X uses a real <textarea> whose value React tracks internally. Going
  // through the native value setter and firing input lets React see the whole
  // replacement and enables the send button.
  if (isComposerTextControl(textarea)) {
    textarea.focus();
    setTextControlValue(textarea, text);
    textarea.dispatchEvent(new InputEvent('input', {
      bubbles: true,
      inputType: 'insertText',
      data: text,
    }));
    await new Promise((resolve) => setTimeout(resolve, 80));
    try {
      if (typeof textarea.setSelectionRange === 'function') {
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      }
    } catch (err) {
      debug('Could not place caret in textarea', err);
    }
    return (textarea.value || '').trim().includes(needle);
  }

  // X's composer is Draft.js (React-owned). Dispatching a synthetic paste is
  // the one insertion path that goes through the editor's own handler: Draft
  // updates its EditorState, enables the send button, and leaves React's DOM
  // intact. Direct DOM writes / execCommand desync React and were causing
  // "removeChild is not a child of this node" crashes.
  textarea.focus();
  // Draft's onFocus re-applies its internal caret asynchronously. Waiting
  // avoids it overwriting the select-all that follows, which is what lets the
  // paste replace an existing draft instead of appending to it.
  await new Promise((resolve) => setTimeout(resolve, 40));

  const sel = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(textarea);
  sel.removeAllRanges();
  sel.addRange(range);
  await new Promise((resolve) => setTimeout(resolve, 40));

  try {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    textarea.dispatchEvent(new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: data,
    }));
  } catch (err) {
    debug('Synthetic paste failed', err);
  }

  // Let the editor commit the paste before reading it back.
  await new Promise((resolve) => setTimeout(resolve, 120));
  let value = (textarea.innerText || textarea.textContent || '').trim();

  if (!value.includes(needle)) {
    // Plain contenteditable fallback (not X's Draft editor).
    try {
      document.execCommand('insertText', false, text);
    } catch (err) {
      debug('execCommand insertText failed', err);
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
    value = (textarea.innerText || textarea.textContent || '').trim();

    // Never write into an editor React owns that we failed to update properly.
    if (!value.includes(needle) && !findReactFiber(textarea)) {
      const target = textarea.querySelector('[data-text="true"]') || textarea;
      target.textContent = text;
      textarea.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        inputType: 'insertText',
        data: text,
      }));
      value = (textarea.innerText || textarea.textContent || '').trim();
    }
  }

  placeCaretAtEnd(textarea);
  return value.includes(needle);
}
