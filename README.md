# smthkeeb

A minimal, keyboard-first typing speed test that runs entirely in the browser. No build step, no dependencies, no backend: just HTML, CSS and vanilla JavaScript.

You type directly over the words, a caret glides along with you, and when the test ends you get a graph of your speed and mistakes for every second.

## Features

- **Two kinds of test**
  - **words**: type 10, 30 or 60 words.
  - **time**: type as many words as you can in 15, 30 or 60 seconds.
- **Type over the text.** There is no input box. Letters change color in place as you type, and the spaces between words are never highlighted.
- **Smooth caret** that glides from letter to letter.
- **Auto-scroll.** Long texts scroll by themselves when you reach the last visible line.
- **Fix your last word.** Press `Backspace` on an empty word to step back into the previous one, but never more than one word behind the furthest word you have reached.
- **Results screen** with WPM, accuracy, time, words and mode, plus a graph:
  - the grey line is your instant speed for each second,
  - the white line is your average speed up to that second,
  - a red **×** marks every second in which you made errors,
  - hover the graph to see exact numbers for any second.
- **Live readouts** (timer, WPM, accuracy) that you can show or hide.
- **Languages:** English and Romanian (Romanian is written without diacritics, so you only need a normal keyboard).
- **Settings are remembered** between visits (mode, durations, language and display options), stored in your browser's `localStorage`.
- **Personal bests and history.** Every finished test is saved, and the results screen shows a crown when you set a new personal best.
- **Stats page** with totals, a personal-best table, a chart of your recent speed and a list of past tests, all filterable by test type.
- **Sync between devices** by exporting and importing your data, either as a file or as a short code you can paste. Importing merges the histories instead of overwriting them.

## Using it

Open the page and start typing. The timer starts on your first keystroke.

| Key | Action |
| --- | --- |
| `Space` | Finish the current word and move to the next |
| `Backspace` | Delete a letter. On an empty word, go back to the previous word (one word at most) |
| `Esc` | Open or close the adjustments panel |
| `Alt` + `R` | Restart with a new set of words |

The adjustments panel (`Esc`, or the tab at the top right) lets you change the mode, the number of words or seconds, and the language. It also has options to show or hide the timer, live WPM, live accuracy and the keybind hints.

### How the numbers are calculated

- **WPM** is the standard measure: five correct keystrokes count as one word. Only correct keystrokes count.
- **Accuracy** is correct keystrokes divided by all keystrokes. A space counts as correct only if it ends a fully correct word, and backspaces are not counted.
- **Words** is the number of correctly typed words out of the words you finished.
- The graph is built from a log of every keystroke, so the last point of the white line equals your final WPM.

## Stats, history and syncing

### What is saved

Each finished test is stored in your browser as one small record: date, mode, length, language, WPM, accuracy, errors, correct words and time. The most recent 500 tests are kept. Personal bests are stored separately, so they are never lost when old tests drop off the list.

- A **personal best** is tracked for each combination of mode, length and language (for example "time 30s · english").
- A test only counts towards a personal best if its accuracy is at least **90%**, so a fast but sloppy run can't take the record. It is still saved in your history. You can change this with `MIN_PB_ACCURACY` at the top of `index.js`.
- Tests where nothing was typed correctly are not saved.

### The stats page

Click the bar-chart icon in the navbar. You get four summary cards (tests, time typed, average WPM and best WPM), a table of your personal bests, a chart of your last 50 tests (hover for details) and a list of your last 100 tests. The drop-down at the top filters the cards, chart and list to one type of test.

Opening the stats page abandons the test you were in, and closing it (`Esc` or the close button) starts a new one.

The stats page has its own link, `#stats` (for example `https://your-site/#stats`). Refreshing keeps you on it, you can bookmark it, and the browser's Back button closes it.

### Syncing between devices

The site has no server and no accounts, so everything is stored on the device you used. To move your data to another device, use the **data** section at the bottom of the adjustments panel (`Esc`):

| Button | What it does |
| --- | --- |
| **export** | Downloads all your data as a `.json` file |
| **import** | Reads a file you exported and merges it into this device |
| **copy code** | Puts your data in the box as a short text code (and copies it) |
| **apply code** | Merges the code in the box into this device |
| **clear** | Deletes the saved history and personal bests on this device (asks first) |

To copy your history from device A to device B, press **copy code** on A, send the code to yourself (a chat app or a note works fine), paste it into the box on B and press **apply code**. Files work the same way with **export** and **import**. To make both devices identical, do it once in the other direction too.

Importing is a **merge**, not a replacement:

- Each test has a unique id, so a test that is already on the device is never added twice. Importing the same file or code again is harmless.
- For personal bests, the better one wins.
- Imported data is checked before it is used. Anything invalid is skipped and the page tells you how many tests were skipped.
- Settings such as the mode and which items are shown are not synced, so each device keeps its own.

### Privacy

Nothing is sent anywhere. There are no accounts, no analytics and no network requests apart from loading the page, its word lists and the font. Your data lives in your browser's `localStorage` under the keys `smthkeeb-data` and `smthkeeb-settings`. Clearing your browser's site data deletes it, and private windows don't keep it, so export a copy if you care about your history.

Syncing that happens automatically in the background would need a server or a hosted database with logins, which this project deliberately doesn't have.

## Running it locally

The page loads its word lists with `fetch`, so it has to be served over HTTP. Opening `index.html` directly from disk (`file://`) will not work.

```sh
git clone <your-repo-url>
cd smthkeeb
python3 -m http.server 8000
```

Then open <http://localhost:8000>. Any static file server works (`npx serve`, VS Code Live Server, and so on).

### Hosting on GitHub Pages

Push the repo, then go to **Settings → Pages**, choose your main branch and the root folder, and save. Everything is static, so there is nothing to configure.

## Project structure

```
.
├── index.html            # page structure, results screen and adjustments panel
├── index.css             # theme and layout
├── index.js              # all of the logic (an ES module)
├── words/
│   ├── english_words.json
│   └── romanian_words.json
├── LICENSE
└── README.md
```

The page needs a browser that supports ES modules with top-level `await`, which every current version of Chrome, Edge, Firefox and Safari does. Text is set in [Share Tech Mono](https://fonts.google.com/specimen/Share+Tech+Mono), loaded from Google Fonts.

## Adding a language

1. Add a JSON file to `words/` containing a plain array of lowercase words, for example `words/german_words.json`. Plain letters are best, since each letter is typed and compared one at a time.
2. Register it in the `WORD_LISTS` object at the top of `index.js`:

   ```js
   const WORD_LISTS = {
   	english: new URL("./words/english_words.json", import.meta.url),
   	romanian: new URL("./words/romanian_words.json", import.meta.url),
   	german: new URL("./words/german_words.json", import.meta.url),
   };
   ```

3. Add a button for it in the language group of the adjustments panel in `index.html`:

   ```html
   <button class="option" data-language="german" type="button">german</button>
   ```

## Customizing the look

All colors are CSS variables at the top of `index.css` (`--background`, `--main`, `--text`, `--wrong` and so on), so changing the theme means editing a handful of values. Sizes use `vh` units, so the layout scales with the height of the window.

## Not done yet

- Zen mode (`Alt` + `Enter` is reserved for a virtual keyboard, `Alt` + `Z` for zen mode). The hints for them are shown but the features do not exist yet.
- The leaderboard, donate and about buttons in the navbar. They are hidden for now; remove the `hidden` attribute from them in `index.html` once they have pages.
- Automatic background sync (see the privacy note above for what it would need).

## License

This project is licensed under the **GNU General Public License v3.0**. See [LICENSE](LICENSE) for the full text.

In short: you are free to use, study, modify and share this software, but if you distribute it or a modified version, you must do so under the same license and make the source code available.