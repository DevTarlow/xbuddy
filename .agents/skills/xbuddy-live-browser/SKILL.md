---
name: xbuddy-live-browser
description: >-
  Debug and verify the unpacked X Buddy Chrome extension directly in the user's
  already-open, logged-in Chrome browser using the chrome-devtools MCP server.
  Use whenever testing UI, popup, service worker, or content-script changes on
  x.com or twitter.com, or when inspecting live X DOM selectors and extension state.
---

# X Buddy Live Browser Debugging

Attach directly to the user's running Chrome session where X/Twitter is already
logged in and X Buddy is loaded unpacked.

## Hard Rules

- **Never copy the user's Chrome profile** (`~/.config/google-chrome/...`) and
  **never launch a separate/headless Chrome instance** for X Buddy checks.
- **Never post, reply, like, repost, or modify the user's X account state**
  (for example clicking the X `Post` / `Reply` send buttons). Testing Magic
  Reply, Rewrite/Correct, and Draft Post stops at populating the composer and
  verifying the send button state.
- **Treat the `chrome-devtools` MCP as the primary browser interface** (not the
  built-in `browser` subagent, which runs in an isolated sandbox without the
  user's X login or unpacked extension).

## Preflight Check

1. Confirm `chrome-devtools` MCP tools (`list_pages`, `list_extensions`,
   `reload_extension`, `evaluate_script`, `list_console_messages`) are available.
   - If the `chrome-devtools` MCP tools are missing, tell the user to check
     `~/.gemini/config/mcp_config.json` and reload MCP servers / start a new
     conversation.
   - If extension tools (`list_extensions`, `reload_extension`) are missing,
     ensure `--categoryExtensions` is present in `mcp_config.json`.
2. Call `list_pages` to verify connection to the live Chrome window.
   - If it fails with `Could not find DevToolsActivePort` or connection refused,
     stop and ask the user to:
     1. Open `chrome://inspect/#remote-debugging` in their running Chrome.
     2. Ensure **Enable remote debugging** is checked.
     3. Click **Allow** on Chrome's connection approval prompt, then confirm so
        you can retry `list_pages`.

## Standard Verification Workflow

1. **Locate X Buddy and open tabs**
   - Call `list_extensions` and find the X Buddy extension ID (and its service
     worker target if active).
   - Call `list_pages` to find an existing `https://x.com/...` or
     `https://twitter.com/...` tab. Prefer inspecting an already-open X tab over
     opening unnecessary new tabs.

2. **Reload after code edits**
   - After editing extension files (`manifest.json`, `background.js`,
     `content.js`, `shared.js`, `page-metrics.js`, `popup.*`, `styles.css`),
     call `reload_extension` with X Buddy's extension ID.
   - Wait briefly or re-check `list_pages` / `list_extensions` so open-tab
     recovery (`ensureTabContent()`) reattaches the content scripts to the open
     X tab without a manual refresh (unless the tab has an unsent composer draft).

3. **Verify content scripts & page state on the live X tab**
   - Use `evaluate_script` with `pageId` to inspect X Buddy markers on
     `document.documentElement.dataset`:
     - `xbBuddy` (active version)
     - `xbBuddyLoaded` / `xbBuddyScheduled`
     - `xbBuddyRules` / `xbBuddyRulesEnabled`
   - Use `take_snapshot` (or `take_screenshot` for visual checks) to verify
     injected UI (`div.magic-reply-wrapper`, `div.draft-post-wrapper`,
     `.xb-glow-post`, `.xb-hidden-post`, `.xb-rule-glow-post`, `.xb-nudge-bar`).
   - Use `list_console_messages` with `pageId` to confirm no uncaught errors from
     either the page or content-script context.

4. **Verify service worker & popup**
   - Call `evaluate_script` with `serviceWorkerId` (omitting `pageId`) to
     inspect `background.js` state or `chrome.storage.local` if needed.
   - Use `trigger_extension_action` or open `chrome-extension://<id>/popup.html`
     with `new_page` (closing it afterward if opened just for testing) to inspect
     popup tabs, toggles, LLM status, or console errors.
