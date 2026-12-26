<p align="center">
  <img src="icons/icon128.png" width="96" alt="X Buddy icon" />
</p>

<h1 align="center">X Buddy</h1>

<p align="center">Keyword highlights, count-based feed rules, negative filtering, local-first follower tracking, and AI reply and post drafts for X, powered by your choice of LLM.</p>

> **X Buddy is under active development.** It works, but it is rough around the edges and X changes their site a lot. Expect a broken selector now and then. If something stops working, open an issue and include what you see.

<p align="center">
  <img src="screenshot.png" width="340" alt="X Buddy popup showing positive and negative keyword lists and their toggles" />
</p>

<p align="center"><em>The popup, with positive and negative keyword lists.</em></p>

## What it does

- **Keyword glow.** Add words you care about and matching posts in your timeline glow in the color you pick (green by default). Useful when you want to spot a topic without reading every post.
- **Negative keywords.** Add words you never want to see and matching posts are hidden from the timeline. Turn the whole list off whenever you want it back.
- **Feed rules.** Highlight or hide posts by the author's follower count, following count, following-to-followers ratio (`%`), relationship with your account (**Follows you** / **You follow**), or by a post's comments, likes, or reposts. Count rules use fewer than, more than, or an inclusive between range; ratio rules support under, over, between, and outside (plus 1:1 / 1:2 / 1:5 / 1:10 presets and an optional minimum follower count). For example, hide posts from accounts that already follow you, hide accounts following under 50% of their followers, or hide accounts outside an 80%–120% (1:1) band.
- **Toggles.** A master switch pauses everything without losing your settings, and separate switches control positive highlighting, negative filtering, and feed rules.
- **List controls.** Search either list, page through long lists, and clear a list in one click. Duplicate and over-long keywords are rejected with feedback.
- **Glow color.** Pick any highlight color right next to **Highlight Words** on the **Feed** tab instead of the default green.
- **Backup.** Export keywords, toggles, glow color, feed rules, reply length, persona, style toggles, favorite emojis, anti-slop rules, post and reply examples, custom tones, tone instructions, and LLM settings to a JSON file, and import them on another browser.
- **Right-click capture.** Select a word or hashtag on X and add it to either list from the context menu, with a toast confirming the add.
- **Follower Checker.** Scan your own Followers and Following lists right in your browser to see who unfollowed you, who does not follow you back, and which VIP accounts to ignore. Everything stays in Chrome's local storage, and X Buddy never follows or unfollows anyone for you.
- **Your voice.** A short Persona plus style toggles (casing, emojis, hashtags, exclamation marks) is added to Magic Reply, Rewrite my draft, and every drafted post. Correct my draft is the exception: it uses a fixed correction prompt so it cannot restyle your text. The built-in starter is generic and human: short replies, one specific detail, warm and honest, and no hashtags, em dashes, corporate buzzwords, or AI filler. It does not assume a niche or invent details about you. Post and Reply Examples are optional style references sent as few-shot turns and start empty, so a fresh install never reuses someone else's sample posts. **Generate Voice from My Tweets** fills your Persona and toggles from your own writing. **Favorite Emojis** saves the emojis you use most, so a generated reply or post can use one when the context fits, without forcing one into every draft. An optional Advanced rules block adds anti-slop guidance; dashes, Markdown, and (when off) hashtags are cleaned in code.
- **Magic Reply with tones.** Open a reply, pick a tone (Generic, Agree, Connect, Disagree, Funny, Informative, Share Tip, Encourage, or Curious), and your model writes a draft straight into the composer. Already typed something? Choose **Rewrite my draft** to polish it in your voice, or **Correct my draft** to fix spelling and grammar without changing your wording (both are dimmed when the box is empty). Add your own tones, hide ones you do not use, and steer a draft with **Retry**, **Shorter**, **More casual**, **Ask a question**, or **↩ Undo** after it lands. A Reply Length slider keeps drafts short, lets them run longer, or hands the length choice to the model. You can edit the draft before posting; the nudge pills close when you start typing, so a pill will not overwrite your edit.
- **Draft Post.** In the home or profile compose box, or the compose window, type a rough idea and click **✨ Draft Post**. Your model rewrites it into one post in your voice. Edit it, then post; it never posts for you.
- **Your LLM, your choice.** Pick OpenAI, Anthropic, Google Gemini, xAI, DeepSeek, Mistral, Groq, OpenRouter, Together AI, Fireworks AI, any other OpenAI-compatible endpoint, or a server on this machine. Paste your own API key, fetch the model list, and tune temperature, max reply tokens, timeout, and thinking.
- **Keys stay local.** No accounts and no tracking. API keys live in Chrome's local storage, are never exported, and are sent only to the provider you pick. Choose **Local** and your keywords, posts, and reply notes never leave this machine; with a hosted provider, they go to that provider's API.

## What you need

- Chrome 111 or newer (tested on Chrome 156)
- An API key from one of the supported providers, or a local OpenAI-compatible server. You only need one.
- A model name. Click **Fetch Models** on the **Setup** tab to list what your provider offers, or type the exact name.

The model is not bundled. With a hosted provider you pay that provider directly; with a local server you run it yourself.

### Starting a local server

With llama.cpp:

```bash
llama-server -m path/to/your-model.gguf --port 8080
```

With LM Studio, start the local server and load the model there. Use the port LM Studio shows (usually `1234`) as the Server URL.

With Ollama, run `ollama serve` and use `http://localhost:11434` as the Server URL.

A local server must be on `localhost` or `127.0.0.1`. For a remote OpenAI-compatible endpoint, choose **OpenAI-compatible (custom)** and use an `https://` URL.

## Install

X Buddy is not on the Chrome Web Store yet, so you load it unpacked.

1. Open `chrome://extensions`
2. Turn on **Developer mode** in the top right
3. Click **Load unpacked**
4. Pick the `x-buddy` folder
5. Open `https://x.com`

Pin the extension to your toolbar so the popup is easy to reach. If the popup shows a **Grant access** banner, click it once and allow access to x.com and twitter.com; Chrome may have withheld site access for the unpacked extension.

### Open tabs stay covered

Chrome only runs the extension's page script when a page loads. If X was already open when Chrome or the extension started, X Buddy now checks the tab, attaches itself, and brings the features back without a refresh. After an extension update it refreshes stale tabs automatically. A tab with an unsent draft is left alone so the draft is not lost; finish or clear the draft, then switch away and back, or refresh when you are ready.

If the popup shows a **Grant access** banner, Chrome has withheld X Buddy's site access. Click **Grant access** and allow x.com and twitter.com. You can also set **Site access** to **On all sites** for X Buddy at `chrome://extensions`; with **On click**, the tab stays inactive until you click the icon and refresh.

## Use it

### Highlight keywords

1. Click the X Buddy icon
2. Type a keyword and press **Add**
3. Matching posts glow in your chosen color as you scroll

Posts already on the page update too, so you do not need to reload.

### Hide posts you do not want

1. Click the X Buddy icon
2. Under **Muted Words**, type a word and press **Add**
3. Posts matching that word disappear from the timeline

The helper text under the section says it plainly: **Posts matching these words are hidden from your feed.** Negative filtering is on by default; an empty list hides nothing. Remove the word, or flip the negative toggle off, and the posts come back.

Both lists match whole words, case-insensitively, so `ai` will not match `rain`. Hashtag and punctuation keywords such as `#AI` and `C++` work too. Negative matching looks at the post body, not the author's name or handle.

When a list has items, it shows its own filter box, five-item pages, and a **Clear All** button. Search is case-insensitive, Clear All asks for a second click to confirm, keywords are capped at 100 characters, and duplicates are rejected regardless of case.

### Highlight or hide posts by counts, ratio, or relationship

1. Click the X Buddy icon
2. Under **Feed Rules**, choose **Hide** or **Highlight**
3. Pick a metric: **Followers**, **Following**, **Following / Followers %**, **Follows you**, **You follow**, **Comments**, **Likes**, or **Reposts**
4. For counts, choose **fewer than**, **more than**, or **between**, and type a whole number or shorthand such as `1k` or `2.5m` (for **between**, enter a **Min** and a **Max**). For **Following / Followers %**, choose **under**, **over**, **between**, or **outside**, or click a quick preset (`1:1 (±20%)`, `1:1 (100%)`, `1:2 (50%)`, `1:5 (20%)`, `1:10 (10%)`), and optionally set **Min followers** so small accounts are skipped. For **Follows you** or **You follow**, pick **Yes** or **No**. A live preview shows the exact rule
5. Click **Add Rule**

Rules apply as you scroll and to posts already on the page. Add up to 20. A hide rule wins over a highlight rule, and rules are independent of the keyword lists: the Feed Rules toggle and the master toggle turn them off without deleting them.

Comments are the replies X shows under a post. `fewer than`/`under`, `more than`/`over`, and `outside` are strict: `fewer than 1,000` does not match exactly 1,000, and `outside 80%–120%` does not match exactly 80% or 120%. `between` includes both ends, so `between 1,000 and 5,000` matches both 1,000 and 5,000. Thresholds compare the count X has loaded for the post; the rounded number shown on the post is only a fallback. Reposts are judged by the account whose post is shown (the original author), and image-only posts are still checked.

**Following / Followers %** computes `(following / followers) * 100`, where `100%` is a 1:1 ratio and `50%` means the account follows half as many people as follow them. Accounts with 0 followers (or missing counts) are left alone, while an account with 0 following and >0 followers evaluates as `0%`. Setting **Min followers** (for example `500` or `1k`) limits the ratio rule to accounts with at least that many followers.

X does not display follower or following counts on posts in the timeline, so the extension reads them from the post data X already loaded on the page. If X does not expose a count for a post, that rule leaves the post alone. Comments, likes, and reposts fall back to the counts visible on the page if the post data is unavailable.

<p align="center">
  <img src="feed-rules.png" width="340" alt="X Buddy Feed Rules section with a hide rule for posts with more than 50 comments" />
</p>

<p align="center"><em>Feed Rules: choose an action, a metric, a comparison, and a count.</em></p>

### Pause everything

The toggle next to the X Buddy title is the master switch. Turning it off removes highlighting, hidden posts, Magic Reply buttons, Draft Post buttons, and profile badges, and stops any active follower scan without deleting your settings. Turn it back on to restore them.

### Pick a glow color

1. Click the X Buddy icon (**Feed** tab)
2. Click the color swatch next to **Highlight Words** and pick any color (it saves automatically)

Matching posts use the new color immediately, and the choice survives reloads.

### Back up your settings

1. Click the X Buddy icon and switch to the **Setup** tab
2. Click **Export All** to download `xbuddy-config.json`
3. On another browser, click **Import** and pick that file (if you already have settings saved, confirm **Replace settings**)

Chrome closes the toolbar popup when a file picker opens, so **Import** first opens this page in a tab. That tab shows a banner with a **Choose file** button and highlights the Import button; click either one to choose your file. The same handoff happens for **Import .md/.txt** on the **Voice & AI** tab.

A full config restore replaces the current keyword lists, toggles, glow color, feed rules, reply length, Persona, style toggles, favorite emojis, anti-slop rules, post and reply examples, custom tones, and tone instructions, and updates the non-secret LLM settings (provider, API URL, model, and generation options). A custom tone whose name matches a built-in tone is folded into that built-in instead of producing a duplicate button. **API keys are never included in exports or imports.** Older files that contain only `positive` and/or `negative` arrays are merged into the current lists instead of replacing them. Version 5 configs still import: their `voice` value becomes your Persona, the rest of your voice settings are left alone, and custom tones already on this browser are kept. Version 6 files import everything except the favorite emoji list, which is left as it is on this browser; version 7 files include it. Version 8 files add the selected LLM provider; an older file maps its API URL to Local (localhost) or Custom (anything else).

### Add a keyword from the page

1. Select a word or phrase on X
2. Right-click and choose **Highlight "..." on X** or **Hide posts with "..." on X**
3. A toast confirms the add, and the popup list updates

Right-clicking a hashtag selects it for you. A leading `#` is stripped, so adding `#AI` stores `AI` and matches both hashtag and plain mentions. If the word is already in that list, a toast says so instead of adding it twice.

### Check followers, non-mutuals, and unfollows

1. Click the X Buddy icon and switch to the **Followers** tab (or click **Expand ↗** to open it in a full browser tab)
2. Your `@handle` is detected automatically from an open logged-in X tab, or you can type it and click **Save**
3. Pick **Auto-scroll (human pace)** (2.2 to 4.5 second randomized scroll delays with periodic pauses and a **Stop** button) or **Manual scroll** (scroll to the bottom to save your first baseline; on future checks you can click **Stop & Analyze** at any point to check recent changes without re-scanning the entire list)
4. Click **Scan Following**, **Scan Followers**, or **Full Sync**

Everything stays local and read-only. Scans read the user cards X renders on your `x.com/<handle>/followers` and `x.com/<handle>/following` pages and save snapshots in Chrome's local storage. There is no external server, no X API key, and no automated unfollow or follow button. Each row links straight to `https://x.com/<handle>` so you can review accounts yourself.

To avoid false unfollow alerts, **Scan Followers** always opens `/followers` (all followers) and ignores `/verified_followers`. If you click **Cancel**, leave the page, or X shows a rate-limit or retry prompt, the interrupted scan is thrown away and your history stays untouched. When you use **Manual scroll** after an initial baseline scan and click **Stop & Analyze** partway down, X Buddy merges newly captured recent accounts and only checks for drop-offs within the recent range you actually scrolled — leaving older accounts below where you stopped untouched.

Use the search box to filter by name or `@handle`, and switch between the three sub-tabs:
- **Unfollowed** lists people who stopped following you between complete Followers scans, newest first, with a **Dismiss** button.
- **Not Back** lists accounts you follow that do not follow you back, sorted by **Following longest** or **Alphabetical**. Click **Whitelist** to move creators or news accounts to VIPs, or click **×** after you manually unfollow someone on X to clear them right away.
- **VIPs** holds your whitelisted accounts (you can also add any `@handle` by hand) with a one-click **Remove** button.

When you visit a user's profile on X, X Buddy also shows a small cached badge next to their name (**Unfollowed you**, **Not following back**, or **Whitelisted**) without making any extra requests.

### Choose your AI provider

1. Click the X Buddy icon and switch to the **Setup** tab (or click **Set up AI** / the status pill in the top-right header)
2. Pick a provider under **AI Provider**. **Local** and **OpenAI-compatible (custom)** let you edit the API URL; hosted providers handle the URL automatically
3. Paste your API key. Hosted providers require one; a local server usually does not
4. Click **Fetch Models** and pick from the dropdown list (the first one is filled in when the field is empty), or type the model name yourself
5. Optionally open **Advanced AI tuning** to adjust **Creativity (0–2)**, **Max response length (tokens)**, **Timeout (seconds)**, and **Skip internal reasoning** (local only)
6. Click **Save AI Settings**

The status pill next to the title shows whether the saved provider and model are ready: **Ready**, **Needs API key**, **Needs model**, **Invalid key**, or **Can't connect**. Clicking it jumps straight to AI setup. Magic Reply and Draft Post use the saved settings immediately; you do not need to reload the extension or x.com.

Hosted providers use their fixed API URL. For **OpenAI-compatible (custom)**, enter an `https://` URL (a `localhost` URL may use `http://`); `/v1` is added for you. Some servers do not expose `/v1/models`, so **Fetch Models** can fail; type the model name and click **Save LLM Settings** anyway. The suggested model for a hosted provider is a starting point and can go stale: if a request says the model was not found, click **Fetch Models**. API keys are stored in Chrome's local storage, sent only to the selected provider, and never included in exports.

<p align="center">
  <img src="llm-settings.png" width="340" alt="X Buddy Settings showing the LLM provider dropdown, API URL, masked API key, model, and generation options" />
</p>

<p align="center"><em>Settings → LLM Provider: pick a provider, paste a key, and choose a model.</em></p>

### Draft a reply

1. Open a post's reply dialog, or open the post detail page
2. Click **✨ Magic Reply** next to the send button
3. Choose a tone: **Generic**, **Agree**, **Connect**, **Disagree**, **Funny**, **Informative**, **Share Tip**, **Encourage**, or **Curious**, or choose **Rewrite my draft** to polish a reply you already typed, or **Correct my draft** to fix only its spelling and grammar
4. Wait a moment while your model writes
5. Edit the draft if you want, then post it

The reply goes into the composer, not straight to X. You always get the final say. Replies stay warm and on the poster's side. The one exception is **Disagree**, which offers a friendly counterpoint.

**Rewrite my draft** is for a reply you already wrote. It rewrites your text in your voice instead of answering the post from scratch, keeping your point, facts, opinion, and tone. It does not apply Reply Length; use **Shorter** or **More casual** on the nudge pills if you want it tighter. If the composer is empty, the button says **Write a draft first** and sends no request. On a small model with a short context window, a very long post is shortened as context so the request still fits; your draft keeps priority.

**Correct my draft** fixes spelling, typos, missing words, verb tense, apostrophes, and punctuation only. It keeps your exact wording, order, tone, casual lowercase style, fragments, emoji, hashtags, links, and @mentions. It does not apply the Persona, style toggles, Advanced rules, Reply Length, or Favorite Emojis, and it never adds a new thought or a closer. It does not show the nudge pills. If the draft is already correct, the button says **No fixes needed** and leaves the composer alone. If the model changes the draft too much, or adds or removes an emoji, X Buddy rejects the result and leaves your text untouched instead of replacing it. An empty composer says **Write a draft first**, and a draft over 4,000 characters is rejected before a request is sent.

**Connect** is for posts that invite people to connect or ask what you are building. It names the specific project or detail from the post, offers to connect, and asks one short question about that detail, without pitching or making up details about your work. The built-in instruction ends the reply with a question mark and uses plain punctuation. You can edit the draft to add your own project before posting.

### Draft a post

1. Open the compose box on the home timeline or a profile page, or open the compose window
2. Type a rough idea, a topic, or a note about what happened
3. Click **✨ Draft Post** next to the **Post** button
4. Wait a moment while your model rewrites the note into one post in your voice
5. Edit it, then post

Draft Post uses the same provider and model and the same **Persona** and rules as Magic Reply, plus your **Post Examples** for style. It replaces the text in the composer and never posts for you. It strips labels, surrounding quotes, code fences, stray Markdown, em/en dashes, and hashtags (when the style toggle is off). If the result is over 280 characters, X Buddy shows a warning; it never truncates your text, so you can edit it yourself. If the composer is empty, clicking **✨ Draft Post** opens a small prompt asking what you want to post about (and sends no request until you submit an idea). It creates one post, not a thread. If the home compose box is collapsed, click into it first so the button can appear. After a draft lands, the nudge pills let you retry it, shorten it, make it more casual, end it with a question, or undo without changing your settings.

### Set reply length

1. Click the X Buddy icon and switch to the **Voice & AI** tab
2. Under **Reply Length**, drag the slider between **Shorter** and **Auto**
3. The readout shows the current target, for example `Balanced · up to 2 sentences, 25 words max`

The setting applies to generated replies, including tone instructions you edit. **Rewrite my draft** keeps the length of your draft, **Correct my draft** keeps the draft as written, and Draft Post takes its length from your Persona and post cues. **Balanced** is the default because the shorter setting leaves no room for Connect or Informative replies. Shorter settings produce fewer words and fewer follow-up sentences. **Auto** is the far-right choice: it skips the fixed word and sentence caps and lets the model choose the length from the post. It is saved as soon as you release the slider and is included in Export All / Import.

### Set up your voice

1. Click the X Buddy icon and switch to the **Voice & AI** tab
2. Under **Your Writing Voice**, describe who you are and how you write. Keep it short; the built-in starter is a good base
3. Pick the style toggles: casing, emojis, hashtags, and exclamation marks (saved automatically)
4. Optionally add the emojis you use most under **Favorite Emojis**: paste one or several, then click **Add**
5. Click **Save Voice**. **Restore Defaults** puts the starter back

The built-in Persona is a starter you can keep or replace. It is deliberately generic: it writes like a real person talking to a peer, keeps replies short, reacts to one specific detail, and avoids hashtags, em dashes, corporate buzzwords, and generic openers. It does not name a role, project, or niche, and it tells the model not to invent personal details. The style toggles are a short instruction on top of the Persona. Hashtags set to Off are also removed from the final text, and dashes and Markdown are always cleaned in code. The Persona is added before every tone instruction and before Draft Post, so editing it changes every AI draft. **Correct my draft** is the one action that ignores the Persona, style toggles, and Advanced rules, because its only job is to fix errors.

**Favorite Emojis** are the emojis you reach for often. They save as soon as you add or remove one, so **Save Voice** is only for the Persona and style. When **Emojis** is Light or Expressive, a generated reply or Draft Post may use one of your favorites when the context genuinely fits, never because it is told to. Serious, sad, or purely informational drafts should get none. With **Emojis** set to Off, favorites are not sent to the model at all. Rewrite my draft and Correct my draft keep the emoji you already wrote, and **Restore Defaults** leaves your favorite list alone. The list holds up to 24 emojis; text that is not an emoji is rejected.

**Your Examples** are style references sent to the model as example turns, not facts to reuse. **Post Examples** are used only by Draft Post; **Reply Examples** are used only by Magic Reply. Both boxes start empty, and each placeholder shows the expected format. Separate examples with a line containing only `---`. Reply Examples use one `Post:` / `Reply:` pair per block, and blocks without both labels are skipped. Leave a box empty to skip that set. To protect small-context models, only six examples and about 2,400 characters of example text are sent, and long sets are trimmed to whole examples rather than cut mid-example. **Clear** empties the box back to the default.

**Learn Voice from My Posts** is the fast way to start: paste 5 to 10 of your own posts or replies, click **Generate Voice from My Tweets**, and your AI suggests a Writing Voice and style. Review the result, then click **Save Voice**. It needs a saved model, and the samples go to the provider you selected.

**Writing Rules (Advanced)** holds the longer rule text for power users. Turn **Avoid AI clichés and filler** off to send only your Writing Voice and style; formatting cleanup still runs. **Import .md/.txt** loads a rules file (frontmatter is removed), and **Restore Default** brings the starter rules back. Like **Import** on the **Setup** tab, it opens this page in a tab first; use the banner's **Choose file** button or the highlighted Import button to choose the file.

An old single Writing Voice is handled automatically: a saved unedited default upgrades to the new Persona and rules, and a hand-edited voice is kept as your Persona. An unedited saved rules set, example set, or tone instruction also upgrades, while anything you wrote yourself is kept. Review the result after upgrading and trim anything that no longer fits.

### Edit and add tone instructions

1. Click the X Buddy icon and switch to the **Voice & AI** tab
2. Under **Reply Tones**, choose the tone you want to edit
3. Change the tone instruction, then click **Save Tone**
4. Click **Restore Default** to put the built-in instruction back
5. Uncheck **Show in the Magic Reply menu** to hide the tone; at least one tone stays visible
6. To add a tone, expand **+ Add a Custom Tone**, enter a name and instruction, then click **Add Tone**. **Delete Tone** removes a custom tone (click twice to confirm) and switches the editor to **Generic** or the first visible built-in tone

Each tone's instruction is saved separately and added after your Persona and rules. The Magic Reply menu uses whatever instruction is saved for the tone you pick. The nine built-ins are **Generic**, **Agree**, **Connect**, **Disagree**, **Funny**, **Informative**, **Share Tip**, **Encourage**, and **Curious**. Built-in instructions keep the reply on the poster's side; only **Disagree** offers a different view, and it opens with a plain disagreement instead of softening into agreement. **Encourage** explicitly overrides the no-motivational-closer rule, so its short push forward is intentional. If you saved an old built-in prompt without editing it, it now loads as the short instruction. If the intro was lightly edited but the instruction at the end still matches a built-in, the old intro is dropped so the voice is not added twice. Prompts you wrote yourself are kept. Click **Restore Default** to reset any tone.

<p align="center">
  <img src="glow-and-reply-tones.png" width="340" alt="X Buddy Settings showing the glow color picker, tone instruction editor, and export/import controls" />
</p>

<p align="center"><em>Settings: glow color, tone instructions, and backup controls.</em></p>

## Troubleshooting

| What you see | What to try |
|---|---|
| `Failed — Could not reach ...` | For **Local**, make sure the server is running and **Settings → LLM Provider** points at the right URL and port. For a hosted provider, check your network and that the provider's API is reachable. Then reload the extension in `chrome://extensions` and refresh x.com. |
| `Background unavailable — reload the extension` | The extension was reloaded while the tab stayed open. Refresh x.com. |
| Popup says **Can't connect** | The provider did not answer at the saved API URL. For **Local**, start the server and check the URL and port on the **Setup** tab. For a hosted provider, check your network. If Magic Reply or Draft Post still works, the provider may not expose `/v1/models`, which the status check uses. |
| Popup says **Needs API key** | Click the status pill in the header (or open **Setup → AI Provider**), paste the API key for the selected provider, and click **Save AI Settings**. Hosted providers require a key. |
| Popup says **Needs model** | Click the status pill in the header (or open **Setup → AI Provider**), click **Fetch Models** and choose one, or type the model name, then click **Save AI Settings**. Magic Reply and Draft Post need a model. |
| Popup says **Invalid key** | The provider refused the saved key. Check it on the **Setup** tab, or switch providers to use a different saved key. Google reports a bad Gemini key as an HTTP 400, and X Buddy still calls that Invalid key. |
| `Failed — OpenAI rejected the API key` (or another provider) | The saved key for that provider is wrong or revoked. Paste a new one in **Settings → LLM Provider** and save. A local server that does not use a key can leave the field empty. |
| `Failed — LLM endpoint or model not found` | Check the API URL and model name. Click **Fetch Models** to see what the provider offers, or type the model name manually. A hosted provider's suggested model can go stale; Fetch Models lists the current ones. |
| `Failed — LLM returned HTTP 403 ...` | The key reached the provider but the request was denied. Common causes are an API that is not enabled for the key's project (Gemini), an exhausted quota, or a blocked region. The provider's message in the toast says which one. |
| `Failed — LLM request timed out ...` | Increase **Timeout (seconds)** in **Settings → LLM Provider**, or use a smaller model. |
| **Fetch Models** fails | Not every server exposes `/v1/models`. Check the API URL and key, or type the exact model name and click **Save LLM Settings** anyway. |
| No glow | Check that the keyword is in the positive list and the positive toggle is on. Keywords match whole words only, so `ai` will not match `rain`. If the glow is there but hard to see, open **Settings** and pick a brighter color. If X Buddy does nothing at all, check for a **Grant access** banner in the popup and allow site access. |
| X Buddy does nothing on a tab | Open the popup. If it shows **Grant access**, click it and allow x.com and twitter.com. You can also set **Site access** to **On all sites** for X Buddy at `chrome://extensions`; **On click** means the page stays inactive until you click the icon and refresh. |
| A post I want to read is hidden | Check the negative list and the negative toggle. A negative keyword wins over a positive glow. Remove the word, or turn negative filtering off, to bring the post back. |
| A negative keyword is not hiding anything | Check that the negative toggle is on. Matching is whole-word, so `crypto` does not match `cryptocurrency`; add the longer form as its own keyword. A post whose text has not fully loaded, or is still collapsed behind **Show more**, may only be evaluated once. |
| A feed rule does nothing | Check the **Feed Rules** toggle and the master toggle. `fewer than` and `more than` are strict; `between` includes both ends. Posts whose count X does not expose are left alone, and follower and following rules need the post data. A hide rule wins over a highlight rule. X Buddy reattaches to open tabs automatically; if a tab still looks stale after an extension update, refresh it. |
| Follower or following rules stopped working | X may have changed how it stores post data. Comments, likes, and reposts can still use the counts visible on the page; follower and following rules need the post data. Reload the extension and check for an update. |
| Replies are too long or too short | Move **Reply Length** in **Settings** left or right. It applies to generated replies, including custom tone instructions, and overrides sentence limits written into an instruction. **Auto** lets the model choose, so pick a fixed level if its choice is off. **Rewrite my draft** keeps your draft's length, and Draft Post ignores the slider; adjust **Your Persona** and **Post Examples** instead. |
| Magic Reply button is missing | Reload the extension in `chrome://extensions` and refresh x.com; the button sits next to the send button in reply dialogs and on post detail pages. If it is still missing, check that the master toggle is on and that the composer is open. Both the classic composer and X's newer textarea composer are supported. |
| Draft Post button is missing | Open the home or profile compose box first; the button appears once the composer is open. Reload the extension in `chrome://extensions` and refresh x.com if it is still missing. The newer layout's send button may be a plain `Post` button; Draft Post is still inserted before it. |
| Draft Post opens a prompt | When the compose box is empty, clicking **✨ Draft Post** opens a small box asking what you want to post about. Type a rough idea and press **Ctrl+Enter** (or **Cmd+Enter**) or click **✨ Draft Post**. |
| Rewrite my draft says **Write a draft first** | Type the reply you want polished in the composer before choosing the action. An empty composer is not sent to the model. |
| Correct my draft says **Write a draft first** | Type the reply you want checked in the composer before choosing the action. An empty composer is not sent to the model. |
| Correct my draft says **No fixes needed** | The model found no spelling, grammar, or punctuation errors, so the composer was left alone. This is not a failure. |
| `Failed — The model used its output budget on thinking ...` | The model spent its output budget on hidden reasoning and had no room for visible text. Gemini already gets **at least 2,048** output tokens because thinking counts against the cap; if this still appears, raise **Max reply tokens** in **Settings → LLM Provider** or pick a Flash or Lite model. |
| `Failed — The correction changed the draft too much` | The model rewrote instead of correcting, so X Buddy rejected it and left your text untouched. Try again, or use **Rewrite my draft** if you want a rewrite. |
| `Failed — Draft is too long to correct ...` | Correction is limited to 4,000 characters. Shorten the draft, or split it, then try again. |
| A Persona or style change did not apply | Click **Save Voice**. The next request uses it; no extension reload is needed. If it still looks unchanged, check the service worker console for a storage error. Correct my draft ignores the Persona and style by design. |
| Draft Post does not sound like my examples | Put a few of your own short posts in **Post Examples**, and keep **Your Persona** specific: who you are, how you sound, and the rules you care about. Remove rules that do not fit your writing. Very long voices can be truncated. |
| Replies or drafts sound generic | Edit **Your Persona** to describe you and your topics, and add a few of your own posts to **Post Examples** or **Reply Examples**. The built-in voice is a starter, not a fixed style. |
| My favorite emojis never appear | Check that **Emojis** under **Your Persona** is Light or Expressive, not Off, and that the list is not empty. Favorites are a preference, not a rule: the model uses one only when it fits the context, so serious, sad, and informational drafts may get none. A small model may ignore the list; retry or add the emoji yourself. |
| **Generate Voice from My Tweets** fails | Choose a provider model in **Settings → LLM Provider** first. Small models sometimes return text that is not the requested JSON; click the button again, or fill the Persona by hand. |
| Hashtags still appear | Set **Hashtags** to **Off** in **Your Persona**. Cleanup removes hashtags from the final text when it is off. If the old text is still there, click **Magic Reply** or **Draft Post** again; cleanup runs on new drafts. |
| Nudge pills did not appear | They appear after a successful insert and dismiss when you click away, after about 30 seconds, when the composer closes, or when you start editing the draft. Generate the draft again to bring them back. |
| A custom tone is missing from the menu | Check **Show in the Magic Reply menu** under **Reply Tones**. At least one tone always stays visible. |
| Some of my examples are not sent | Only six examples and about 2,400 characters of example text are sent per set. Shorten the examples, or remove a few so the ones you want fit. |
| Tone menu does not open | Reload the extension at `chrome://extensions`; open X tabs reattach automatically. If the menu still does not appear, refresh x.com. The menu is injected next to the reply send button on the classic layout. |
| Right-click menu is missing | Reload the extension at `chrome://extensions`. Chrome creates the menus on install and startup, so a fresh reload or browser restart picks them up. |
| Features disappear after an extension update | X Buddy normally refreshes an open X tab to bring the new build in. A tab with an unsent draft is left alone; finish or clear the draft, then switch away and back, or refresh x.com. |
| Import says **Invalid config file** | Use a file created by **Export All**. Import accepts X Buddy version 1 through 8 configs, or older files with `positive` and/or `negative` arrays. |
| Import opened a new tab | Chrome closes the toolbar popup when a file picker opens, so Import opens this page in a tab. Click **Choose file** in the banner (or the highlighted Import button) to choose your file. |
| Follower Checker could not detect my `@handle` | Make sure a logged-in `x.com` tab is open, or type your `@handle` into the box on the **Followers** tab and click **Save**. |
| Follower scan aborted with a rate-limit or retry prompt | X throttled the scroll. Wait a few minutes before scanning again, or switch to **Manual scroll** so you can pace scrolling yourself and click **Save Scan** at the bottom. Partial scans are never saved to unfollow history. |
| Profile badge does not appear on X | Make sure the master switch is on and you have run at least one **Scan Following** (and **Scan Followers** for unfollow history). Badges come strictly from your cached local scans. |

## What's new in 1.9.2

- **Following / Followers % feed rules.** Filter or highlight posts by an account's following-to-followers ratio (`under`, `over`, `between`, and `outside`), with quick `1:1 (±20%)`, `1:1 (100%)`, `1:2 (50%)`, `1:5 (20%)`, and `1:10 (10%)` presets and an optional **Min followers** guard so small accounts are skipped.
- **2026 X Relay feed-rule metrics.** Feed rules now read follower, following, comment, like, and repost counts directly from X's 2026 Relay store (while keeping the classic fallback), hide standalone 2026 post rows cleanly without breaking multi-post threads, and no longer coerce missing counts to `0`.

## Status

X Buddy is an early build. What is done and what is next:

- [x] Keyword highlighting
- [x] Negative keyword filtering
- [x] Feed rules for follower, following, following/followers ratio (`%`), and engagement counts
- [x] Master, positive, negative, and feed-rule toggles
- [x] Keyword search, pagination, and clear-all controls
- [x] Configurable glow color
- [x] Full-config export/import
- [x] Right-click keyword capture
- [x] Magic Reply with any supported model
- [x] Rewrite my draft in the Magic Reply menu
- [x] Correct my draft for spelling and grammar only
- [x] Persona, style toggles, favorite emojis, and editable anti-slop rules
- [x] Post and reply examples as few-shot turns
- [x] Generate Voice from My Tweets
- [x] Nine built-in reply tones plus custom tones you can hide or delete
- [x] Nudge pills for retry, shorter, casual, and question
- [x] Draft Post with any supported model
- [x] Adjustable reply length
- [x] LLM provider picker with per-provider API keys, URL, model, and generation options
- [x] Local-first Follower Checker (unfollowed churn, non-mutuals, VIP whitelist, and profile badges)
- [x] Support X's 2026 web layout (composers, tweet text, feed rules, and Follower Checker)
- [ ] Chrome Web Store release

X rolled out a new web layout for logged-in users in 2026 that removed many classic `data-testid` attributes. X Buddy supports both the classic layout and the 2026 layout for keyword highlights, mutes, Magic Reply, Draft Post, and Follower Checker; follower and following counts on feed rules still depend on X exposing post data.

## Privacy

- The extension asks for `storage` so it can remember your keywords, `contextMenus` so you can right-click text to add it to a list, and `scripting` so it can reattach its page script to X tabs that were already open when the extension started or updated. `scripting` is used only on x.com and twitter.com.
- Feed rules read follower, following, comment, like, and repost counts from the post data X already loaded. They add no permissions and make no extra requests.
- Follower Checker scans run strictly on `x.com` / `twitter.com` in your browser tab, store snapshots only in `chrome.storage.local` under `xbuddy_follower_checker`, and never perform automated follow or unfollow actions.
- It can talk to `x.com`, `twitter.com`, the API host of the provider you select, and a local LLM server you configure (`localhost` or `127.0.0.1`). That is it.
- Your keyword lists, feed rules, reply length, Persona, style toggles, favorite emojis, anti-slop rules, post and reply examples, custom tones, tone instructions, and LLM settings live in Chrome's local storage. API keys are stored there in plain text and are excluded from exports. The voice settings, favorite emojis, and examples are included in exports.
- Posts, reply notes, reply drafts you rewrite or correct, your voice settings, and any samples you paste into **Generate Voice from My Tweets** are sent to the model provider you choose. With **Local**, that is a server on your own machine. Nothing is sent to us, and there is no analytics or remote code.

## License

MIT. See `LICENSE`.

X Buddy is an unofficial project and is not affiliated with X Corp.
