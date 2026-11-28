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
	liveWpmEl.textContent = `${Math.round(wpm)}`;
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
	liveWpmEl.textContent = "0";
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
	input.disabled = state.panelOpen;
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
		wpm: (correct * WPM_PER_KEY_PER_SECOND) / (Math.max(elapsedMs, 1) / 1000),
		accuracy: correct + errors ? (correct / (correct + errors)) * 100 : 0,
	};
}

function finishTest(elapsedMs = performance.now() - state.startTime) {
	resetTimer();
	state.result = buildResult(elapsedMs);

	$("#result-wpm").textContent = state.result.wpm.toFixed(2);
	$("#result-accuracy").textContent = `${state.result.accuracy.toFixed(2)}%`;
	$("#result-time").textContent = `${(elapsedMs / 1000).toFixed(2)}s`;
	$("#result-words").textContent = `${state.correct}/${state.correct + state.incorrect}`;
	$("#result-mode").textContent = isTimeMode()
		? `time ${state.seconds}s`
		: `words ${state.wordCount}`;

	content.classList.add("finished");
	input.disabled = true;
	drawGraph(); // needs the results screen to be visible to measure it
	$("#restart").focus();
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

	// hover: a guide line and a tooltip for the nearest second
	const guide = svgEl("line", { class: "graph-guide", y1: pad.top, y2: pad.top + plotHeight, visibility: "hidden" });
	const tooltip = document.createElement("div");
	tooltip.className = "graph-tooltip";
	const row = (className, text) => {
		const line = document.createElement("div");
		line.className = className;
		line.textContent = text;
		return line;
	};
	svg.append(guide);
	svg.addEventListener("mousemove", (event) => {
		const mouseX = event.clientX - svg.getBoundingClientRect().left;
		const fraction = (mouseX - pad.left) / plotWidth;
		const p = series[Math.min(series.length - 1, Math.max(0, Math.round(fraction * (series.length - 1))))];
		guide.setAttribute("x1", x(p.t));
		guide.setAttribute("x2", x(p.t));
		guide.setAttribute("visibility", "visible");
		tooltip.replaceChildren(
			row("tip-title", `second ${p.t}`),
			row("tip-errors", `errors: ${p.errors}`),
			row("tip-average", `average: ${Math.round(p.average)}`),
			row("tip-instant", `instant: ${Math.round(p.instant)}`)
		);
		tooltip.style.display = "block";
		tooltip.style.left = `${Math.min(x(p.t) + em, width - tooltip.offsetWidth - em)}px`;
		tooltip.style.top = `${pad.top}px`;
	});
	svg.addEventListener("mouseleave", () => {
		guide.setAttribute("visibility", "hidden");
		tooltip.style.display = "none";
	});

	container.replaceChildren(svg, tooltip);
}

// ---------- Adjustments panel ----------

function setPanelOpen(open) {
	state.panelOpen = open;
	panel.classList.toggle("open", open);
	$("#adjustments-toggle").setAttribute("aria-expanded", String(open));
	input.disabled = open || isFinished();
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
$("#adjustments-toggle").addEventListener("click", () => setPanelOpen(!state.panelOpen));

panel.addEventListener("click", async (event) => {
	const option = event.target.closest(".option");
	if (!option) return;
	const { mode, seconds, words, language, toggle } = option.dataset;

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
		setPanelOpen(!state.panelOpen);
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
	else if (!isFinished()) input.focus();
});

window.addEventListener("resize", () => (isFinished() ? drawGraph() : updateCaret({ glide: false })));
document.fonts.ready.then(() => updateCaret({ glide: false })); // letter widths change once the font loads

loadSettings();
applyDisplay();
syncOptions();
syncFocus();
if (await selectLanguage(state.language)) newTest();