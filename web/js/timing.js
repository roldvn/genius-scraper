import { saveTrackTimedLines, submitTranscribeTrack } from "./api.js";
import { confirmDialog } from "./dialog.js";
import { icon } from "./icons.js";
import { appState } from "./state.js";

function pad2(n) {
  return String(n).padStart(2, "0");
}

function fmtStamp(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "--:--.-";
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, "0");
  return `${pad2(m)}:${s}`;
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function tokensOf(text) {
  return (text || "").split(/\s+/).filter(Boolean);
}

function wordsMatchText(line) {
  if (!Array.isArray(line.words) || !line.words.length) return false;
  return line.words.length === tokensOf(line.text).length;
}

function generateWords(line) {
  const tokens = tokensOf(line.text);
  if (!tokens.length) return [];
  const start = Number.isFinite(Number(line.start)) ? Number(line.start) : 0;
  const fallbackEnd = start + Math.max(1, tokens.length * 0.35);
  const end = Math.max(start + 0.1, Number.isFinite(Number(line.end)) ? Number(line.end) : fallbackEnd);
  const weights = tokens.map((token) => {
    const cleaned = token.replace(/[^\p{L}\p{N}]/gu, "");
    return Math.max(1, (cleaned || token).length);
  });
  const total = weights.reduce((sum, weight) => sum + weight, 0) || tokens.length;
  const span = end - start;
  let cursor = start;
  return tokens.map((token, index) => {
    const wordStart = cursor;
    const wordEnd = Math.min(end, wordStart + span * (weights[index] / total));
    cursor = wordEnd;
    return {
      text: token,
      start: round3(wordStart),
      end: round3(Math.max(wordStart + 0.03, wordEnd)),
    };
  });
}

export function mountTimingPanel(host, { itemId, track, audio, onSaved, onJobStarted }) {
  let lines = JSON.parse(JSON.stringify(track?.lines || []));
  let activeIdx = 0;
  let playingIdx = -1;
  let selectedWord = -1;
  let wordMode = false;
  let snapEnabled = true;
  let loopActive = false;
  let speed = 1.0;
  let rafId = null;
  let isDragging = false;
  let undoStack = [];
  let rowRefs = [];

  if (lines.length === 0) {
    lines.push({ text: "", section: "Verso 1", sectionStart: true, start: 0.0, end: 3.0, words: [] });
  }

  const panel = document.createElement("div");
  panel.className = "timing-panel";

  const workbench = document.createElement("section");
  workbench.className = "transcribe-workbench";

  const wbControls = document.createElement("div");
  wbControls.className = "workbench-controls";

  const wbTransport = document.createElement("div");
  wbTransport.className = "workbench-transport";

  const back3Btn = document.createElement("button");
  back3Btn.type = "button";
  back3Btn.className = "pill-tool-btn";
  back3Btn.title = "Retroceder 3s (Alt+←)";
  back3Btn.appendChild(icon("rewind", 14));
  back3Btn.appendChild(document.createTextNode("-3s"));

  const playBtn = document.createElement("button");
  playBtn.type = "button";
  playBtn.className = "dock-play-btn";
  playBtn.title = "Reproducir / Pausar (Espacio)";

  const fwd3Btn = document.createElement("button");
  fwd3Btn.type = "button";
  fwd3Btn.className = "pill-tool-btn";
  fwd3Btn.title = "Avanzar 3s (Alt+→)";
  fwd3Btn.appendChild(document.createTextNode("+3s"));
  fwd3Btn.appendChild(icon("fastForward", 14));

  const markBtn = document.createElement("button");
  markBtn.type = "button";
  markBtn.className = "pill-tool-btn is-on";
  markBtn.title = "Marcar inicio y pasar al siguiente (M)";
  markBtn.appendChild(icon("mic", 14));
  markBtn.appendChild(document.createTextNode("Marcar"));

  const undoBtn = document.createElement("button");
  undoBtn.type = "button";
  undoBtn.className = "pill-tool-btn";
  undoBtn.title = "Deshacer última marca (Backspace)";
  undoBtn.appendChild(icon("undo", 14));
  undoBtn.appendChild(document.createTextNode("Deshacer"));

  const loopBtn = document.createElement("button");
  loopBtn.type = "button";
  loopBtn.className = "pill-tool-btn";
  loopBtn.title = "Repetir verso activo en bucle";
  loopBtn.appendChild(icon("repeat", 14));
  loopBtn.appendChild(document.createTextNode("Bucle"));

  const wordModeBtn = document.createElement("button");
  wordModeBtn.type = "button";
  wordModeBtn.className = "pill-tool-btn";
  wordModeBtn.title = "Alternar edición por línea / por palabra (W)";
  wordModeBtn.appendChild(icon("alignLeft", 14));
  wordModeBtn.appendChild(document.createTextNode("Palabra"));

  const snapBtn = document.createElement("button");
  snapBtn.type = "button";
  snapBtn.className = "pill-tool-btn is-on";
  snapBtn.title = "Pegar el inicio al inicio de palabra de Whisper más cercano";
  snapBtn.appendChild(icon("merge", 14));
  snapBtn.appendChild(document.createTextNode("Snap"));

  wbTransport.appendChild(back3Btn);
  wbTransport.appendChild(playBtn);
  wbTransport.appendChild(fwd3Btn);
  wbTransport.appendChild(markBtn);
  wbTransport.appendChild(undoBtn);
  wbTransport.appendChild(loopBtn);
  wbTransport.appendChild(wordModeBtn);
  wbTransport.appendChild(snapBtn);

  const speedPills = document.createElement("div");
  speedPills.className = "speed-pills";
  const speedBtns = {};
  [0.5, 0.75, 1.0, 1.25].forEach((spd) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "speed-pill" + (spd === speed ? " is-active" : "");
    btn.textContent = `${spd}×`;
    btn.addEventListener("click", () => {
      speed = spd;
      audio.playbackRate = spd;
      Object.entries(speedBtns).forEach(([key, el]) => {
        el.classList.toggle("is-active", Number(key) === spd);
      });
    });
    speedBtns[spd] = btn;
    speedPills.appendChild(btn);
  });

  wbControls.appendChild(wbTransport);
  wbControls.appendChild(speedPills);

  const seekRow = document.createElement("div");
  seekRow.className = "dock-seek-row";
  seekRow.style.maxWidth = "none";

  const timeCur = document.createElement("span");
  timeCur.className = "dock-time";
  timeCur.style.minWidth = "54px";
  timeCur.textContent = "00:00.0";

  const seekTrack = document.createElement("div");
  seekTrack.className = "seek-track is-scrubbable";
  const seekRail = document.createElement("div");
  seekRail.className = "seek-rail";
  const seekFill = document.createElement("div");
  seekFill.className = "seek-fill";
  const seekThumb = document.createElement("span");
  seekThumb.className = "seek-thumb";
  seekFill.appendChild(seekThumb);
  seekRail.appendChild(seekFill);
  seekTrack.appendChild(seekRail);

  const timeDur = document.createElement("span");
  timeDur.className = "dock-time dock-time--right";
  timeDur.style.minWidth = "54px";
  timeDur.textContent = "00:00.0";

  seekRow.appendChild(timeCur);
  seekRow.appendChild(seekTrack);
  seekRow.appendChild(timeDur);

  const shortcutsHint = document.createElement("div");
  shortcutsHint.className = "workbench-shortcuts";
  shortcutsHint.innerHTML =
    "<span><b>Espacio</b> Play/Pausa</span>" +
    "<span><b>M</b> Marcar verso/palabra y siguiente</span>" +
    "<span><b>Backspace</b> Deshacer</span>" +
    "<span><b>[ / ]</b> ±50 ms</span>" +
    "<span><b>Shift+[ ]</b> ±10 ms</span>" +
    "<span><b>Alt+[ ]</b> ±500 ms</span>" +
    "<span><b>W</b> Modo palabra</span>" +
    "<span><b>G</b> Generar palabras</span>";

  workbench.appendChild(wbControls);
  workbench.appendChild(seekRow);
  workbench.appendChild(shortcutsHint);

  const actionsRow = document.createElement("div");
  actionsRow.className = "timing-actions";

  const whisperBtn = document.createElement("button");
  whisperBtn.type = "button";
  whisperBtn.className = "secondary-btn";
  whisperBtn.appendChild(icon("sparkles", 14));
  whisperBtn.appendChild(document.createTextNode("Re-transcribir con Whisper"));

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "primary-btn";
  saveBtn.appendChild(icon("check", 15));
  saveBtn.appendChild(document.createTextNode("Guardar tiempos"));

  actionsRow.appendChild(whisperBtn);
  actionsRow.appendChild(saveBtn);

  const statusErr = document.createElement("div");
  statusErr.className = "modal-status is-error";
  statusErr.hidden = true;

  const listWrap = document.createElement("div");
  listWrap.className = "transcribe-lines-list";

  const bottomAddBtn = document.createElement("button");
  bottomAddBtn.type = "button";
  bottomAddBtn.className = "secondary-btn";
  bottomAddBtn.style.alignSelf = "flex-start";
  bottomAddBtn.appendChild(icon("plus", 15));
  bottomAddBtn.appendChild(document.createTextNode("Añadir verso al final"));

  panel.appendChild(workbench);
  panel.appendChild(actionsRow);
  panel.appendChild(statusErr);
  panel.appendChild(listWrap);
  panel.appendChild(bottomAddBtn);
  host.appendChild(panel);

  function showInfo(message) {
    statusErr.hidden = false;
    statusErr.className = "modal-status";
    statusErr.textContent = message;
  }

  function showError(message) {
    statusErr.hidden = false;
    statusErr.className = "modal-status is-error";
    statusErr.textContent = message;
  }

  function clearError() {
    statusErr.hidden = true;
  }

  function renderPlayIcon() {
    playBtn.replaceChildren(icon(audio.paused ? "playFilled" : "pause", 17));
  }

  function updateWordModeUI() {
    wordModeBtn.classList.toggle("is-on", wordMode);
    snapBtn.classList.toggle("is-on", snapEnabled);
  }

  function lineIndexAtTime(t) {
    let idx = -1;
    for (let i = 0; i < lines.length; i++) {
      const start = Number(lines[i].start);
      if (!Number.isFinite(start)) continue;
      if (start <= t) idx = i;
      else break;
    }
    return idx;
  }

  function updatePlayingHighlight(scroll = true) {
    const idx = lineIndexAtTime(audio.currentTime || 0);
    const changed = idx !== playingIdx;
    if (changed && playingIdx >= 0 && rowRefs[playingIdx]) {
      rowRefs[playingIdx].row.classList.remove("is-playing");
    }
    playingIdx = idx;
    const refs = idx >= 0 ? rowRefs[idx] : null;
    if (!refs) return;
    refs.row.classList.add("is-playing");
    if (changed && scroll && !audio.paused) {
      requestAnimationFrame(() => {
        refs.row.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    }
  }

  function updateSeekUI() {
    const duration =
      Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : track?.duration || 0;
    const current = audio.currentTime || 0;
    const playing = lineIndexAtTime(current);
    const suffix =
      playing >= 0 && lines.length ? ` · ${playing + 1}/${lines.length}` : "";
    timeCur.textContent = `${fmtStamp(current)}${suffix}`;
    timeDur.textContent = fmtStamp(duration);
    const pct = duration > 0 ? Math.min(100, (current / duration) * 100) : 0;
    seekFill.style.width = `${pct.toFixed(2)}%`;
  }

  function pushUndo() {
    undoStack.push({
      lines: JSON.parse(JSON.stringify(lines)),
      activeIdx,
      selectedWord,
    });
    if (undoStack.length > 100) undoStack.shift();
  }

  function undo() {
    const snapshot = undoStack.pop();
    if (!snapshot) return;
    lines = snapshot.lines;
    activeIdx = snapshot.activeIdx;
    selectedWord = snapshot.selectedWord;
    renderLines();
  }

  function ensureWords(line) {
    if (!wordsMatchText(line)) {
      line.words = generateWords(line);
    }
    return line.words;
  }

  function snapToWord(time, line) {
    const words = line.words || [];
    let best = null;
    let bestDelta = 0.35;
    words.forEach((word) => {
      const delta = Math.abs(word.start - time);
      if (delta <= bestDelta) {
        bestDelta = delta;
        best = word;
      }
    });
    return best ? best.start : round3(time);
  }

  function deriveEnd(line, idx) {
    const next = lines[idx + 1];
    if (next && Number.isFinite(Number(next.start)) && next.start > line.start) {
      line.end = round3(next.start);
    } else if (Array.isArray(line.words) && line.words.length) {
      const last = line.words[line.words.length - 1];
      line.end = round3(Math.max(line.start + 0.2, last.end));
    } else {
      line.end = round3(Math.max(line.start + 0.5, Number(line.end) || line.start + 2.5));
    }
  }

  function markNow() {
    const line = lines[activeIdx];
    if (!line) return;
    const time = round3(audio.currentTime || 0);
    pushUndo();

    if (wordMode) {
      const words = ensureWords(line);
      if (!words.length) return;
      const wi = selectedWord >= 0 ? selectedWord : 0;
      const word = words[wi];
      if (!word) return;
      word.start = time;
      word.end = round3(Math.max(time + 0.08, word.end || time + 0.25));
      line.start = Math.min(Number(line.start) || word.start, word.start);
      line.end = Math.max(Number(line.end) || word.end, word.end);
      if (wi < words.length - 1) {
        selectedWord = wi + 1;
      } else if (activeIdx < lines.length - 1) {
        activeIdx += 1;
        selectedWord = 0;
        ensureWords(lines[activeIdx]);
      } else {
        selectedWord = wi;
      }
      renderLines();
      scrollActiveIntoView();
      return;
    }

    line.start = snapEnabled ? snapToWord(time, line) : time;
    deriveEnd(line, activeIdx);
    if (activeIdx > 0) {
      const prev = lines[activeIdx - 1];
      if (Number.isFinite(Number(prev.start))) {
        prev.end = line.start;
      }
    }
    activeIdx = Math.min(lines.length - 1, activeIdx + 1);
    selectedWord = -1;
    renderLines();
    scrollActiveIntoView();
  }

  function stampLine(idx) {
    const line = lines[idx];
    if (!line) return;
    pushUndo();
    line.start = snapEnabled ? snapToWord(round3(audio.currentTime || 0), line) : round3(audio.currentTime || 0);
    deriveEnd(line, idx);
    if (idx > 0) {
      const prev = lines[idx - 1];
      if (Number.isFinite(Number(prev.start))) {
        prev.end = line.start;
      }
    }
    activeIdx = idx;
    selectedWord = wordMode ? 0 : -1;
    renderLines();
  }

  function nudge(delta, endAdjust) {
    const line = lines[activeIdx];
    if (!line) return;
    pushUndo();
    if (wordMode) {
      const words = ensureWords(line);
      const word = words[selectedWord];
      if (!word) return;
      if (endAdjust) {
        word.end = round3(Math.max(word.start + 0.03, word.end + delta));
      } else {
        word.start = round3(Math.max(0, word.start + delta));
        if (word.end < word.start + 0.03) word.end = round3(word.start + 0.03);
      }
      line.start = Math.min(Number(line.start) || word.start, word.start);
      line.end = Math.max(Number(line.end) || word.end, word.end);
    } else {
      line.start = round3(Math.max(0, (Number(line.start) || 0) + delta));
      if (!Number.isFinite(Number(line.end)) || line.end < line.start + 0.1) {
        line.end = round3(line.start + 0.1);
      }
      if (activeIdx > 0) {
        const prev = lines[activeIdx - 1];
        if (Number.isFinite(Number(prev.start))) {
          prev.end = line.start;
        }
      }
    }
    refreshActiveRow();
  }

  function toggleWordMode() {
    wordMode = !wordMode;
    selectedWord = wordMode ? 0 : -1;
    if (wordMode) ensureWords(lines[activeIdx]);
    updateWordModeUI();
    renderLines();
  }

  function generateActiveWords() {
    const line = lines[activeIdx];
    if (!line) return;
    pushUndo();
    line.words = generateWords(line);
    selectedWord = 0;
    renderLines();
  }

  function selectWord(lineIdx, wordIdx) {
    activeIdx = lineIdx;
    selectedWord = wordIdx;
    if (!wordMode) {
      wordMode = true;
      updateWordModeUI();
    }
    renderLines();
    scrollActiveIntoView();
  }

  function buildWordRow(line, idx) {
    const words = ensureWords(line);
    const row = document.createElement("div");
    row.className = "t-word-row";
    if (!words.length) {
      const empty = document.createElement("span");
      empty.className = "t-word-empty";
      empty.textContent = "Sin palabras: escribe el verso o pulsa G para generarlas.";
      row.appendChild(empty);
      return row;
    }

    words.forEach((word, wi) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "t-word-chip" + (wi === selectedWord ? " is-selected" : "");
      const label = document.createElement("span");
      label.className = "t-word-text";
      label.textContent = word.text;
      const stamp = document.createElement("span");
      stamp.className = "t-word-time";
      stamp.textContent = fmtStamp(word.start);
      chip.appendChild(label);
      chip.appendChild(stamp);
      chip.addEventListener("click", () => selectWord(idx, wi));
      row.appendChild(chip);
    });

    const toolbar = document.createElement("div");
    toolbar.className = "t-word-toolbar";
    [
      ["-50", -0.05, false],
      ["-10", -0.01, false],
      ["+10", 0.01, false],
      ["+50", 0.05, false],
    ].forEach(([label, delta, endAdjust]) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "t-word-tool";
      btn.textContent = label;
      btn.title = "Ajustar inicio de la palabra";
      btn.addEventListener("click", () => nudge(delta, endAdjust));
      toolbar.appendChild(btn);
    });
    const genBtn = document.createElement("button");
    genBtn.type = "button";
    genBtn.className = "t-word-tool";
    genBtn.textContent = "Generar";
    genBtn.title = "Regenerar palabras proporcionalmente";
    genBtn.addEventListener("click", generateActiveWords);
    toolbar.appendChild(genBtn);
    row.appendChild(toolbar);
    return row;
  }

  function refreshActiveRow() {
    const refs = rowRefs[activeIdx];
    const line = lines[activeIdx];
    if (!refs || !line) return;
    if (refs.stampBtn) refs.stampBtn.textContent = fmtStamp(line.start);
    if (wordMode) {
      const nextWordRow = buildWordRow(line, activeIdx);
      if (refs.wordRow) refs.wordRow.replaceWith(nextWordRow);
      else refs.row.appendChild(nextWordRow);
      refs.wordRow = nextWordRow;
    }
  }

  function scrollActiveIntoView() {
    const refs = rowRefs[activeIdx];
    if (!refs) return;
    requestAnimationFrame(() => {
      refs.row.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }

  function setActiveIdx(idx) {
    if (activeIdx === idx) return;
    activeIdx = idx;
    selectedWord = wordMode ? 0 : -1;
    renderLines();
  }

  function insertLineAfter(idx, focusNew = false) {
    pushUndo();
    const prev = lines[idx];
    const nowTime = round3(
      audio.currentTime || (typeof prev?.start === "number" ? prev.start + 2.0 : 0)
    );
    const newLine = {
      text: "",
      section: prev?.section || "Verso",
      sectionStart: false,
      start: nowTime,
      end: round3(nowTime + 2.5),
      words: [],
    };
    lines.splice(idx + 1, 0, newLine);
    activeIdx = idx + 1;
    selectedWord = -1;
    renderLines();
    if (focusNew) {
      const targetRow = listWrap.children[activeIdx];
      const input = targetRow?.querySelector(".t-text-input");
      if (input) input.focus();
    }
  }

  function renderLines() {
    listWrap.innerHTML = "";
    rowRefs = [];

    lines.forEach((line, idx) => {
      const row = document.createElement("div");
      row.className =
        "t-row" +
        (idx === activeIdx ? " is-active" : "") +
        (idx === playingIdx ? " is-playing" : "");

      const timebox = document.createElement("div");
      timebox.className = "t-row-timebox";

      const playLineBtn = document.createElement("button");
      playLineBtn.type = "button";
      playLineBtn.className = "t-play-line";
      playLineBtn.title = "Reproducir desde este verso";
      playLineBtn.appendChild(icon("playFilled", 12));
      playLineBtn.addEventListener("click", () => {
        activeIdx = idx;
        if (typeof line.start === "number" && audio.src) {
          audio.currentTime = Math.max(0, line.start);
          audio.play().catch(() => {});
        }
        renderLines();
      });

      const minusBtn = document.createElement("button");
      minusBtn.type = "button";
      minusBtn.className = "t-nudge-btn";
      minusBtn.textContent = "−";
      minusBtn.title = "-0.1s";
      minusBtn.addEventListener("click", () => {
        activeIdx = idx;
        nudge(-0.1, false);
      });

      const stampBtn = document.createElement("button");
      stampBtn.type = "button";
      stampBtn.className = "t-stamp-btn";
      stampBtn.title = "Fijar el inicio en el segundo actual";
      stampBtn.textContent = fmtStamp(line.start);
      stampBtn.addEventListener("click", () => stampLine(idx));

      const plusBtn = document.createElement("button");
      plusBtn.type = "button";
      plusBtn.className = "t-nudge-btn";
      plusBtn.textContent = "+";
      plusBtn.title = "+0.1s";
      plusBtn.addEventListener("click", () => {
        activeIdx = idx;
        nudge(0.1, false);
      });

      timebox.appendChild(playLineBtn);
      timebox.appendChild(minusBtn);
      timebox.appendChild(stampBtn);
      timebox.appendChild(plusBtn);

      const inputs = document.createElement("div");
      inputs.className = "t-row-inputs";

      const secInput = document.createElement("input");
      secInput.type = "text";
      secInput.className = "t-section-input";
      secInput.placeholder = "Sección";
      secInput.value = line.section || "";
      secInput.addEventListener("input", () => {
        line.section = secInput.value.trim() || null;
      });
      secInput.addEventListener("focus", () => setActiveIdx(idx));

      const txtInput = document.createElement("input");
      txtInput.type = "text";
      txtInput.className = "t-text-input";
      txtInput.placeholder = "Escribe el verso aquí...";
      txtInput.value = line.text || "";
      txtInput.addEventListener("input", () => {
        line.text = txtInput.value;
        const tokens = tokensOf(line.text);
        if (Array.isArray(line.words) && line.words.length === tokens.length) {
          line.words.forEach((word, wi) => {
            word.text = tokens[wi];
          });
        } else {
          line.words = generateWords(line);
        }
        if (wordMode) refreshActiveRow();
      });
      txtInput.addEventListener("focus", () => setActiveIdx(idx));
      txtInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.altKey) {
          e.preventDefault();
          insertLineAfter(idx, true);
        }
      });

      inputs.appendChild(secInput);
      inputs.appendChild(txtInput);

      const rowActions = document.createElement("div");
      rowActions.className = "t-row-actions";

      const addBelowBtn = document.createElement("button");
      addBelowBtn.type = "button";
      addBelowBtn.className = "track-mini-btn";
      addBelowBtn.title = "Añadir verso debajo";
      addBelowBtn.appendChild(icon("plus", 14));
      addBelowBtn.addEventListener("click", () => insertLineAfter(idx, true));

      const mergeBtn = document.createElement("button");
      mergeBtn.type = "button";
      mergeBtn.className = "track-mini-btn";
      mergeBtn.title = "Unir con el siguiente verso";
      mergeBtn.disabled = idx >= lines.length - 1;
      mergeBtn.appendChild(icon("merge", 14));
      mergeBtn.addEventListener("click", () => {
        if (idx >= lines.length - 1) return;
        pushUndo();
        const next = lines[idx + 1];
        line.text = `${(line.text || "").trim()} ${(next.text || "").trim()}`.trim();
        line.words = [];
        if (typeof next.end === "number") line.end = next.end;
        lines.splice(idx + 1, 1);
        renderLines();
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "track-mini-btn is-danger";
      delBtn.title = "Eliminar verso";
      delBtn.appendChild(icon("trash", 14));
      delBtn.addEventListener("click", () => {
        pushUndo();
        lines.splice(idx, 1);
        activeIdx = Math.max(0, Math.min(activeIdx, lines.length - 1));
        selectedWord = -1;
        renderLines();
      });

      rowActions.appendChild(addBelowBtn);
      rowActions.appendChild(mergeBtn);
      rowActions.appendChild(delBtn);

      row.appendChild(timebox);
      row.appendChild(inputs);
      row.appendChild(rowActions);

      const refs = { row, stampBtn, wordRow: null };
      if (wordMode && idx === activeIdx) {
        const wordRow = buildWordRow(line, idx);
        row.appendChild(wordRow);
        refs.wordRow = wordRow;
      }
      rowRefs[idx] = refs;
      listWrap.appendChild(row);
    });

    updatePlayingHighlight(false);
  }

  function syncTick() {
    updateSeekUI();
    updatePlayingHighlight();
    const current = audio.currentTime || 0;
    if (loopActive) {
      const line = lines[activeIdx];
      if (line && Number.isFinite(Number(line.start))) {
        const end = Number.isFinite(Number(line.end)) ? Number(line.end) : line.start + 3.0;
        if (current >= end) {
          audio.currentTime = line.start;
        }
      }
    }
    if (!audio.paused && !audio.ended) {
      rafId = requestAnimationFrame(syncTick);
    } else {
      rafId = null;
    }
  }

  function startLoop() {
    if (rafId !== null) return;
    rafId = requestAnimationFrame(syncTick);
  }

  function stopLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function applySeek(clientX) {
    const duration =
      Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : track?.duration || 0;
    if (duration <= 0) return;
    const rect = seekRail.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    audio.currentTime = ratio * duration;
    updateSeekUI();
  }

  function onPointerMove(e) {
    if (isDragging) applySeek(e.clientX);
  }

  function onPointerUp() {
    if (!isDragging) return;
    isDragging = false;
    seekTrack.classList.remove("is-dragging");
    document.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("pointerup", onPointerUp);
  }

  function togglePlay() {
    if (!audio.src) return;
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  }

  function seekBy(delta) {
    if (!audio.src) return;
    const max = Number.isFinite(audio.duration) ? audio.duration : (track?.duration || 1e9);
    audio.currentTime = Math.min(max, Math.max(0, (audio.currentTime || 0) + delta));
    updateSeekUI();
  }

  function onKeyDown(e) {
    if (appState.modalOpen) return;
    if (e.altKey && (e.code === "Space" || e.key === " ")) {
      e.preventDefault();
      togglePlay();
      return;
    }
    if (e.altKey && e.key === "ArrowLeft") {
      e.preventDefault();
      seekBy(-3);
      return;
    }
    if (e.altKey && e.key === "ArrowRight") {
      e.preventDefault();
      seekBy(3);
      return;
    }

    const tag = (e.target?.tagName || "").toLowerCase();
    const editing = tag === "input" || tag === "textarea" || tag === "select";
    if (editing) return;

    if (e.code === "Space" || e.key === " ") {
      e.preventDefault();
      togglePlay();
    } else if (e.key.toLowerCase() === "m") {
      e.preventDefault();
      markNow();
    } else if (e.key === "Backspace") {
      e.preventDefault();
      undo();
    } else if (e.code === "BracketLeft" || e.code === "BracketRight") {
      e.preventDefault();
      const direction = e.code === "BracketRight" ? 1 : -1;
      const step = e.altKey ? 0.5 : e.shiftKey ? 0.01 : 0.05;
      nudge(direction * step, e.shiftKey && wordMode);
    } else if (e.key.toLowerCase() === "w") {
      e.preventDefault();
      toggleWordMode();
    } else if (e.key.toLowerCase() === "g") {
      e.preventDefault();
      generateActiveWords();
    } else if (e.key === "Escape") {
      selectedWord = -1;
      renderLines();
    }
  }

  async function save() {
    saveBtn.disabled = true;
    clearError();
    try {
      const updated = await saveTrackTimedLines(itemId, track.number, lines);
      const savedTrack = (updated.tracks || []).find((t) => t.number === track.number);
      lines = JSON.parse(JSON.stringify(savedTrack?.lines || lines));
      undoStack = [];
      selectedWord = -1;
      renderLines();
      if (onSaved) await onSaved(updated);
    } catch (err) {
      showError(err.message || "No se pudieron guardar los tiempos.");
    } finally {
      saveBtn.disabled = false;
    }
  }

  playBtn.addEventListener("click", togglePlay);
  back3Btn.addEventListener("click", () => seekBy(-3));
  fwd3Btn.addEventListener("click", () => seekBy(3));
  markBtn.addEventListener("click", markNow);
  undoBtn.addEventListener("click", undo);
  loopBtn.addEventListener("click", () => {
    loopActive = !loopActive;
    loopBtn.classList.toggle("is-on", loopActive);
  });
  wordModeBtn.addEventListener("click", toggleWordMode);
  snapBtn.addEventListener("click", () => {
    snapEnabled = !snapEnabled;
    snapBtn.classList.toggle("is-on", snapEnabled);
  });
  saveBtn.addEventListener("click", save);
  bottomAddBtn.addEventListener("click", () => insertLineAfter(lines.length - 1, true));

  whisperBtn.addEventListener("click", async () => {
    const ok = await confirmDialog({
      title: "Re-transcribir con Whisper",
      message:
        "Esto reemplazará la letra y los tiempos actuales por una nueva transcripción de Whisper. ¿Continuar?",
      confirmLabel: "Re-transcribir",
    });
    if (!ok) return;
    whisperBtn.disabled = true;
    clearError();
    try {
      const resp = await submitTranscribeTrack(itemId, track.number, { forceTranscribe: true });
      if (onJobStarted) onJobStarted(resp.job);
      showInfo("Transcribiendo con Whisper...");
    } catch (err) {
      showError(err.message || "No se pudo iniciar la transcripción.");
    } finally {
      whisperBtn.disabled = false;
    }
  });

  seekTrack.addEventListener("pointerdown", (e) => {
    if (!audio.src) return;
    e.preventDefault();
    isDragging = true;
    seekTrack.classList.add("is-dragging");
    applySeek(e.clientX);
    document.addEventListener("pointermove", onPointerMove);
    document.addEventListener("pointerup", onPointerUp);
  });

  const onAudioPlay = () => {
    renderPlayIcon();
    startLoop();
  };
  const onAudioPause = () => {
    renderPlayIcon();
    stopLoop();
  };
  const onAudioMeta = () => updateSeekUI();
  const onAudioSeeked = () => {
    updateSeekUI();
    updatePlayingHighlight(false);
  };

  audio.addEventListener("play", onAudioPlay);
  audio.addEventListener("pause", onAudioPause);
  audio.addEventListener("loadedmetadata", onAudioMeta);
  audio.addEventListener("seeked", onAudioSeeked);
  document.addEventListener("keydown", onKeyDown);

  audio.playbackRate = speed;
  renderPlayIcon();
  updateWordModeUI();
  updateSeekUI();
  renderLines();
  scrollActiveIntoView();
  if (!audio.paused && !audio.ended) {
    startLoop();
  }

  return {
    unmount() {
      stopLoop();
      onPointerUp();
      document.removeEventListener("keydown", onKeyDown);
      audio.removeEventListener("play", onAudioPlay);
      audio.removeEventListener("pause", onAudioPause);
      audio.removeEventListener("loadedmetadata", onAudioMeta);
      audio.removeEventListener("seeked", onAudioSeeked);
      audio.playbackRate = 1.0;
    },
  };
}
