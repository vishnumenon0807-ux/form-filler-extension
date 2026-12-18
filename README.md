# Form Filler for Qwen

A Chrome extension that reads the form on the page you're looking at and writes answers with the Qwen model running in Ollama on your computer. Nothing is sent to any other server.

## Set it up

1. Unzip this folder somewhere you'll keep it. Chrome reads the extension from there each time it starts.
2. Open `chrome://extensions` (or `edge://extensions`), turn on Developer mode, press Load unpacked and choose the `extension` folder.
3. Start Ollama. The panel finds Qwen by itself, and you don't need to set `OLLAMA_ORIGINS`.
4. Click the Form Filler icon, or press Alt+Shift+F. Open Settings and fill in My details once.

## Gemini (optional)

Open Settings, get a free key from Google AI Studio (https://aistudio.google.com/apikey) and paste it in. Gemini models then appear in the list at the top of the panel, under your Qwen models. Pick one to use it. Flash models are listed first because they are usually free; Pro models usually aren't.

When Gemini is picked, the page text and your details go to Google, except your name, email, phone, registration number and links. Those are swapped for placeholders like [name] before sending and filled back in by the extension. Google may use free-tier requests to improve its products.

If the free limit runs out partway through a form, the rest is written by Qwen, as long as Ollama is running. The daily limit resets at midnight Pacific time, which is 1:30 pm in India (12:30 pm from March to November). Each written answer uses about 2 requests, more if Rewrite has to try again.

## Use it

Open a form and press "Read page and write answers". Answers appear in the panel and on the page. Edit them in either place, press Rewrite for a different version, or Undo all. You submit the form yourself.

Turn off "Put answers on the page as they're written" to check everything in the panel first.

## Rewrite

Every written answer is saved per question, in this browser only. When you press Rewrite, the new answer is compared with all the earlier ones for that question (up to 40). If it repeats one or is too close, it is thrown away and Qwen is asked again at a slightly higher temperature, up to 4 tries. If all 4 are repeats, your last answer stays. The arrows beside Rewrite ("2 of 5") go back to any earlier answer. To clear the history, use "Forget earlier answers" in Settings.

## Fast answers

On by default. Each written answer is one request instead of two (the model picks its own less common idea instead of listing ideas first), less of the page is sent, and with Gemini three answers are written at the same time and a Flash model is chosen. Each answer shows how many seconds it took. Turn it off when you want the most unusual answers and don't mind waiting.

## Temperature

The slider runs from 0 to 2 and applies to answers written in sentences. Temperature alone mostly changes wording and leaves the idea the same, so above Plain (0.3) Qwen first lists up to 8 ideas, from the most common to the least. One is picked at random from the less common part of the list, and the further up the slider, the rarer the part. Answers with stock phrases like "passionate about" get one more try. This adds a short extra step to each written answer. At 0.3 or below it is skipped. Names, dates and choices always use 0.1.

## What it leaves alone

- Passwords, one-time codes, card, bank and government ID numbers
- "I agree" boxes and file uploads
- Fields you can't see, which are often traps for bots
- Anything already filled in
- Pages that look like a graded quiz or exam

If a question needs a fact that isn't in My details, it is left blank and marked "Needs you". Answers Qwen worked out without support in your notes say "check this one".

## The code

| File | What it does |
|---|---|
| `extension/page.js` | Finds the questions on a page and types answers in |
| `extension/panel.js` | The side panel: runs each form from start to finish |
| `extension/lib/ollama.js` | Finds Ollama, picks the model, streams replies |
| `extension/lib/gemini.js` | Lists Gemini models, streams replies, spots the free limit |
| `extension/lib/private.js` | Swaps your details for placeholders before anything goes to Google |
| `extension/lib/prompts.js` | Sorts questions, builds prompts, checks replies |
| `extension/lib/history.js` | Saves earlier answers and spots repeats |
| `extension/lib/profile.js` | Matches questions to your saved details |
| `extension/lib/guard.js` | Spots graded tests |

Tests: `node --test test/unit.test.mjs`. For the browser test, stop Ollama first (the test uses the same port), then run `npm install` and `npx playwright install chromium` in `test`, and `node e2e.mjs`.

The font is Public Sans, under the licence in `extension/fonts`.
