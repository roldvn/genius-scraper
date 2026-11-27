import { icon } from "./icons.js";
import {
  appState,
  createCoverElement,
  navigateToEditor,
  navigateToLibrary,
  navigateToTiming,
} from "./state.js";

const VOLUME_STORAGE_KEY = "player_volume";

function pad2(n) {
  return String(n).padStart(2, "0");
}

function formatClock(sec) {
  if (!Number.isFinite(sec) || sec < 0) {
    return "00:00";
  }
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${pad2(m)}:${pad2(s)}`;
}

function loadSavedVolume() {
  try {
    const raw = window.localStorage.getItem(VOLUME_STORAGE_KEY);
    const parsed = raw !== null ? Number.parseFloat(raw) : 1.0;
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) return parsed;
  } catch {
    // ignore storage errors
  }
  return 1.0;
}

function renderLineWithWords(el, lineItem) {
  const words = Array.isArray(lineItem.words) ? lineItem.words : [];
  if (!words.length) {
    el.textContent = lineItem.text;
    el._wordSpans = null;
    return;
  }
  const spans = [];
  words.forEach((word, index) => {
    const span = document.createElement("span");
    span.className = "lyric-word";
    span.textContent = word.text;
    span.dataset.start = String(word.start);
    span.dataset.end = String(word.end);
    el.appendChild(span);
    spans.push(span);
    if (index < words.length - 1) {
      el.appendChild(document.createTextNode(" "));
    }
  });
  el._wordSpans = spans;
}

export function mountPlayer(container, initialItem, initialTrackNum, callbacks) {
  let item = initialItem;
  let tracks = item.tracks || [];
  const isSingle = item.type === "song" || tracks.length <= 1;

  let startIdx = 0;
  if (initialTrackNum) {
    const found = tracks.findIndex((t) => t.number === initialTrackNum);
    if (found >= 0) startIdx = found;
  }

  const state = {
    trackIndex: startIdx,
    lineIndex: -1,
    fullMode: Boolean(appState.playerSettings?.defaultFullMode),
    overlayOpen: false,
    autoSync: true,
    syncOffset: Number(appState.playerSettings?.defaultOffset ?? 0.0),
    progressByTrack: {},
    volume: loadSavedVolume(),
    muted: false,
  };

  let teleprompterRefs = null;
  let rafId = null;
  let isDraggingSeek = false;
  let wordLineEls = [];
  let activeWordEl = null;

  // --- Build DOM skeleton ---
  const canvas = document.createElement("div");
  canvas.className = "canvas";

  const topRail = document.createElement("header");
  topRail.className = "top-rail";

  const railLeft = document.createElement("div");
  railLeft.className = "rail-left";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "back-lib-btn";
  backBtn.title = "Volver a la biblioteca";
  backBtn.setAttribute("aria-label", "Volver a la biblioteca");
  backBtn.appendChild(icon("arrowLeft", 15));
  const backLabel = document.createElement("span");
  backLabel.className = "back-lib-label";
  backLabel.textContent = "Biblioteca";
  backBtn.appendChild(backLabel);

  const railCover = document.createElement("div");
  railCover.className = "rail-cover";
  railCover.appendChild(createCoverElement(item));

  const brandBtn = document.createElement("button");
  brandBtn.type = "button";
  brandBtn.className = isSingle ? "brand-btn is-static" : "brand-btn";
  if (!isSingle) brandBtn.title = "Ver tracklist (L)";

  const brandArtist = document.createElement("span");
  brandArtist.className = "brand-artist";
  brandArtist.textContent = item.artist || "";

  const brandAlbum = document.createElement("span");
  brandAlbum.className = "brand-album";
  brandAlbum.textContent = item.title || "";

  brandBtn.appendChild(brandArtist);
  brandBtn.appendChild(brandAlbum);

  railLeft.appendChild(backBtn);
  railLeft.appendChild(railCover);
  railLeft.appendChild(brandBtn);

  const trackStrip = document.createElement("nav");
  trackStrip.className = "track-strip";
  trackStrip.setAttribute("aria-label", "Pistas del álbum");
  trackStrip.hidden = isSingle;

  const railRight = document.createElement("div");
  railRight.style.display = "flex";
  railRight.style.alignItems = "center";
  railRight.style.gap = "8px";
  railRight.style.flexShrink = "0";

  const tracklistBtn = document.createElement("button");
  tracklistBtn.type = "button";
  tracklistBtn.className = "rail-toggle";
  tracklistBtn.title = "Atajo: L";
  tracklistBtn.setAttribute("aria-label", "Tracklist");
  tracklistBtn.hidden = isSingle;
  tracklistBtn.appendChild(icon("listMusic", 15));
  const tracklistLabel = document.createElement("span");
  tracklistLabel.className = "rail-toggle-label";
  tracklistLabel.textContent = "Tracklist";
  tracklistBtn.appendChild(tracklistLabel);

  const shareBtn = document.createElement("button");
  shareBtn.type = "button";
  shareBtn.className = "rail-toggle rail-share-btn";
  shareBtn.title = "Crear historia para compartir (S)";
  shareBtn.setAttribute("aria-label", "Compartir historia");
  shareBtn.appendChild(icon("share2", 15));
  const shareLabel = document.createElement("span");
  shareLabel.className = "rail-share-label";
  shareLabel.textContent = "Compartir";
  shareBtn.appendChild(shareLabel);

  const editBtn = document.createElement("button");
  editBtn.type = "button";
  editBtn.className = "icon-ghost-btn";
  editBtn.title = "Editar portada, detalles y letra";
  editBtn.setAttribute("aria-label", "Editar");
  editBtn.appendChild(icon("edit", 16));
  editBtn.addEventListener("click", () => {
    editBtn.blur();
    navigateToEditor(item.id, currentTrack().number);
  });

  const settingsBtn = document.createElement("button");
  settingsBtn.type = "button";
  settingsBtn.className = "icon-ghost-btn";
  settingsBtn.title = "Configuración";
  settingsBtn.setAttribute("aria-label", "Configuración");
  settingsBtn.appendChild(icon("settings", 17));
  settingsBtn.addEventListener("click", () => {
    settingsBtn.blur();
    if (callbacks.onOpenSettings) callbacks.onOpenSettings();
  });

  railRight.appendChild(tracklistBtn);
  railRight.appendChild(shareBtn);
  railRight.appendChild(editBtn);
  railRight.appendChild(settingsBtn);

  topRail.appendChild(railLeft);
  topRail.appendChild(trackStrip);
  topRail.appendChild(railRight);

  const stage = document.createElement("main");
  stage.className = "stage";
  stage.tabIndex = 0;
  stage.setAttribute("aria-live", "polite");
  const stageInner = document.createElement("div");
  stageInner.className = "stage-inner";
  stage.appendChild(stageInner);

  // --- Docked Audio Player ---
  const dock = document.createElement("footer");
  dock.className = "player-dock";

  // Left: Now playing cover & track info
  const dockNow = document.createElement("div");
  dockNow.className = isSingle ? "dock-now" : "dock-now is-clickable";
  if (!isSingle) dockNow.title = "Abrir tracklist (L)";

  const dockCover = document.createElement("div");
  dockCover.className = "dock-cover";
  dockCover.appendChild(createCoverElement(item));

  const dockMeta = document.createElement("div");
  dockMeta.className = "dock-track-meta";
  const dockTrackTitle = document.createElement("div");
  dockTrackTitle.className = "dock-track-title";
  const dockTrackSub = document.createElement("div");
  dockTrackSub.className = "dock-track-sub";
  dockMeta.appendChild(dockTrackTitle);
  dockMeta.appendChild(dockTrackSub);

  dockNow.appendChild(dockCover);
  dockNow.appendChild(dockMeta);

  // Center: Transport + Seekbar
  const dockCenter = document.createElement("div");
  dockCenter.className = "dock-center";

  const transport = document.createElement("div");
  transport.className = "dock-transport";

  const prevTrackBtn = document.createElement("button");
  prevTrackBtn.type = "button";
  prevTrackBtn.className = "dock-icon-btn";
  prevTrackBtn.title = "Pista anterior (P)";
  prevTrackBtn.setAttribute("aria-label", "Pista anterior");
  prevTrackBtn.hidden = isSingle;
  prevTrackBtn.appendChild(icon("skipBack", 17));

  const playBtn = document.createElement("button");
  playBtn.type = "button";
  playBtn.className = "dock-play-btn";
  playBtn.title = "Reproducir / Pausar (Espacio)";
  playBtn.setAttribute("aria-label", "Reproducir o pausar");

  const nextTrackBtn = document.createElement("button");
  nextTrackBtn.type = "button";
  nextTrackBtn.className = "dock-icon-btn";
  nextTrackBtn.title = "Siguiente pista (N)";
  nextTrackBtn.setAttribute("aria-label", "Siguiente pista");
  nextTrackBtn.hidden = isSingle;
  nextTrackBtn.appendChild(icon("skipForward", 17));

  const restartBtn = document.createElement("button");
  restartBtn.type = "button";
  restartBtn.className = "dock-icon-btn";
  restartBtn.title = "Reiniciar pista (R)";
  restartBtn.setAttribute("aria-label", "Reiniciar pista");
  restartBtn.appendChild(icon("rotateCcw", 15));

  transport.appendChild(prevTrackBtn);
  transport.appendChild(playBtn);
  transport.appendChild(nextTrackBtn);
  transport.appendChild(restartBtn);

  const seekRow = document.createElement("div");
  seekRow.className = "dock-seek-row";

  const timeLeft = document.createElement("span");
  timeLeft.className = "dock-time";
  timeLeft.textContent = "00:00";

  const seekTrack = document.createElement("div");
  seekTrack.className = "seek-track";
  const seekRail = document.createElement("div");
  seekRail.className = "seek-rail";
  const seekFill = document.createElement("div");
  seekFill.className = "seek-fill";
  const seekThumb = document.createElement("span");
  seekThumb.className = "seek-thumb";
  seekFill.appendChild(seekThumb);
  seekRail.appendChild(seekFill);
  seekTrack.appendChild(seekRail);

  const timeRight = document.createElement("span");
  timeRight.className = "dock-time dock-time--right";
  timeRight.textContent = "00:00";

  seekRow.appendChild(timeLeft);
  seekRow.appendChild(seekTrack);
  seekRow.appendChild(timeRight);

  dockCenter.appendChild(transport);
  dockCenter.appendChild(seekRow);

  // Right: Tools (Auto/Offset/Volume/Mode/Sync)
  const dockTools = document.createElement("div");
  dockTools.className = "dock-tools";

  const syncTrackBtn = document.createElement("button");
  syncTrackBtn.type = "button";
  syncTrackBtn.className = "pill-tool-btn is-on";
  syncTrackBtn.hidden = true;
  syncTrackBtn.appendChild(icon("sparkles", 14));
  syncTrackBtn.appendChild(document.createTextNode("Sincronizar"));

  const autoBtn = document.createElement("button");
  autoBtn.type = "button";
  autoBtn.className = "pill-tool-btn is-on";
  autoBtn.title = "Sincronización automática (A)";
  autoBtn.textContent = "Auto";

  const offsetPill = document.createElement("div");
  offsetPill.className = "offset-pill";
  offsetPill.title = "Calibración manual ([ / ])";
  const offsetMinusBtn = document.createElement("button");
  offsetMinusBtn.type = "button";
  offsetMinusBtn.className = "offset-step-btn";
  offsetMinusBtn.textContent = "−";
  const offsetVal = document.createElement("span");
  offsetVal.className = "offset-val";
  offsetVal.textContent = "0.0s";
  const offsetPlusBtn = document.createElement("button");
  offsetPlusBtn.type = "button";
  offsetPlusBtn.className = "offset-step-btn";
  offsetPlusBtn.textContent = "+";
  offsetPill.appendChild(offsetMinusBtn);
  offsetPill.appendChild(offsetVal);
  offsetPill.appendChild(offsetPlusBtn);

  const volumeGroup = document.createElement("div");
  volumeGroup.className = "volume-group";
  const muteBtn = document.createElement("button");
  muteBtn.type = "button";
  muteBtn.className = "volume-btn";
  muteBtn.title = "Silenciar";
  muteBtn.setAttribute("aria-label", "Silenciar");
  const volumeSlider = document.createElement("input");
  volumeSlider.type = "range";
  volumeSlider.className = "volume-slider";
  volumeSlider.min = "0";
  volumeSlider.max = "1";
  volumeSlider.step = "0.02";
  volumeSlider.value = String(state.volume);
  volumeSlider.setAttribute("aria-label", "Volumen");
  volumeGroup.appendChild(muteBtn);
  volumeGroup.appendChild(volumeSlider);

  const modeBtn = document.createElement("button");
  modeBtn.type = "button";
  modeBtn.className = "pill-tool-btn";
  modeBtn.title = "Cambiar vista (V)";

  dockTools.appendChild(syncTrackBtn);
  dockTools.appendChild(autoBtn);
  dockTools.appendChild(offsetPill);
  dockTools.appendChild(volumeGroup);
  dockTools.appendChild(modeBtn);

  dock.appendChild(dockNow);
  dock.appendChild(dockCenter);
  dock.appendChild(dockTools);

  const audio = document.createElement("audio");
  audio.preload = "metadata";
  audio.volume = state.volume;

  canvas.appendChild(topRail);
  canvas.appendChild(stage);
  canvas.appendChild(dock);
  canvas.appendChild(audio);

  // --- Tracklist Overlay ---
  const overlay = document.createElement("section");
  overlay.className = "overlay";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", `Tracklist de ${item.title}`);
  overlay.hidden = true;

  const overlayInner = document.createElement("div");
  overlayInner.className = "overlay-inner";
  const overlayTop = document.createElement("div");
  overlayTop.className = "overlay-top";

  const overlayHeaderLeft = document.createElement("div");
  overlayHeaderLeft.className = "overlay-header-left";
  const overlayCover = document.createElement("div");
  overlayCover.className = "overlay-cover";
  overlayCover.appendChild(createCoverElement(item));
  const overlayTitleBox = document.createElement("div");
  const overlayArtist = document.createElement("div");
  overlayArtist.className = "overlay-artist";
  overlayArtist.textContent = item.year ? `${item.artist} · ${item.year}` : item.artist;
  const overlayAlbum = document.createElement("h1");
  overlayAlbum.className = "overlay-album";
  overlayAlbum.textContent = item.title;
  overlayTitleBox.appendChild(overlayArtist);
  overlayTitleBox.appendChild(overlayAlbum);
  overlayHeaderLeft.appendChild(overlayCover);
  overlayHeaderLeft.appendChild(overlayTitleBox);

  const overlayTopActions = document.createElement("div");
  overlayTopActions.className = "overlay-top-actions";
  const overlaySyncAllBtn = document.createElement("button");
  overlaySyncAllBtn.type = "button";
  overlaySyncAllBtn.className = "pill-tool-btn is-on";
  overlaySyncAllBtn.appendChild(icon("sparkles", 14));
  overlaySyncAllBtn.appendChild(document.createTextNode("Sincronizar pendientes"));

  const overlayCloseBtn = document.createElement("button");
  overlayCloseBtn.type = "button";
  overlayCloseBtn.className = "overlay-close";
  overlayCloseBtn.appendChild(icon("x", 15));
  overlayCloseBtn.appendChild(document.createTextNode("Cerrar"));

  overlayTopActions.appendChild(overlaySyncAllBtn);
  overlayTopActions.appendChild(overlayCloseBtn);

  overlayTop.appendChild(overlayHeaderLeft);
  overlayTop.appendChild(overlayTopActions);

  const sleeveGrid = document.createElement("ol");
  sleeveGrid.className = "sleeve-grid";

  overlayInner.appendChild(overlayTop);
  overlayInner.appendChild(sleeveGrid);
  overlay.appendChild(overlayInner);

  container.innerHTML = "";
  container.appendChild(canvas);
  container.appendChild(overlay);

  // --- Helpers ---
  function currentTrack() {
    return tracks[state.trackIndex] || { number: 1, title: "", lines: [] };
  }

  function isTrackSynced(track) {
    return Boolean(
      track &&
        track.audioSrc &&
        track.lines &&
        track.lines.some((l) => typeof l.start === "number")
    );
  }

  function isAutoActive() {
    return state.autoSync && isTrackSynced(currentTrack());
  }

  function isTrackDone(idx) {
    const track = tracks[idx];
    const saved = state.progressByTrack[idx];
    return Boolean(
      track &&
        track.lines.length > 0 &&
        typeof saved === "number" &&
        saved >= track.lines.length - 1
    );
  }

  function renderPlayButtonIcon(synced) {
    playBtn.innerHTML = "";
    playBtn.classList.toggle("is-manual", !synced);
    if (!synced) {
      playBtn.appendChild(icon("playFilled", 16));
      playBtn.title = "Avanzar verso (Espacio)";
      return;
    }
    playBtn.title = "Reproducir / Pausar (Espacio)";
    playBtn.appendChild(icon(audio.paused ? "playFilled" : "pause", 17));
  }

  function renderVolumeControls() {
    const effectiveMuted = state.muted || state.volume === 0;
    muteBtn.innerHTML = "";
    muteBtn.appendChild(icon(effectiveMuted ? "volumeX" : "volume2", 15));
    volumeSlider.value = String(state.muted ? 0 : state.volume);
  }

  function renderModeButton() {
    modeBtn.innerHTML = "";
    modeBtn.classList.toggle("is-on", state.fullMode);
    modeBtn.appendChild(icon(state.fullMode ? "alignLeft" : "bookOpen", 14));
    modeBtn.appendChild(
      document.createTextNode(state.fullMode ? "Teleprompter" : "Letra completa")
    );
  }

  function renderTrackStrip() {
    if (isSingle) return;
    trackStrip.innerHTML = "";
    tracks.forEach((track, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "strip-item";
      if (idx === state.trackIndex) btn.classList.add("is-active");
      if (isTrackDone(idx)) btn.classList.add("is-done");
      btn.title = `${pad2(track.number)} · ${track.title}`;

      const numSpan = document.createElement("span");
      numSpan.textContent = pad2(track.number);
      btn.appendChild(numSpan);

      if (idx === state.trackIndex) {
        const titleSpan = document.createElement("span");
        titleSpan.className = "strip-title";
        titleSpan.textContent = `· ${track.title}`;
        btn.appendChild(titleSpan);
      }

      btn.addEventListener("click", () => {
        btn.blur();
        selectTrack(idx);
      });
      trackStrip.appendChild(btn);

      if (idx === state.trackIndex) {
        requestAnimationFrame(() => {
          btn.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
        });
      }
    });
  }

  function renderOverlay() {
    overlay.hidden = !state.overlayOpen || isSingle;
    if (overlay.hidden) return;

    const hasUnsynced = tracks.some((t) => !isTrackSynced(t) && (t.lines || []).length > 0);
    overlaySyncAllBtn.hidden = !appState.syncReady || !hasUnsynced;

    sleeveGrid.innerHTML = "";
    tracks.forEach((track, idx) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sleeve-btn";
      if (idx === state.trackIndex) btn.classList.add("is-active");

      const num = document.createElement("span");
      num.className = "sleeve-num";
      num.textContent = pad2(track.number);

      const title = document.createElement("span");
      title.className = "sleeve-title";
      title.textContent = track.title;

      const right = document.createElement("span");
      right.className = "sleeve-right";
      if (isTrackDone(idx)) {
        const dot = document.createElement("span");
        dot.className = "sleeve-dot";
        dot.setAttribute("aria-hidden", "true");
        right.appendChild(dot);
      }
      const syncPill = document.createElement("span");
      syncPill.className = "sleeve-sync-pill" + (isTrackSynced(track) ? " is-synced" : "");
      syncPill.textContent = isTrackSynced(track) ? "Sync" : "Texto";
      right.appendChild(syncPill);

      const count = document.createElement("span");
      count.textContent = `${track.lines.length} v`;
      right.appendChild(count);

      btn.appendChild(num);
      btn.appendChild(title);
      btn.appendChild(right);

      btn.addEventListener("click", () => {
        btn.blur();
        state.overlayOpen = false;
        selectTrack(idx);
      });

      li.appendChild(btn);
      sleeveGrid.appendChild(li);
    });
  }

  function renderDock() {
    const track = currentTrack();
    const total = (track.lines || []).length;
    const synced = isTrackSynced(track);
    const auto = isAutoActive();

    dockTrackTitle.textContent = track.title || item.title || "";
    dockTrackSub.textContent = isSingle
      ? item.artist || ""
      : `${item.artist} · ${pad2(track.number)}/${pad2(tracks.length)}`;

    prevTrackBtn.disabled = state.trackIndex === 0;
    nextTrackBtn.disabled = state.trackIndex >= tracks.length - 1;

    renderPlayButtonIcon(synced);
    renderVolumeControls();
    renderModeButton();

    autoBtn.hidden = !synced;
    offsetPill.hidden = !synced;
    volumeGroup.hidden = !synced;
    syncTrackBtn.hidden = synced || total === 0 || !appState.syncReady;
    if (appState.syncProviderLabel) {
      syncTrackBtn.title = `Sincronizar con ${appState.syncProviderLabel}`;
    }
    seekTrack.classList.toggle("is-scrubbable", synced);

    if (synced) {
      autoBtn.textContent = state.autoSync ? "Auto" : "Manual";
      autoBtn.classList.toggle("is-on", state.autoSync);
      const sign = state.syncOffset > 0 ? "+" : "";
      offsetVal.textContent = `${sign}${state.syncOffset.toFixed(1)}s`;
    }

    if (total === 0) {
      timeLeft.textContent = "00:00";
      timeRight.textContent = "00:00";
      seekFill.style.width = "0%";
    } else if (auto) {
      const dur =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : track.duration || 0;
      const cur = audio.currentTime || 0;
      timeLeft.textContent = formatClock(cur);
      timeRight.textContent = formatClock(dur);
      const pct = dur > 0 ? Math.min(100, (cur / dur) * 100) : 0;
      seekFill.style.width = `${pct.toFixed(2)}%`;
    } else if (state.fullMode) {
      timeLeft.textContent = pad2(total);
      timeRight.textContent = `${pad2(total)} v`;
      seekFill.style.width = "100%";
    } else {
      const shown = Math.max(0, state.lineIndex + 1);
      timeLeft.textContent = pad2(shown);
      timeRight.textContent = `${pad2(total)} v`;
      seekFill.style.width = `${Math.round((shown / total) * 100)}%`;
    }
  }

  function buildStageForCurrentTrack() {
    const track = currentTrack();
    const lines = track.lines || [];

    stage.classList.toggle("is-full-mode", state.fullMode);
    stageInner.innerHTML = "";
    teleprompterRefs = null;
    wordLineEls = [];
    activeWordEl = null;

    if (lines.length === 0) {
      const ready = document.createElement("div");
      ready.className = "ready-screen";
      const content = document.createElement("div");
      content.className = "ready-content";

      const ghost = document.createElement("div");
      ghost.className = "ready-ghost-num";
      ghost.textContent = pad2(track.number);

      const title = document.createElement("h2");
      title.className = "ready-title";
      title.textContent = track.title;

      const meta = document.createElement("div");
      meta.className = "ready-meta";
      meta.textContent = track.audioSrc
        ? "Audio listo · Aún no hay letra para esta pista."
        : "Letra no disponible para esta pista.";

      content.appendChild(ghost);
      content.appendChild(title);
      content.appendChild(meta);

      const studioBtn = document.createElement("button");
      studioBtn.type = "button";
      studioBtn.className = "ready-sync-cta";
      studioBtn.appendChild(icon("mic", 14));
      studioBtn.appendChild(document.createTextNode("Ajustar tiempos y letra"));
      studioBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        navigateToTiming(item.id, track.number);
      });
      content.appendChild(studioBtn);

      ready.appendChild(content);
      stageInner.appendChild(ready);
      stage.scrollTop = 0;
      return;
    }

    if (state.fullMode) {
      const header = document.createElement("div");
      header.className = "full-header";

      const hNum = document.createElement("div");
      hNum.className = "full-header-num";
      hNum.textContent = isSingle
        ? `${item.artist}`
        : `${pad2(track.number)} / ${pad2(tracks.length)}`;

      const hTitle = document.createElement("h2");
      hTitle.className = "full-header-title";
      hTitle.textContent = track.title;

      header.appendChild(hNum);
      header.appendChild(hTitle);
      stageInner.appendChild(header);

      let activeSection = null;
      let sectionEl = null;

      lines.forEach((lineItem, i) => {
        if (!sectionEl || lineItem.sectionStart || lineItem.section !== activeSection) {
          activeSection = lineItem.section;
          sectionEl = document.createElement("div");
          sectionEl.className = "full-section";
          if (lineItem.section) {
            const tag = document.createElement("div");
            tag.className = "section-tag";
            tag.textContent = lineItem.section;
            sectionEl.appendChild(tag);
          }
          stageInner.appendChild(sectionEl);
        }
        const p = document.createElement("p");
        p.className = "full-line";
        renderLineWithWords(p, lineItem);
        wordLineEls[i] = p;
        sectionEl.appendChild(p);
      });

      stage.scrollTop = 0;
      return;
    }

    const readyScreen = document.createElement("div");
    readyScreen.className = "ready-screen";

    const coverHalo = document.createElement("div");
    coverHalo.className = "ready-cover-halo";
    const readyCover = document.createElement("div");
    readyCover.className = "ready-cover";
    readyCover.appendChild(createCoverElement(item));
    coverHalo.appendChild(readyCover);

    const readyContent = document.createElement("div");
    readyContent.className = "ready-content";

    const ghostNum = document.createElement("div");
    ghostNum.className = "ready-ghost-num";
    ghostNum.textContent = pad2(track.number);

    const readyTitle = document.createElement("h2");
    readyTitle.className = "ready-title";
    readyTitle.textContent = track.title;

    const readyMeta = document.createElement("div");
    readyMeta.className = "ready-meta";
    const metaNum = document.createElement("span");
    metaNum.className = "ready-meta-num";
    metaNum.textContent = isSingle
      ? item.artist
      : `${pad2(track.number)} / ${pad2(tracks.length)}`;
    readyMeta.appendChild(metaNum);
    readyMeta.appendChild(document.createTextNode(` · ${lines.length} versos`));

    const readyPrompt = document.createElement("div");
    readyPrompt.className = "ready-prompt";
    readyPrompt.textContent = isAutoActive()
      ? "Audio sincronizado · Pulsa Espacio o haz clic para reproducir"
      : "Pulsa Espacio, Enter o haz clic para empezar";

    readyContent.appendChild(ghostNum);
    readyContent.appendChild(readyTitle);
    readyContent.appendChild(readyMeta);
    readyContent.appendChild(readyPrompt);

    if (!isTrackSynced(track) && appState.syncReady) {
      const cta = document.createElement("button");
      cta.type = "button";
      cta.className = "ready-sync-cta";
      cta.appendChild(icon("sparkles", 14));
      cta.appendChild(document.createTextNode("Sincronizar audio con Whisper"));
      cta.addEventListener("click", (e) => {
        e.stopPropagation();
        if (callbacks.onRequestSync) {
          callbacks.onRequestSync(item.id, track.number);
        }
      });
      readyContent.appendChild(cta);
    }

    readyScreen.appendChild(coverHalo);
    readyScreen.appendChild(readyContent);

    const linesWrap = document.createElement("div");
    const rowEls = lines.map((lineItem, i) => {
      const row = document.createElement("div");
      row.className = "lyric-row";
      row.hidden = true;

      if (lineItem.section && lineItem.sectionStart) {
        const tag = document.createElement("div");
        tag.className = "section-tag";
        tag.textContent = lineItem.section;
        row.appendChild(tag);
      }

      const p = document.createElement("p");
      p.className = "lyric-text";
      renderLineWithWords(p, lineItem);
      wordLineEls[i] = p;
      row.appendChild(p);

      row.addEventListener("click", (e) => {
        if (i < state.lineIndex) {
          e.stopPropagation();
          jumpToLine(i);
        }
      });

      linesWrap.appendChild(row);
      return row;
    });

    const endCue = document.createElement("div");
    endCue.className = "end-cue";
    endCue.hidden = true;
    if (state.trackIndex < tracks.length - 1) {
      const next = tracks[state.trackIndex + 1];
      endCue.textContent = `Siguiente canción → ${pad2(next.number)} · ${next.title}`;
    } else {
      endCue.textContent = `Fin de ${item.title}`;
    }
    endCue.addEventListener("click", (e) => {
      e.stopPropagation();
      if (state.trackIndex < tracks.length - 1) {
        selectTrack(state.trackIndex + 1, isAutoActive());
      }
    });

    stageInner.appendChild(readyScreen);
    stageInner.appendChild(linesWrap);
    stageInner.appendChild(endCue);

    teleprompterRefs = { readyScreen, rowEls, endCue };
    updateTeleprompterState(-1);
  }

  function updateTeleprompterState(enteringIdx) {
    if (!teleprompterRefs) return;
    const total = teleprompterRefs.rowEls.length;
    const isReady = state.lineIndex < 0;

    teleprompterRefs.readyScreen.hidden = !isReady;
    teleprompterRefs.endCue.hidden = !(total > 0 && state.lineIndex === total - 1);

    let currentEl = null;
    const LOOKAHEAD = 1;
    teleprompterRefs.rowEls.forEach((row, i) => {
      if (i > state.lineIndex + LOOKAHEAD) {
        row.hidden = true;
        row.className = "lyric-row";
        return;
      }
      row.hidden = false;
      if (i > state.lineIndex) {
        row.className = "lyric-row is-next";
        return;
      }
      row.className = "lyric-row";
      if (i === state.lineIndex) {
        row.classList.add("is-current");
        if (i === enteringIdx) {
          void row.offsetWidth;
          row.classList.add("is-entering");
        }
        currentEl = row;
      } else if (i === state.lineIndex - 1) {
        row.classList.add("is-recent-1");
      } else if (i === state.lineIndex - 2) {
        row.classList.add("is-recent-2");
      } else {
        row.classList.add("is-past");
      }
    });

    if (isReady) {
      stage.scrollTop = 0;
    } else if (currentEl) {
      requestAnimationFrame(() => {
        currentEl.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    }
  }

  function loadAudioForCurrentTrack(autoPlay) {
    stopSyncLoop();
    if (!autoPlay) {
      audio.pause();
    }
    const track = currentTrack();
    if (isTrackSynced(track)) {
      if (audio.getAttribute("src") !== track.audioSrc) {
        audio.setAttribute("src", track.audioSrc);
        if (!autoPlay) audio.load();
      } else {
        audio.currentTime = 0;
      }
      if (autoPlay) {
        audio.play().catch(() => {});
      }
    } else {
      audio.removeAttribute("src");
      audio.load();
    }
  }

  function computeSyncedLineIndex(t) {
    const lines = currentTrack().lines || [];
    let idx = -1;
    for (let i = 0; i < lines.length; i++) {
      const st = lines[i].start;
      if (typeof st === "number" && st <= t) {
        idx = i;
      } else if (typeof st === "number" && st > t) {
        break;
      }
    }
    return idx;
  }

  function updateWordHighlight(t) {
    const el = wordLineEls[state.lineIndex];
    if (!el) {
      if (activeWordEl) {
        activeWordEl.classList.remove("is-active-word");
        activeWordEl = null;
      }
      return;
    }
    const spans = el._wordSpans;
    if (!spans || !spans.length) return;

    let current = null;
    for (const span of spans) {
      const start = Number.parseFloat(span.dataset.start);
      const end = Number.parseFloat(span.dataset.end);
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      if (t >= end) {
        span.classList.add("is-sung");
        span.classList.remove("is-active-word");
      } else if (t >= start) {
        span.classList.add("is-sung");
        current = span;
      } else {
        span.classList.remove("is-sung");
        span.classList.remove("is-active-word");
      }
    }
    if (current !== activeWordEl) {
      if (activeWordEl) activeWordEl.classList.remove("is-active-word");
      if (current) current.classList.add("is-active-word");
      activeWordEl = current;
    }
  }

  function syncTeleprompterToAudio() {
    if (!isAutoActive()) return;
    const t = audio.currentTime + state.syncOffset;
    const targetIdx = computeSyncedLineIndex(t);
    if (targetIdx !== state.lineIndex) {
      const isForwardOne = targetIdx === state.lineIndex + 1;
      state.lineIndex = targetIdx;
      if (targetIdx >= 0) {
        state.progressByTrack[state.trackIndex] = Math.max(
          state.progressByTrack[state.trackIndex] ?? -1,
          targetIdx
        );
      }
      if (!state.fullMode) {
        updateTeleprompterState(isForwardOne ? targetIdx : -1);
      }
      renderTrackStrip();
    }
    renderDock();
    updateWordHighlight(t);
  }

  function startSyncLoop() {
    if (rafId !== null) return;
    function tick() {
      syncTeleprompterToAudio();
      if (!audio.paused && !audio.ended) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = null;
      }
    }
    rafId = requestAnimationFrame(tick);
  }

  function stopSyncLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function togglePlayPause() {
    if (!isTrackSynced(currentTrack())) {
      advanceLine();
      return;
    }
    if (audio.paused) {
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  }

  function seekToLine(idx, shouldPlay) {
    const track = currentTrack();
    if (!isTrackSynced(track) || idx < 0 || idx >= track.lines.length) return;
    const start = track.lines[idx].start;
    if (typeof start === "number") {
      audio.currentTime = Math.max(0, start - state.syncOffset + 0.02);
      syncTeleprompterToAudio();
      if (shouldPlay && audio.paused) {
        audio.play().catch(() => {});
      }
    }
  }

  function selectTrack(idx, autoPlay = false) {
    if (idx < 0 || idx >= tracks.length) return;
    state.trackIndex = idx;
    state.lineIndex = -1;
    state.fullMode = false;
    const track = currentTrack();
    if (!isSingle && window.location.hash !== `#/item/${encodeURIComponent(item.id)}/track/${track.number}`) {
      history.replaceState(null, "", `#/item/${encodeURIComponent(item.id)}/track/${track.number}`);
    }
    loadAudioForCurrentTrack(Boolean(autoPlay));
    renderTrackStrip();
    renderDock();
    buildStageForCurrentTrack();
    renderOverlay();
  }

  function jumpToLine(idx) {
    const track = currentTrack();
    if (state.fullMode || idx < 0 || idx >= track.lines.length) return;
    if (isAutoActive()) {
      seekToLine(idx, !audio.paused);
      return;
    }
    state.lineIndex = idx;
    state.progressByTrack[state.trackIndex] = state.lineIndex;
    updateTeleprompterState(-1);
    renderDock();
    renderTrackStrip();
  }

  function advanceLine() {
    const track = currentTrack();
    if (state.fullMode) return;
    if (isAutoActive()) {
      const nextIdx = state.lineIndex + 1;
      if (nextIdx < track.lines.length) {
        seekToLine(nextIdx, !audio.paused);
      } else if (state.trackIndex < tracks.length - 1) {
        selectTrack(state.trackIndex + 1);
      }
      return;
    }
    if (track.lines.length === 0) {
      if (state.trackIndex < tracks.length - 1) selectTrack(state.trackIndex + 1);
      return;
    }
    if (state.lineIndex < track.lines.length - 1) {
      state.lineIndex += 1;
      state.progressByTrack[state.trackIndex] = state.lineIndex;
      updateTeleprompterState(state.lineIndex);
      renderDock();
      renderTrackStrip();
    } else if (state.trackIndex < tracks.length - 1) {
      selectTrack(state.trackIndex + 1);
    }
  }

  function stepBackLine() {
    if (state.fullMode) return;
    if (isAutoActive()) {
      if (state.lineIndex > 0) {
        seekToLine(state.lineIndex - 1, !audio.paused);
      } else {
        audio.currentTime = 0;
        syncTeleprompterToAudio();
      }
      return;
    }
    if (state.lineIndex >= 0) {
      state.lineIndex -= 1;
      state.progressByTrack[state.trackIndex] = state.lineIndex;
      updateTeleprompterState(-1);
      renderDock();
      renderTrackStrip();
    }
  }

  function restartTrack() {
    state.lineIndex = -1;
    state.progressByTrack[state.trackIndex] = -1;
    if (isTrackSynced(currentTrack())) {
      audio.pause();
      audio.currentTime = 0;
    }
    if (state.fullMode) {
      state.fullMode = false;
      buildStageForCurrentTrack();
    } else {
      updateTeleprompterState(-1);
    }
    renderDock();
    renderTrackStrip();
  }

  function toggleFullMode() {
    state.fullMode = !state.fullMode;
    buildStageForCurrentTrack();
    if (!state.fullMode && state.lineIndex >= 0) {
      updateTeleprompterState(-1);
    }
    renderDock();
  }

  function toggleAutoSync() {
    if (!isTrackSynced(currentTrack())) return;
    state.autoSync = !state.autoSync;
    if (!state.autoSync) {
      audio.pause();
    } else {
      syncTeleprompterToAudio();
    }
    if (!state.fullMode && state.lineIndex < 0) {
      buildStageForCurrentTrack();
    }
    renderDock();
  }

  function adjustOffset(delta) {
    state.syncOffset = Math.round((state.syncOffset + delta) * 10) / 10;
    syncTeleprompterToAudio();
    renderDock();
  }

  function toggleOverlay(forceState) {
    if (isSingle) return;
    state.overlayOpen = typeof forceState === "boolean" ? forceState : !state.overlayOpen;
    renderOverlay();
  }

  function applySeekFromClientX(clientX) {
    const track = currentTrack();
    if (!isTrackSynced(track)) return;
    const dur =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : track.duration || 0;
    if (dur <= 0) return;
    const rect = seekRail.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    audio.currentTime = ratio * dur;
    syncTeleprompterToAudio();
  }

  function onPointerMove(e) {
    if (!isDraggingSeek) return;
    applySeekFromClientX(e.clientX);
  }

  function onPointerUp() {
    if (!isDraggingSeek) return;
    isDraggingSeek = false;
    seekTrack.classList.remove("is-dragging");
    document.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("pointerup", onPointerUp);
  }

  function openShareStory() {
    if (callbacks.onOpenShare) {
      callbacks.onOpenShare({
        item,
        track: currentTrack(),
        lineIndex: state.lineIndex,
        pauseAudio: () => {
          if (!audio.paused) audio.pause();
        },
      });
    }
  }

  // --- Wire Events ---
  backBtn.addEventListener("click", () => navigateToLibrary());
  shareBtn.addEventListener("click", () => {
    shareBtn.blur();
    openShareStory();
  });
  if (!isSingle) {
    brandBtn.addEventListener("click", () => {
      brandBtn.blur();
      toggleOverlay(true);
    });
    dockNow.addEventListener("click", () => toggleOverlay(true));
  }
  tracklistBtn.addEventListener("click", () => {
    tracklistBtn.blur();
    toggleOverlay();
  });
  overlayCloseBtn.addEventListener("click", () => {
    overlayCloseBtn.blur();
    toggleOverlay(false);
  });
  overlaySyncAllBtn.addEventListener("click", () => {
    overlaySyncAllBtn.blur();
    if (callbacks.onRequestSync) {
      callbacks.onRequestSync(item.id, null);
    }
  });
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) toggleOverlay(false);
  });
  modeBtn.addEventListener("click", () => {
    modeBtn.blur();
    toggleFullMode();
  });
  restartBtn.addEventListener("click", () => {
    restartBtn.blur();
    restartTrack();
  });
  prevTrackBtn.addEventListener("click", () => {
    prevTrackBtn.blur();
    selectTrack(state.trackIndex - 1);
  });
  nextTrackBtn.addEventListener("click", () => {
    nextTrackBtn.blur();
    selectTrack(state.trackIndex + 1);
  });
  playBtn.addEventListener("click", () => {
    playBtn.blur();
    togglePlayPause();
  });
  autoBtn.addEventListener("click", () => {
    autoBtn.blur();
    toggleAutoSync();
  });
  offsetMinusBtn.addEventListener("click", () => {
    offsetMinusBtn.blur();
    adjustOffset(-0.1);
  });
  offsetPlusBtn.addEventListener("click", () => {
    offsetPlusBtn.blur();
    adjustOffset(0.1);
  });
  syncTrackBtn.addEventListener("click", () => {
    syncTrackBtn.blur();
    if (callbacks.onRequestSync) {
      callbacks.onRequestSync(item.id, currentTrack().number);
    }
  });

  muteBtn.addEventListener("click", () => {
    muteBtn.blur();
    state.muted = !state.muted;
    audio.muted = state.muted;
    renderVolumeControls();
  });

  volumeSlider.addEventListener("input", () => {
    const val = Number.parseFloat(volumeSlider.value);
    if (!Number.isFinite(val)) return;
    state.volume = val;
    state.muted = val === 0;
    audio.muted = state.muted;
    audio.volume = val;
    try {
      window.localStorage.setItem(VOLUME_STORAGE_KEY, String(val));
    } catch {
      // ignore
    }
    renderVolumeControls();
  });

  seekTrack.addEventListener("pointerdown", (e) => {
    if (!isTrackSynced(currentTrack())) return;
    e.preventDefault();
    isDraggingSeek = true;
    seekTrack.classList.add("is-dragging");
    applySeekFromClientX(e.clientX);
    document.addEventListener("pointermove", onPointerMove);
    document.addEventListener("pointerup", onPointerUp);
  });

  audio.addEventListener("play", () => {
    startSyncLoop();
    renderDock();
  });
  audio.addEventListener("pause", () => {
    stopSyncLoop();
    renderDock();
  });
  audio.addEventListener("seeked", syncTeleprompterToAudio);
  audio.addEventListener("loadedmetadata", renderDock);
  audio.addEventListener("ended", () => {
    stopSyncLoop();
    syncTeleprompterToAudio();
    renderDock();
    const shouldAdvance = appState.playerSettings?.autoAdvance !== false;
    if (shouldAdvance && isAutoActive() && state.trackIndex < tracks.length - 1) {
      selectTrack(state.trackIndex + 1, true);
    }
  });

  stage.addEventListener("click", () => {
    if (state.fullMode || state.overlayOpen) return;
    const selection = window.getSelection();
    if (selection && selection.toString().length > 0) return;
    if (isAutoActive()) {
      togglePlayPause();
      return;
    }
    advanceLine();
  });

  function onKeyDown(e) {
    if (appState.modalOpen) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (
      e.target &&
      e.target.closest("input, textarea, select, [contenteditable]")
    ) {
      return;
    }

    const lower = e.key.toLowerCase();

    if (e.key === "Escape") {
      if (state.overlayOpen) {
        e.preventDefault();
        toggleOverlay(false);
      }
      return;
    }

    if (lower === "l" && !isSingle) {
      e.preventDefault();
      toggleOverlay();
      return;
    }

    if (state.overlayOpen) return;

    if (e.shiftKey && e.key === "ArrowRight" && !isSingle) {
      e.preventDefault();
      selectTrack(state.trackIndex + 1);
      return;
    }
    if (e.shiftKey && e.key === "ArrowLeft" && !isSingle) {
      e.preventDefault();
      selectTrack(state.trackIndex - 1);
      return;
    }

    if (e.code === "Space" || e.key === " ") {
      if (e.target && e.target.closest("button")) return;
      e.preventDefault();
      if (isAutoActive()) togglePlayPause();
      else advanceLine();
      return;
    }

    if (e.key === "Enter") {
      if (e.target && e.target.closest("button")) return;
      e.preventDefault();
      if (isAutoActive() && state.lineIndex < 0 && audio.paused) togglePlayPause();
      else advanceLine();
      return;
    }

    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      e.preventDefault();
      advanceLine();
      return;
    }
    if (e.key === "ArrowUp" || e.key === "ArrowLeft" || e.key === "Backspace") {
      e.preventDefault();
      stepBackLine();
      return;
    }

    if (e.key === "[") {
      e.preventDefault();
      adjustOffset(-0.1);
    } else if (e.key === "]") {
      e.preventDefault();
      adjustOffset(0.1);
    } else if (lower === "a") {
      e.preventDefault();
      toggleAutoSync();
    } else if (lower === "n" && !isSingle) {
      e.preventDefault();
      selectTrack(state.trackIndex + 1);
    } else if (lower === "p" && !isSingle) {
      e.preventDefault();
      selectTrack(state.trackIndex - 1);
    } else if (lower === "r") {
      e.preventDefault();
      restartTrack();
    } else if (lower === "v") {
      e.preventDefault();
      toggleFullMode();
    } else if (lower === "s") {
      e.preventDefault();
      openShareStory();
    }
  }

  document.addEventListener("keydown", onKeyDown);

  loadAudioForCurrentTrack(false);
  renderTrackStrip();
  renderDock();
  buildStageForCurrentTrack();

  return {
    viewName: "player",
    getItemId() {
      return item.id;
    },
    updateItem(nextItem) {
      const wasSynced = isTrackSynced(currentTrack());
      item = nextItem;
      tracks = item.tracks || [];
      if (state.trackIndex >= tracks.length) {
        state.trackIndex = Math.max(0, tracks.length - 1);
      }
      const nowSynced = isTrackSynced(currentTrack());
      if (!wasSynced && nowSynced) {
        loadAudioForCurrentTrack(false);
      }
      renderTrackStrip();
      renderDock();
      buildStageForCurrentTrack();
      renderOverlay();
    },
    unmount() {
      stopSyncLoop();
      onPointerUp();
      document.removeEventListener("keydown", onKeyDown);
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    },
  };
}
