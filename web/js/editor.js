import {
  deleteItem,
  deleteItemCover,
  deleteTrack,
  deleteTrackAudio,
  fetchItem,
  fetchTrackDiff,
  formatTrackLyrics,
  refreshItemCover,
  refreshTrackGenius,
  revertTrackToGenius,
  submitSync,
  submitTranscribeTrack,
  updateItemMetadata,
  updateTrackLyrics,
  uploadItemCover,
} from "./api.js";
import { confirmDialog } from "./dialog.js";
import { icon } from "./icons.js";
import { mountTimingPanel } from "./timing.js";
import {
  appState,
  createCoverElement,
  navigateToItem,
  navigateToLibrary,
} from "./state.js";

function pad2(n) {
  return String(n).padStart(2, "0");
}

function formatClock(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${pad2(m)}:${pad2(s)}`;
}

function formatClockPrecise(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "--:--.--";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const cs = Math.floor((sec - Math.floor(sec)) * 100);
  return `${pad2(m)}:${pad2(s)}.${pad2(cs)}`;
}

function makeTimingsPreview(track) {
  const lines = (track?.lines || []).filter(
    (line) => Number.isFinite(Number(line.start)) && String(line.text || "").trim()
  );
  if (!lines.length) return null;

  const details = document.createElement("details");
  details.className = "lyrics-timings";
  details.open = true;

  const summary = document.createElement("summary");
  summary.className = "lyrics-timings-summary";
  summary.textContent = `Marcas de tiempo actuales · ${lines.length} versos`;
  details.appendChild(summary);

  const list = document.createElement("ol");
  list.className = "lyrics-timings-list";
  lines.forEach((line) => {
    const row = document.createElement("li");
    row.className = "lyrics-timings-row";

    const time = document.createElement("span");
    time.className = "lyrics-timings-time";
    time.textContent = `${formatClockPrecise(Number(line.start))} → ${formatClockPrecise(Number(line.end))}`;

    const text = document.createElement("span");
    text.className = "lyrics-timings-text";
    text.textContent = line.text;

    if (Number.isFinite(Number(line.confidence))) {
      row.title = `Confianza ${Math.round(Number(line.confidence) * 100)}%`;
    }

    row.appendChild(time);
    row.appendChild(text);
    list.appendChild(row);
  });
  details.appendChild(list);
  return details;
}

export function mountEditor(
  container,
  itemId,
  initialTrackNumber,
  { onBack, onItemChanged, initialTab, onJobStarted }
) {
  let item = null;
  let activeTab = initialTab === "timing" ? "timing" : "details"; // "details" | "lyrics" | "diff"
  let selectedTrackNum = initialTrackNumber || 1;
  let diffPayload = null;
  let feedbackTimer = null;
  let lyricsTextarea = null;
  let editsAudio = null;
  let currentLineIndex = -1;
  let stopAt = null;
  let diffRowByLine = new Map();
  let activeDiffRowEl = null;
  let timingPanel = null;
  let pendingRealignTrack = null;

  const shell = document.createElement("div");
  shell.className = "editor-shell";

  const topbar = document.createElement("header");
  topbar.className = "editor-topbar";

  const topLeft = document.createElement("div");
  topLeft.className = "editor-top-left";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "back-lib-btn";
  backBtn.appendChild(icon("arrowLeft", 15));
  backBtn.appendChild(document.createTextNode("Volver"));
  backBtn.addEventListener("click", () => {
    if (onBack) onBack(itemId);
  });

  const titleGroup = document.createElement("div");
  titleGroup.className = "editor-title-group";
  const kicker = document.createElement("span");
  kicker.className = "editor-kicker";
  kicker.textContent = "Stichos · Editor";
  const heading = document.createElement("h1");
  heading.className = "editor-title";
  heading.textContent = "Cargando...";
  titleGroup.appendChild(kicker);
  titleGroup.appendChild(heading);

  topLeft.appendChild(backBtn);
  topLeft.appendChild(titleGroup);

  const rightBar = document.createElement("div");
  rightBar.className = "editor-btn-group";

  const savedPill = document.createElement("span");
  savedPill.className = "settings-save-pill";
  savedPill.hidden = true;
  savedPill.textContent = "Guardado";

  const openPlayerBtn = document.createElement("button");
  openPlayerBtn.type = "button";
  openPlayerBtn.className = "secondary-btn";
  openPlayerBtn.appendChild(icon("play", 14));
  openPlayerBtn.appendChild(document.createTextNode("Abrir reproductor"));
  openPlayerBtn.addEventListener("click", () => navigateToItem(itemId, selectedTrackNum));

  rightBar.appendChild(savedPill);
  rightBar.appendChild(openPlayerBtn);

  topbar.appendChild(topLeft);
  topbar.appendChild(rightBar);

  const tabsRow = document.createElement("div");
  tabsRow.className = "editor-tabs";
  const tabDefs = [
    ["details", "Detalles y portada", "disc"],
    ["lyrics", "Editar letra", "edit"],
    ["diff", "Comparar con Genius", "gitCompare"],
    ["timing", "Tiempos", "mic"],
  ];
  const tabBtns = {};
  tabDefs.forEach(([key, lbl, ic]) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "editor-tab-btn" + (key === activeTab ? " is-active" : "");
    btn.appendChild(icon(ic, 15));
    btn.appendChild(document.createTextNode(lbl));
    btn.addEventListener("click", () => switchTab(key));
    tabBtns[key] = btn;
    tabsRow.appendChild(btn);
  });

  const body = document.createElement("div");
  const loadingCard = document.createElement("div");
  loadingCard.className = "editor-card";
  loadingCard.style.color = "var(--muted)";
  loadingCard.textContent = "Cargando datos...";
  body.appendChild(loadingCard);

  // --- Mini reproductor persistente (editar con audio) ---
  const audioBar = document.createElement("div");
  audioBar.className = "editor-player";

  const playToggle = document.createElement("button");
  playToggle.type = "button";
  playToggle.className = "editor-player-toggle";
  playToggle.title = "Reproducir / pausar";
  playToggle.setAttribute("aria-label", "Reproducir / pausar");
  playToggle.appendChild(icon("play", 18));
  playToggle.addEventListener("click", toggleEditorPlayback);

  const playerMeta = document.createElement("div");
  playerMeta.className = "editor-player-meta";
  const playerTrackName = document.createElement("div");
  playerTrackName.className = "editor-player-track";
  playerTrackName.textContent = "Sin pista";
  const playerTime = document.createElement("div");
  playerTime.className = "editor-player-time";
  playerTime.textContent = "00:00 / 00:00";
  playerMeta.appendChild(playerTrackName);
  playerMeta.appendChild(playerTime);

  const seekRange = document.createElement("input");
  seekRange.type = "range";
  seekRange.className = "editor-player-seek";
  seekRange.min = "0";
  seekRange.max = "1000";
  seekRange.value = "0";
  seekRange.setAttribute("aria-label", "Posición del audio");
  seekRange.addEventListener("input", () => {
    if (!editsAudio || !Number.isFinite(editsAudio.duration)) return;
    editsAudio.currentTime = (Number(seekRange.value) / 1000) * editsAudio.duration;
    updateEditorPlayerUI();
  });

  const playerActions = document.createElement("div");
  playerActions.className = "editor-player-actions";

  const prevLineBtn = document.createElement("button");
  prevLineBtn.type = "button";
  prevLineBtn.className = "editor-player-btn";
  prevLineBtn.title = "Verso anterior";
  prevLineBtn.setAttribute("aria-label", "Verso anterior");
  prevLineBtn.appendChild(icon("skipBack", 15));
  prevLineBtn.addEventListener("click", () => stepEditorLine(-1));

  const playLineBtn = document.createElement("button");
  playLineBtn.type = "button";
  playLineBtn.className = "editor-player-line-btn";
  playLineBtn.title = "Reproducir el verso bajo el cursor";
  playLineBtn.appendChild(icon("play", 14));
  playLineBtn.appendChild(document.createTextNode("Frase"));
  playLineBtn.addEventListener("click", () => {
    const idx =
      activeTab === "lyrics" && lyricsTextarea
        ? textareaLineIndex(lyricsTextarea)
        : currentLineIndex;
    if (idx >= 0) playEditorLine(idx);
  });

  const nextLineBtn = document.createElement("button");
  nextLineBtn.type = "button";
  nextLineBtn.className = "editor-player-btn";
  nextLineBtn.title = "Verso siguiente";
  nextLineBtn.setAttribute("aria-label", "Verso siguiente");
  nextLineBtn.appendChild(icon("skipForward", 15));
  nextLineBtn.addEventListener("click", () => stepEditorLine(1));

  const stopLabel = document.createElement("label");
  stopLabel.className = "editor-player-check";
  const stopCheck = document.createElement("input");
  stopCheck.type = "checkbox";
  stopCheck.checked = true;
  stopLabel.appendChild(stopCheck);
  stopLabel.appendChild(document.createTextNode("Parar al final"));

  const autoLabel = document.createElement("label");
  autoLabel.className = "editor-player-check";
  const autoCheck = document.createElement("input");
  autoCheck.type = "checkbox";
  autoLabel.appendChild(autoCheck);
  autoLabel.appendChild(document.createTextNode("Auto al mover cursor"));

  playerActions.appendChild(prevLineBtn);
  playerActions.appendChild(playLineBtn);
  playerActions.appendChild(nextLineBtn);
  playerActions.appendChild(stopLabel);
  playerActions.appendChild(autoLabel);

  audioBar.appendChild(playToggle);
  audioBar.appendChild(playerMeta);
  audioBar.appendChild(seekRange);
  audioBar.appendChild(playerActions);

  editsAudio = new Audio();
  editsAudio.preload = "metadata";
  editsAudio.addEventListener("play", () => {
    playToggle.replaceChildren(icon("pause", 18));
  });
  editsAudio.addEventListener("pause", () => {
    playToggle.replaceChildren(icon("play", 18));
  });
  editsAudio.addEventListener("timeupdate", handleEditorTimeUpdate);
  editsAudio.addEventListener("loadedmetadata", updateEditorPlayerUI);
  editsAudio.addEventListener("ended", () => {
    stopAt = null;
    updateEditorPlayerUI();
  });

  shell.appendChild(topbar);
  shell.appendChild(tabsRow);
  shell.appendChild(audioBar);
  shell.appendChild(body);

  container.innerHTML = "";
  container.appendChild(shell);

  function showSaved(msg = "Guardado") {
    savedPill.textContent = msg;
    savedPill.hidden = false;
    if (feedbackTimer) clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => {
      savedPill.hidden = true;
    }, 2600);
  }

  function currentTrack() {
    const tracks = item?.tracks || [];
    return tracks.find((t) => t.number === selectedTrackNum) || tracks[0] || null;
  }

  function normalizeLineText(text) {
    return (text || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function linesToRawText(lines) {
    const out = [];
    let activeSection = null;
    (lines || []).forEach((line, idx) => {
      const section = line.section;
      const sectionStart = Boolean(line.sectionStart);
      if (section && (sectionStart || (idx === 0 && section !== activeSection) || section !== activeSection)) {
        if (out.length) out.push("");
        out.push(`[${section}]`);
        activeSection = section;
      } else if (section == null && activeSection != null) {
        if (out.length) out.push("");
        activeSection = null;
      }
      out.push(line.text || "");
    });
    return out.join("\n").trim();
  }

  function mapRawLines(rawText, lines) {
    const raw = (rawText || "").split("\n");
    const map = new Array(raw.length).fill(null);
    let lineIdx = 0;
    for (let i = 0; i < raw.length; i++) {
      const trimmed = raw[i].trim();
      if (!trimmed) continue;
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) continue;
      if (lineIdx < lines.length) {
        map[i] = lineIdx;
        lineIdx += 1;
      }
    }
    return map;
  }

  function resolveLineIndex(text, approx, lines) {
    const norm = normalizeLineText(text);
    if (norm) {
      let best = -1;
      let bestDist = Infinity;
      lines.forEach((line, i) => {
        if (normalizeLineText(line.text) !== norm) return;
        const dist = Math.abs(i - approx);
        if (dist < bestDist) {
          bestDist = dist;
          best = i;
        }
      });
      if (best >= 0) return best;
    }
    return approx >= 0 && approx < lines.length ? approx : -1;
  }

  function textareaLineIndex(textarea) {
    const lines = currentTrack()?.lines || [];
    if (!textarea || !lines.length) return -1;
    const value = textarea.value || "";
    const pos = textarea.selectionStart || 0;
    const rawLines = value.split("\n");
    const rawIndex = value.slice(0, pos).split("\n").length - 1;
    const map = mapRawLines(value, lines);
    const approx = map[rawIndex] ?? -1;
    if (approx >= 0) {
      return resolveLineIndex(rawLines[rawIndex] || "", approx, lines);
    }
    for (let i = rawIndex + 1; i < map.length; i++) {
      if (map[i] != null) return map[i];
    }
    for (let i = rawIndex - 1; i >= 0; i--) {
      if (map[i] != null) return map[i];
    }
    return -1;
  }

  function diffRowLineIndex(row) {
    const track = currentTrack();
    const lines = track?.lines || [];
    if (!lines.length || row.left == null) return -1;
    const rawText = track.rawText || linesToRawText(lines);
    const map = mapRawLines(rawText, lines);
    let approx = -1;
    if (row.leftNum) {
      const rawIdx = row.leftNum - 1;
      approx = map[rawIdx] ?? -1;
      if (approx < 0) {
        for (let i = rawIdx + 1; i < map.length; i++) {
          if (map[i] != null) {
            approx = map[i];
            break;
          }
        }
      }
      if (approx < 0) {
        for (let i = rawIdx - 1; i >= 0; i--) {
          if (map[i] != null) {
            approx = map[i];
            break;
          }
        }
      }
    }
    return resolveLineIndex(row.left, approx, lines);
  }

  function editorOffset() {
    const value = Number(appState.playerSettings?.defaultOffset ?? 0);
    return Number.isFinite(value) ? value : 0;
  }

  function isTimedLine(line) {
    return Number.isFinite(Number(line?.start));
  }

  function editorLineIndexAt(t) {
    const lines = currentTrack()?.lines || [];
    let idx = -1;
    for (let i = 0; i < lines.length; i++) {
      const start = Number(lines[i].start);
      if (!Number.isFinite(start)) continue;
      if (start <= t) idx = i;
      else break;
    }
    return idx;
  }

  function highlightDiffRow(index) {
    if (activeDiffRowEl) activeDiffRowEl.classList.remove("is-playing");
    activeDiffRowEl = diffRowByLine.get(index) || null;
    if (activeDiffRowEl) activeDiffRowEl.classList.add("is-playing");
  }

  function setEditorTrack(track) {
    const src = track?.audioSrc || "";
    playerTrackName.textContent = track ? track.title : "Sin pista";
    const hasAudio = Boolean(src);
    const hasLines = (track?.lines || []).some(isTimedLine);
    playToggle.disabled = !hasAudio;
    seekRange.disabled = !hasAudio;
    prevLineBtn.disabled = !hasAudio || !hasLines;
    nextLineBtn.disabled = !hasAudio || !hasLines;
    playLineBtn.disabled = !hasAudio || !hasLines;

    if (src) {
      if (editsAudio.getAttribute("src") !== src) {
        editsAudio.pause();
        editsAudio.setAttribute("src", src);
        editsAudio.load();
        playToggle.replaceChildren(icon("play", 18));
      }
    } else {
      editsAudio.pause();
      editsAudio.removeAttribute("src");
      editsAudio.load();
      playToggle.replaceChildren(icon("play", 18));
    }

    currentLineIndex = -1;
    stopAt = null;
    activeDiffRowEl = null;
    updateEditorPlayerUI();
  }

  function updateEditorPlayerUI() {
    const duration = Number.isFinite(editsAudio?.duration) ? editsAudio.duration : 0;
    const current = Number.isFinite(editsAudio?.currentTime) ? editsAudio.currentTime : 0;
    const lines = currentTrack()?.lines || [];
    let suffix = "";
    if (lines.length) {
      const playing = editorLineIndexAt(current + editorOffset());
      if (playing >= 0) suffix = ` · verso ${playing + 1}/${lines.length}`;
    }
    playerTime.textContent = `${formatClock(current)} / ${formatClock(duration)}${suffix}`;
    if (duration > 0) {
      seekRange.value = String(Math.round((current / duration) * 1000));
    }
    playLineBtn.disabled = !editsAudio?.getAttribute("src") || !lines.some(isTimedLine);
  }

  function handleEditorTimeUpdate() {
    if (stopAt != null && editsAudio.currentTime >= stopAt - 0.03) {
      editsAudio.pause();
      stopAt = null;
    }
    updateEditorPlayerUI();
    const playing = editorLineIndexAt(editsAudio.currentTime + editorOffset());
    if (playing >= 0) {
      currentLineIndex = playing;
      highlightDiffRow(playing);
    }
  }

  function toggleEditorPlayback() {
    if (!editsAudio?.getAttribute("src")) return;
    if (editsAudio.paused) {
      stopAt = null;
      editsAudio.play().catch(() => {});
    } else {
      editsAudio.pause();
    }
  }

  function stopEditorPlayback() {
    if (!editsAudio) return;
    stopAt = null;
    if (!editsAudio.paused) editsAudio.pause();
    updateEditorPlayerUI();
  }

  function handleEditorShortcut(e) {
    if (e.key !== "Escape" || e.defaultPrevented || appState.modalOpen) return;
    if (activeTab === "timing" || !editsAudio?.getAttribute("src")) return;
    e.preventDefault();
    if (editsAudio.paused) {
      stopAt = null;
      if (editsAudio.ended) editsAudio.currentTime = 0;
      editsAudio.play().catch(() => {});
    } else {
      stopEditorPlayback();
    }
  }
  document.addEventListener("keydown", handleEditorShortcut);

  function playEditorLine(index) {
    const track = currentTrack();
    const line = track?.lines?.[index];
    if (!line || !track?.audioSrc) return;
    const start = Number(line.start);
    if (!Number.isFinite(start)) return;
    const end = Number(line.end);
    const offset = editorOffset();
    editsAudio.currentTime = Math.max(0, start - offset + 0.02);
    stopAt =
      stopCheck.checked && Number.isFinite(end) && end > start
        ? Math.max(0, end - offset)
        : null;
    currentLineIndex = index;
    updateEditorPlayerUI();
    highlightDiffRow(index);
    editsAudio.play().catch(() => {});
  }

  function stepEditorLine(delta) {
    const lines = currentTrack()?.lines || [];
    if (!lines.length) return;
    let base = currentLineIndex;
    if (base < 0) base = editorLineIndexAt(editsAudio.currentTime + editorOffset());
    const next = Math.min(lines.length - 1, Math.max(0, (base < 0 ? 0 : base) + delta));
    playEditorLine(next);
  }

  function switchTab(next) {
    if (next !== "timing" && timingPanel) {
      timingPanel.unmount();
      timingPanel = null;
    }
    activeTab = next;
    if (next !== "lyrics") lyricsTextarea = null;
    audioBar.hidden = next === "timing";
    Object.entries(tabBtns).forEach(([k, btn]) => {
      btn.classList.toggle("is-active", k === next);
    });
    renderActiveTab();
  }

  function renderDetailsTab() {
    const card = document.createElement("section");
    card.className = "editor-card";

    const grid = document.createElement("div");
    grid.className = "editor-meta-grid";

    // Left: Cover upload & refresh
    const coverBox = document.createElement("div");
    coverBox.className = "cover-editor-box";

    const dropzone = document.createElement("div");
    dropzone.className = "cover-dropzone";
    dropzone.title = "Haz clic o arrastra una imagen para cambiar la portada";
    dropzone.appendChild(createCoverElement(item));

    const overlay = document.createElement("div");
    overlay.className = "cover-dropzone-overlay";
    overlay.appendChild(icon("upload", 22));
    const ovTxt = document.createElement("span");
    ovTxt.textContent = "Subir portada";
    overlay.appendChild(ovTxt);
    dropzone.appendChild(overlay);

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/png,image/jpeg,image/webp,image/gif";
    fileInput.hidden = true;

    const coverStatus = document.createElement("div");
    coverStatus.style.fontSize = "0.8rem";
    coverStatus.style.color = "var(--muted)";

    async function handleFileUpload(file) {
      if (!file) return;
      coverStatus.style.color = "var(--muted)";
      coverStatus.textContent = "Subiendo imagen...";
      try {
        item = await uploadItemCover(item.id, file);
        showSaved("Portada actualizada");
        if (onItemChanged) await onItemChanged(item);
        renderActiveTab();
      } catch (err) {
        coverStatus.style.color = "#f39a90";
        coverStatus.textContent = err.message;
      }
    }

    dropzone.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => {
      if (fileInput.files && fileInput.files[0]) {
        handleFileUpload(fileInput.files[0]);
      }
    });
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("is-dragover");
    });
    dropzone.addEventListener("dragleave", () => {
      dropzone.classList.remove("is-dragover");
    });
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("is-dragover");
      const file = e.dataTransfer?.files?.[0];
      if (file) handleFileUpload(file);
    });

    const coverActions = document.createElement("div");
    coverActions.className = "cover-actions-col";

    const uploadBtn = document.createElement("button");
    uploadBtn.type = "button";
    uploadBtn.className = "secondary-btn";
    uploadBtn.appendChild(icon("upload", 14));
    uploadBtn.appendChild(document.createTextNode("Elegir imagen propia"));
    uploadBtn.addEventListener("click", () => fileInput.click());

    const refreshStreamBtn = document.createElement("button");
    refreshStreamBtn.type = "button";
    refreshStreamBtn.className = "secondary-btn";
    refreshStreamBtn.appendChild(icon("refreshCw", 14));
    refreshStreamBtn.appendChild(document.createTextNode("Buscar en Spotify / Deezer"));
    refreshStreamBtn.addEventListener("click", async () => {
      refreshStreamBtn.disabled = true;
      coverStatus.style.color = "var(--muted)";
      coverStatus.textContent = "Buscando carátula HD...";
      try {
        item = await refreshItemCover(item.id, "auto");
        showSaved("Carátula actualizada");
        if (onItemChanged) await onItemChanged(item);
        renderActiveTab();
      } catch (err) {
        coverStatus.style.color = "#f39a90";
        coverStatus.textContent = err.message;
      } finally {
        refreshStreamBtn.disabled = false;
      }
    });

    coverActions.appendChild(uploadBtn);
    coverActions.appendChild(refreshStreamBtn);

    if (item.coverSrc) {
      const removeCoverBtn = document.createElement("button");
      removeCoverBtn.type = "button";
      removeCoverBtn.className = "secondary-btn";
      removeCoverBtn.appendChild(icon("trash", 14));
      removeCoverBtn.appendChild(document.createTextNode("Quitar portada"));
      removeCoverBtn.addEventListener("click", async () => {
        const confirmed = await confirmDialog({
          title: "Quitar portada",
          message: "¿Quitar la portada actual?",
          confirmLabel: "Quitar",
        });
        if (!confirmed) return;
        removeCoverBtn.disabled = true;
        try {
          item = await deleteItemCover(item.id);
          showSaved("Portada eliminada");
          if (onItemChanged) await onItemChanged(item);
          renderActiveTab();
        } catch (err) {
          coverStatus.style.color = "#f39a90";
          coverStatus.textContent = err.message;
        } finally {
          removeCoverBtn.disabled = false;
        }
      });
      coverActions.appendChild(removeCoverBtn);
    }

    coverBox.appendChild(dropzone);
    coverBox.appendChild(fileInput);
    coverBox.appendChild(coverActions);
    coverBox.appendChild(coverStatus);

    // Right: Metadata & Track titles
    const fieldsCol = document.createElement("div");
    fieldsCol.className = "field-group";
    fieldsCol.style.gap = "14px";

    const artistInput = document.createElement("input");
    artistInput.type = "text";
    artistInput.className = "field-input";
    artistInput.value = item.artist || "";

    const titleInput = document.createElement("input");
    titleInput.type = "text";
    titleInput.className = "field-input";
    titleInput.value = item.title || "";

    const yearInput = document.createElement("input");
    yearInput.type = "text";
    yearInput.className = "field-input";
    yearInput.value = item.year || "";
    yearInput.placeholder = "Ej: 2025";

    const mkField = (lblText, input) => {
      const g = document.createElement("div");
      g.className = "field-group";
      const l = document.createElement("label");
      l.className = "field-label";
      l.textContent = lblText;
      g.appendChild(l);
      g.appendChild(input);
      return g;
    };

    const row = document.createElement("div");
    row.className = "field-row";
    row.appendChild(mkField("Artista", artistInput));
    row.appendChild(mkField("Año", yearInput));

    fieldsCol.appendChild(mkField("Título", titleInput));
    fieldsCol.appendChild(row);

    const trackInputs = [];
    if ((item.tracks || []).length > 0) {
      const tracksGroup = document.createElement("div");
      tracksGroup.className = "field-group";
      const tl = document.createElement("label");
      tl.className = "field-label";
      tl.textContent = item.type === "album" ? "Pistas del álbum" : "Pista y audio";
      tracksGroup.appendChild(tl);

      const list = document.createElement("div");
      list.className = "track-titles-list";
      item.tracks.forEach((t) => {
        const tRow = document.createElement("div");
        tRow.className = "track-title-row";
        const num = document.createElement("span");
        num.className = "track-title-num";
        num.textContent = pad2(t.number);
        const inp = document.createElement("input");
        inp.type = "text";
        inp.className = "field-input";
        inp.value = t.title || "";
        trackInputs.push({ number: t.number, input: inp });

        const rowActions = document.createElement("div");
        rowActions.className = "track-row-actions";

        if (t.audioSrc) {
          const delAudioBtn = document.createElement("button");
          delAudioBtn.type = "button";
          delAudioBtn.className = "track-mini-btn";
          delAudioBtn.title = "Eliminar audio y marcas de tiempo de esta pista";
          delAudioBtn.appendChild(icon("volumeX", 14));
          delAudioBtn.addEventListener("click", async () => {
            const confirmed = await confirmDialog({
              title: "Eliminar audio",
              message: `¿Eliminar el audio descargado de "${t.title}"? Se conservará la letra.`,
              confirmLabel: "Eliminar audio",
            });
            if (!confirmed) return;
            try {
              item = await deleteTrackAudio(item.id, t.number);
              showSaved("Audio de pista eliminado");
              if (onItemChanged) await onItemChanged(item);
              renderActiveTab();
            } catch (err) {
              errMsg.hidden = false;
              errMsg.textContent = err.message;
            }
          });
          rowActions.appendChild(delAudioBtn);
        }

        if (item.tracks.length > 1) {
          const delTrackBtn = document.createElement("button");
          delTrackBtn.type = "button";
          delTrackBtn.className = "track-mini-btn is-danger";
          delTrackBtn.title = "Eliminar pista del álbum";
          delTrackBtn.appendChild(icon("trash", 14));
          delTrackBtn.addEventListener("click", async () => {
            const confirmed = await confirmDialog({
              title: "Eliminar pista",
              message: `¿Eliminar definitivamente la pista "${t.title}" del álbum?`,
              confirmLabel: "Eliminar pista",
            });
            if (!confirmed) return;
            try {
              item = await deleteTrack(item.id, t.number);
              if (selectedTrackNum > item.tracks.length) {
                selectedTrackNum = Math.max(1, item.tracks.length);
              }
              showSaved("Pista eliminada");
              if (onItemChanged) await onItemChanged(item);
              renderActiveTab();
            } catch (err) {
              errMsg.hidden = false;
              errMsg.textContent = err.message;
            }
          });
          rowActions.appendChild(delTrackBtn);
        }

        tRow.appendChild(num);
        tRow.appendChild(inp);
        tRow.appendChild(rowActions);
        list.appendChild(tRow);
      });
      tracksGroup.appendChild(list);
      fieldsCol.appendChild(tracksGroup);
    }

    const errMsg = document.createElement("div");
    errMsg.className = "modal-status is-error";
    errMsg.hidden = true;

    const saveRow = document.createElement("div");
    saveRow.className = "editor-action-row";
    saveRow.style.justifyContent = "flex-end";
    const saveMetaBtn = document.createElement("button");
    saveMetaBtn.type = "button";
    saveMetaBtn.className = "primary-btn";
    saveMetaBtn.appendChild(icon("check", 15));
    saveMetaBtn.appendChild(document.createTextNode("Guardar detalles"));
    saveRow.appendChild(saveMetaBtn);

    saveMetaBtn.addEventListener("click", async () => {
      saveMetaBtn.disabled = true;
      errMsg.hidden = true;
      try {
        const payload = {
          artist: artistInput.value.trim(),
          title: titleInput.value.trim(),
          year: yearInput.value.trim(),
        };
        if (trackInputs.length > 0) {
          payload.tracks = trackInputs.map((ti) => ({
            number: ti.number,
            title: ti.input.value.trim(),
          }));
        }
        item = await updateItemMetadata(item.id, payload);
        heading.textContent = `${item.artist} — ${item.title}`;
        showSaved("Detalles guardados");
        if (onItemChanged) await onItemChanged(item);
        setEditorTrack(currentTrack());
        renderActiveTab();
      } catch (err) {
        errMsg.hidden = false;
        errMsg.textContent = err.message;
      } finally {
        saveMetaBtn.disabled = false;
      }
    });

    fieldsCol.appendChild(errMsg);
    fieldsCol.appendChild(saveRow);

    grid.appendChild(coverBox);
    grid.appendChild(fieldsCol);
    card.appendChild(grid);

    const dangerCard = document.createElement("section");
    dangerCard.className = "danger-card";
    const dangerInfo = document.createElement("div");
    const dTitle = document.createElement("strong");
    dTitle.style.display = "block";
    dTitle.style.marginBottom = "3px";
    dTitle.textContent = item.type === "album" ? "Eliminar álbum de la biblioteca" : "Eliminar canción de la biblioteca";
    const dSub = document.createElement("span");
    dSub.style.fontSize = "0.82rem";
    dSub.style.color = "var(--muted)";
    dSub.textContent = "Borra sus letras, portada, audios descargados y caché de sincronización.";
    dangerInfo.appendChild(dTitle);
    dangerInfo.appendChild(dSub);

    const delItemBtn = document.createElement("button");
    delItemBtn.type = "button";
    delItemBtn.className = "danger-btn";
    delItemBtn.appendChild(icon("trash", 14));
    delItemBtn.appendChild(document.createTextNode("Eliminar ítem"));
    delItemBtn.addEventListener("click", async () => {
      const confirmed = await confirmDialog({
        title: "Eliminar ítem",
        message: `¿Eliminar definitivamente "${item.artist} — ${item.title}"?`,
        confirmLabel: "Eliminar",
      });
      if (!confirmed) return;
      delItemBtn.disabled = true;
      try {
        await deleteItem(item.id);
        if (onItemChanged) await onItemChanged(null);
        navigateToLibrary();
      } catch (err) {
        errMsg.hidden = false;
        errMsg.textContent = err.message;
        delItemBtn.disabled = false;
      }
    });

    dangerCard.appendChild(dangerInfo);
    dangerCard.appendChild(delItemBtn);

    body.innerHTML = "";
    body.appendChild(card);
    body.appendChild(dangerCard);
  }

  function makeTrackPickerRow(onChangeTrack) {
    const row = document.createElement("div");
    row.className = "editor-track-bar";

    const picker = document.createElement("div");
    picker.className = "editor-track-picker";

    const track = currentTrack();
    if ((item.tracks || []).length > 1) {
      const sel = document.createElement("select");
      sel.className = "field-select";
      item.tracks.forEach((t) => {
        const opt = document.createElement("option");
        opt.value = String(t.number);
        opt.textContent = `${pad2(t.number)}. ${t.title}${t.lyricsEdited ? " (editada)" : ""}`;
        if (t.number === selectedTrackNum) opt.selected = true;
        sel.appendChild(opt);
      });
      sel.addEventListener("change", () => {
        selectedTrackNum = Number.parseInt(sel.value, 10) || 1;
        diffPayload = null;
        setEditorTrack(currentTrack());
        onChangeTrack();
      });
      picker.appendChild(sel);
    } else if (track) {
      const titleSpan = document.createElement("strong");
      titleSpan.textContent = track.title;
      picker.appendChild(titleSpan);
    }

    const badge = document.createElement("span");
    badge.className = "edited-badge" + (track?.lyricsEdited ? " is-edited" : "");
    badge.textContent = track?.lyricsEdited
      ? "Modificada respecto a Genius"
      : track?.hasGeniusSnapshot
        ? "Igual que Genius"
        : "Letra principal";

    row.appendChild(picker);
    row.appendChild(badge);
    return row;
  }

  function renderLyricsTab() {
    const card = document.createElement("section");
    card.className = "editor-card";
    const track = currentTrack();

    card.appendChild(makeTrackPickerRow(() => renderLyricsTab()));

    const hint = document.createElement("div");
    hint.className = "settings-note";
    hint.textContent =
      "Tu versión es siempre la principal en el reproductor. Usa líneas entre corchetes como [Verso 1] o [Estribillo] para separar secciones; las marcas de tiempo ya sincronizadas se conservarán automáticamente. Cuando termines de pulir la letra, pulsa «Reajustar tiempos con esta letra» para que Whisper recalcule los tiempos y las marcas de palabra usando tu texto exacto. Pulsa Esc para parar el audio y Esc otra vez para reanudarlo sin usar el ratón.";

    const textarea = document.createElement("textarea");
    textarea.className = "lyrics-textarea";
    textarea.value = track?.rawText || "";
    textarea.placeholder = "[Verso 1]\nEscribe o pega la letra aquí...";

    lyricsTextarea = textarea;
    const syncCursorLine = () => {
      const idx = textareaLineIndex(textarea);
      if (idx === currentLineIndex) return;
      currentLineIndex = idx;
      updateEditorPlayerUI();
      if (autoCheck.checked && idx >= 0) playEditorLine(idx);
    };
    textarea.addEventListener("click", syncCursorLine);
    textarea.addEventListener("select", syncCursorLine);
    textarea.addEventListener("focus", syncCursorLine);
    textarea.addEventListener("keyup", (e) => {
      if (["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(e.key)) {
        syncCursorLine();
      }
    });
    textarea.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        const idx = textareaLineIndex(textarea);
        if (idx >= 0) playEditorLine(idx);
      }
    });

    const errMsg = document.createElement("div");
    errMsg.className = "modal-status is-error";
    errMsg.hidden = true;

    const actions = document.createElement("div");
    actions.className = "editor-action-row";

    const leftBtns = document.createElement("div");
    leftBtns.className = "editor-btn-group";
    const compareBtn = document.createElement("button");
    compareBtn.type = "button";
    compareBtn.className = "secondary-btn";
    compareBtn.appendChild(icon("gitCompare", 14));
    compareBtn.appendChild(document.createTextNode("Comparar con Genius"));
    compareBtn.addEventListener("click", () => switchTab("diff"));

    const openStudioBtn = document.createElement("button");
    openStudioBtn.type = "button";
    openStudioBtn.className = "secondary-btn";
    openStudioBtn.appendChild(icon("mic", 14));
    openStudioBtn.appendChild(document.createTextNode("Abrir estudio de tiempos"));
    openStudioBtn.title = "Abre la pestaña de tiempos para ajustarlos manualmente verso a verso";
    openStudioBtn.addEventListener("click", () => switchTab("timing"));

    const aiBtn = document.createElement("button");
    aiBtn.type = "button";
    aiBtn.className = "secondary-btn";
    aiBtn.appendChild(icon("sparkles", 14));
    aiBtn.appendChild(document.createTextNode("Formatear con IA"));
    aiBtn.title = "Divide la transcripción en versos y secciones con Groq (no guarda)";
    aiBtn.addEventListener("click", async () => {
      if (!track) return;
      aiBtn.disabled = true;
      errMsg.hidden = false;
      errMsg.className = "modal-status";
      errMsg.textContent = "Formateando con IA (puede tardar unos segundos)...";
      try {
        const res = await formatTrackLyrics(item.id, track.number, textarea.value);
        textarea.value = res.formatted || "";
        errMsg.hidden = true;
        showSaved("Letra formateada: revisa y guarda");
      } catch (err) {
        errMsg.className = "modal-status is-error";
        errMsg.textContent = err.message || "No se pudo formatear la letra.";
      } finally {
        aiBtn.disabled = false;
      }
    });

    const alignBtn = document.createElement("button");
    alignBtn.type = "button";
    alignBtn.className = "secondary-btn";
    alignBtn.appendChild(icon("refreshCw", 14));
    alignBtn.appendChild(document.createTextNode("Reajustar tiempos con esta letra"));
    alignBtn.disabled = !appState.syncReady;
    alignBtn.title =
      "Vuelve a pasar Whisper usando la letra actual para recalcular tiempos y marcas de palabra sin cambiar el texto";
    alignBtn.addEventListener("click", async () => {
      if (!track) return;
      const ok = await confirmDialog({
        title: "Reajustar tiempos con esta letra",
        message: `Se volverá a transcribir el audio de "${track.title}" con Whisper tomando como referencia tu letra actual para recalcular los tiempos y las marcas de cada palabra. El texto no se modificará. Puede tardar unos minutos. ¿Continuar?`,
        confirmLabel: "Reajustar",
      });
      if (!ok) return;
      alignBtn.disabled = true;
      errMsg.hidden = false;
      errMsg.className = "modal-status";
      errMsg.textContent = "Guardando letra y lanzando Whisper...";
      try {
        if (textarea.value.trim() !== (track.rawText || "").trim()) {
          item = await updateTrackLyrics(item.id, track.number, textarea.value);
          if (onItemChanged) await onItemChanged(item);
        }
        pendingRealignTrack = track.number;
        const resp = await submitSync(item.id, {
          trackNumber: track.number,
          forceTranscribe: true,
        });
        if (onJobStarted) onJobStarted(resp.job);
        errMsg.textContent =
          "Reajustando tiempos con Whisper... el editor se actualizará al terminar.";
      } catch (err) {
        pendingRealignTrack = null;
        errMsg.className = "modal-status is-error";
        errMsg.textContent = err.message || "No se pudo lanzar el reajuste de tiempos.";
      } finally {
        alignBtn.disabled = !appState.syncReady;
      }
    });

    const retranscribeBtn = document.createElement("button");
    retranscribeBtn.type = "button";
    retranscribeBtn.className = "secondary-btn";
    retranscribeBtn.appendChild(icon("mic", 14));
    retranscribeBtn.appendChild(document.createTextNode("Re-transcribir con Whisper"));
    retranscribeBtn.disabled = !appState.syncReady;
    retranscribeBtn.title = "Reemplaza la letra y los tiempos actuales por una nueva transcripción";
    retranscribeBtn.addEventListener("click", async () => {
      if (!track) return;
      const ok = await confirmDialog({
        title: "Re-transcribir con Whisper",
        message: `Esto reemplazará la letra y los tiempos actuales de "${track.title}" por una nueva transcripción de Whisper. ¿Continuar?`,
        confirmLabel: "Re-transcribir",
      });
      if (!ok) return;
      retranscribeBtn.disabled = true;
      errMsg.hidden = false;
      errMsg.className = "modal-status";
      errMsg.textContent = "Transcribiendo con Whisper...";
      try {
        const resp = await submitTranscribeTrack(item.id, track.number, {
          forceTranscribe: true,
        });
        if (onJobStarted) onJobStarted(resp.job);
      } catch (err) {
        errMsg.className = "modal-status is-error";
        errMsg.textContent = err.message || "No se pudo iniciar la transcripción.";
      } finally {
        retranscribeBtn.disabled = false;
      }
    });

    leftBtns.appendChild(compareBtn);
    leftBtns.appendChild(openStudioBtn);
    leftBtns.appendChild(aiBtn);
    leftBtns.appendChild(alignBtn);
    leftBtns.appendChild(retranscribeBtn);

    const rightBtns = document.createElement("div");
    rightBtns.className = "editor-btn-group";
    const saveLyricsBtn = document.createElement("button");
    saveLyricsBtn.type = "button";
    saveLyricsBtn.className = "primary-btn";
    saveLyricsBtn.appendChild(icon("check", 15));
    saveLyricsBtn.appendChild(document.createTextNode("Guardar letra"));
    rightBtns.appendChild(saveLyricsBtn);

    saveLyricsBtn.addEventListener("click", async () => {
      if (!track) return;
      saveLyricsBtn.disabled = true;
      errMsg.hidden = true;
      try {
        item = await updateTrackLyrics(item.id, track.number, textarea.value);
        diffPayload = null;
        showSaved("Letra guardada");
        if (onItemChanged) await onItemChanged(item);
        setEditorTrack(currentTrack());
        renderLyricsTab();
      } catch (err) {
        errMsg.hidden = false;
        errMsg.className = "modal-status is-error";
        errMsg.textContent = err.message;
      } finally {
        saveLyricsBtn.disabled = false;
      }
    });

    actions.appendChild(leftBtns);
    actions.appendChild(rightBtns);

    const timingsPreview = makeTimingsPreview(track);

    card.appendChild(hint);
    card.appendChild(textarea);
    if (timingsPreview) card.appendChild(timingsPreview);
    card.appendChild(errMsg);
    card.appendChild(actions);

    body.innerHTML = "";
    body.appendChild(card);
  }

  async function applyBlockFromGenius(blockIdx) {
    if (!diffPayload) return;
    const blocks = diffPayload.diff?.blocks || [];
    const newLines = [];
    blocks.forEach((b, i) => {
      const txt = i === blockIdx ? b.rightText : b.leftText;
      if (txt) {
        newLines.push(...txt.split("\n"));
      }
    });
    const mergedRaw = newLines.join("\n");
    item = await updateTrackLyrics(item.id, selectedTrackNum, mergedRaw);
    diffPayload = await fetchTrackDiff(item.id, selectedTrackNum);
    showSaved("Bloque aplicado");
    if (onItemChanged) await onItemChanged(item);
    setEditorTrack(currentTrack());
    renderDiffContent();
  }

  function renderDiffContent() {
    const card = document.createElement("section");
    card.className = "editor-card";

    card.appendChild(
      makeTrackPickerRow(() => {
        loadAndRenderDiff();
      })
    );

    const track = currentTrack();
    const diff = diffPayload?.diff;
    diffRowByLine = new Map();
    activeDiffRowEl = null;

    const toolbar = document.createElement("div");
    toolbar.className = "editor-action-row";

    const leftTools = document.createElement("div");
    leftTools.className = "editor-btn-group";

    const checkGeniusBtn = document.createElement("button");
    checkGeniusBtn.type = "button";
    checkGeniusBtn.className = "secondary-btn";
    checkGeniusBtn.appendChild(icon("refreshCw", 14));
    checkGeniusBtn.appendChild(document.createTextNode("Consultar Genius ahora"));
    leftTools.appendChild(checkGeniusBtn);

    const geniusQuery = `${item?.artist || ""} ${track?.title || ""}`.trim();
    const geniusSearchLink = document.createElement("a");
    geniusSearchLink.className = "secondary-btn";
    geniusSearchLink.href = `https://genius.com/search?q=${encodeURIComponent(geniusQuery)}`;
    geniusSearchLink.target = "_blank";
    geniusSearchLink.rel = "noopener noreferrer";
    geniusSearchLink.appendChild(icon("search", 14));
    geniusSearchLink.appendChild(document.createTextNode("Buscar en Genius"));
    leftTools.appendChild(geniusSearchLink);

    if (diffPayload?.geniusUrl) {
      const geniusPageLink = document.createElement("a");
      geniusPageLink.className = "secondary-btn";
      geniusPageLink.href = diffPayload.geniusUrl;
      geniusPageLink.target = "_blank";
      geniusPageLink.rel = "noopener noreferrer";
      geniusPageLink.appendChild(icon("link", 14));
      geniusPageLink.appendChild(document.createTextNode("Abrir en Genius"));
      leftTools.appendChild(geniusPageLink);
    }

    const rightTools = document.createElement("div");
    rightTools.className = "editor-btn-group";
    const revertBtn = document.createElement("button");
    revertBtn.type = "button";
    revertBtn.className = "secondary-btn";
    revertBtn.disabled = !diffPayload?.hasGeniusSnapshot || diff?.identical;
    revertBtn.appendChild(icon("undo", 14));
    revertBtn.appendChild(document.createTextNode("Volver a la letra de Genius"));
    rightTools.appendChild(revertBtn);

    toolbar.appendChild(leftTools);
    toolbar.appendChild(rightTools);
    card.appendChild(toolbar);

    const errMsg = document.createElement("div");
    errMsg.className = "modal-status is-error";
    errMsg.hidden = true;
    card.appendChild(errMsg);

    checkGeniusBtn.addEventListener("click", async () => {
      if (!track) return;
      checkGeniusBtn.disabled = true;
      errMsg.hidden = true;
      try {
        diffPayload = await refreshTrackGenius(item.id, track.number);
        item = await fetchItem(item.id);
        showSaved("Genius consultado");
        setEditorTrack(currentTrack());
        renderDiffContent();
      } catch (err) {
        errMsg.hidden = false;
        errMsg.className = "modal-status is-error";
        errMsg.textContent = err.message;
      } finally {
        checkGeniusBtn.disabled = false;
      }
    });

    revertBtn.addEventListener("click", async () => {
      if (!track) return;
      const ok = await confirmDialog({
        title: "Volver a la letra de Genius",
        message: `¿Restaurar toda la letra de "${track.title}" a la versión de Genius? Se conservarán las marcas de tiempo.`,
        confirmLabel: "Restaurar",
      });
      if (!ok) return;
      revertBtn.disabled = true;
      errMsg.hidden = true;
      try {
        item = await revertTrackToGenius(item.id, track.number);
        diffPayload = await fetchTrackDiff(item.id, track.number);
        showSaved("Letra restaurada a Genius");
        if (onItemChanged) await onItemChanged(item);
        setEditorTrack(currentTrack());
        renderDiffContent();
      } catch (err) {
        errMsg.hidden = false;
        errMsg.className = "modal-status is-error";
        errMsg.textContent = err.message;
      } finally {
        revertBtn.disabled = false;
      }
    });

    if (!diffPayload?.hasGeniusSnapshot) {
      const notice = document.createElement("div");
      notice.className = "diff-banner";
      const noticeText = document.createElement("div");
      noticeText.style.color = "var(--muted)";
      noticeText.style.fontSize = "0.86rem";
      noticeText.style.lineHeight = "1.5";
      noticeText.textContent =
        "No hay copia de la letra de Genius para esta pista. La letra actual es tu transcripción de Whisper, no una letra de Genius. Comprueba en Genius si la canción existe:";
      const noticeLink = document.createElement("a");
      noticeLink.className = "secondary-btn";
      noticeLink.href = `https://genius.com/search?q=${encodeURIComponent(geniusQuery)}`;
      noticeLink.target = "_blank";
      noticeLink.rel = "noopener noreferrer";
      noticeLink.style.marginTop = "10px";
      noticeLink.appendChild(icon("search", 14));
      noticeLink.appendChild(document.createTextNode("Buscar en Genius"));
      notice.appendChild(noticeText);
      notice.appendChild(noticeLink);
      card.appendChild(notice);
    } else if (diff) {
      const banner = document.createElement("div");
      banner.className = "diff-banner" + (diff.identical ? " is-identical" : "");

      const statsWrap = document.createElement("div");
      statsWrap.className = "diff-stats";
      if (diff.identical) {
        const okTxt = document.createElement("span");
        okTxt.style.color = "#7ee0a8";
        okTxt.style.fontWeight = "600";
        okTxt.textContent = diffPayload.hasGeniusSnapshot
          ? "Tu letra es idéntica a la de Genius."
          : "No hay copia previa de Genius; pulsa «Consultar Genius ahora» para comprobar cambios online.";
        statsWrap.appendChild(okTxt);
      } else {
        const s = diff.stats || {};
        if (s.changed) {
          const p = document.createElement("span");
          p.className = "diff-stat-pill is-changed";
          p.textContent = `${s.changed} modificadas`;
          statsWrap.appendChild(p);
        }
        if (s.added) {
          const p = document.createElement("span");
          p.className = "diff-stat-pill is-added";
          p.textContent = `${s.added} en Genius`;
          statsWrap.appendChild(p);
        }
        if (s.removed) {
          const p = document.createElement("span");
          p.className = "diff-stat-pill is-removed";
          p.textContent = `${s.removed} solo en tu letra`;
          statsWrap.appendChild(p);
        }
      }
      banner.appendChild(statsWrap);
      card.appendChild(banner);

      const headCols = document.createElement("div");
      headCols.className = "diff-head-cols";
      const hLeft = document.createElement("span");
      hLeft.textContent = "Tu letra (Principal)";
      const hRight = document.createElement("span");
      hRight.textContent = "Genius";
      headCols.appendChild(hLeft);
      headCols.appendChild(hRight);
      card.appendChild(headCols);

      const blocksWrap = document.createElement("div");
      blocksWrap.className = "diff-blocks";

      (diff.blocks || []).forEach((block, idx) => {
        const blockEl = document.createElement("div");
        blockEl.className = "diff-block" + (block.type === "diff" ? " is-diff" : "");

        if (block.type === "diff") {
          const bBar = document.createElement("div");
          bBar.className = "diff-block-bar";
          const bTitle = document.createElement("span");
          bTitle.textContent = "Diferencia detectada";
          const useBtn = document.createElement("button");
          useBtn.type = "button";
          useBtn.className = "diff-use-btn";
          useBtn.textContent = "Usar este bloque de Genius";
          useBtn.addEventListener("click", async () => {
            useBtn.disabled = true;
            try {
              await applyBlockFromGenius(idx);
            } catch (err) {
              errMsg.hidden = false;
              errMsg.textContent = err.message;
              useBtn.disabled = false;
            }
          });
          bBar.appendChild(bTitle);
          bBar.appendChild(useBtn);
          blockEl.appendChild(bBar);
        }

        (block.rows || []).forEach((r) => {
          const rowEl = document.createElement("div");
          rowEl.className = `diff-row is-${r.type}`;

          const leftCell = document.createElement("div");
          leftCell.className = "diff-cell diff-cell--left";
          const lNum = document.createElement("span");
          lNum.className = "diff-lnum";
          lNum.textContent = r.leftNum ? String(r.leftNum) : "";
          const lTxt = document.createElement("span");
          lTxt.className = "diff-ltxt";
          lTxt.textContent = r.left !== null ? r.left : "";
          leftCell.appendChild(lNum);
          leftCell.appendChild(lTxt);

          const rightCell = document.createElement("div");
          rightCell.className = "diff-cell diff-cell--right";
          const rNum = document.createElement("span");
          rNum.className = "diff-lnum";
          rNum.textContent = r.rightNum ? String(r.rightNum) : "";
          const rTxt = document.createElement("span");
          rTxt.className = "diff-ltxt";
          rTxt.textContent = r.right !== null ? r.right : "";
          rightCell.appendChild(rNum);
          rightCell.appendChild(rTxt);

          rowEl.appendChild(leftCell);
          rowEl.appendChild(rightCell);

          const lineIdx = diffRowLineIndex(r);
          if (lineIdx >= 0) {
            rowEl.classList.add("is-playable");
            rowEl.title = "Reproducir este verso";
            diffRowByLine.set(lineIdx, rowEl);
            rowEl.addEventListener("click", () => {
              currentLineIndex = lineIdx;
              playEditorLine(lineIdx);
              highlightDiffRow(lineIdx);
            });
          }

          blockEl.appendChild(rowEl);
        });

        blocksWrap.appendChild(blockEl);
      });

      card.appendChild(blocksWrap);
    }

    highlightDiffRow(currentLineIndex);

    body.innerHTML = "";
    body.appendChild(card);
  }

  async function loadAndRenderDiff() {
    const loading = document.createElement("div");
    loading.className = "editor-card";
    loading.style.color = "var(--muted)";
    loading.textContent = "Cargando comparación...";
    body.innerHTML = "";
    body.appendChild(loading);

    try {
      diffPayload = await fetchTrackDiff(item.id, selectedTrackNum);
      renderDiffContent();
    } catch (err) {
      loading.style.color = "#f39a90";
      loading.textContent = `Error al cargar diff: ${err.message}`;
    }
  }

  function renderTimingTab() {
    if (!item) return;
    if (timingPanel) {
      timingPanel.unmount();
      timingPanel = null;
    }
    const track = currentTrack();
    if (!track) return;

    body.innerHTML = "";
    audioBar.hidden = true;

    const wrap = document.createElement("div");
    wrap.className = "timing-tab";
    wrap.appendChild(makeTrackPickerRow(() => renderTimingTab()));

    const host = document.createElement("div");
    wrap.appendChild(host);
    body.appendChild(wrap);

    timingPanel = mountTimingPanel(host, {
      itemId: item.id,
      track,
      audio: editsAudio,
      onJobStarted: onJobStarted || null,
      async onSaved(updatedItem) {
        item = updatedItem;
        heading.textContent = `${item.artist} — ${item.title}`;
        if (onItemChanged) await onItemChanged(item);
        setEditorTrack(currentTrack());
        showSaved("Tiempos guardados");
      },
    });
  }

  function renderActiveTab() {
    if (!item) return;
    audioBar.hidden = activeTab === "timing";
    if (activeTab === "details") {
      renderDetailsTab();
    } else if (activeTab === "lyrics") {
      renderLyricsTab();
    } else if (activeTab === "timing") {
      renderTimingTab();
    } else {
      loadAndRenderDiff();
    }
  }

  fetchItem(itemId)
    .then((loaded) => {
      item = loaded;
      const tracks = item.tracks || [];
      if (!tracks.some((t) => t.number === selectedTrackNum) && tracks[0]) {
        selectedTrackNum = tracks[0].number;
      }
      heading.textContent = `${item.artist} — ${item.title}`;
      setEditorTrack(currentTrack());
      renderActiveTab();
    })
    .catch((err) => {
      body.innerHTML = "";
      const errCard = document.createElement("div");
      errCard.className = "editor-card";
      errCard.style.color = "#f39a90";
      errCard.textContent = `No se pudo abrir el editor: ${err.message}`;
      body.appendChild(errCard);
    });

  return {
    viewName: "editor",
    getItemId() {
      return itemId;
    },
    updateItem(nextItem) {
      item = nextItem;
      heading.textContent = `${item.artist} — ${item.title}`;
      setEditorTrack(currentTrack());
      const realignFinished = pendingRealignTrack != null && pendingRealignTrack === selectedTrackNum;
      pendingRealignTrack = null;
      renderActiveTab();
      if (realignFinished) {
        showSaved("Tiempos actualizados");
        requestAnimationFrame(() => {
          const preview = body.querySelector(".lyrics-timings");
          if (!preview) return;
          preview.classList.add("is-updated");
          preview.scrollIntoView({ behavior: "smooth", block: "center" });
          setTimeout(() => preview.classList.remove("is-updated"), 2200);
        });
      }
    },
    unmount() {
      document.removeEventListener("keydown", handleEditorShortcut);
      if (feedbackTimer) clearTimeout(feedbackTimer);
      if (timingPanel) {
        timingPanel.unmount();
        timingPanel = null;
      }
      if (editsAudio) {
        editsAudio.pause();
        editsAudio.removeAttribute("src");
        editsAudio.load();
      }
    },
  };
}
