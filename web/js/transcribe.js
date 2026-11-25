import {
  fetchItem,
  saveTrackTimedLines,
  submitTranscribeTrack,
} from "./api.js";
import { icon } from "./icons.js";
import { appState, navigateToItem } from "./state.js";

function pad2(n) {
  return String(n).padStart(2, "0");
}

function fmtStamp(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "--:--.-";
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, "0");
  return `${pad2(m)}:${s}`;
}

export function mountTranscribe(container, itemId, initialTrackNum, { onBack, onJobStarted, onSaved }) {
  let item = null;
  let trackNum = initialTrackNum || 1;
  let lines = [];
  let activeIdx = 0;
  let loopActive = false;
  let speed = 1.0;
  let rafId = null;
  let isDragging = false;
  let feedbackTimer = null;

  const shell = document.createElement("div");
  shell.className = "transcribe-shell";

  const topbar = document.createElement("header");
  topbar.className = "transcribe-topbar";

  const topLeft = document.createElement("div");
  topLeft.className = "editor-top-left";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "back-lib-btn";
  backBtn.appendChild(icon("arrowLeft", 15));
  backBtn.appendChild(document.createTextNode("Volver"));
  backBtn.addEventListener("click", () => {
    if (onBack) onBack(itemId, trackNum);
  });

  const titleGroup = document.createElement("div");
  titleGroup.className = "editor-title-group";
  const kicker = document.createElement("span");
  kicker.className = "editor-kicker";
  kicker.textContent = "Estudio de transcripción";
  const heading = document.createElement("h1");
  heading.className = "editor-title";
  heading.textContent = "Cargando...";
  titleGroup.appendChild(kicker);
  titleGroup.appendChild(heading);

  topLeft.appendChild(backBtn);
  topLeft.appendChild(titleGroup);

  const topActions = document.createElement("div");
  topActions.className = "editor-btn-group";

  const savedPill = document.createElement("span");
  savedPill.className = "settings-save-pill";
  savedPill.hidden = true;

  const whisperBtn = document.createElement("button");
  whisperBtn.type = "button";
  whisperBtn.className = "secondary-btn";
  whisperBtn.appendChild(icon("sparkles", 14));
  whisperBtn.appendChild(document.createTextNode("Auto-transcribir con Whisper"));

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "primary-btn";
  saveBtn.appendChild(icon("check", 15));
  saveBtn.appendChild(document.createTextNode("Guardar transcripción"));

  topActions.appendChild(savedPill);
  topActions.appendChild(whisperBtn);
  topActions.appendChild(saveBtn);

  topbar.appendChild(topLeft);
  topbar.appendChild(topActions);

  // --- Sticky Audio Workbench ---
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
  playBtn.title = "Reproducir / Pausar (Alt+Espacio)";

  const fwd3Btn = document.createElement("button");
  fwd3Btn.type = "button";
  fwd3Btn.className = "pill-tool-btn";
  fwd3Btn.title = "Avanzar 3s (Alt+→)";
  fwd3Btn.appendChild(document.createTextNode("+3s"));
  fwd3Btn.appendChild(icon("fastForward", 14));

  const stampNowBtn = document.createElement("button");
  stampNowBtn.type = "button";
  stampNowBtn.className = "pill-tool-btn is-on";
  stampNowBtn.title = "Marcar tiempo en verso activo (Alt+T)";
  stampNowBtn.appendChild(icon("mic", 14));
  stampNowBtn.appendChild(document.createTextNode("Marcar tiempo"));

  const loopBtn = document.createElement("button");
  loopBtn.type = "button";
  loopBtn.className = "pill-tool-btn";
  loopBtn.title = "Repetir verso activo en bucle";
  loopBtn.appendChild(icon("repeat", 14));
  loopBtn.appendChild(document.createTextNode("Bucle"));

  wbTransport.appendChild(back3Btn);
  wbTransport.appendChild(playBtn);
  wbTransport.appendChild(fwd3Btn);
  wbTransport.appendChild(stampNowBtn);
  wbTransport.appendChild(loopBtn);

  const speedPills = document.createElement("div");
  speedPills.className = "speed-pills";
  const speedBtns = {};
  [0.5, 0.75, 1.0, 1.25].forEach((spd) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "speed-pill" + (spd === speed ? " is-active" : "");
    b.textContent = `${spd}×`;
    b.addEventListener("click", () => {
      speed = spd;
      audio.playbackRate = spd;
      Object.entries(speedBtns).forEach(([k, el]) => {
        el.classList.toggle("is-active", Number(k) === spd);
      });
    });
    speedBtns[spd] = b;
    speedPills.appendChild(b);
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
    "<span><b>Alt+Espacio</b> Play/Pausa</span>" +
    "<span><b>Alt+←/→</b> ±3s</span>" +
    "<span><b>Alt+T</b> Marcar tiempo actual</span>" +
    "<span><b>Enter</b> Nuevo verso debajo</span>";

  workbench.appendChild(wbControls);
  workbench.appendChild(seekRow);
  workbench.appendChild(shortcutsHint);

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

  const audio = document.createElement("audio");
  audio.preload = "metadata";

  shell.appendChild(topbar);
  shell.appendChild(workbench);
  shell.appendChild(statusErr);
  shell.appendChild(listWrap);
  shell.appendChild(bottomAddBtn);
  shell.appendChild(audio);

  container.innerHTML = "";
  container.appendChild(shell);

  function showSaved(msg) {
    savedPill.textContent = msg;
    savedPill.hidden = false;
    if (feedbackTimer) clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => {
      savedPill.hidden = true;
    }, 2600);
  }

  function currentTrack() {
    const trs = item?.tracks || [];
    return trs.find((t) => t.number === trackNum) || trs[0] || null;
  }

  function renderPlayIcon() {
    playBtn.innerHTML = "";
    playBtn.appendChild(icon(audio.paused ? "playFilled" : "pause", 17));
  }

  function updateSeekUI() {
    const dur = Number.isFinite(audio.duration) && audio.duration > 0
      ? audio.duration
      : currentTrack()?.duration || 0;
    const cur = audio.currentTime || 0;
    timeCur.textContent = fmtStamp(cur);
    timeDur.textContent = fmtStamp(dur);
    const pct = dur > 0 ? Math.min(100, (cur / dur) * 100) : 0;
    seekFill.style.width = `${pct.toFixed(2)}%`;
  }

  function renderLines() {
    listWrap.innerHTML = "";
    if (lines.length === 0) {
      lines.push({ text: "", section: "Verso 1", sectionStart: true, start: 0.0, end: 3.0 });
    }

    lines.forEach((line, idx) => {
      const row = document.createElement("div");
      row.className = "t-row" + (idx === activeIdx ? " is-active" : "");

      const timebox = document.createElement("div");
      timebox.className = "t-row-timebox";

      const pLineBtn = document.createElement("button");
      pLineBtn.type = "button";
      pLineBtn.className = "t-play-line";
      pLineBtn.title = "Reproducir desde este verso";
      pLineBtn.appendChild(icon("playFilled", 12));
      pLineBtn.addEventListener("click", () => {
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
      minusBtn.title = "-0.2s";
      minusBtn.addEventListener("click", () => {
        const cur = typeof line.start === "number" ? line.start : audio.currentTime || 0;
        line.start = Math.round(Math.max(0, cur - 0.2) * 100) / 100;
        line.end = Math.round(Math.max(line.start + 0.5, line.end || line.start + 2.0) * 100) / 100;
        renderLines();
      });

      const stampBtn = document.createElement("button");
      stampBtn.type = "button";
      stampBtn.className = "t-stamp-btn";
      stampBtn.title = "Clic para fijar el tiempo actual del audio";
      stampBtn.textContent = fmtStamp(line.start);
      stampBtn.addEventListener("click", () => {
        activeIdx = idx;
        line.start = Math.round((audio.currentTime || 0) * 100) / 100;
        line.end = Math.round((line.start + 2.5) * 100) / 100;
        if (idx > 0 && typeof lines[idx - 1].start === "number" && lines[idx - 1].end < line.start) {
          lines[idx - 1].end = line.start;
        }
        renderLines();
      });

      const plusBtn = document.createElement("button");
      plusBtn.type = "button";
      plusBtn.className = "t-nudge-btn";
      plusBtn.textContent = "+";
      plusBtn.title = "+0.2s";
      plusBtn.addEventListener("click", () => {
        const cur = typeof line.start === "number" ? line.start : audio.currentTime || 0;
        line.start = Math.round((cur + 0.2) * 100) / 100;
        line.end = Math.round(Math.max(line.start + 0.5, line.end || line.start + 2.0) * 100) / 100;
        renderLines();
      });

      timebox.appendChild(pLineBtn);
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
      secInput.addEventListener("focus", () => {
        setActiveIdx(idx);
      });

      const txtInput = document.createElement("input");
      txtInput.type = "text";
      txtInput.className = "t-text-input";
      txtInput.placeholder = "Escribe el verso aquí...";
      txtInput.value = line.text || "";
      txtInput.addEventListener("input", () => {
        line.text = txtInput.value;
      });
      txtInput.addEventListener("focus", () => {
        setActiveIdx(idx);
      });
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
        const next = lines[idx + 1];
        line.text = `${(line.text || "").trim()} ${(next.text || "").trim()}`.trim();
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
        lines.splice(idx, 1);
        activeIdx = Math.max(0, Math.min(activeIdx, lines.length - 1));
        renderLines();
      });

      rowActions.appendChild(addBelowBtn);
      rowActions.appendChild(mergeBtn);
      rowActions.appendChild(delBtn);

      row.appendChild(timebox);
      row.appendChild(inputs);
      row.appendChild(rowActions);
      listWrap.appendChild(row);
    });
  }

  function setActiveIdx(idx) {
    if (activeIdx === idx) return;
    activeIdx = idx;
    Array.from(listWrap.children).forEach((el, i) => {
      el.classList.toggle("is-active", i === idx);
    });
  }

  function insertLineAfter(idx, focusNew = false) {
    const prev = lines[idx];
    const nowTime = Math.round((audio.currentTime || (typeof prev?.start === "number" ? prev.start + 2.0 : 0)) * 100) / 100;
    const newLine = {
      text: "",
      section: prev?.section || "Verso",
      sectionStart: false,
      start: nowTime,
      end: Math.round((nowTime + 2.5) * 100) / 100,
    };
    lines.splice(idx + 1, 0, newLine);
    activeIdx = idx + 1;
    renderLines();
    if (focusNew) {
      const targetRow = listWrap.children[activeIdx];
      const inp = targetRow?.querySelector(".t-text-input");
      if (inp) inp.focus();
    }
  }

  function syncAudioTick() {
    updateSeekUI();
    const cur = audio.currentTime || 0;
    if (loopActive && lines[activeIdx]) {
      const l = lines[activeIdx];
      const endT = typeof l.end === "number" ? l.end : (typeof l.start === "number" ? l.start + 3.0 : null);
      if (typeof l.start === "number" && endT !== null && cur >= endT) {
        audio.currentTime = l.start;
      }
    }
    if (!audio.paused && !audio.ended) {
      rafId = requestAnimationFrame(syncAudioTick);
    } else {
      rafId = null;
    }
  }

  function startLoop() {
    if (rafId !== null) return;
    rafId = requestAnimationFrame(syncAudioTick);
  }

  function stopLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function applySeek(clientX) {
    const dur = Number.isFinite(audio.duration) && audio.duration > 0
      ? audio.duration
      : currentTrack()?.duration || 0;
    if (dur <= 0) return;
    const rect = seekRail.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    audio.currentTime = ratio * dur;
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

  seekTrack.addEventListener("pointerdown", (e) => {
    if (!audio.src) return;
    e.preventDefault();
    isDragging = true;
    seekTrack.classList.add("is-dragging");
    applySeek(e.clientX);
    document.addEventListener("pointermove", onPointerMove);
    document.addEventListener("pointerup", onPointerUp);
  });

  function togglePlay() {
    if (!audio.src) return;
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  }

  playBtn.addEventListener("click", togglePlay);
  back3Btn.addEventListener("click", () => {
    if (audio.src) audio.currentTime = Math.max(0, (audio.currentTime || 0) - 3);
    updateSeekUI();
  });
  fwd3Btn.addEventListener("click", () => {
    if (audio.src) audio.currentTime = Math.min(audio.duration || 1e9, (audio.currentTime || 0) + 3);
    updateSeekUI();
  });
  stampNowBtn.addEventListener("click", () => {
    const l = lines[activeIdx];
    if (!l) return;
    l.start = Math.round((audio.currentTime || 0) * 100) / 100;
    l.end = Math.round((l.start + 2.5) * 100) / 100;
    renderLines();
  });
  loopBtn.addEventListener("click", () => {
    loopActive = !loopActive;
    loopBtn.classList.toggle("is-on", loopActive);
  });

  bottomAddBtn.addEventListener("click", () => {
    insertLineAfter(lines.length - 1, true);
  });

  audio.addEventListener("play", () => {
    renderPlayIcon();
    startLoop();
  });
  audio.addEventListener("pause", () => {
    renderPlayIcon();
    stopLoop();
  });
  audio.addEventListener("loadedmetadata", updateSeekUI);
  audio.addEventListener("seeked", updateSeekUI);

  function onKeyDown(e) {
    if (appState.modalOpen) return;
    if (!e.altKey) return;
    if (e.code === "Space" || e.key === " ") {
      e.preventDefault();
      togglePlay();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (audio.src) audio.currentTime = Math.max(0, (audio.currentTime || 0) - 3);
      updateSeekUI();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      if (audio.src) audio.currentTime = Math.min(audio.duration || 1e9, (audio.currentTime || 0) + 3);
      updateSeekUI();
    } else if (e.key.toLowerCase() === "t") {
      e.preventDefault();
      stampNowBtn.click();
    }
  }
  document.addEventListener("keydown", onKeyDown);

  whisperBtn.addEventListener("click", async () => {
    whisperBtn.disabled = true;
    statusErr.hidden = true;
    try {
      const resp = await submitTranscribeTrack(itemId, trackNum, { forceTranscribe: true });
      showSaved("Transcribiendo con Whisper...");
      if (onJobStarted) onJobStarted(resp.job);
    } catch (err) {
      statusErr.hidden = false;
      statusErr.textContent = err.message;
    } finally {
      whisperBtn.disabled = false;
    }
  });

  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    statusErr.hidden = true;
    try {
      item = await saveTrackTimedLines(itemId, trackNum, lines);
      showSaved("Transcripción guardada");
      if (onSaved) await onSaved(item);
      const tr = currentTrack();
      lines = JSON.parse(JSON.stringify(tr?.lines || []));
      renderLines();
    } catch (err) {
      statusErr.hidden = false;
      statusErr.textContent = err.message;
    } finally {
      saveBtn.disabled = false;
    }
  });

  function loadFromItem(loaded) {
    item = loaded;
    const tr = currentTrack();
    trackNum = tr?.number || 1;
    heading.textContent = `${item.artist} — ${tr?.title || item.title}`;
    lines = JSON.parse(JSON.stringify(tr?.lines || []));
    whisperBtn.hidden = !appState.syncReady;

    if (tr?.audioSrc) {
      if (audio.getAttribute("src") !== tr.audioSrc) {
        audio.setAttribute("src", tr.audioSrc);
        audio.load();
      }
      audio.playbackRate = speed;
    } else {
      statusErr.hidden = false;
      statusErr.textContent = "Esta pista aún no tiene audio. Puedes auto-transcribir con Whisper o volver al reproductor.";
    }
    renderPlayIcon();
    updateSeekUI();
    renderLines();
  }

  fetchItem(itemId)
    .then(loadFromItem)
    .catch((err) => {
      statusErr.hidden = false;
      statusErr.textContent = `No se pudo abrir el estudio: ${err.message}`;
    });

  return {
    viewName: "transcribe",
    getItemId() {
      return itemId;
    },
    updateItem(nextItem) {
      loadFromItem(nextItem);
      showSaved("Borrador actualizado");
    },
    unmount() {
      stopLoop();
      onPointerUp();
      if (feedbackTimer) clearTimeout(feedbackTimer);
      document.removeEventListener("keydown", onKeyDown);
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    },
  };
}
