import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import {
  createFakeDom,
  createVmContext,
  makeEvent,
} from './helpers/fake-dom.js';

const sharedSource = readFileSync(new URL('../shared.js', import.meta.url), 'utf8');
const contentSource = readFileSync(new URL('../content.js', import.meta.url), 'utf8');

// content.js is a document script. Its startup IIFE exits immediately for a
// non-X URL, which lets these tests evaluate the file without booting the
// storage listeners, observer, or safety checks.
const EXPORTS = `
globalThis.__content = {
  showNudgeBar,
  removeNudgeBar,
  handleNudgeUndo,
  openDraftPrompt,
  findComposerEditor,
  findComposerContainer,
  getSendButton,
  getComposerMode,
  readComposerText,
  extractPostBodyText,
  insertTextIntoComposer,
  applyRuleResult,
  setFeedRules: (rules) => { feedRules = normalizeFeedRules(rules); },
  getNudgeBar: () => nudgeBar,
  getDraftPrompt: () => draftPromptEl,
  setInsertText: (fn) => { insertTextIntoComposer = fn; },
  getPageToastText: () => pageToastEl?.textContent || '',
};
`;

function createContent({ href = 'https://example.com/not-x' } = {}) {
  const dom = createFakeDom();
  const location = new URL(href);
  const chrome = {
    runtime: {
      onMessage: { addListener() {} },
      sendMessage: async () => ({}),
    },
    storage: {
      local: {
        get: async () => ({}),
        set: async () => {},
      },
      onChanged: { addListener() {} },
    },
  };

  const context = vm.createContext(createVmContext({
    ...dom.globals,
    chrome,
    setTimeout: dom.timers.setTimeout,
    clearTimeout: dom.timers.clearTimeout,
    setInterval: dom.timers.setInterval,
    clearInterval: dom.timers.clearInterval,
    location: {
      href: location.href,
      pathname: location.pathname,
      search: location.search,
    },
  }));

  vm.runInContext(sharedSource, context, { filename: 'shared.js' });
  vm.runInContext(`${contentSource}\n${EXPORTS}`, context, { filename: 'content.js' });

  return {
    context,
    content: context.__content,
    document: dom.document,
    timers: dom.timers,
  };
}

function makeComposer(document) {
  const container = document.createElement('div');
  const textarea = document.createElement('div');
  textarea.setAttribute('contenteditable', 'true');
  container.appendChild(textarea);
  document.body.appendChild(container);
  return { container, textarea };
}

test('the Undo pill restores the text from before the last AI draft', async () => {
  const env = createContent();
  const { container } = makeComposer(env.document);

  env.content.showNudgeBar(container, {
    mode: 'reply',
    toneId: 'generic',
    sourceText: 'Source post',
    previousText: 'My original draft',
  });

  const bar = env.content.getNudgeBar();
  assert.ok(bar, 'nudge bar should be mounted');
  const undo = bar.querySelector('[data-nudge="undo"]');
  assert.ok(undo, 'Undo pill should exist');
  assert.equal(undo.hidden, false, 'Undo should show when previousText is set');

  let restored = null;
  env.content.setInsertText(async (textarea, text) => {
    restored = { textarea, text };
    return true;
  });

  // Click the pill, not the handler, so the button wiring is covered too.
  undo.click();
  await new Promise((resolve) => setImmediate(resolve));

  assert.ok(restored, 'Undo should call the composer insert path');
  assert.equal(restored.text, 'My original draft');
  assert.equal(env.content.getNudgeBar(), null, 'Undo should dismiss the bar');
  assert.equal(env.document.body.querySelector('.xb-nudge-bar'), null);
  assert.equal(env.content.getPageToastText(), 'Restored previous text');
});

test('Undo stays hidden and does nothing when there is no previous text', async () => {
  const env = createContent();
  const { container } = makeComposer(env.document);

  env.content.showNudgeBar(container, {
    mode: 'post',
    sourceText: 'A rough note',
    previousText: '',
  });

  const bar = env.content.getNudgeBar();
  const undo = bar.querySelector('[data-nudge="undo"]');
  assert.equal(undo.hidden, true);

  let inserted = false;
  env.content.setInsertText(async () => {
    inserted = true;
    return true;
  });

  await env.content.handleNudgeUndo();

  assert.equal(inserted, false);
  assert.equal(env.content.getNudgeBar(), bar, 'the bar should stay when Undo is a no-op');
  env.content.removeNudgeBar();
});

test('the guided draft prompt closes on Escape and returns focus to the button', () => {
  const env = createContent();
  const button = env.document.createElement('button');
  const container = env.document.createElement('div');
  env.document.body.appendChild(button);

  env.content.openDraftPrompt(button, container);

  assert.ok(env.content.getDraftPrompt(), 'prompt should open');
  assert.ok(env.document.body.querySelector('.xb-draft-prompt'));
  assert.equal(env.document.activeElement, env.document.body.querySelector('.xb-draft-prompt-input'));

  env.document.dispatchEvent(makeEvent('keydown', { key: 'Escape' }));

  assert.equal(env.content.getDraftPrompt(), null);
  assert.equal(env.document.body.querySelector('.xb-draft-prompt'), null);
  assert.equal(env.document.activeElement, button, 'focus should return to the Draft Post button');
});

test('Escape inside the draft prompt input dismisses the same popover', () => {
  const env = createContent();
  const button = env.document.createElement('button');
  const container = env.document.createElement('div');
  env.document.body.appendChild(button);

  env.content.openDraftPrompt(button, container);
  const input = env.document.body.querySelector('.xb-draft-prompt-input');
  assert.ok(input);

  input.dispatchEvent(makeEvent('keydown', { key: 'Escape' }));

  assert.equal(env.content.getDraftPrompt(), null);
  assert.equal(env.document.body.querySelector('.xb-draft-prompt'), null);
  assert.equal(env.document.activeElement, button);
});

function makeTextareaComposer(document, { label = null, sendText = 'Reply' } = {}) {
  const container = document.createElement('form');
  const textarea = document.createElement('textarea');
  if (label) textarea.setAttribute('aria-label', label);
  container.appendChild(textarea);

  const send = document.createElement('button');
  send.textContent = sendText;
  container.appendChild(send);
  document.body.appendChild(container);

  return { container, textarea, send };
}

test('the new X textarea composer is detected and classified by its send button', () => {
  const env = createContent({ href: 'https://x.com/home' });

  const reply = makeTextareaComposer(env.document, {
    label: 'Post your reply',
    sendText: 'Reply',
  });
  assert.equal(env.content.findComposerEditor(reply.container), reply.textarea);
  assert.equal(env.content.findComposerContainer(reply.textarea), reply.container);
  assert.equal(env.content.getSendButton(reply.container), reply.send);
  assert.equal(env.content.getComposerMode(reply.container, { isDialog: true }), 'reply');

  const post = makeTextareaComposer(env.document, {
    label: "What's happening?",
    sendText: 'Post',
  });
  assert.equal(env.content.getComposerMode(post.container), 'post');
});

test('a localized textarea composer is found through its form send button', () => {
  const env = createContent({ href: 'https://x.com/home' });
  const { container, textarea, send } = makeTextareaComposer(env.document, { sendText: 'Reply' });

  assert.equal(env.content.findComposerEditor(container), textarea);
  assert.equal(env.content.getSendButton(container), send);
  assert.equal(env.content.getComposerMode(container, { isDialog: true }), 'reply');
});

test('readComposerText handles textarea values and legacy Draft text', () => {
  const env = createContent();
  const textarea = env.document.createElement('textarea');
  textarea.value = '  hello draft  ';
  assert.equal(env.content.readComposerText(textarea), 'hello draft');

  const editor = env.document.createElement('div');
  editor.setAttribute('contenteditable', 'true');
  const textNode = env.document.createElement('div');
  textNode.setAttribute('data-text', 'true');
  textNode.textContent = 'legacy draft';
  editor.appendChild(textNode);
  assert.equal(env.content.readComposerText(editor), 'legacy draft');
});

test('insertTextIntoComposer sets a textarea value and fires an input event', async () => {
  const env = createContent();
  const textarea = env.document.createElement('textarea');
  env.document.body.appendChild(textarea);
  let inputEvents = 0;
  textarea.addEventListener('input', () => { inputEvents += 1; });

  const pending = env.content.insertTextIntoComposer(textarea, 'hello there');
  await new Promise((resolve) => setImmediate(resolve));
  env.timers.runAll();

  assert.equal(await pending, true);
  assert.equal(textarea.value, 'hello there');
  assert.equal(inputEvents, 1);
});

test('extractPostBodyText reads the 2026 tweet body without a testid', () => {
  const env = createContent();
  const article = env.document.createElement('article');
  const body = env.document.createElement('div');
  body.setAttribute('dir', 'auto');
  body.className = 'whitespace-pre-wrap';
  body.textContent = 'New layout tweet';
  article.appendChild(body);

  const extracted = env.content.extractPostBodyText(article);
  assert.equal(extracted.text, 'New layout tweet');
  assert.equal(extracted.fromBody, true);
});

test('applyRuleResult evaluates followRatio rules, minFollowers, 0-follower guard, and hide precedence', () => {
  const env = createContent();
  const cell = env.document.createElement('div');
  cell.setAttribute('data-testid', 'cellInnerDiv');
  const article = env.document.createElement('article');
  cell.appendChild(article);
  env.document.body.appendChild(cell);

  env.content.setFeedRules([
    { metric: 'followRatio', op: 'between', threshold: 80, thresholdMax: 120, action: 'highlight' },
    { metric: 'followRatio', op: 'lt', threshold: 50, minFollowers: 500, action: 'hide' },
  ]);

  // 100 following / 10,000 followers (1%, >= 500 followers) -> hidden on cell
  env.content.applyRuleResult(article, { followers: 10000, following: 100 });
  assert.equal(cell.classList.contains('xb-rule-hidden-post'), true);
  assert.equal(article.classList.contains('xb-rule-glow-post'), false);

  // Small account below minFollowers (100 followers, 10 following = 10%) -> left alone
  env.content.applyRuleResult(article, { followers: 100, following: 10 });
  assert.equal(cell.classList.contains('xb-rule-hidden-post'), false);
  assert.equal(article.classList.contains('xb-rule-glow-post'), false);

  // 1:1 ratio (950 following / 1,000 followers = 95%) -> highlighted
  env.content.applyRuleResult(article, { followers: 1000, following: 950 });
  assert.equal(cell.classList.contains('xb-rule-hidden-post'), false);
  assert.equal(article.classList.contains('xb-rule-glow-post'), true);

  // 0 followers -> left alone
  env.content.applyRuleResult(article, { followers: 0, following: 50 });
  assert.equal(cell.classList.contains('xb-rule-hidden-post'), false);
  assert.equal(article.classList.contains('xb-rule-glow-post'), false);

  // Hide overrides highlight when both match
  env.content.setFeedRules([
    { metric: 'followRatio', op: 'gt', threshold: 0, action: 'highlight' },
    { metric: 'followRatio', op: 'outside', threshold: 80, thresholdMax: 120, action: 'hide' },
  ]);
  env.content.applyRuleResult(article, { followers: 1000, following: 200 });
  assert.equal(cell.classList.contains('xb-rule-hidden-post'), true);
  assert.equal(article.classList.contains('xb-rule-glow-post'), false);
});
