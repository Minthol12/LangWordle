/* LangWordle - script.js (JSON word lists + accent toggle + no repeats + win effects)
   Folder expected:
   /words/en-4.json ... en-6.json
   /words/fr-4.json ... fr-6.json
   /words/de-4.json ... de-6.json

   Each JSON file: ["word","word2", ...]
*/

const MAX_GUESSES = 6;

const boardEl = document.getElementById("board");
const keyboardEl = document.getElementById("keyboard");
const statusEl = document.getElementById("status");
const hintEl = document.getElementById("hint");

const langSel = document.getElementById("language");
const lenSel = document.getElementById("length");
const accentToggleEl = document.getElementById("accentToggle");
const newBtn = document.getElementById("newGame");

// Loaded words: WORDS[lang][len] = []
const WORDS = { en: {}, fr: {}, de: {} };

const KEYBOARDS = {
  en: [
    ["q","w","e","r","t","y","u","i","o","p"],
    ["a","s","d","f","g","h","j","k","l"],
    ["enter","z","x","c","v","b","n","m","back"]
  ],
  fr: [
    ["a","z","e","r","t","y","u","i","o","p","é","è","ê","à","ç"],
    ["q","s","d","f","g","h","j","k","l","m","ù","ï","ô"],
    ["enter","w","x","c","v","b","n","back"]
  ],
  de: [
    ["q","w","e","r","t","z","u","i","o","p","ü"],
    ["a","s","d","f","g","h","j","k","l","ö","ä"],
    ["enter","y","x","c","v","b","n","m","ß","back"]
  ]
};

// Game state
let wordsLoaded = false;

let lang = "en";
let wordLen = 5;
let ignoreAccents = false;

let secretRaw = "";
let currentGuess = [];
let guessIndex = 0;
let gameOver = false;

// Best known key color: gray < yellow < green
const keyState = new Map();

// No repeats per tab session: “bag” per (lang,len,accentMode)
const bagMap = new Map();

// ---------- utilities ----------
function setStatus(msg) { statusEl.textContent = msg; }
function setHint(msg) { hintEl.textContent = msg; }

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// Keep letters + accents + ß; strip spaces/punct; normalize
function cleanWord(w) {
  return String(w)
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "")
    .replace(/[^a-zàâäçéèêëïîôöùûüÿœß]/gi, "")
    .normalize("NFC");
}

// Accent normalization for comparisons (ß stays ß)
function normalizeForCompare(s) {
  const lower = s.toLowerCase();
  if (!ignoreAccents) return lower;
  return lower.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

// ---------- JSON loading ----------
async function loadWordFile(langCode, len) {
  const path = `words/${langCode}-${len}.json`;
  try {
    const res = await fetch(path, { cache: "no-store" });
    if (!res.ok) {
      console.warn("Missing:", path, res.status);
      WORDS[langCode][len] = [];
      return;
    }
    const arr = await res.json();
    if (!Array.isArray(arr)) {
      console.warn("Not an array:", path);
      WORDS[langCode][len] = [];
      return;
    }
    WORDS[langCode][len] = arr.map(cleanWord).filter(w => w.length === len);
  } catch (e) {
    console.error("Failed to load/parse:", path, e);
    WORDS[langCode][len] = [];
  }
}

async function loadAllWords() {
  setStatus("Loading word lists...");
  const langs = ["en","fr","de"];
  const lens = [4,5,6];

  const jobs = [];
  for (const L of langs) for (const len of lens) jobs.push(loadWordFile(L, len));
  await Promise.all(jobs);

  wordsLoaded = true;
  setStatus("");
  resetGame();
}

// ---------- board / keyboard UI ----------
function tileAt(r, c) {
  return boardEl.querySelector(`.tile[data-r="${r}"][data-c="${c}"]`);
}

function buildBoard() {
  boardEl.innerHTML = "";
  boardEl.style.gridTemplateRows = `repeat(${MAX_GUESSES}, auto)`;

  for (let r = 0; r < MAX_GUESSES; r++) {
    const row = document.createElement("div");
    row.className = "row";
    row.style.gridTemplateColumns = `repeat(${wordLen}, 52px)`;

    for (let c = 0; c < wordLen; c++) {
      const tile = document.createElement("div");
      tile.className = "tile";
      tile.dataset.r = r;
      tile.dataset.c = c;
      row.appendChild(tile);
    }
    boardEl.appendChild(row);
  }
}

function paintKey(key, state) {
  const btn = keyboardEl.querySelector(`.key[data-key="${CSS.escape(key)}"]`);
  if (!btn) return;
  btn.classList.remove("gray","yellow","green");
  btn.classList.add(state);
}

function upgradeKeyState(key, newState) {
  const rank = { gray: 1, yellow: 2, green: 3 };
  const old = keyState.get(key);
  if (!old || rank[newState] > rank[old]) {
    keyState.set(key, newState);
    paintKey(key, newState);
  }
}

function buildKeyboard() {
  keyboardEl.innerHTML = "";
  const layout = KEYBOARDS[lang] || KEYBOARDS.en;

  layout.forEach(rowKeys => {
    const r = document.createElement("div");
    r.className = "krow";

    rowKeys.forEach(k => {
      const b = document.createElement("button");
      b.className = "key";
      b.type = "button";
      b.dataset.key = k;

      if (k === "enter") { b.textContent = "Enter"; b.classList.add("wide"); }
      else if (k === "back") { b.textContent = "⌫"; b.classList.add("wide"); }
      else { b.textContent = k; }

      b.addEventListener("click", () => handleKey(k));
      r.appendChild(b);
    });

    keyboardEl.appendChild(r);
  });

  // re-apply key colors
  for (const [k, state] of keyState.entries()) paintKey(k, state);
}

function renderCurrentRow() {
  for (let c = 0; c < wordLen; c++) {
    const t = tileAt(guessIndex, c);
    const ch = currentGuess[c] || "";
    t.textContent = ch;
    t.classList.toggle("filled", !!ch);
  }
}

// ---------- no-repeat secret selection ----------
function bagId() {
  return `${lang}:${wordLen}:${ignoreAccents ? "IA" : "STRICT"}`;
}

function pickSecretFromBag() {
  const list = WORDS[lang]?.[wordLen] || [];
  if (!list.length) {
    secretRaw = "";
    return;
  }

  const id = bagId();
  let entry = bagMap.get(id);
  if (!entry) {
    entry = { bag: [], used: new Set() };
    bagMap.set(id, entry);
  }

  // refill bag if empty
  if (entry.bag.length === 0) {
    const remaining = list.filter(w => !entry.used.has(w));
    const refill = remaining.length ? remaining : list.slice();

    // shuffle
    for (let i = refill.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [refill[i], refill[j]] = [refill[j], refill[i]];
    }
    entry.bag = refill;
  }

  secretRaw = entry.bag.pop();
  entry.used.add(secretRaw);
}

// ---------- validation + Wordle scoring ----------
function listKeySet() {
  const list = WORDS[lang]?.[wordLen] || [];
  if (!ignoreAccents) return new Set(list);
  return new Set(list.map(normalizeForCompare));
}

function isValidWord(guessRaw) {
  const keys = listKeySet();
  if (!ignoreAccents) return keys.has(guessRaw);
  return keys.has(normalizeForCompare(guessRaw));
}

function evaluateGuess(guessRaw, answerRaw) {
  const guess = normalizeForCompare(guessRaw);
  const answer = normalizeForCompare(answerRaw);

  const result = Array(wordLen).fill("gray");
  const answerArr = answer.split("");
  const guessArr = guess.split("");

  // greens
  for (let i = 0; i < wordLen; i++) {
    if (guessArr[i] === answerArr[i]) {
      result[i] = "green";
      answerArr[i] = null;
      guessArr[i] = null;
    }
  }
  // yellows
  for (let i = 0; i < wordLen; i++) {
    if (!guessArr[i]) continue;
    const idx = answerArr.indexOf(guessArr[i]);
    if (idx !== -1) {
      result[i] = "yellow";
      answerArr[idx] = null;
    }
  }
  return result;
}

// ---------- input handling ----------
function handleKey(k) {
  if (!wordsLoaded) return;
  if (gameOver || !secretRaw) return;

  if (k === "enter") return submitGuess();
  if (k === "back") return backspace();
  if (k.length !== 1) return;

  if (currentGuess.length < wordLen) {
    currentGuess.push(k.toLowerCase());
    renderCurrentRow();
  }
}

function backspace() {
  if (currentGuess.length) {
    currentGuess.pop();
    renderCurrentRow();
  }
}

// ---------- win effects (better than emoji confetti) ----------
function ensureEffectCSS() {
  if (document.getElementById("effects-css")) return;
  const style = document.createElement("style");
  style.id = "effects-css";
  style.textContent = `
    @keyframes pop { 0%{transform:scale(1)} 35%{transform:scale(1.2)} 100%{transform:scale(1)} }
    .tile.win { animation: pop 260ms ease-out; }
    .shake { animation: shake 250ms ease-in-out; }
    @keyframes shake {
      0%,100%{ transform: translateX(0); }
      20%{ transform: translateX(-6px); }
      40%{ transform: translateX(6px); }
      60%{ transform: translateX(-4px); }
      80%{ transform: translateX(4px); }
    }
    .modal-backdrop{
      position:fixed; inset:0; background:rgba(0,0,0,.52);
      display:flex; align-items:center; justify-content:center; padding:16px;
      z-index:9999;
    }
    .modal{
      width:min(420px, 92vw);
      background: var(--card);
      border:1px solid #2b3151;
      border-radius:16px;
      padding:16px;
      box-shadow: 0 20px 60px rgba(0,0,0,.45);
    }
    .modal h2{ margin:0 0 8px; }
    .modal p{ margin:0 0 12px; color: var(--muted); line-height:1.35; }
    .modal .rowbtn{ display:flex; gap:10px; justify-content:flex-end; }
    .fx-canvas{
      position:fixed; inset:0; pointer-events:none; z-index:9998;
    }
  `;
  document.head.appendChild(style);
}

function showWinModal(secret, tries) {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.innerHTML = `
    <div class="modal">
      <h2>🎉 Nice!</h2>
      <p>
        Word: <b>${secret.toUpperCase()}</b><br/>
        Tries: <b>${tries}</b><br/>
        Mode: <b>${ignoreAccents ? "Ignore accents" : "Accents required"}</b>
      </p>
      <div class="rowbtn">
        <button id="closeModal">Close</button>
        <button id="playAgain">New Game</button>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);

  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) backdrop.remove();
  });

  backdrop.querySelector("#closeModal").onclick = () => backdrop.remove();
  backdrop.querySelector("#playAgain").onclick = () => {
    backdrop.remove();
    resetGame();
  };
}

function confettiCanvasBurst() {
  ensureEffectCSS();

  const canvas = document.createElement("canvas");
  canvas.className = "fx-canvas";
  const ctx = canvas.getContext("2d");
  document.body.appendChild(canvas);

  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  resize();

  const colors = ["#6aaa64","#c9b458","#8aa4ff","#ff7aa2","#ffd36a","#a77bff"];
  const pieces = [];
  const count = 180;

  for (let i = 0; i < count; i++) {
    pieces.push({
      x: Math.random() * canvas.width,
      y: -20 - Math.random() * canvas.height * 0.2,
      w: 6 + Math.random() * 6,
      h: 8 + Math.random() * 10,
      vx: (Math.random() * 2 - 1) * 2.4,
      vy: 2.5 + Math.random() * 4.5,
      rot: Math.random() * Math.PI,
      vr: (Math.random() * 2 - 1) * 0.12,
      color: colors[Math.floor(Math.random() * colors.length)],
      life: 0
    });
  }

  let start = performance.now();
  const duration = 1200;

  function tick(now) {
    const t = now - start;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    for (const p of pieces) {
      p.life += 1;
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.vr;

      // mild air drag + gravity feel
      p.vx *= 0.99;
      p.vy *= 0.995;
      p.vy += 0.03;

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.globalAlpha = Math.max(0, 1 - (t / duration));
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }

    if (t < duration) {
      requestAnimationFrame(tick);
    } else {
      canvas.remove();
    }
  }

  window.addEventListener("resize", resize, { once: true });
  requestAnimationFrame(tick);
}

// ---------- submit guess ----------
async function submitGuess() {
  if (currentGuess.length !== wordLen) return setStatus("Not enough letters.");

  const guessRaw = currentGuess.join("").toLowerCase();

  if (!isValidWord(guessRaw)) {
    boardEl.classList.add("shake");
    setTimeout(() => boardEl.classList.remove("shake"), 260);
    return setStatus(ignoreAccents ? "Not in list (accent-insensitive)." : "Not in list (exact).");
  }

  setStatus("");
  const evals = evaluateGuess(guessRaw, secretRaw);

  // paint tiles + keys
  for (let c = 0; c < wordLen; c++) {
    const t = tileAt(guessIndex, c);
    t.classList.add(evals[c]);
    t.textContent = guessRaw[c];
    upgradeKeyState(guessRaw[c], evals[c]);
  }

  // win?
  if (normalizeForCompare(guessRaw) === normalizeForCompare(secretRaw)) {
    gameOver = true;

    // wave pop animation across row
    for (let c = 0; c < wordLen; c++) {
      await sleep(70);
      tileAt(guessIndex, c).classList.add("win");
    }

    confettiCanvasBurst();
    setStatus("You got it! 🎉");
    setHint(`Secret: ${secretRaw.toUpperCase()} • No repeats until reload.`);
    showWinModal(secretRaw, guessIndex + 1);
    return;
  }

  // next row / lose
  guessIndex++;
  currentGuess = [];

  if (guessIndex >= MAX_GUESSES) {
    gameOver = true;
    setStatus("Out of guesses.");
    setHint(`Secret was: ${secretRaw.toUpperCase()}`);
    return;
  }

  renderCurrentRow();
}

// ---------- reset game ----------
function resetGame() {
  // prevent the “first load error” flicker
  if (!wordsLoaded) {
    setStatus("Loading word lists...");
    setHint("");
    return;
  }

  lang = langSel.value;
  wordLen = Number(lenSel.value);
  ignoreAccents = accentToggleEl.checked;

  keyState.clear();
  currentGuess = [];
  guessIndex = 0;
  gameOver = false;
  setStatus("");

  pickSecretFromBag();
  buildBoard();
  buildKeyboard();

  const modeText = ignoreAccents ? "Ignoring accents" : "Accents required";
  const count = (WORDS[lang]?.[wordLen] || []).length;

  if (!secretRaw) {
    setHint(`No words loaded for ${lang.toUpperCase()}-${wordLen}. Check /words/${lang}-${wordLen}.json`);
  } else {
    setHint(`Guess a ${wordLen}-letter word in ${lang.toUpperCase()} • ${modeText} • ${count} words loaded • No repeats until reload.`);
  }

  renderCurrentRow();
}

// ---------- event listeners ----------
document.addEventListener("keydown", (e) => {
  if (!wordsLoaded || gameOver) return;
  if (e.key === "Enter") return handleKey("enter");
  if (e.key === "Backspace") return handleKey("back");
  if (e.key.length === 1) handleKey(e.key);
});

langSel.addEventListener("change", resetGame);
lenSel.addEventListener("change", resetGame);
accentToggleEl.addEventListener("change", resetGame);
newBtn.addEventListener("click", resetGame);

// Start
loadAllWords();
