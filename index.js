// smthkeeb: typing test.

const WORD_LISTS = {
	english: new URL("./words/english_words.json", import.meta.url),
	romanian: new URL("./words/romanian_words.json", import.meta.url),
};
const DEFAULT_LANGUAGE = "english";
const DEFAULT_MODE = "words"; // "words" = type N words, "time" = as many words as you can
const DEFAULT_WORD_COUNT = 60;
const DEFAULT_SECONDS = 30;
const VISIBLE_LINES = 3; // keep in sync with .text-container / .text line-height in CSS
const TIMER_TICK_MS = 250;
const TYPING_IDLE_MS = 600; // the caret blinks again after this long without typing
const TIME_MODE_BATCH = 50; // time mode generates words in batches as you approach the end
const SVG_NS = "http://www.w3.org/2000/svg";
const SETTINGS_KEY = "smthkeeb-settings";
const DATA_KEY = "smthkeeb-data"; // saved runs and personal bests
const DATA_VERSION = 1;
const MAX_RUNS = 500; // oldest runs are dropped past this; personal bests are kept separately
const MIN_PB_ACCURACY = 90; // slower-but-sloppy runs can't set a personal best
const HISTORY_ROWS = 100;
const CHART_RUNS = 50;
const MAX_DATE = 4102444800000; // year 2100, upper bound when validating imported data

const $ = (selector) => document.querySelector(selector);
const content = $(".content");
const textEl = $("#text");
const input = $("#input");
const timerEl = $("#timer");
const liveWpmEl = $("#live-wpm");
const liveAccuracyEl = $("#live-accuracy");
const panel = $("#adjustments");
const textContainer = $(".text-container");

const caret = document.createElement("div");
caret.className = "caret";

const state = {
	language: DEFAULT_LANGUAGE,
	mode: DEFAULT_MODE,
	wordCount: DEFAULT_WORD_COUNT,
	seconds: DEFAULT_SECONDS,
	words: [],
	target: [], // words generated for the current test
	wordEls: [],
	index: 0, // word being typed
	maxIndex: 0, // furthest word reached; you can only step back one word from here
	typedWords: [], // what was typed in each submitted word, so it can be restored
	wordResults: [], // whether each submitted word was correct
	correct: 0,
	incorrect: 0,
	display: { timer: true, wpm: true, accuracy: true, keybinds: true }, // what to show on screen
	keysCorrect: 0, // running totals for the live wpm / accuracy readouts
	keysWrong: 0,
	data: emptyData(), // saved runs and personal bests
	statsOpen: false,
	statsFilter: "all",
	events: [], // every keystroke as {t: ms since start, ok}; the results graph is built from these
	typedLength: 0, // input length at the last input event, to spot new keystrokes
	result: null, // stats and per-second series of the finished test
	startTime: null,
	timerId: null,
	idleId: null,
	panelOpen: false,
};

const wordListCache = new Map();
const isFinished = () => content.classList.contains("finished");
const isTimeMode = () => state.mode === "time";

// ---------- Word lists ----------

async function loadWords(language) {
	if (!wordListCache.has(language)) {
		const response = await fetch(WORD_LISTS[language]);
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		wordListCache.set(language, await response.json());
	}
	return wordListCache.get(language);
}

async function selectLanguage(language) {
	try {
		state.words = await loadWords(language);
		state.language = language;
		return true;
	} catch (error) {
		console.error(`Could not load ${language} words:`, error);
		textEl.textContent = "couldn't load the word list";
		return false;
	}
}

// ---------- Rendering ----------

// Redraws one word letter by letter. Spaces are never wrapped in a span,
// so they can never be highlighted.
function paintWord(i, typed = "", submitted = false) {
	const target = state.target[i];
	const letters = [];
	for (let j = 0; j < Math.max(target.length, typed.length); j++) {
		const letter = document.createElement("span");
		letter.className = "letter";
		letter.textContent = j < target.length ? target[j] : typed[j];
		if (j >= typed.length) {
			if (submitted) letter.classList.add("missed"); // skipped by pressing space early
		} else if (j >= target.length) {
			letter.classList.add("extra");
		} else {
			letter.classList.add(typed[j] === target[j] ? "correct" : "wrong");
		}
		letters.push(letter);
	}
	state.wordEls[i].replaceChildren(...letters);
}

// Adds random words to the end of the text (before the caret element).
function appendWords(count) {
	for (let k = 0; k < count; k++) {
		const i = state.target.length;
		const word = document.createElement("span");
		word.className = "word";
		state.target.push(state.words[Math.floor(Math.random() * state.words.length)]);
		state.wordEls.push(word);
		paintWord(i);
		caret.before(...(i ? [" ", word] : [word]));
	}
}

// Moves the caret to the current letter and scrolls the text so the caret
// never sits on the last visible line.
function updateCaret({ glide = true } = {}) {
	const word = state.wordEls[state.index];
	if (!word) return;

	const typedLength = input.value.length;
	const atStart = typedLength === 0;
	const letters = word.children;
	const ref = letters[atStart ? 0 : Math.min(typedLength, letters.length) - 1];
	const x = ref.offsetLeft + (atStart ? 0 : ref.offsetWidth);
	const y = ref.offsetTop;

	const lineHeight = parseFloat(getComputedStyle(textEl).lineHeight);
	const line = Math.floor((y + ref.offsetHeight / 2) / lineHeight);
	const scrollLines = Math.max(0, line - (VISIBLE_LINES - 2));

	[caret, textEl].forEach((el) => el.classList.toggle("no-glide", !glide));
	caret.style.height = `${ref.offsetHeight}px`;
	caret.style.transform = `translate(${x}px, ${y}px)`;
	textEl.style.transform = `translateY(${-scrollLines * lineHeight}px)`;
	if (!glide) {
		void caret.offsetWidth; // flush styles so the jump isn't animated
		[caret, textEl].forEach((el) => el.classList.remove("no-glide"));
	}
}

function markTyping() {
	caret.classList.add("typing");
	clearTimeout(state.idleId);
	state.idleId = setTimeout(() => caret.classList.remove("typing"), TYPING_IDLE_MS);
}

// ---------- Timer and stats ----------

const pad = (n) => String(n).padStart(2, "0");

function formatElapsed(ms) {
	const seconds = Math.floor(ms / 1000);
	return seconds < 60 ? String(seconds) : `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`;
}

// Live readouts next to the timer, using the same formulas as the results screen.
function updateLiveStats(elapsedMs) {
	const total = state.keysCorrect + state.keysWrong;
	const wpm = (state.keysCorrect * WPM_PER_KEY_PER_SECOND) / (Math.max(elapsedMs, 1) / 1000);
	liveWpmEl.textContent = `${Math.round(wpm)} wpm`;
	liveAccuracyEl.textContent = `${total ? Math.round((state.keysCorrect / total) * 100) : 100}%`;
}

function onTick() {
	const elapsed = performance.now() - state.startTime;
	updateLiveStats(elapsed);
	if (isTimeMode()) {
		const remaining = state.seconds * 1000 - elapsed;
		if (remaining <= 0) return timeUp();
		timerEl.textContent = String(Math.ceil(remaining / 1000));
	} else {
		timerEl.textContent = formatElapsed(elapsed);
	}
}

function startTimer() {
	if (state.startTime !== null) return;
	state.startTime = performance.now();
	state.timerId = setInterval(onTick, TIMER_TICK_MS);
}

function resetTimer() {
	clearInterval(state.timerId);
	state.timerId = null;
	state.startTime = null;
	timerEl.textContent = isTimeMode() ? String(state.seconds) : "0";
	liveWpmEl.textContent = "0 wpm";
	liveAccuracyEl.textContent = "100%";
}

// ---------- Test lifecycle ----------

function newTest() {
	if (state.words.length === 0) return;
	state.target = [];
	state.wordEls = [];
	state.index = 0;
	state.maxIndex = 0;
	state.typedWords = [];
	state.wordResults = [];
	state.correct = 0;
	state.incorrect = 0;
	state.events = [];
	state.keysCorrect = 0;
	state.keysWrong = 0;
	state.typedLength = 0;

	textEl.replaceChildren(caret);
	appendWords(isTimeMode() ? TIME_MODE_BATCH : state.wordCount);

	resetTimer();
	content.classList.remove("finished");
	input.value = "";
	input.disabled = state.panelOpen || state.statsOpen;
	updateCaret({ glide: false });
}

// Standard WPM: 5 characters = 1 word, and only correct keystrokes count, so
// each correct key in a one-second window is worth 60 / 5 = 12 WPM.
const WPM_PER_KEY_PER_SECOND = 12;

// Turns the keystroke log into the final stats plus one data point per second:
//   instant = speed within that second, average = speed from the start up to it,
//   errors = wrong keystrokes in that second.
function buildResult(elapsedMs) {
	const seconds = Math.max(1, Math.ceil(elapsedMs / 1000));
	const series = Array.from({ length: seconds }, (_, i) => ({ t: i + 1, correct: 0, errors: 0 }));
	for (const { t, ok } of state.events) {
		if (t > elapsedMs) continue; // time mode: ignore keys after the clock ran out
		series[Math.min(Math.floor(t / 1000), seconds - 1)][ok ? "correct" : "errors"]++;
	}

	let correct = 0;
	let errors = 0;
	series.forEach((point, i) => {
		correct += point.correct;
		errors += point.errors;
		const windowSeconds = Math.max(0.5, Math.min(1, elapsedMs / 1000 - i)); // the last second may be partial
		const elapsedSeconds = Math.max(0.5, Math.min(i + 1, elapsedMs / 1000));
		point.instant = (point.correct * WPM_PER_KEY_PER_SECOND) / windowSeconds;
		point.average = (correct * WPM_PER_KEY_PER_SECOND) / elapsedSeconds;
	});

	return {
		series,
		errors,
		wpm: (correct * WPM_PER_KEY_PER_SECOND) / (Math.max(elapsedMs, 1) / 1000),
		accuracy: correct + errors ? (correct / (correct + errors)) * 100 : 0,
	};
}

function finishTest(elapsedMs = performance.now() - state.startTime) {
	resetTimer();
	state.result = buildResult(elapsedMs);
	const record = recordRun(elapsedMs);

	$("#result-wpm").textContent = state.result.wpm.toFixed(2);
	$("#result-accuracy").textContent = `${state.result.accuracy.toFixed(2)}%`;
	$("#result-time").textContent = `${(elapsedMs / 1000).toFixed(2)}s`;
	$("#result-words").textContent = `${state.correct}/${state.correct + state.incorrect}`;
	$("#result-mode").textContent = isTimeMode()
		? `time ${state.seconds}s`
		: `words ${state.wordCount}`;
	$("#result-pb").textContent = record ? describePb(record) : "";
	$("#result-pb").classList.toggle("new", Boolean(record?.isPb));
	$("#result-crown").classList.toggle("shown", Boolean(record?.isPb));

	content.classList.add("finished");
	input.disabled = true;
	drawGraph(); // needs the results screen to be visible to measure it
	// Don't focus the restart button: keys you are still typing (Space, Enter) would press it
	// and skip the results. Restart with the button or Alt+R instead.
}

// Time mode: the clock ran out.
function timeUp() {
	finishTest(state.seconds * 1000);
}

function submitWord(typed) {
	const isCorrect = typed === state.target[state.index];
	if (isCorrect) state.correct++;
	else state.incorrect++;
	state.typedWords[state.index] = typed;
	state.wordResults[state.index] = isCorrect;

	paintWord(state.index, typed, true);
	input.value = "";
	state.typedLength = 0;
	state.index++;
	state.maxIndex = Math.max(state.maxIndex, state.index);

	if (isTimeMode()) {
		if (state.target.length - state.index < TIME_MODE_BATCH / 2) appendWords(TIME_MODE_BATCH);
	} else if (state.index === state.wordCount) {
		return finishTest();
	}
	updateCaret();
}

// Logs each newly typed character as correct or not. Backspaces aren't logged.
// A space counts as correct only if it ends a fully correct word.
function recordKeystrokes(typed) {
	const t = performance.now() - state.startTime;
	const target = state.target[state.index];
	for (let j = state.typedLength; j < typed.length; j++) {
		const ok = typed[j] === " " ? typed.slice(0, j) === target : typed[j] === target[j];
		state.events.push({ t, ok });
		if (ok) state.keysCorrect++;
		else state.keysWrong++;
	}
	state.typedLength = typed.length;
}

// Backspace on an empty word steps back into the previous one, restoring what
// you typed there. Only one word back from the furthest word reached.
function canGoBack() {
	return state.index > 0 && state.index === state.maxIndex;
}

function goBackOneWord() {
	state.index--;
	if (state.wordResults[state.index]) state.correct--;
	else state.incorrect--;

	const typed = state.typedWords[state.index];
	input.value = typed;
	state.typedLength = typed.length;
	paintWord(state.index, typed); // not "submitted" any more, so skipped letters lose their marker
	updateCaret();
}

function handleInput() {
	if (state.target.length === 0 || isFinished()) return;
	startTimer();
	markTyping();

	const typed = input.value;
	recordKeystrokes(typed);
	if (typed.includes(" ")) {
		submitWord(typed.slice(0, -1));
		return;
	}

	paintWord(state.index, typed);
	const isLastWord = !isTimeMode() && state.index === state.wordCount - 1;
	if (isLastWord && typed === state.target[state.index]) {
		submitWord(typed); // finishing the last word doesn't need a trailing space
		return;
	}
	updateCaret();
}

// ---------- Results graph ----------

function svgEl(name, attributes = {}, text) {
	const node = document.createElementNS(SVG_NS, name);
	for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
	if (text !== undefined) node.textContent = text;
	return node;
}

// A smooth curve through the points (Catmull-Rom converted to cubic Béziers),
// kept inside [minY, maxY] so dips to zero don't undershoot the axis.
function smoothPath(points, minY, maxY) {
	if (points.length < 3) return `M${points.map((p) => p.join(",")).join("L")}`;
	const clamp = (y) => Math.min(maxY, Math.max(minY, y));
	let d = `M${points[0]}`;
	for (let i = 0; i < points.length - 1; i++) {
		const p0 = points[i - 1] ?? points[i];
		const p1 = points[i];
		const p2 = points[i + 1];
		const p3 = points[i + 2] ?? p2;
		const c1 = [p1[0] + (p2[0] - p0[0]) / 6, clamp(p1[1] + (p2[1] - p0[1]) / 6)];
		const c2 = [p2[0] - (p3[0] - p1[0]) / 6, clamp(p2[1] - (p3[1] - p1[1]) / 6)];
		d += `C${c1} ${c2} ${p2}`;
	}
	return d;
}

// Draws instant speed, average speed (left axis) and errors per second
// (right axis) as an inline SVG. The viewBox matches the container's pixel
// size, so text is never stretched.
function drawGraph() {
	const container = $("#graph");
	const width = container.clientWidth;
	const height = container.clientHeight;
	if (!width || !height || !state.result) return;

	const { series } = state.result;
	const em = parseFloat(getComputedStyle(container).fontSize);
	const pad = { left: em * 4.8, right: em * 4.6, top: em, bottom: em * 2 };
	const plotWidth = width - pad.left - pad.right;
	const plotHeight = height - pad.top - pad.bottom;

	const wpmTop = Math.max(40, Math.ceil(Math.max(...series.flatMap((p) => [p.instant, p.average])) / 40) * 40);
	const errorsTop = Math.max(4, Math.ceil(Math.max(...series.map((p) => p.errors)) / 4) * 4);
	const x = (t) => pad.left + ((t - 1) / Math.max(series.length - 1, 1)) * plotWidth;
	const y = (value, top) => pad.top + plotHeight * (1 - value / top);

	const svg = svgEl("svg", {
		viewBox: `0 0 ${width} ${height}`,
		role: "img",
		"aria-label": "instant speed, average speed and errors for each second of the test",
	});
	const label = (attributes, text) => svgEl("text", { class: "graph-label", ...attributes }, text);

	// gridlines, with the wpm scale on the left and the errors scale on the right
	for (let i = 0; i <= 4; i++) {
		const lineY = pad.top + (plotHeight * i) / 4;
		svg.append(
			svgEl("line", { class: "graph-grid", x1: pad.left, x2: width - pad.right, y1: lineY, y2: lineY }),
			label({ x: pad.left - em * 0.6, y: lineY, dy: "0.35em", "text-anchor": "end" }, (wpmTop * (4 - i)) / 4),
			label({ x: width - pad.right + em * 0.6, y: lineY, dy: "0.35em" }, (errorsTop * (4 - i)) / 4)
		);
	}

	// axis titles
	const middle = pad.top + plotHeight / 2;
	svg.append(
		label({ x: em * 0.9, y: middle, transform: `rotate(-90 ${em * 0.9} ${middle})`, "text-anchor": "middle" }, "words per minute"),
		label({ x: width - em * 0.9, y: middle, transform: `rotate(90 ${width - em * 0.9} ${middle})`, "text-anchor": "middle" }, "errors")
	);

	// seconds along the bottom
	const step = [1, 2, 5, 10, 15].find((s) => series.length / s <= 10) ?? 15;
	for (let t = step; t <= series.length; t += step) {
		svg.append(label({ x: x(t), y: height - em * 0.6, "text-anchor": "middle" }, t));
	}

	// speed lines, dots on the average line, and a red x for every second with errors
	const toPoints = (key) => series.map((p) => [x(p.t), y(p[key], wpmTop)]);
	const bounds = [pad.top, pad.top + plotHeight];
	svg.append(
		svgEl("path", { class: "graph-line instant", d: smoothPath(toPoints("instant"), ...bounds) }),
		svgEl("path", { class: "graph-line average", d: smoothPath(toPoints("average"), ...bounds) })
	);
	toPoints("average").forEach(([cx, cy]) => svg.append(svgEl("circle", { class: "graph-dot average", cx, cy, r: em * 0.2 })));
	const r = em * 0.3;
	series.filter((p) => p.errors > 0).forEach((p) =>
		svg.append(svgEl("path", {
			class: "graph-error",
			d: `M${-r},${-r}L${r},${r}M${-r},${r}L${r},${-r}`,
			transform: `translate(${x(p.t)} ${y(p.errors, errorsTop)})`,
		}))
	);

	attachHover(container, svg, {
		count: series.length,
		x: (i) => x(series[i].t),
		indexAt: (mouseX) => Math.round(((mouseX - pad.left) / plotWidth) * (series.length - 1)),
		top: pad.top,
		bottom: pad.top + plotHeight,
		width,
		em,
		rowsFor: (i) => [
			["tip-title", `second ${series[i].t}`],
			["tip-errors", `errors: ${series[i].errors}`],
			["tip-average", `average: ${Math.round(series[i].average)}`],
			["tip-instant", `instant: ${Math.round(series[i].instant)}`],
		],
	});
}

function el(tag, className, text) {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

// Adds a hover guide line and tooltip to a chart with `count` data points, then
// puts the svg in the container. indexAt() maps the mouse's x to a data index;
// rowsFor(i) returns the tooltip lines as [className, text].
function attachHover(container, svg, { count, x, indexAt, top, bottom, width, em, rowsFor }) {
	const guide = svgEl("line", { class: "graph-guide", y1: top, y2: bottom, visibility: "hidden" });
	const tooltip = el("div", "graph-tooltip");
	svg.append(guide);
	svg.addEventListener("mousemove", (event) => {
		const mouseX = event.clientX - svg.getBoundingClientRect().left;
		const i = Math.min(count - 1, Math.max(0, indexAt(mouseX)));
		guide.setAttribute("x1", x(i));
		guide.setAttribute("x2", x(i));
		guide.setAttribute("visibility", "visible");
		tooltip.replaceChildren(...rowsFor(i).map(([className, text]) => el("div", className, text)));
		tooltip.style.display = "block";
		tooltip.style.left = `${Math.min(x(i) + em, width - tooltip.offsetWidth - em)}px`;
		tooltip.style.top = `${top}px`;
	});
	svg.addEventListener("mouseleave", () => {
		guide.setAttribute("visibility", "hidden");
		tooltip.style.display = "none";
	});
	container.replaceChildren(svg, tooltip);
}

// ---------- Saved runs, personal bests and syncing ----------
// All of this lives in localStorage on the device. Syncing is manual: export or
// copy a code on one device, import or apply it on another. Importing MERGES the
// two histories (runs are matched by id), so nothing is lost and doing it twice is harmless.

function emptyData() {
	return { version: DATA_VERSION, runs: [], pbs: {} };
}

const categoryKey = (run) => `${run.mode}:${run.amount}:${run.language}`;

function categoryLabel(key) {
	const [mode, amount, language] = key.split(":");
	return `${mode === "time" ? `time ${amount}s` : `words ${amount}`} · ${language}`;
}

function compareCategories(a, b) {
	const [modeA, amountA, languageA] = a.split(":");
	const [modeB, amountB, languageB] = b.split(":");
	return (
		(modeA === modeB ? 0 : modeA === "time" ? -1 : 1) ||
		Number(amountA) - Number(amountB) ||
		languageA.localeCompare(languageB)
	);
}

const round2 = (n) => Math.round(n * 100) / 100;
const inRange = (n, min, max) => typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
const newId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

// Anything that comes from storage, a file or a pasted code is checked field by
// field before it is used, so bad data can't break the page.
function sanitizeRun(run) {
	if (!run || typeof run !== "object") return null;
	const { id, date, mode, amount, language, wpm, accuracy, duration, errors, words } = run;
	if (typeof id !== "string" || id.length === 0 || id.length > 64) return null;
	if (!["time", "words"].includes(mode)) return null;
	if (!Number.isInteger(amount) || amount < 1 || amount > 1000) return null;
	if (typeof language !== "string" || !/^[a-z]{2,20}$/.test(language)) return null;
	if (!inRange(date, 0, MAX_DATE) || !inRange(wpm, 0, 1000) || !inRange(accuracy, 0, 100)) return null;
	if (!inRange(duration, 0, 3600) || !inRange(errors, 0, 100000) || !inRange(words, 0, 100000)) return null;
	return {
		id, date: Math.round(date), mode, amount, language,
		wpm: round2(wpm), accuracy: round2(accuracy), duration: round2(duration),
		errors: Math.round(errors), words: Math.round(words),
	};
}

function sanitizePb(key, entry) {
	if (!/^(time|words):\d{1,4}:[a-z]{2,20}$/.test(key) || !entry || typeof entry !== "object") return null;
	const { wpm, accuracy, date, id } = entry;
	if (!inRange(wpm, 0, 1000) || !inRange(accuracy, 0, 100) || !inRange(date, 0, MAX_DATE)) return null;
	if (typeof id !== "string" || id.length > 64) return null;
	return { wpm: round2(wpm), accuracy: round2(accuracy), date: Math.round(date), id };
}

// Returns { data, rejected } or null if this isn't smthkeeb data at all.
function sanitizeData(raw) {
	if (!raw || typeof raw !== "object" || !Array.isArray(raw.runs)) return null;
	const runs = raw.runs.map(sanitizeRun);
	const pbs = {};
	if (raw.pbs && typeof raw.pbs === "object") {
		for (const [key, entry] of Object.entries(raw.pbs)) {
			const pb = sanitizePb(key, entry);
			if (pb) pbs[key] = pb;
		}
	}
	return {
		data: { version: DATA_VERSION, runs: runs.filter(Boolean), pbs },
		rejected: runs.filter((run) => !run).length,
	};
}

// Union of two histories: runs matched by id, best personal best per category.
function mergeData(a, b) {
	const byId = new Map();
	for (const run of [...a.runs, ...b.runs]) if (!byId.has(run.id)) byId.set(run.id, run);
	const runs = [...byId.values()].sort((x, y) => x.date - y.date).slice(-MAX_RUNS);

	const pbs = {};
	const consider = (key, entry) => {
		if (!pbs[key] || entry.wpm > pbs[key].wpm) pbs[key] = entry;
	};
	for (const source of [a.pbs, b.pbs]) {
		for (const [key, entry] of Object.entries(source)) consider(key, entry);
	}
	for (const run of runs) {
		if (run.accuracy >= MIN_PB_ACCURACY) {
			consider(categoryKey(run), { wpm: run.wpm, accuracy: run.accuracy, date: run.date, id: run.id });
		}
	}
	return { version: DATA_VERSION, runs, pbs };
}

function loadData() {
	try {
		const clean = sanitizeData(JSON.parse(localStorage.getItem(DATA_KEY)));
		if (clean) state.data = { ...clean.data, runs: clean.data.runs.slice(-MAX_RUNS) };
	} catch {
		// nothing saved yet, or it was corrupt: start empty
	}
}

function saveData() {
	try {
		localStorage.setItem(DATA_KEY, JSON.stringify(state.data));
	} catch {
		// storage unavailable: runs are kept for this visit only
	}
}

// Saves a finished test and works out whether it is a new personal best.
function recordRun(elapsedMs) {
	const { wpm, accuracy, errors } = state.result;
	if (wpm <= 0) return null; // nothing typed correctly, not worth keeping
	const run = {
		id: newId(),
		date: Date.now(),
		mode: state.mode,
		amount: isTimeMode() ? state.seconds : state.wordCount,
		language: state.language,
		wpm: round2(wpm),
		accuracy: round2(accuracy),
		duration: round2(elapsedMs / 1000),
		errors,
		words: state.correct,
	};
	const key = categoryKey(run);
	const previous = state.data.pbs[key] ?? null;
	const qualifies = run.accuracy >= MIN_PB_ACCURACY;
	const isPb = qualifies && (!previous || run.wpm > previous.wpm);

	state.data.runs = [...state.data.runs, run].slice(-MAX_RUNS);
	if (isPb) state.data.pbs[key] = { wpm: run.wpm, accuracy: run.accuracy, date: run.date, id: run.id };
	saveData();
	return { run, previous, qualifies, isPb };
}

function describePb({ run, previous, qualifies, isPb }) {
	if (isPb) return previous ? `new personal best (+${(run.wpm - previous.wpm).toFixed(2)})` : "new personal best";
	if (!qualifies) return `${MIN_PB_ACCURACY}% accuracy needed for a personal best`;
	return `personal best: ${previous.wpm.toFixed(2)}`;
}

// ---------- Sync: files and codes ----------

const bytesToBase64 = (bytes) => {
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
};
const base64ToBytes = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

async function transform(bytes, stream) {
	return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

// A sync code is the data as JSON, gzip-compressed when the browser can, then base64.
async function encodeSync(data) {
	const bytes = new TextEncoder().encode(JSON.stringify({ app: "smthkeeb", ...data }));
	if (typeof CompressionStream === "undefined") return `smthkeeb0:${bytesToBase64(bytes)}`;
	return `smthkeeb1:${bytesToBase64(await transform(bytes, new CompressionStream("gzip")))}`;
}

async function decodeSync(code) {
	const [prefix, payload] = code.replace(/\s+/g, "").split(":"); // chat apps like to wrap long lines
	if (!payload || !["smthkeeb0", "smthkeeb1"].includes(prefix)) throw new Error("not a sync code");
	let bytes = base64ToBytes(payload);
	if (prefix === "smthkeeb1") {
		if (typeof DecompressionStream === "undefined") throw new Error("this browser can't read compressed codes");
		bytes = await transform(bytes, new DecompressionStream("gzip"));
	}
	return JSON.parse(new TextDecoder().decode(bytes));
}

function exportFile() {
	const text = JSON.stringify({ app: "smthkeeb", ...state.data, exportedAt: Date.now() }, null, 1);
	const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
	const link = el("a");
	link.href = url;
	link.download = `smthkeeb-data-${new Date().toISOString().slice(0, 10)}.json`;
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Merges imported data into this device's data and returns a message for the user.
function importData(raw) {
	const clean = sanitizeData(raw);
	if (!clean) return "that isn't smthkeeb data";
	const known = new Set(state.data.runs.map((run) => run.id));
	state.data = mergeData(state.data, clean.data);
	saveData();
	if (state.statsOpen) renderStats();
	const added = state.data.runs.filter((run) => !known.has(run.id)).length;
	return `${added} new run${added === 1 ? "" : "s"} added${clean.rejected ? `, ${clean.rejected} skipped as invalid` : ""}`;
}

async function runDataAction(action) {
	const note = (text) => {
		$("#data-note").textContent = text;
	};
	const codeBox = $("#sync-code");
	try {
		if (action === "export") {
			exportFile();
			note(`exported ${state.data.runs.length} runs`);
		} else if (action === "import") {
			$("#import-file").click();
		} else if (action === "copy") {
			const code = await encodeSync(state.data);
			codeBox.value = code;
			codeBox.select();
			try {
				await navigator.clipboard.writeText(code);
				note("code copied. Paste it on your other device and press apply code.");
			} catch {
				note("code is in the box. Copy it, then paste it on your other device.");
			}
		} else if (action === "apply") {
			note(importData(await decodeSync(codeBox.value)));
		} else if (action === "clear" && confirm("Delete all saved runs and personal bests on this device?")) {
			state.data = emptyData();
			saveData();
			if (state.statsOpen) renderStats();
			note("history cleared");
		}
	} catch (error) {
		console.error(error);
		note("that code isn't valid, or this browser can't read it");
	}
}

// ---------- Stats screen ----------

const formatDate = (ms) =>
	new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const formatDay = (ms) => new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

function formatDuration(seconds) {
	const total = Math.round(seconds);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	if (hours) return `${hours}h ${pad(minutes)}m`;
	if (minutes) return `${minutes}m ${pad(total % 60)}s`;
	return `${total}s`;
}

// cells are [text, className?]
function statsRow(cells, className = "") {
	const row = el("div", `stats-row ${className}`.trim());
	cells.forEach(([text, cellClass]) => row.append(el("span", cellClass, text)));
	return row;
}

function renderStats() {
	const { runs, pbs } = state.data;
	const filter = $("#stats-filter");
	const keys = [...new Set([...runs.map(categoryKey), ...Object.keys(pbs)])].sort(compareCategories);
	if (state.statsFilter !== "all" && !keys.includes(state.statsFilter)) state.statsFilter = "all";
	filter.replaceChildren(new Option("all tests", "all"), ...keys.map((key) => new Option(categoryLabel(key), key)));
	filter.value = state.statsFilter;

	const matches = (key) => state.statsFilter === "all" || key === state.statsFilter;
	const shown = runs.filter((run) => matches(categoryKey(run)));
	const bests = Object.entries(pbs).filter(([key]) => matches(key));

	$("#stat-tests").textContent = shown.length;
	$("#stat-time").textContent = formatDuration(shown.reduce((sum, run) => sum + run.duration, 0));
	$("#stat-average").textContent = shown.length
		? (shown.reduce((sum, run) => sum + run.wpm, 0) / shown.length).toFixed(2)
		: "-";
	$("#stat-best").textContent = bests.length ? Math.max(...bests.map(([, pb]) => pb.wpm)).toFixed(2) : "-";

	const head = () => statsRow([["test"], ["wpm"], ["acc"], ["date"]], "head");
	const allBests = Object.entries(pbs).sort(([a], [b]) => compareCategories(a, b));
	$("#stats-pbs").replaceChildren(
		head(),
		...(allBests.length
			? allBests.map(([key, pb]) =>
					statsRow([[categoryLabel(key)], [pb.wpm.toFixed(2), "wpm"], [`${pb.accuracy.toFixed(1)}%`], [formatDay(pb.date)]])
			  )
			: [el("div", "stats-empty", "finish a test to set your first personal best")])
	);

	const recent = shown.slice(-HISTORY_ROWS).reverse();
	$("#stats-history").replaceChildren(
		head(),
		...(recent.length
			? recent.map((run) =>
					statsRow([[categoryLabel(categoryKey(run))], [run.wpm.toFixed(2), "wpm"], [`${run.accuracy.toFixed(1)}%`], [formatDate(run.date)]])
			  )
			: [el("div", "stats-empty", "no tests yet")])
	);

	drawProgressChart(shown.slice(-CHART_RUNS));
}

// Speed of the most recent tests, oldest to newest.
function drawProgressChart(runs) {
	const container = $("#stats-chart");
	const width = container.clientWidth;
	const height = container.clientHeight;
	if (!width || !height) return;
	if (runs.length < 2) {
		container.replaceChildren(el("div", "stats-empty", "finish at least two tests to see your progress"));
		return;
	}

	const em = parseFloat(getComputedStyle(container).fontSize);
	const margin = { left: em * 3.2, right: em * 1.2, top: em, bottom: em * 2 };
	const plotWidth = width - margin.left - margin.right;
	const plotHeight = height - margin.top - margin.bottom;
	const wpmTop = Math.max(40, Math.ceil(Math.max(...runs.map((run) => run.wpm)) / 40) * 40);
	const x = (i) => margin.left + (i / (runs.length - 1)) * plotWidth;
	const y = (wpm) => margin.top + plotHeight * (1 - wpm / wpmTop);

	const svg = svgEl("svg", {
		viewBox: `0 0 ${width} ${height}`,
		role: "img",
		"aria-label": "speed of your most recent tests, oldest to newest",
	});
	const label = (attributes, text) => svgEl("text", { class: "graph-label", ...attributes }, text);
	for (let i = 0; i <= 4; i++) {
		const lineY = margin.top + (plotHeight * i) / 4;
		svg.append(
			svgEl("line", { class: "graph-grid", x1: margin.left, x2: width - margin.right, y1: lineY, y2: lineY }),
			label({ x: margin.left - em * 0.6, y: lineY, dy: "0.35em", "text-anchor": "end" }, (wpmTop * (4 - i)) / 4)
		);
	}
	svg.append(
		label({ x: margin.left, y: height - em * 0.6 }, "older"),
		label({ x: width - margin.right, y: height - em * 0.6, "text-anchor": "end" }, "newer")
	);

	const points = runs.map((run, i) => [x(i), y(run.wpm)]);
	svg.append(svgEl("path", { class: "graph-line progress", d: smoothPath(points, margin.top, margin.top + plotHeight) }));
	points.forEach(([cx, cy]) => svg.append(svgEl("circle", { class: "graph-dot progress", cx, cy, r: em * 0.25 })));

	attachHover(container, svg, {
		count: runs.length,
		x,
		indexAt: (mouseX) => Math.round(((mouseX - margin.left) / plotWidth) * (runs.length - 1)),
		top: margin.top,
		bottom: margin.top + plotHeight,
		width,
		em,
		rowsFor: (i) => [
			["tip-title", formatDate(runs[i].date)],
			["tip-title", categoryLabel(categoryKey(runs[i]))],
			["tip-average", `wpm: ${runs[i].wpm.toFixed(2)}`],
			["tip-instant", `accuracy: ${runs[i].accuracy.toFixed(1)}%`],
		],
	});
}

// The stats page has its own address: the #stats fragment (e.g. yoursite/#stats).
// A fragment works on any static host, survives a refresh, can be bookmarked,
// and the browser's Back and Forward buttons open and close the page.
// Opening stats abandons the current test; closing it starts a fresh one.
const STATS_HASH = "#stats";

function showStats() {
	state.statsOpen = true;
	content.classList.add("stats-open");
	resetTimer();
	setPanelOpen(false); // also disables the input while stats are open
	renderStats();
}

// Makes the screen match the address. Safe to call any number of times.
function syncRoute() {
	const wantsStats = location.hash === STATS_HASH;
	if (wantsStats && !state.statsOpen) showStats();
	else if (!wantsStats && state.statsOpen) restart();
}

// Takes #stats out of the address. If we added that history entry, step back
// over it; if the page was opened straight on #stats, just rewrite the address.
function clearStatsRoute() {
	if (location.hash !== STATS_HASH) return;
	if (history.state?.stats) history.back();
	else history.replaceState(null, "", location.pathname + location.search);
}

function setStatsOpen(open) {
	if (open === state.statsOpen) return;
	if (open) {
		history.pushState({ stats: true }, "", STATS_HASH);
		syncRoute();
	} else if (history.state?.stats) {
		history.back(); // the popstate handler closes the page
	} else {
		clearStatsRoute();
		syncRoute();
	}
}

// ---------- Adjustments panel ----------

function setPanelOpen(open) {
	state.panelOpen = open;
	panel.classList.toggle("open", open);
	$("#adjustments-toggle").setAttribute("aria-expanded", String(open));
	input.disabled = open || isFinished() || state.statsOpen;
	if (!input.disabled) input.focus();
}

function syncOptions() {
	const select = (selector, isSelected) =>
		panel.querySelectorAll(selector).forEach((button) =>
			button.classList.toggle("selected", isSelected(button.dataset))
		);
	select("[data-mode]", (d) => d.mode === state.mode);
	select("[data-seconds]", (d) => Number(d.seconds) === state.seconds);
	select("[data-words]", (d) => Number(d.words) === state.wordCount);
	select("[data-language]", (d) => d.language === state.language);
	select("[data-toggle]", (d) => state.display[d.toggle]);
	panel.querySelectorAll("[data-for-mode]").forEach((group) => {
		group.hidden = group.dataset.forMode !== state.mode;
	});
}

function restart() {
	state.statsOpen = false;
	content.classList.remove("stats-open");
	clearStatsRoute();
	newTest();
	setPanelOpen(false);
}

// ---------- Settings ----------

function applyDisplay() {
	for (const [key, shown] of Object.entries(state.display)) {
		content.classList.toggle(`hide-${key}`, !shown);
	}
}

function saveSettings() {
	const { mode, seconds, wordCount, language, display } = state;
	try {
		localStorage.setItem(SETTINGS_KEY, JSON.stringify({ mode, seconds, wordCount, language, display }));
	} catch {
		// storage unavailable (private mode, blocked): settings just won't persist
	}
}

function loadSettings() {
	try {
		const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY)) ?? {};
		if (["time", "words"].includes(saved.mode)) state.mode = saved.mode;
		if ([15, 30, 60].includes(saved.seconds)) state.seconds = saved.seconds;
		if ([10, 30, 60].includes(saved.wordCount)) state.wordCount = saved.wordCount;
		if (Object.hasOwn(WORD_LISTS, saved.language)) state.language = saved.language;
		for (const key of Object.keys(state.display)) {
			if (typeof saved.display?.[key] === "boolean") state.display[key] = saved.display[key];
		}
	} catch {
		// nothing saved yet, or it was corrupt: keep the defaults
	}
}

// ---------- Wiring ----------

input.addEventListener("input", handleInput);
input.addEventListener("keydown", (event) => {
	if (event.key === "Backspace" && input.value === "" && canGoBack()) {
		event.preventDefault();
		goBackOneWord();
	}
});

// The input is invisible, so dim the text when it loses focus.
const syncFocus = () => textContainer.classList.toggle("unfocused", document.activeElement !== input);
input.addEventListener("focus", syncFocus);
input.addEventListener("blur", syncFocus);
$("#restart").addEventListener("click", restart);

$("#stats-button").addEventListener("click", () => setStatsOpen(!state.statsOpen));
$("#stats-button").addEventListener("keydown", (event) => {
	if (event.key === "Enter" || event.key === " ") {
		event.preventDefault();
		setStatsOpen(!state.statsOpen);
	}
});
$("#stats-close").addEventListener("click", () => setStatsOpen(false));
$("#stats-filter").addEventListener("change", (event) => {
	state.statsFilter = event.target.value;
	renderStats();
});
$("#import-file").addEventListener("change", async (event) => {
	const file = event.target.files[0];
	event.target.value = ""; // so choosing the same file again still fires
	if (!file) return;
	try {
		$("#data-note").textContent = importData(JSON.parse(await file.text()));
	} catch {
		$("#data-note").textContent = "couldn't read that file";
	}
});
$("#adjustments-toggle").addEventListener("click", () => setPanelOpen(!state.panelOpen));

panel.addEventListener("click", async (event) => {
	const option = event.target.closest(".option");
	if (!option) return;
	const { mode, seconds, words, language, toggle, action } = option.dataset;

	if (action) {
		await runDataAction(action); // export, import, sync codes: never restarts the test
		return;
	}
	if (toggle) {
		// Display options apply instantly and don't touch the running test.
		state.display[toggle] = !state.display[toggle];
		applyDisplay();
		syncOptions();
		saveSettings();
		return;
	}
	if (mode) {
		// Switching mode reveals that mode's options, so keep the panel open.
		state.mode = mode;
		syncOptions();
		saveSettings();
		newTest();
		return;
	}
	if (seconds) state.seconds = Number(seconds);
	if (words) state.wordCount = Number(words);
	if (language && !(await selectLanguage(language))) return;
	syncOptions();
	saveSettings();
	restart();
});

document.addEventListener("keydown", (event) => {
	if (event.key === "Escape") {
		// close the panel first, then the stats screen; otherwise open the panel
		if (state.panelOpen) setPanelOpen(false);
		else if (state.statsOpen) setStatsOpen(false);
		else setPanelOpen(true);
	} else if (event.altKey && event.code === "KeyR") {
		event.preventDefault();
		restart();
	} else if (
		event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey &&
		!input.disabled && document.activeElement !== input
	) {
		input.focus(); // the keystroke then lands in the input
	}
});

// Click anywhere to focus the input, or to dismiss the panel.
document.addEventListener("click", (event) => {
	if (event.target.closest(".adjustments-container")) return;
	if (state.panelOpen) setPanelOpen(false);
	else if (!isFinished() && !state.statsOpen) input.focus();
});

// Back/Forward and edits to the address bar. Both events are listened for because
// browsers differ; syncRoute() does nothing if the screen already matches.
window.addEventListener("popstate", syncRoute);
window.addEventListener("hashchange", syncRoute);

window.addEventListener("resize", () => {
	if (state.statsOpen) renderStats();
	else if (isFinished()) drawGraph();
	else updateCaret({ glide: false });
});
document.fonts.ready.then(() => updateCaret({ glide: false })); // letter widths change once the font loads

loadSettings();
loadData();
applyDisplay();
syncOptions();
syncFocus();
syncRoute(); // a link to #stats opens the stats page right away
if (await selectLanguage(state.language)) newTest();