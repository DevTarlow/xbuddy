// ===== X Buddy — Background Service Worker =====
// The LLM request must happen here, not in the content script. Chrome blocks
// page-origin requests from x.com to loopback (localhost) via Local Network
// Access; the service worker has the host permissions and is allowed. Requests
// to a hosted provider go straight to that provider's API host.

importScripts('shared.js', 'follower-checker.js');

// Keep these storage keys in sync with content.js and popup.js.
const KEYWORDS_KEY = 'xbBuddyKeywords';
const NEGATIVE_KEYWORDS_KEY = 'xbBuddyNegativeKeywords';
const NOTIFICATION_KEY = 'xbBuddyNotification';
const MENU_POSITIVE = 'xb-add-positive';
const MENU_NEGATIVE = 'xb-add-negative';
const MAX_KEYWORD_LENGTH = 100;

const LLM_STATUS_TIMEOUT_MS = 4000;
const LLM_MODELS_TIMEOUT_MS = 10000;

async function resolveLlmSettings(overrides) {
  let stored = {};
  try {
    const result = await chrome.storage.local.get(LLM_SETTINGS_KEY);
    stored = result[LLM_SETTINGS_KEY];
  } catch (err) {
    console.warn('[X Buddy] Could not load LLM settings:', err);
  }

  const merged = stored && typeof stored === 'object' ? { ...stored } : {};
  if (overrides && typeof overrides === 'object') {
    for (const key of [
      'provider', 'baseUrl', 'model', 'temperature', 'maxTokens',
      'timeoutSeconds', 'disableThinking',
    ]) {
      if (overrides[key] !== undefined) merged[key] = overrides[key];
    }

    // A key typed into Fetch Models overrides the saved key for this provider
    // without touching the other providers' keys.
    if (overrides.apiKey !== undefined) {
      const providerId = resolveLlmProviderId(
        overrides.provider ?? merged.provider,
        overrides.baseUrl ?? merged.baseUrl
      );
      const keys = merged.apiKeys && typeof merged.apiKeys === 'object'
        ? { ...merged.apiKeys }
        : {};
      const typed = typeof overrides.apiKey === 'string' ? overrides.apiKey.trim() : '';
      if (typed) keys[providerId] = typed;
      else delete keys[providerId];
      merged.apiKeys = keys;
      delete merged.apiKey;
    }
  }

  return normalizeLlmSettings(merged);
}

function activeLlmProvider(settings) {
  return resolveLlmProvider(settings?.provider)
    || resolveLlmProvider(resolveLlmProviderId(settings?.provider, settings?.baseUrl))
    || resolveLlmProvider('local');
}

function assertLlmConnection(settings) {
  const provider = activeLlmProvider(settings);
  if (!settings.baseUrl) throw new Error('Add an API URL in Settings');
  if (provider.requiresKey && !getLlmApiKey(settings)) {
    throw new Error(`No API key saved for ${provider.label} — add one in Settings`);
  }
  return provider;
}

function assertLlmReady(settings) {
  if (!settings.model) throw new Error('No model selected — choose one in Settings');
  return assertLlmConnection(settings);
}

function llmHeaders(settings, withContentType = false) {
  const provider = activeLlmProvider(settings);
  const key = getLlmApiKey(settings);
  const headers = {};
  if (withContentType) headers['Content-Type'] = 'application/json';

  if (provider.auth === 'x-api-key') {
    if (key) headers['x-api-key'] = key;
    headers['anthropic-version'] = '2023-06-01';
    // Anthropic asks for this header on browser-originated requests.
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
    return headers;
  }

  if (key) headers.Authorization = `Bearer ${key}`;
  return headers;
}

function isTimeoutError(err) {
  return err?.name === 'TimeoutError' || err?.name === 'AbortError';
}

// Gemini reports an invalid API key as HTTP 400, not 401, so the status code
// alone is not enough to tell a bad key from a bad request. A 403 usually means
// a disabled API, quota, or region, so keep its detail instead of guessing.
const LLM_AUTH_ERROR_PATTERN = /api[\s_-]?key|api_key_invalid|unauthenticated|invalid authentication/i;

function isLlmAuthFailure(status, detail) {
  if (status === 401) return true;
  return status === 400 && LLM_AUTH_ERROR_PATTERN.test(detail);
}

async function llmHttpError(resp, provider) {
  const label = provider?.label || 'LLM';

  let detail = '';
  try {
    const text = await resp.text();
    if (text) detail = text.replace(/\s+/g, ' ').trim().slice(0, 200);
  } catch {
    // The body is optional for the error message.
  }

  if (isLlmAuthFailure(resp.status, detail)) {
    return new Error(`${label} rejected the API key`);
  }
  if (resp.status === 404) {
    return new Error('LLM endpoint or model not found');
  }

  return new Error(`LLM returned HTTP ${resp.status}${detail ? ` — ${detail}` : ''}`);
}

async function loadVoiceConfig() {
  try {
    const stored = await chrome.storage.local.get([
      VOICE_KEY,
      VOICE_RULES_KEY,
      VOICE_RULES_ENABLED_KEY,
      VOICE_STYLE_KEY,
      FAVORITE_EMOJIS_KEY,
    ]);
    return resolveVoiceSettings({
      persona: stored[VOICE_KEY],
      rules: stored[VOICE_RULES_KEY],
      rulesEnabled: stored[VOICE_RULES_ENABLED_KEY],
      style: stored[VOICE_STYLE_KEY],
      favoriteEmojis: stored[FAVORITE_EMOJIS_KEY],
    });
  } catch (err) {
    console.warn('[X Buddy] Could not load voice settings:', err);
    return resolveVoiceSettings({});
  }
}

async function loadPostExamples() {
  try {
    const stored = await chrome.storage.local.get(POST_EXAMPLES_KEY);
    return resolvePostExamples(stored[POST_EXAMPLES_KEY]);
  } catch (err) {
    console.warn('[X Buddy] Could not load post examples:', err);
    return DEFAULT_POST_EXAMPLES;
  }
}

async function loadReplyExamples() {
  try {
    const stored = await chrome.storage.local.get(REPLY_EXAMPLES_KEY);
    return resolveReplyExamples(stored[REPLY_EXAMPLES_KEY]);
  } catch (err) {
    console.warn('[X Buddy] Could not load reply examples:', err);
    return DEFAULT_REPLY_EXAMPLES;
  }
}

async function loadTone(toneId) {
  let customTones = [];
  let hiddenToneIds = [];
  try {
    const stored = await chrome.storage.local.get([CUSTOM_TONES_KEY, HIDDEN_TONES_KEY]);
    customTones = stored[CUSTOM_TONES_KEY];
    hiddenToneIds = stored[HIDDEN_TONES_KEY];
  } catch (err) {
    console.warn('[X Buddy] Could not load reply tones:', err);
  }

  const tones = resolveVisibleTones(customTones, hiddenToneIds);
  const tone = tones.find((item) => item.id === toneId)
    || tones.find((item) => item.id === DEFAULT_TONE_ID)
    || tones[0];

  if (!tone) {
    return { id: DEFAULT_TONE_ID, label: 'Generic', direction: TONES[0].direction };
  }

  const key = TONE_PROMPT_PREFIX + tone.id;
  let storedPrompt = {};
  try {
    storedPrompt = await chrome.storage.local.get(key);
  } catch (err) {
    console.warn('[X Buddy] Could not load tone instruction:', err);
  }

  return {
    ...tone,
    direction: resolveToneInstruction(tone, storedPrompt[key]),
  };
}

async function loadReplyLength() {
  try {
    const stored = await chrome.storage.local.get(REPLY_LENGTH_KEY);
    return normalizeReplyLength(stored[REPLY_LENGTH_KEY]);
  } catch (err) {
    console.warn('[X Buddy] Could not load reply length:', err);
    return DEFAULT_REPLY_LENGTH;
  }
}

function toMessageTurns(turns) {
  return turns.flatMap((turn) => [
    { role: 'user', content: turn.user },
    { role: 'assistant', content: turn.assistant },
  ]);
}

function withExamplesCaveat(systemPrompt, turns) {
  return turns.length ? `${systemPrompt}\n\n${EXAMPLES_CAVEAT}` : systemPrompt;
}

// Shared by Magic Reply and Draft Post. Returns the raw completion; each caller
// applies its own cleanup.
async function requestCompletion(settings, systemPrompt, userPrompt, turns = []) {
  const provider = assertLlmReady(settings);
  // max_tokens is a cap, not a target: the extra room on Gemini keeps hidden
  // thinking from leaving no space for the reply. Reply length still comes
  // from the prompt.
  const maxTokens = Math.max(settings.maxTokens, provider.minOutputTokens || 0);
  const messages = [
    { role: 'system', content: systemPrompt },
    ...turns,
    { role: 'user', content: userPrompt },
  ];

  let body;
  if (provider.api === 'anthropic') {
    // Anthropic takes the system prompt as a top-level string and only
    // user/assistant turns in messages. Its temperature range is 0–1.
    body = JSON.stringify({
      model: settings.model,
      max_tokens: maxTokens,
      temperature: Math.min(1, settings.temperature),
      system: messages
        .filter((message) => message.role === 'system')
        .map((message) => message.content)
        .join('\n\n'),
      messages: messages.filter((message) => message.role !== 'system'),
    });
  } else {
    body = JSON.stringify({
      model: settings.model,
      messages,
      temperature: settings.temperature,
      max_tokens: maxTokens,
      // Gemini counts hidden thinking against max_tokens; "none" keeps the
      // reply budget for visible text. Other providers omit the field.
      ...(provider.reasoningEffort ? { reasoning_effort: provider.reasoningEffort } : {}),
      // Reasoning models spend tokens on thinking. Only the local server is
      // known to accept this chat-template switch; hosted APIs reject unknown
      // fields, and it saves latency on reasoning models.
      ...(provider.supportsThinking && settings.disableThinking
        ? { chat_template_kwargs: { enable_thinking: false } }
        : {}),
    });
  }

  let resp;
  try {
    resp = await fetch(getLlmChatUrl(settings), {
      method: 'POST',
      headers: llmHeaders(settings, true),
      body,
      signal: AbortSignal.timeout(settings.timeoutSeconds * 1000),
    });
  } catch (err) {
    if (isTimeoutError(err)) {
      throw new Error(`LLM request timed out after ${settings.timeoutSeconds}s — increase Timeout`);
    }
    throw new Error(`Could not reach ${provider.label} at ${settings.baseUrl}`);
  }

  if (!resp.ok) throw await llmHttpError(resp, provider);

  let data;
  try {
    data = await resp.json();
  } catch {
    throw new Error('LLM returned an unreadable response');
  }

  if (provider.api === 'anthropic') {
    const text = extractAnthropicText(data);
    if (text) return text;
    throw new Error('Unexpected LLM response');
  }

  const choice = data?.choices?.[0];

  // OpenAI-compatible response format
  const content = choice?.message?.content ?? choice?.delta?.content ?? data?.content ?? data?.response;
  if (typeof content === 'string' && content.trim()) return content;

  // Reasoning-only completion — never inject chain-of-thought into the composer.
  if (choice?.message?.reasoning_content) {
    throw new Error('Model returned reasoning only — try again');
  }

  // Thinking models can spend the whole cap on hidden reasoning and finish
  // with no visible text. That is a budget problem, not a broken response.
  if (choice?.finish_reason === 'length') {
    throw new Error('The model used its output budget on thinking — raise Max reply tokens in Settings');
  }

  throw new Error('Unexpected LLM response');
}

function extractAnthropicText(data) {
  const content = data?.content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => part
      && typeof part.text === 'string'
      && (part.type === 'text' || part.type === undefined))
    .map((part) => part.text)
    .join('')
    .trim();
}

// Clean once, then allow exactly one rewrite when a banned stock phrase slips
// through. If the rewrite is still dirty, strip the phrase as a last resort.
async function completeCleanText({
  settings,
  systemPrompt,
  userPrompt,
  turns,
  clean,
  cleanOptions,
}) {
  const first = clean(
    await requestCompletion(settings, systemPrompt, userPrompt, turns),
    cleanOptions
  );
  if (!first) throw new Error('Unexpected LLM response');

  const banned = findBannedPhrases(first);
  if (banned.length === 0) return first;

  const retryPrompt = buildBannedRetryPrompt(userPrompt, banned);
  const second = clean(
    await requestCompletion(settings, systemPrompt, retryPrompt, turns),
    cleanOptions
  );
  if (!second) throw new Error('Unexpected LLM response');

  const remaining = findBannedPhrases(second);
  if (remaining.length === 0) return second;

  const stripped = stripBannedPhrases(second);
  if (!stripped) throw new Error('Unexpected LLM response');
  return stripped;
}

async function generateReply(postText, toneId, nudgeId) {
  const post = String(postText || '').trim().slice(0, 6000);
  if (!post) throw new Error('No post text to reply to');

  const settings = await resolveLlmSettings();
  assertLlmReady(settings);

  const [voice, tone, replyLength, replyExamples] = await Promise.all([
    loadVoiceConfig(),
    loadTone(toneId),
    loadReplyLength(),
    loadReplyExamples(),
  ]);

  const turns = toMessageTurns(parseReplyExamples(replyExamples));
  const systemPrompt = withExamplesCaveat(
    composeReplySystemPrompt(voice, tone.direction),
    turns
  );
  const userPrompt = composeReplyUserPrompt(post, replyLength, nudgeId);

  return completeCleanText({
    settings,
    systemPrompt,
    userPrompt,
    turns,
    clean: cleanReply,
    cleanOptions: { allowHashtags: voice.style.hashtags === 'allow' },
  });
}

async function generatePost(note, nudgeId) {
  const source = String(note || '').trim().slice(0, 4000);
  if (!source) throw new Error('No text to draft from');

  const settings = await resolveLlmSettings();
  assertLlmReady(settings);

  const [voice, postExamples] = await Promise.all([loadVoiceConfig(), loadPostExamples()]);
  const turns = toMessageTurns(parsePostExamples(postExamples));
  const systemPrompt = withExamplesCaveat(composePostSystemPrompt(voice), turns);
  const userPrompt = composePostUserPrompt(source, nudgeId);

  return completeCleanText({
    settings,
    systemPrompt,
    userPrompt,
    turns,
    clean: cleanPost,
    cleanOptions: { allowHashtags: voice.style.hashtags === 'allow' },
  });
}

// Rewrite the reply the user already typed. This is the Magic Reply menu's
// Rewrite my draft action: the draft is the source, the post is context, and
// Reply Length does not apply because the draft's own length is kept.
async function rewriteReply(draft, postText, nudgeId) {
  const source = String(draft || '').trim();
  if (!source) throw new Error('No draft to rewrite');

  const settings = await resolveLlmSettings();
  assertLlmReady(settings);

  const [voice, replyExamples] = await Promise.all([loadVoiceConfig(), loadReplyExamples()]);
  const exampleTurns = parseReplyExamples(replyExamples);
  const turns = toMessageTurns(exampleTurns);
  const systemPrompt = withExamplesCaveat(composeRewriteSystemPrompt(voice), turns);
  // Keep the whole request inside the local model's context window. The draft
  // keeps priority; the post context is trimmed first.
  const fitted = fitRewriteContent(
    source,
    String(postText || '').trim().slice(0, REWRITE_LIMITS.maxPostLength),
    systemPrompt.length + countExampleCharacters(exampleTurns),
    nudgeId
  );
  const userPrompt = composeRewriteUserPrompt(fitted.draft, fitted.post, nudgeId);

  return completeCleanText({
    settings,
    systemPrompt,
    userPrompt,
    turns,
    clean: cleanReply,
    cleanOptions: { allowHashtags: voice.style.hashtags === 'allow' },
  });
}

// Correct the reply the user already typed. This is the Magic Reply menu's
// Correct my draft action: a fixed correction prompt, no voice, no examples,
// no tone, no Reply Length, and no post context. The draft must survive intact,
// so a truncated or heavily rewritten answer is rejected instead of inserted.
async function correctReply(draft) {
  const source = String(draft || '').trim();
  if (!source) throw new Error('No draft to correct');
  if (source.length > REWRITE_LIMITS.maxDraftLength) {
    throw new Error(
      `Draft is too long to correct (max ${REWRITE_LIMITS.maxDraftLength.toLocaleString('en-US')} characters)`
    );
  }

  const settings = await resolveLlmSettings();
  assertLlmReady(settings);

  const fitted = fitCorrectContent(source, CORRECT_SYSTEM_PROMPT.length);
  if (fitted !== source) {
    throw new Error('Draft is too long to correct. Shorten it and try again.');
  }

  // Correction reproduces the whole draft, so the default output cap would cut
  // a long one off. Raise it for this call only, and keep the user's setting as
  // the floor.
  const maxTokens = Math.min(
    LLM_LIMITS.maxTokensMax,
    Math.max(settings.maxTokens, Math.ceil(source.length / 3) + 64)
  );

  const raw = await requestCompletion(
    { ...settings, maxTokens },
    CORRECT_SYSTEM_PROMPT,
    composeCorrectUserPrompt(fitted)
  );
  const corrected = cleanCorrectedText(raw, source);
  const check = validateCorrection(source, corrected);
  if (!check.safe) throw new Error(check.reason);

  return { text: corrected, changed: check.changed };
}

async function generateVoice(samples) {
  const text = String(samples || '').trim().slice(0, VOICE_GENERATION_LIMITS.maxSamplesLength);
  if (!text) throw new Error('Paste a few of your posts first');

  const settings = await resolveLlmSettings();
  assertLlmReady(settings);

  const content = await requestCompletion(
    { ...settings, maxTokens: Math.max(settings.maxTokens, VOICE_GENERATION_LIMITS.maxTokens) },
    VOICE_FROM_SAMPLES_SYSTEM,
    `${VOICE_FROM_SAMPLES_USER}${text}`
  );

  const voice = parseGeneratedVoice(content);
  if (!voice) throw new Error('Could not read a voice from the model — try again');
  return voice;
}

async function fetchLlmModels(settings) {
  const provider = assertLlmConnection(settings);

  let resp;
  try {
    resp = await fetch(getLlmModelsUrl(settings), {
      method: 'GET',
      headers: llmHeaders(settings),
      signal: AbortSignal.timeout(LLM_MODELS_TIMEOUT_MS),
    });
  } catch (err) {
    if (isTimeoutError(err)) {
      throw new Error('Timed out while fetching models');
    }
    throw new Error(`Could not reach ${provider.label} at ${settings.baseUrl}`);
  }

  if (!resp.ok) throw await llmHttpError(resp, provider);

  let data;
  try {
    data = await resp.json();
  } catch {
    throw new Error('LLM server did not return a model list');
  }

  const raw = Array.isArray(data?.data)
    ? data.data
    : (Array.isArray(data?.models) ? data.models : (Array.isArray(data) ? data : []));
  const seen = new Set();
  const models = [];

  for (const item of raw) {
    const id = typeof item === 'string' ? item : item?.id;
    if (typeof id !== 'string') continue;
    const model = id.trim();
    if (!model || seen.has(model)) continue;
    seen.add(model);
    models.push(model);
  }

  models.sort((a, b) => a.localeCompare(b));
  return models.slice(0, 200);
}

// The popup renders this state. no-model and no-key are answered without a
// network request; a rejected key is reported separately from an unreachable
// host so the user knows which one to fix.
async function checkLlmStatus() {
  try {
    const settings = await resolveLlmSettings();
    const provider = activeLlmProvider(settings);

    if (!settings.model) return { state: 'no-model' };
    if (!settings.baseUrl) return { state: 'unreachable' };
    if (provider.requiresKey && !getLlmApiKey(settings)) return { state: 'no-key' };

    const resp = await fetch(getLlmModelsUrl(settings), {
      method: 'GET',
      headers: llmHeaders(settings),
      signal: AbortSignal.timeout(LLM_STATUS_TIMEOUT_MS),
    });
    if (resp.ok) return { state: 'connected' };
    if (resp.status === 401) return { state: 'key-rejected' };
    if (resp.status === 400) {
      let detail = '';
      try {
        detail = await resp.text();
      } catch {
        // A 400 without a body is treated as a generic failure.
      }
      if (isLlmAuthFailure(400, detail)) return { state: 'key-rejected' };
    }
    return { state: 'unreachable' };
  } catch {
    return { state: 'unreachable' };
  }
}

// ===================================================================
//  CONTEXT MENUS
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

async function setNotification(payload) {
  try {
    await chrome.storage.local.set({ [NOTIFICATION_KEY]: payload });
  } catch (err) {
    console.warn('[X Buddy] Failed to set keyword notification:', err);
  }
}

function setupContextMenus() {
  chrome.contextMenus.removeAll(() => {
    const documentUrlPatterns = ['https://x.com/*', 'https://twitter.com/*'];

    chrome.contextMenus.create({
      id: MENU_POSITIVE,
      title: 'Highlight "%s" on X',
      contexts: ['selection'],
      documentUrlPatterns,
    }, () => void chrome.runtime.lastError);

    chrome.contextMenus.create({
      id: MENU_NEGATIVE,
      title: 'Hide posts with "%s" on X',
      contexts: ['selection'],
      documentUrlPatterns,
    }, () => void chrome.runtime.lastError);
  });
}

// ===================================================================
//  OPEN-TAB RECOVERY
// ===================================================================
// Content scripts run once when a document loads. If Chrome restores an X tab
// before the extension finishes starting, or the extension is reloaded while a
// tab stays open, that document never gets the content script and the page
// looks inactive until it is refreshed. Recover those tabs from the service
// worker so the user does not have to refresh by hand.

const X_TAB_URL_PATTERNS = ['https://x.com/*', 'https://twitter.com/*'];
const CONTENT_LOADED_ATTR = 'data-xb-buddy-loaded';
const CONTENT_SCHEDULED_ATTR = 'data-xb-buddy-scheduled';
// Set by 1.7.1 and earlier. It is the only marker an old tab has, and the
// first 1.7.2 service-worker start must reload that tab instead of injecting
// a second copy of the top-level consts into the document.
const LEGACY_CONTENT_ATTR = 'data-xb-buddy';
const CONTENT_SCRIPT_FILES = ['shared.js', 'follower-checker.js', 'content.js', 'follower-scanner.js'];
const METRICS_SCRIPT_FILES = ['page-metrics.js'];
const CONTENT_STYLE_FILES = ['styles.css'];
const CONTENT_PING_RETRY_MS = 250;
const CONTENT_INJECT_DELAY_MS = 1000;
const STALE_TAB_RELOAD_MS = 30_000;

const recoveredTabReloads = new Map();
const recoveryInFlight = new Set();
let recoveryTimer = null;
let recoveryRun = null;

function isXTabUrl(url) {
  return /^https:\/\/(?:x|twitter)\.com\//i.test(String(url || ''));
}

// Permission changes can also arrive for the loopback LLM hosts. Only an X
// grant should trigger a tab scan, and the granted pattern may carry a
// subdomain or wildcard even when the manifest declares the bare host.
function isXOriginPattern(origin) {
  return /^(?:\*|https?):\/\/(?:\*\.)?(?:[a-z0-9-]+\.)*(?:x|twitter)\.com(?::\d+)?(?:\/.*)?$/i
    .test(String(origin || ''));
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pingContentScript(tabId) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, { type: 'xb:ping' });
    return response?.ok === true;
  } catch {
    return false;
  }
}

async function hasContentMarker(tabId, attr) {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: (name) => document.documentElement.hasAttribute(name),
      args: [attr],
    });
    return result?.result === true;
  } catch {
    return false;
  }
}

async function tabHasDraft(tabId) {
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const editables = document.querySelectorAll(
          '[data-testid="tweetTextarea_0"], [role="textbox"][contenteditable="true"], '
          + '[contenteditable="true"], textarea'
        );
        for (const el of editables) {
          const text = el.tagName === 'TEXTAREA' ? el.value : el.textContent;
          if (text && text.trim()) return true;
        }
        return false;
      },
    });
    return result?.result === true;
  } catch {
    return false;
  }
}

async function injectContentScripts(tabId) {
  // The MAIN-world helper must exist before content.js evaluates feed rules.
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: METRICS_SCRIPT_FILES,
      world: 'MAIN',
    });
  } catch (err) {
    console.warn('[X Buddy] Could not inject the page metrics helper:', err);
  }

  try {
    await chrome.scripting.insertCSS({
      target: { tabId },
      files: CONTENT_STYLE_FILES,
    });
  } catch (err) {
    console.warn('[X Buddy] Could not inject styles:', err);
  }

  await chrome.scripting.executeScript({
    target: { tabId },
    files: CONTENT_SCRIPT_FILES,
  });
}

async function reloadStaleTab(tab) {
  const lastReload = recoveredTabReloads.get(tab.id) || 0;
  if (Date.now() - lastReload < STALE_TAB_RELOAD_MS) return;

  // Never throw away an unsent composer draft. The activation check below
  // retries after the draft is cleared or posted.
  if (await tabHasDraft(tab.id)) return;

  recoveredTabReloads.set(tab.id, Date.now());
  try {
    await chrome.tabs.reload(tab.id);
  } catch (err) {
    console.warn('[X Buddy] Could not reload stale tab:', err);
  }
}

// Re-read a tab before a programmatic change. The tab passed to
// ensureTabContent can be a second old by the time a ping retry or injection
// delay finishes, and a new load may have started in that window.
async function getReadyXTab(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab?.id || tab.discarded || tab.status !== 'complete' || !isXTabUrl(tab.url)) {
      return null;
    }
    return tab;
  } catch {
    return null;
  }
}

async function ensureTabContent(tab) {
  if (!tab?.id || tab.discarded || !isXTabUrl(tab.url)) return;

  // A document that is still loading has its declarative document_start and
  // document_idle scripts queued but not run. Injecting now would race them,
  // and a second evaluation of shared.js would collide with its top-level
  // consts. tabs.onUpdated calls this again when the load completes.
  if (tab.status !== 'complete') return;

  if (recoveryInFlight.has(tab.id)) return;

  recoveryInFlight.add(tab.id);
  try {
    if (await pingContentScript(tab.id)) return;

    // A declarative injection may still be starting on a fresh document.
    await wait(CONTENT_PING_RETRY_MS);
    if (await pingContentScript(tab.id)) return;

    if (await hasContentMarker(tab.id, CONTENT_LOADED_ATTR)
        || await hasContentMarker(tab.id, LEGACY_CONTENT_ATTR)) {
      // The document still carries a marker from a content script whose
      // chrome.* context died with the previous extension instance. It cannot
      // recover in place, so reload once and let the new instance inject.
      // A 1.7.1 tab has only the legacy data-xb-buddy marker; it takes this
      // same path, including the unsent-draft guard in reloadStaleTab.
      const current = await getReadyXTab(tab.id);
      if (current) await reloadStaleTab(current);
      return;
    }

    // The tab may have started a load while the ping was retrying. Leave the
    // fresh document to its declarative copy and wait for the next completion.
    if (!(await getReadyXTab(tab.id))) return;

    // document_idle content scripts run at or just after the load event. Give
    // the declarative copy time to start before treating it as missing.
    await wait(CONTENT_INJECT_DELAY_MS);
    if (await pingContentScript(tab.id)) return;
    if (await hasContentMarker(tab.id, CONTENT_LOADED_ATTR)
        || await hasContentMarker(tab.id, LEGACY_CONTENT_ATTR)) return;

    if (await hasContentMarker(tab.id, CONTENT_SCHEDULED_ATTR)) {
      // The document_start marker says the declarative idle scripts are still
      // queued for this document. Wait for them instead of injecting a second
      // copy; a manual refresh covers the rare canceled-injection case.
      return;
    }

    // Final freshness check. A load that started during the injection delay
    // would be queuing its own declarative copy right now, so check the live
    // tab and the markers again immediately before injecting.
    if (await pingContentScript(tab.id)) return;
    if (!(await getReadyXTab(tab.id))) return;
    if (await hasContentMarker(tab.id, CONTENT_LOADED_ATTR)
        || await hasContentMarker(tab.id, LEGACY_CONTENT_ATTR)
        || await hasContentMarker(tab.id, CONTENT_SCHEDULED_ATTR)) return;

    try {
      await injectContentScripts(tab.id);
    } catch (err) {
      console.warn('[X Buddy] Could not inject content scripts:', err);
    }
  } finally {
    recoveryInFlight.delete(tab.id);
  }
}

async function recoverOpenTabs() {
  if (recoveryRun) return recoveryRun;

  recoveryRun = (async () => {
    let tabs = [];
    try {
      tabs = await chrome.tabs.query({ url: X_TAB_URL_PATTERNS });
    } catch (err) {
      console.warn('[X Buddy] Could not list X tabs:', err);
      return;
    }
    await Promise.allSettled(tabs.map((tab) => ensureTabContent(tab)));
  })();

  try {
    await recoveryRun;
  } finally {
    recoveryRun = null;
  }
}

function scheduleTabRecovery(delayMs = 1000) {
  if (recoveryTimer) return;
  recoveryTimer = setTimeout(() => {
    recoveryTimer = null;
    recoverOpenTabs().catch((err) => {
      console.warn('[X Buddy] Tab recovery failed:', err);
    });
  }, delayMs);
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'complete' || !isXTabUrl(tab?.url)) return;
  ensureTabContent(tab)
    .then(() => maybeResumeFollowerScan(tab))
    .catch((err) => {
      console.warn('[X Buddy] Could not check tab content:', err);
    });
});

// A stale tab that deferred recovery because it was being typed in gets
// another chance when the user comes back to it.
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (isXTabUrl(tab?.url)) await ensureTabContent(tab);
  } catch (err) {
    console.warn('[X Buddy] Could not check the activated tab:', err);
  }
});

// A withheld Site access grant can be approved from the popup or from
// chrome://extensions. Recover open tabs as soon as x.com access arrives.
// Ignore grants for the loopback LLM hosts, which cannot change X tab access.
chrome.permissions.onAdded.addListener((permissions) => {
  const origins = Array.isArray(permissions?.origins) ? permissions.origins : [];
  if (!origins.some(isXOriginPattern)) return;
  scheduleTabRecovery(0);
});

// ===================================================================
//  LIFECYCLE
// ===================================================================

chrome.runtime.onInstalled.addListener(() => {
  setupContextMenus();
  scheduleTabRecovery();
});

chrome.runtime.onStartup.addListener(() => {
  setupContextMenus();
  scheduleTabRecovery();
});

// Unpacked reloads do not always fire onInstalled, so recreate the menus and
// recover already-open tabs when the service worker starts as well.
setupContextMenus();
scheduleTabRecovery();

chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId !== MENU_POSITIVE && info.menuItemId !== MENU_NEGATIVE) return;

  let keyword = String(info.selectionText || '').replace(/\s+/g, ' ').trim();
  if (!keyword) return;

  keyword = keyword.replace(/^#+/, '').trim();
  if (!keyword) return;

  if (keyword.length > MAX_KEYWORD_LENGTH) {
    await setNotification({ error: 'Keyword is too long (max 100 characters)' });
    return;
  }

  const storageKey = info.menuItemId === MENU_POSITIVE ? KEYWORDS_KEY : NEGATIVE_KEYWORDS_KEY;
  const listType = info.menuItemId === MENU_POSITIVE ? 'positive' : 'negative';

  try {
    const result = await chrome.storage.local.get(storageKey);
    const list = normalizeKeywordList(result[storageKey]);
    const lower = keyword.toLowerCase();

    if (list.some(k => k.toLowerCase() === lower)) {
      await chrome.storage.local.set({
        [NOTIFICATION_KEY]: { keyword, listType, duplicate: true },
      });
      return;
    }

    list.push(keyword);
    await chrome.storage.local.set({
      [storageKey]: list,
      [NOTIFICATION_KEY]: { keyword, listType },
    });
  } catch (err) {
    console.warn('[X Buddy] Failed to save keyword from context menu:', err);
    await setNotification({ error: 'Failed to save keyword' });
  }
});

// ===================================================================
//  FOLLOWER CHECKER SCAN ORCHESTRATION
// ===================================================================

async function findPreferredXTab() {
  try {
    const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const activeX = activeTabs.find((tab) => tab?.id && !tab.discarded && isXTabUrl(tab.url));
    if (activeX) return activeX;
  } catch {
    // Fall back to all X tabs.
  }

  try {
    const allX = await chrome.tabs.query({ url: X_TAB_URL_PATTERNS });
    return allX.find((tab) => tab?.id && !tab.discarded) || allX[0] || null;
  } catch {
    return null;
  }
}

async function detectSelfHandleFromTabs() {
  const tab = await findPreferredXTab();
  if (!tab?.id) {
    throw new Error('Open x.com while logged in or enter your @handle manually');
  }

  try {
    const resp = await chrome.tabs.sendMessage(tab.id, { type: 'xb:fc-read-self-handle' });
    const handle = normalizeHandle(resp?.selfHandle);
    if (!handle) {
      throw new Error('Could not find your profile link on that X tab — enter your @handle manually');
    }
    await updateFollowerCheckerState((state) => setSelfHandle(state, handle));
    return handle;
  } catch (err) {
    if (err?.message && !/establish connection|receiving end/i.test(err.message)) {
      throw err;
    }
    throw new Error('Refresh your x.com tab or enter your @handle manually');
  }
}

async function maybeResumeFollowerScan(tab) {
  if (!tab?.id || !isXTabUrl(tab.url)) return;
  let stored;
  try {
    stored = await chrome.storage.local.get(FOLLOWER_SCAN_JOB_KEY);
  } catch {
    return;
  }
  const job = stored?.[FOLLOWER_SCAN_JOB_KEY];
  if (!job?.active || !job.selfHandle || !job.step) return;
  if (job.tabId && job.tabId !== tab.id) return;

  let pathname = '';
  try {
    pathname = new URL(tab.url).pathname;
  } catch {
    return;
  }

  if (!classifyScanRoute(pathname, job.selfHandle, job.step)) return;

  try {
    await chrome.tabs.sendMessage(tab.id, {
      type: 'xb:fc-run-scan',
      selfHandle: job.selfHandle,
      listType: job.step,
      scrollMode: job.scrollMode || 'auto',
    });
  } catch {
    // If the content script just booted, initFollowerScanner() reads the job directly.
  }
}

async function startFollowerScan({ mode = 'followers', scrollMode = 'auto', selfHandle = '' } = {}) {
  const targetMode = ['followers', 'following', 'full'].includes(mode) ? mode : 'followers';
  const targetScrollMode = scrollMode === 'manual' ? 'manual' : 'auto';

  let handle = normalizeHandle(selfHandle);
  if (!handle) {
    const state = await loadFollowerCheckerState();
    handle = normalizeHandle(state.selfHandle);
  }
  if (!handle) {
    handle = await detectSelfHandleFromTabs();
  }

  await updateFollowerCheckerState((state) => (
    state.selfHandle === handle ? state : setSelfHandle(state, handle)
  ));

  const step = targetMode === 'full' ? 'followers' : targetMode;
  const targetUrl = `https://x.com/${handle}/${step}`;
  let tab = await findPreferredXTab();

  if (!tab?.id) {
    tab = await chrome.tabs.create({ url: targetUrl, active: true });
  }

  const job = {
    active: true,
    mode: targetMode,
    scrollMode: targetScrollMode,
    step,
    selfHandle: handle,
    tabId: tab.id,
    startedAt: new Date().toISOString(),
  };
  await chrome.storage.local.set({ [FOLLOWER_SCAN_JOB_KEY]: job });

  let alreadyOnRoute = false;
  if (tab.url && isXTabUrl(tab.url)) {
    try {
      const pathname = new URL(tab.url).pathname;
      alreadyOnRoute = Boolean(classifyScanRoute(pathname, handle, step));
    } catch {
      alreadyOnRoute = false;
    }
  }

  if (alreadyOnRoute && tab.status === 'complete' && await pingContentScript(tab.id)) {
    await chrome.tabs.update(tab.id, { active: true });
    const runResp = await chrome.tabs.sendMessage(tab.id, {
      type: 'xb:fc-run-scan',
      selfHandle: handle,
      listType: step,
      scrollMode: targetScrollMode,
    });
    if (runResp && runResp.ok === false) {
      await chrome.storage.local.remove(FOLLOWER_SCAN_JOB_KEY);
      throw new Error(runResp.error || 'Could not start scan');
    }
    return { ok: true, job };
  }

  await chrome.tabs.update(tab.id, { url: targetUrl, active: true });
  return { ok: true, job };
}

async function handleFollowerScanFinished(message, sender) {
  const stored = await chrome.storage.local.get(FOLLOWER_SCAN_JOB_KEY);
  const job = stored?.[FOLLOWER_SCAN_JOB_KEY];

  if (job?.active
      && job.mode === 'full'
      && job.step === 'followers'
      && message?.complete === true
      && !message?.canceled) {
    const tabId = sender?.tab?.id || job.tabId;
    const nextJob = {
      ...job,
      step: 'following',
      tabId,
    };
    await chrome.storage.local.set({ [FOLLOWER_SCAN_JOB_KEY]: nextJob });
    if (tabId) {
      await chrome.tabs.update(tabId, {
        url: `https://x.com/${job.selfHandle}/following`,
        active: true,
      });
    }
    return { ok: true, nextStep: 'following' };
  }

  await chrome.storage.local.remove(FOLLOWER_SCAN_JOB_KEY);
  return { ok: true, done: true };
}

async function stopFollowerScan({ analyze = false } = {}) {
  const stored = await chrome.storage.local.get(FOLLOWER_SCAN_JOB_KEY);
  const job = stored?.[FOLLOWER_SCAN_JOB_KEY];
  await chrome.storage.local.remove(FOLLOWER_SCAN_JOB_KEY);

  if (job?.tabId) {
    try {
      await chrome.tabs.sendMessage(job.tabId, {
        type: 'xb:fc-abort-scan',
        reason: 'Scan stopped',
        analyze: Boolean(analyze),
      });
    } catch {
      // Tab may already be closed or navigated away.
    }
  }
  return { ok: true };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'xb:fc-detect-handle') {
    detectSelfHandleFromTabs()
      .then((selfHandle) => sendResponse({ ok: true, selfHandle }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Could not detect handle' }));
    return true;
  }

  if (message?.type === 'xb:fc-start-scan') {
    startFollowerScan({
      mode: message.mode,
      scrollMode: message.scrollMode,
      selfHandle: message.selfHandle,
    })
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Could not start scan' }));
    return true;
  }

  if (message?.type === 'xb:fc-scan-finished') {
    handleFollowerScanFinished(message, sender)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Could not finish scan' }));
    return true;
  }

  if (message?.type === 'xb:fc-stop-scan') {
    stopFollowerScan({ analyze: Boolean(message.analyze) })
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Could not stop scan' }));
    return true;
  }

  if (message?.type === 'xb:generate-reply') {
    generateReply(message.postText, message.toneId, message.nudge)
      .then((reply) => sendResponse({ ok: true, reply }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'LLM request failed' }));
    return true; // async response
  }

  if (message?.type === 'xb:generate-post') {
    generatePost(message.note, message.nudge)
      .then((post) => sendResponse({ ok: true, post }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'LLM request failed' }));
    return true; // async response
  }

  if (message?.type === 'xb:rewrite-reply') {
    rewriteReply(message.draft, message.postText, message.nudge)
      .then((reply) => sendResponse({ ok: true, reply }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'LLM request failed' }));
    return true; // async response
  }

  if (message?.type === 'xb:correct-reply') {
    correctReply(message.draft)
      .then((result) => sendResponse({ ok: true, reply: result.text, changed: result.changed }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Correction failed' }));
    return true; // async response
  }

  if (message?.type === 'xb:generate-voice') {
    generateVoice(message.samples)
      .then((voice) => sendResponse({ ok: true, voice }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Could not generate a voice' }));
    return true; // async response
  }

  if (message?.type === 'xb:recover-tabs') {
    recoverOpenTabs()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Recovery failed' }));
    return true;
  }

  if (message?.type === 'xb:llm-status') {
    checkLlmStatus()
      .then((result) => sendResponse({ ok: result.state === 'connected', state: result.state }))
      .catch(() => sendResponse({ ok: false, state: 'unreachable' }));
    return true;
  }

  if (message?.type === 'xb:llm-models') {
    const provider = resolveLlmProvider(message.provider);
    if (!provider) {
      sendResponse({ ok: false, error: 'Unknown LLM provider' });
      return false;
    }

    let baseUrl;
    if (provider.editableUrl) {
      const local = provider.id === 'local';
      baseUrl = normalizeLlmBaseUrl(message.baseUrl, {
        loopbackOnly: local,
        defaultScheme: local ? 'http' : 'https',
      });
      if (!baseUrl) {
        sendResponse({ ok: false, error: 'Invalid API URL' });
        return false;
      }
    }

    resolveLlmSettings({
      provider: provider.id,
      ...(baseUrl ? { baseUrl } : {}),
      apiKey: typeof message.apiKey === 'string' ? message.apiKey : undefined,
    })
      .then((settings) => fetchLlmModels(settings))
      .then((models) => sendResponse({ ok: true, models }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Could not fetch models' }));
    return true;
  }

  return false;
});
