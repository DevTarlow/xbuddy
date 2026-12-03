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
  getNudgeBar: () => nudgeBar,
  getDraftPrompt: () => draftPromptEl,
  setInsertText: (fn) => { insertTextIntoComposer = fn; },
  getPageToastText: () => pageToastEl?.textContent || '',
};
`;

function createContent() {
  const dom = createFakeDom();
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
    location: { href: 'https://example.com/not-x' },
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
