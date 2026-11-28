import { icon } from "./icons.js";
import {
  MAX_STORY_DURATION,
  STORY_HEIGHT,
  STORY_WIDTH,
  buildStoryContext,
  computeFragment,
  downloadBlob,
  extractPalette,
  isFileShareSupported,
  readFileAsDataUrl,
  renderStoryImage,
  renderStoryVideo,
  shareBlob,
  suggestFilename,
} from "./share-engine.js";
import {
  buildColorThemes,
  buildCustomColorTheme,
  createStoryRenderer,
  renderStoryToCanvas,
} from "./story-renderer.js";

const COVER_MIN_SIZE = 320;
const COVER_MAX_SIZE = 900;
const COVER_DEFAULT_SIZE = 680;
const CARD_MIN_WIDTH = 600;
const CARD_MAX_WIDTH = 1000;
const CARD_HEIGHT = 172;
const LAYOUT_DEFS = [
  { id: "cover", label: "Portada", sub: "Carátula protagonista", iconName: "disc" },
  { id: "lyrics", label: "Versos", sub: "Tipografía editorial", iconName: "quote" },
  { id: "card", label: "Tarjeta", sub: "Ideal sobre foto", iconName: "layers" },
];

const TABS = [
  { id: "diseno", label: "Diseño", iconName: "layers" },
  { id: "estilo", label: "Estilo", iconName: "sparkles" },
  { id: "letra", label: "Letra", iconName: "quote" },
  { id: "audio", label: "Audio", iconName: "sliders" },
];

function pad2(n) {
  return String(n).padStart(2, "0");
}

function formatClock(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${pad2(m)}:${pad2(s)}`;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function actionButton(className, iconName, label, size = 15) {
  const btn = el("button", className);
  btn.type = "button";
  btn.appendChild(icon(iconName, size));
  if (label) btn.appendChild(el("span", "share-btn-label", label));
  return btn;
}

export function mountShareView(
  container,
  { item, track, trackNumber = null, initialLineIndex = -1, onBack }
) {
  const lines = Array.isArray(track?.lines) ? track.lines : [];
  const hasLyrics = lines.length > 0;
  const hasAudio = Boolean(track?.audioSrc);
  const hasAnySynced = lines.some((line) => Number.isFinite(Number(line?.start)));
  const safeStartLine = hasLyrics
    ? clamp(initialLineIndex >= 0 ? initialLineIndex : 0, 0, lines.length - 1)
    : 0;

  if (!track) {
    const shell = el("div", "share-shell");
    const empty = el("div", "share-empty");
    empty.appendChild(el("h1", "share-empty-title", "No hay pista para compartir"));
    empty.appendChild(
      el("p", "share-empty-text", "Vuelve al reproductor y elige una canción.")
    );
    const back = actionButton("primary-btn", "arrowLeft", "Volver");
    back.addEventListener("click", () => onBack && onBack());
    empty.appendChild(back);
    shell.appendChild(empty);
    container.innerHTML = "";
    container.appendChild(shell);
    return { viewName: "share", unmount() {} };
  }

  const initialLayout = hasLyrics && initialLineIndex >= 0 ? "lyrics" : "cover";
  const initialFrag = computeFragment(lines, safeStartLine, 15, 4);
  const initialLineCount = hasLyrics
    ? clamp(initialFrag.lines.length || 3, 1, Math.min(4, lines.length))
    : 0;

  const state = {
    format: "image",
    layout: initialLayout,
    bgMode: "color",
    themeId: "deep",
    customColor: "#33223b",
    photoScrim: "medium",
    photoFit: "cover",
    customImageDataUrl: null,
    customImageName: "",
    showLyrics: hasLyrics && initialLayout !== "cover",
    showCoverCard: true,
    showPlayerBar: false,
    coverSize: COVER_DEFAULT_SIZE,
    coverX: (STORY_WIDTH - COVER_DEFAULT_SIZE) / 2,
    coverY: 445,
    title: track?.title || item?.title || "",
    artist: item?.artist || "",
    year: item?.year || "",
    cardWidth: 904,
    cardX: (STORY_WIDTH - 904) / 2,
    cardY: 1475,
    moveStep: 10,
    startLineIndex: safeStartLine,
    lineCount: initialLineCount,
    audioDurationMode:
      hasAnySynced && initialFrag.duration >= 4 && initialFrag.duration <= 20
        ? "auto"
        : 15,
    audioStart: Number.isFinite(Number(lines[safeStartLine]?.start))
      ? Math.max(0, Number(lines[safeStartLine].start))
      : 0,
    trackDuration: Number(track?.duration) || 0,
    activeTab: initialLayout === "lyrics" ? "letra" : "diseno",
    busy: false,
    busyText: "",
    statusText: "",
    statusKind: "",
  };

  const coverUrl = item?.coverSrc || track?.coverUrl || null;
  const canShareFiles = isFileShareSupported();

  let baseContext = null;
  let palette = [];
  let renderSeq = 0;
  let cachedExport = null;
  let audioRafId = null;
  let textRenderTimer = null;
  let swatchButtons = [];
  let dragState = null;
  let countInput = null;
  let countMinus = null;
  let countPlus = null;
  let countMax = null;

  function getCoverRect() {
    const size = clamp(state.coverSize, COVER_MIN_SIZE, COVER_MAX_SIZE);
    return {
      x: Math.round(clamp(state.coverX, 0, STORY_WIDTH - size) * 10) / 10,
      y: Math.round(clamp(state.coverY, 0, STORY_HEIGHT - size) * 10) / 10,
      width: size,
      height: size,
      fit: "cover",
      opacity: 1,
    };
  }

  function getCardRect() {
    const width = clamp(state.cardWidth, CARD_MIN_WIDTH, CARD_MAX_WIDTH);
    return {
      x: Math.round(clamp(state.cardX, 0, STORY_WIDTH - width) * 10) / 10,
      y: Math.round(clamp(state.cardY, 0, STORY_HEIGHT - CARD_HEIGHT) * 10) / 10,
      width,
      height: CARD_HEIGHT,
    };
  }

  function getMovableKind() {
    if (state.layout === "cover" && !state.showLyrics) return "cover";
    if (state.layout === "card" && state.showCoverCard) return "card";
    return null;
  }

  function getMovableRect() {
    const kind = getMovableKind();
    if (kind === "cover") {
      const rect = getCoverRect();
      return { ...rect, kind };
    }
    if (kind === "card") {
      const rect = getCardRect();
      return { ...rect, kind };
    }
    return null;
  }

  function clampActivePosition() {
    const kind = getMovableKind();
    if (kind === "cover") {
      state.coverX = clamp(state.coverX, 0, STORY_WIDTH - state.coverSize);
      state.coverY = clamp(state.coverY, 0, STORY_HEIGHT - state.coverSize);
    } else if (kind === "card") {
      state.cardX = clamp(state.cardX, 0, STORY_WIDTH - state.cardWidth);
      state.cardY = clamp(state.cardY, 0, STORY_HEIGHT - CARD_HEIGHT);
    }
  }

  const SNAP_THRESHOLD = 32;
  let guideTimer = null;

  function hideGuides() {
    if (guideTimer) {
      clearTimeout(guideTimer);
      guideTimer = null;
    }
    guideX.hidden = true;
    guideY.hidden = true;
  }

  function showGuides(showX, showY, persistent = false) {
    guideX.hidden = !showX;
    guideY.hidden = !showY;
    if (guideTimer) {
      clearTimeout(guideTimer);
      guideTimer = null;
    }
    if ((showX || showY) && !persistent) {
      guideTimer = setTimeout(() => {
        hideGuides();
      }, 900);
    }
  }

  function snapMovablePosition(x, y, width, height) {
    let snappedX = false;
    let snappedY = false;
    if (Math.abs(x + width / 2 - STORY_WIDTH / 2) <= SNAP_THRESHOLD) {
      x = (STORY_WIDTH - width) / 2;
      snappedX = true;
    }
    if (Math.abs(y + height / 2 - STORY_HEIGHT / 2) <= SNAP_THRESHOLD) {
      y = (STORY_HEIGHT - height) / 2;
      snappedY = true;
    }
    return { x, y, snappedX, snappedY };
  }

  function centerMovable() {
    const kind = getMovableKind();
    if (kind === "cover") {
      state.coverX = (STORY_WIDTH - state.coverSize) / 2;
      state.coverY = (STORY_HEIGHT - state.coverSize) / 2;
    } else if (kind === "card") {
      state.cardX = (STORY_WIDTH - state.cardWidth) / 2;
      state.cardY = (STORY_HEIGHT - CARD_HEIGHT) / 2;
    }
    showGuides(true, true);
  }

  function moveMovable(dx, dy) {
    const kind = getMovableKind();
    const step = state.moveStep || 1;
    if (kind === "cover") {
      const nextX = clamp(state.coverX + dx * step, 0, STORY_WIDTH - state.coverSize);
      const nextY = clamp(state.coverY + dy * step, 0, STORY_HEIGHT - state.coverSize);
      const snapped = snapMovablePosition(nextX, nextY, state.coverSize, state.coverSize);
      state.coverX = snapped.x;
      state.coverY = snapped.y;
      showGuides(snapped.snappedX, snapped.snappedY);
    } else if (kind === "card") {
      const nextX = clamp(state.cardX + dx * step, 0, STORY_WIDTH - state.cardWidth);
      const nextY = clamp(state.cardY + dy * step, 0, STORY_HEIGHT - CARD_HEIGHT);
      const snapped = snapMovablePosition(nextX, nextY, state.cardWidth, CARD_HEIGHT);
      state.cardX = snapped.x;
      state.cardY = snapped.y;
      showGuides(snapped.snappedX, snapped.snappedY);
    }
  }

  const previewAudio = document.createElement("audio");
  previewAudio.preload = "metadata";
  if (hasAudio) previewAudio.src = track.audioSrc;

  const shell = el("div", "share-shell");
  container.innerHTML = "";
  container.appendChild(shell);

  const topbar = el("header", "share-topbar");
  const heading = el("div", "share-heading");
  const backBtn = actionButton("share-back-btn", "arrowLeft", "Volver al reproductor", 15);
  backBtn.addEventListener("click", () => onBack && onBack());

  const headingCopy = el("div", "share-heading-copy");
  headingCopy.appendChild(el("span", "share-kicker", "Estudio de historia"));
  headingCopy.appendChild(el("h1", "share-title", "Compartir historia"));
  const sub = el("div", "share-sub");
  headingCopy.appendChild(sub);
  heading.appendChild(backBtn);
  heading.appendChild(headingCopy);

  const topActions = el("div", "share-top-actions");
  const formatSwitch = el("div", "share-format-switch");
  const fmtImgBtn = actionButton("share-format-btn", "image", "Imagen");
  const fmtVidBtn = actionButton("share-format-btn", "film", "Vídeo");
  if (!hasAudio) {
    fmtVidBtn.disabled = true;
    fmtVidBtn.title = "Esta pista no tiene audio descargado";
  }
  formatSwitch.appendChild(fmtImgBtn);
  formatSwitch.appendChild(fmtVidBtn);

  const downloadBtn = actionButton(
    canShareFiles ? "secondary-btn share-top-action" : "primary-btn share-top-action",
    "download",
    "Descargar"
  );
  const shareBtn = actionButton("primary-btn share-top-action", "share2", "Compartir");
  shareBtn.hidden = !canShareFiles;

  topActions.appendChild(formatSwitch);
  topbar.appendChild(heading);
  topbar.appendChild(topActions);

  const body = el("div", "share-body");
  const stage = el("section", "share-stage");
  const panel = el("aside", "share-inspector");

  const stageFrame = el("div", "share-stage-frame");
  const stageBar = el("div", "share-stage-bar");
  const livePill = el("div", "share-live-pill");
  livePill.appendChild(el("span", "share-live-dot"));
  livePill.appendChild(el("span", null, "Lienzo en vivo"));
  const dims = el("span", "share-dimensions", "9:16 · 1080 × 1920");
  stageBar.appendChild(livePill);
  stageBar.appendChild(dims);

  const previewWrap = el("div", "share-preview-wrap");
  const previewDevice = el("div", "share-preview-device");
  const previewCanvas = el("canvas", "share-preview-canvas");
  previewCanvas.width = 540;
  previewCanvas.height = 960;
  const busyOverlay = el("div", "share-busy-overlay");
  busyOverlay.hidden = true;
  busyOverlay.appendChild(el("span", "share-spinner"));
  const busyLabel = el("span", "share-busy-label");
  busyOverlay.appendChild(busyLabel);
  const dragOutline = el("div", "share-drag-outline");
  dragOutline.hidden = true;
  const guideX = el("span", "share-guide share-guide--vertical");
  guideX.hidden = true;
  const guideY = el("span", "share-guide share-guide--horizontal");
  guideY.hidden = true;
  previewDevice.appendChild(previewCanvas);
  previewDevice.appendChild(dragOutline);
  previewDevice.appendChild(guideX);
  previewDevice.appendChild(guideY);
  previewDevice.appendChild(busyOverlay);
  previewWrap.appendChild(previewDevice);

  const stageFacts = el("div", "share-stage-facts");
  const factFormat = el("span", "share-fact");
  const factLayout = el("span", "share-fact");
  const factFragment = el("span", "share-fact");
  stageFacts.appendChild(factFormat);
  stageFacts.appendChild(factLayout);
  stageFacts.appendChild(factFragment);

  stageFrame.appendChild(stageBar);
  stageFrame.appendChild(previewWrap);
  stageFrame.appendChild(stageFacts);

  const audioCard = el("div", "share-audio-card");
  audioCard.hidden = !hasAudio;
  const audioPlayBtn = el("button", "share-audio-play");
  audioPlayBtn.type = "button";
  audioPlayBtn.setAttribute("aria-label", "Escuchar fragmento");
  audioPlayBtn.appendChild(icon("playFilled", 14));
  const audioMeta = el("div", "share-audio-meta");
  const audioLabel = el("div", "share-audio-label");
  const audioRail = el("div", "share-audio-rail");
  const audioFill = el("div", "share-audio-fill");
  audioRail.appendChild(audioFill);
  audioMeta.appendChild(audioLabel);
  audioMeta.appendChild(audioRail);
  audioCard.appendChild(audioPlayBtn);
  audioCard.appendChild(audioMeta);

  const statusLine = el("div", "share-status");
  statusLine.appendChild(el("span", "share-status-dot"));
  const statusText = el("span", "share-status-text");
  statusLine.appendChild(statusText);

  stage.appendChild(stageFrame);
  stage.appendChild(audioCard);
  stage.appendChild(statusLine);

  const tabs = el("nav", "share-tabs");
  tabs.setAttribute("aria-label", "Secciones del estudio");
  const tabBtns = {};
  TABS.forEach((def) => {
    const btn = actionButton("share-tab", def.iconName, def.label, 15);
    btn.addEventListener("click", () => switchTab(def.id));
    tabBtns[def.id] = btn;
    tabs.appendChild(btn);
  });

  const panels = el("div", "share-panels");

  function makeCard(titleText, descText) {
    const card = el("section", "share-card");
    const head = el("div", "share-card-head");
    const copy = el("div", "share-card-copy");
    const titleEl = el("h2", "share-card-title", titleText);
    const descEl = descText ? el("p", "share-card-desc", descText) : null;
    copy.appendChild(titleEl);
    if (descEl) copy.appendChild(descEl);
    const bodyEl = el("div", "share-card-body");
    head.appendChild(copy);
    card.appendChild(head);
    card.appendChild(bodyEl);
    return { root: card, body: bodyEl, titleEl, descEl };
  }

  function makeMiniPreview(id) {
    const preview = el("span", `share-layout-preview share-layout-preview--${id}`);
    if (id === "cover") {
      preview.appendChild(el("span", "mini-art"));
      preview.appendChild(el("span", "mini-line mini-line--title"));
      preview.appendChild(el("span", "mini-line mini-line--sub"));
    } else if (id === "lyrics") {
      preview.appendChild(el("span", "mini-accent"));
      preview.appendChild(el("span", "mini-line mini-line--wide"));
      preview.appendChild(el("span", "mini-line mini-line--mid"));
      preview.appendChild(el("span", "mini-line mini-line--short"));
    } else {
      const miniCard = el("span", "mini-card");
      miniCard.appendChild(el("span", "mini-card-art"));
      const linesWrap = el("span", "mini-card-lines");
      linesWrap.appendChild(el("span", "mini-line mini-line--title"));
      linesWrap.appendChild(el("span", "mini-line mini-line--sub"));
      miniCard.appendChild(linesWrap);
      preview.appendChild(miniCard);
    }
    return preview;
  }

  function makeField(labelText, value, onInput, span = false) {
    const group = el("div", "field-group" + (span ? " share-span-2" : ""));
    const label = el("label", "field-label", labelText);
    const input = el("input", "field-input");
    input.type = "text";
    input.value = value || "";
    input.addEventListener("input", () => onInput(input.value));
    group.appendChild(label);
    group.appendChild(input);
    return { group, input };
  }

  function makeToggle(titleText, hintText) {
    const row = el("label", "share-toggle-row");
    const copy = el("div", "share-toggle-copy");
    copy.appendChild(el("span", "share-toggle-title", titleText));
    const hint = el("span", "share-toggle-hint", hintText);
    copy.appendChild(hint);
    const checkbox = el("input");
    checkbox.type = "checkbox";
    row.appendChild(copy);
    row.appendChild(checkbox);
    return { row, checkbox, hint };
  }

  function makeRangeRow(labelText, min, max, step, value, formatValue, onInput) {
    const row = el("label", "share-range-row");
    const labelEl = el("span", "share-range-label", labelText);
    row.appendChild(labelEl);
    const input = el("input");
    input.type = "range";
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    const valueEl = el("span", "share-range-value", formatValue(value));
    input.addEventListener("input", () => {
      const next = Number(input.value);
      valueEl.textContent = formatValue(next);
      onInput(next);
    });
    row.appendChild(input);
    row.appendChild(valueEl);
    return { row, input, valueEl, labelEl };
  }

  function makePills(defs, onPick) {
    const wrap = el("div", "share-pills");
    const buttons = {};
    defs.forEach((def) => {
      const btn = el("button", "share-pill", def.label);
      btn.type = "button";
      btn.addEventListener("click", () => onPick(def.id));
      buttons[String(def.id)] = btn;
      wrap.appendChild(btn);
    });
    return { wrap, buttons };
  }

  // --- Diseño ---
  const disenoPanel = el("div", "share-panel");
  const compositionCard = makeCard(
    "Composición",
    "Elige la estructura de la historia y qué capas quieres mostrar."
  );
  const layoutGrid = el("div", "share-layout-grid");
  const layoutBtns = {};
  LAYOUT_DEFS.forEach((def) => {
    const btn = el("button", "share-layout-option");
    btn.type = "button";
    btn.appendChild(makeMiniPreview(def.id));
    const labelRow = el("span", "share-layout-label");
    labelRow.appendChild(icon(def.iconName, 14));
    labelRow.appendChild(el("span", null, def.label));
    btn.appendChild(labelRow);
    btn.appendChild(el("span", "share-layout-sub", def.sub));
    btn.addEventListener("click", () => {
      state.layout = def.id;
      if (def.id === "lyrics" && hasLyrics) {
        state.showLyrics = true;
      } else if (def.id === "cover") {
        state.showLyrics = false;
        if (state.bgMode === "photo" && !state.customImageDataUrl) {
          state.bgMode = "color";
        }
      }
      invalidateAndRender();
    });
    layoutBtns[def.id] = btn;
    layoutGrid.appendChild(btn);
  });
  compositionCard.body.appendChild(layoutGrid);

  const layersWrap = el("div", "share-toggle-list");
  const lyricsToggle = makeToggle(
    "Mostrar versos",
    hasLyrics ? "Incluye el fragmento de letra seleccionado" : "Esta pista no tiene letra guardada"
  );
  lyricsToggle.checkbox.disabled = !hasLyrics;
  lyricsToggle.checkbox.addEventListener("change", () => {
    state.showLyrics = lyricsToggle.checkbox.checked;
    invalidateAndRender();
  });
  const coverToggle = makeToggle("Mostrar portada y canción", "Carátula con título y artista");
  coverToggle.checkbox.addEventListener("change", () => {
    state.showCoverCard = coverToggle.checkbox.checked;
    invalidateAndRender();
  });
  const playerToggle = makeToggle(
    "Barra de reproducción",
    "Barra de tiempo y controles con los colores de la portada"
  );
  playerToggle.checkbox.addEventListener("change", () => {
    state.showPlayerBar = playerToggle.checkbox.checked;
    invalidateAndRender();
  });
  layersWrap.appendChild(lyricsToggle.row);
  layersWrap.appendChild(coverToggle.row);
  layersWrap.appendChild(playerToggle.row);
  compositionCard.body.appendChild(layersWrap);
  disenoPanel.appendChild(compositionCard.root);

  const moveCard = makeCard(
    "Posición",
    "Un mismo control para la portada y la tarjeta. Ajusta la capa con precisión o arrástrala sobre el lienzo."
  );
  const moveHead = el("div", "share-move-head");
  const moveTarget = el("span", "share-move-target");
  const moveDragHint = el("span", "share-move-drag-hint");
  moveDragHint.appendChild(icon("move", 14));
  moveDragHint.appendChild(el("span", null, "Arrastra en el lienzo"));
  moveHead.appendChild(moveTarget);
  moveHead.appendChild(moveDragHint);
  moveCard.body.appendChild(moveHead);

  const moveControls = el("div", "share-move-controls");
  const movePad = el("div", "share-move-pad");
  [
    { iconName: "chevronUp", col: 2, row: 1, dx: 0, dy: -1, label: "Arriba" },
    { iconName: "chevronLeft", col: 1, row: 2, dx: -1, dy: 0, label: "Izquierda" },
    { iconName: "chevronRight", col: 3, row: 2, dx: 1, dy: 0, label: "Derecha" },
    { iconName: "chevronDown", col: 2, row: 3, dx: 0, dy: 1, label: "Abajo" },
  ].forEach((def) => {
    const btn = el("button", "share-move-arrow");
    btn.type = "button";
    btn.title = def.label;
    btn.setAttribute("aria-label", def.label);
    btn.style.gridColumn = String(def.col);
    btn.style.gridRow = String(def.row);
    btn.appendChild(icon(def.iconName, 18));
    btn.addEventListener("click", () => {
      moveMovable(def.dx, def.dy);
      invalidateAndRender();
    });
    movePad.appendChild(btn);
  });
  const movePadCenter = el("button", "share-move-center");
  movePadCenter.type = "button";
  movePadCenter.title = "Centrar";
  movePadCenter.setAttribute("aria-label", "Centrar la capa");
  movePadCenter.appendChild(icon("crosshair", 18));
  movePadCenter.style.gridColumn = "2";
  movePadCenter.style.gridRow = "2";
  movePadCenter.addEventListener("click", () => {
    centerMovable();
    invalidateAndRender();
  });
  movePad.appendChild(movePadCenter);

  function makeCoord(axis) {
    const root = el("div", "share-coord");
    root.appendChild(el("span", "share-coord-axis", axis));
    const numbers = el("span", "share-coord-numbers");
    const value = el("span", "share-coord-value", "0");
    numbers.appendChild(value);
    numbers.appendChild(el("span", "share-coord-unit", "px"));
    root.appendChild(numbers);
    return { root, value };
  }
  const coordX = makeCoord("X");
  const coordY = makeCoord("Y");

  const moveSide = el("div", "share-move-side");
  const coordRow = el("div", "share-coord-row");
  coordRow.appendChild(coordX.root);
  coordRow.appendChild(coordY.root);
  moveSide.appendChild(coordRow);

  const moveStepField = el("div", "share-move-field");
  moveStepField.appendChild(el("span", "share-move-label", "Paso"));
  const moveStep = { buttons: {} };
  const stepSwitch = el("div", "share-step-switch");
  [1, 10, 50, 100].forEach((step) => {
    const btn = el("button", "share-step-btn");
    btn.type = "button";
    btn.title = `Mover ${step} px`;
    btn.appendChild(el("span", "share-step-num", String(step)));
    btn.appendChild(el("span", "share-step-unit", "px"));
    btn.addEventListener("click", () => {
      state.moveStep = step;
      syncUI();
    });
    moveStep.buttons[String(step)] = btn;
    stepSwitch.appendChild(btn);
  });
  moveStepField.appendChild(stepSwitch);
  moveSide.appendChild(moveStepField);

  moveControls.appendChild(movePad);
  moveControls.appendChild(moveSide);
  moveCard.body.appendChild(moveControls);

  const moveSize = makeRangeRow(
    "Tamaño",
    COVER_MIN_SIZE,
    COVER_MAX_SIZE,
    10,
    state.coverSize,
    (value) => `${Math.round(value)} px`,
    (value) => {
      const kind = getMovableKind();
      if (kind === "cover") {
        state.coverSize = clamp(value, COVER_MIN_SIZE, COVER_MAX_SIZE);
      } else if (kind === "card") {
        state.cardWidth = clamp(value, CARD_MIN_WIDTH, CARD_MAX_WIDTH);
      }
      clampActivePosition();
      invalidateAndRender();
    }
  );
  moveCard.body.appendChild(moveSize.row);
  disenoPanel.appendChild(moveCard.root);

  const textCard = makeCard("Textos", "Edita el título, artistas y año que aparecen en la historia.");
  const textGrid = el("div", "share-field-grid");
  textGrid.appendChild(
    makeField("Título", state.title, (v) => {
      state.title = v;
      scheduleTextRender();
    }, true).group
  );
  textGrid.appendChild(
    makeField("Artistas", state.artist, (v) => {
      state.artist = v;
      scheduleTextRender();
    }, true).group
  );
  textGrid.appendChild(
    makeField("Año", state.year, (v) => {
      state.year = v;
      scheduleTextRender();
    }).group
  );
  textCard.body.appendChild(textGrid);

  // --- Estilo ---
  const estiloPanel = el("div", "share-panel");
  const bgCard = makeCard("Fondo", "Define la atmósfera que envuelve la carátula y los versos.");
  const bgSegment = el("div", "share-segment share-segment--3");
  const bgBtns = {};
  [
    { id: "color", label: "Colores" },
    { id: "blur", label: "Portada difuminada" },
    { id: "photo", label: "Foto propia" },
  ].forEach((def) => {
    const btn = el("button", "share-segment-btn", def.label);
    btn.type = "button";
    btn.addEventListener("click", () => {
      state.bgMode = def.id;
      if (def.id === "photo" && !state.customImageDataUrl) {
        photoInput.click();
      }
      invalidateAndRender();
    });
    bgBtns[def.id] = btn;
    bgSegment.appendChild(btn);
  });
  bgCard.body.appendChild(bgSegment);

  const palettePanel = el("div", "share-panel-block");
  const swatchRow = el("div", "share-swatch-row");
  const customColorLabel = el("label", "share-swatch share-swatch--custom");
  customColorLabel.title = "Elegir color personalizado";
  const customColorInput = el("input");
  customColorInput.type = "color";
  customColorInput.value = state.customColor;
  customColorInput.setAttribute("aria-label", "Color de fondo personalizado");
  const customColorDot = el("span", "share-swatch-inner");
  customColorInput.addEventListener("input", () => {
    state.customColor = customColorInput.value;
    state.themeId = "custom";
    invalidateAndRender();
  });
  customColorLabel.appendChild(customColorInput);
  customColorLabel.appendChild(customColorDot);
  palettePanel.appendChild(swatchRow);
  bgCard.body.appendChild(palettePanel);

  const photoPanel = el("div", "share-panel-block");
  const photoInput = el("input");
  photoInput.type = "file";
  photoInput.accept = "image/*";
  photoInput.hidden = true;
  const photoDrop = el("div", "share-photo-drop");
  const photoInfo = el("div", "share-photo-info");
  const photoTitle = el("span", "share-photo-title");
  const photoSub = el("span", "share-photo-sub");
  photoInfo.appendChild(photoTitle);
  photoInfo.appendChild(photoSub);
  const photoActions = el("div", "share-photo-actions");
  const photoChooseBtn = actionButton("share-mini-btn", "upload", "Subir foto");
  photoChooseBtn.addEventListener("click", () => photoInput.click());
  const photoClearBtn = actionButton("share-mini-btn", "trash", "Quitar");
  photoClearBtn.addEventListener("click", () => {
    state.customImageDataUrl = null;
    state.customImageName = "";
    state.photoFit = "cover";
    if (state.bgMode === "photo") state.bgMode = "color";
    invalidateAndRender();
  });
  photoActions.appendChild(photoChooseBtn);
  photoActions.appendChild(photoClearBtn);
  photoDrop.appendChild(photoInfo);
  photoDrop.appendChild(photoActions);
  photoPanel.appendChild(photoInput);
  photoPanel.appendChild(photoDrop);

  const scrimRow = el("div", "share-inline-row");
  scrimRow.appendChild(el("span", "share-inline-label", "Oscurecimiento"));
  const scrimPills = makePills(
    [
      { id: "light", label: "Suave" },
      { id: "medium", label: "Medio" },
      { id: "strong", label: "Fuerte" },
    ],
    (id) => {
      state.photoScrim = id;
      invalidateAndRender();
    }
  );
  scrimRow.appendChild(scrimPills.wrap);
  photoPanel.appendChild(scrimRow);

  const fitRow = el("div", "share-inline-row");
  fitRow.appendChild(el("span", "share-inline-label", "Ajuste de foto"));
  const fitPills = makePills(
    [
      { id: "cover", label: "Rellenar" },
      { id: "contain", label: "Completa" },
    ],
    (id) => {
      state.photoFit = id;
      invalidateAndRender();
    }
  );
  fitRow.appendChild(fitPills.wrap);
  photoPanel.appendChild(fitRow);
  bgCard.body.appendChild(photoPanel);
  estiloPanel.appendChild(bgCard.root);
  estiloPanel.appendChild(textCard.root);

  // --- Letra ---
  const letraPanel = el("div", "share-panel");
  const versesCard = makeCard(
    "Fragmento de letra",
    hasLyrics
      ? "Elige dónde empieza el fragmento y cuántos versos lo forman."
      : "Esta pista no tiene letra guardada. Puedes compartir solo portada o tarjeta."
  );
  if (!hasLyrics) {
    versesCard.body.appendChild(
      el("p", "share-empty-note", "Añade letra desde el editor para poder incluir versos.")
    );
  } else {
    const countRow = el("div", "share-verse-count-row");
    countRow.appendChild(el("span", "share-inline-label", "Versos seleccionados"));
    const countStepper = el("div", "share-count-stepper");
    countMinus = el("button", "share-count-btn", "−");
    countMinus.type = "button";
    countMinus.setAttribute("aria-label", "Quitar un verso");
    countInput = el("input", "share-count-input");
    countInput.type = "number";
    countInput.min = "1";
    countInput.max = String(lines.length);
    countInput.value = String(state.lineCount || 1);
    countInput.setAttribute("aria-label", "Número de versos");
    countPlus = el("button", "share-count-btn", "+");
    countPlus.type = "button";
    countPlus.setAttribute("aria-label", "Añadir un verso");
    countMax = el("span", "share-count-max");
    countStepper.appendChild(countMinus);
    countStepper.appendChild(countInput);
    countStepper.appendChild(countPlus);
    countRow.appendChild(countStepper);
    countRow.appendChild(countMax);
    countMinus.addEventListener("click", () => changeLineCount(state.lineCount - 1));
    countPlus.addEventListener("click", () => changeLineCount(state.lineCount + 1));
    countInput.addEventListener("change", () => {
      const value = Number.parseInt(countInput.value, 10);
      changeLineCount(Number.isFinite(value) ? value : state.lineCount);
    });
    versesCard.body.appendChild(countRow);
    versesCard.body.appendChild(
      el(
        "p",
        "share-hint",
        "El fragmento elegido también define el audio del vídeo aunque los versos estén ocultos."
      )
    );

    const verseList = el("div", "share-verse-list");
    const verseEls = lines.map((line, idx) => {
      const btn = el("button", "share-verse-item");
      btn.type = "button";
      btn.appendChild(el("span", "share-verse-num", pad2(idx + 1)));
      btn.appendChild(el("span", "share-verse-text", line.text || ""));
      if (Number.isFinite(Number(line.start))) {
        btn.appendChild(el("span", "share-verse-time", formatClock(Number(line.start))));
      }
      btn.addEventListener("click", () => {
        selectVerseIndex(idx);
      });
      verseList.appendChild(btn);
      return btn;
    });
    versesCard.body.appendChild(verseList);
  }
  letraPanel.appendChild(versesCard.root);

  // --- Audio ---
  const audioPanel = el("div", "share-panel");
  const audioSettingsCard = makeCard(
    "Fragmento de audio",
    hasAudio
      ? "Recorta el audio del vídeo. La duración y el inicio también ajustan los versos del fragmento."
      : "Esta pista no tiene audio local, así que solo puedes exportar una imagen."
  );
  if (!hasAudio) {
    audioSettingsCard.body.appendChild(
      el("p", "share-empty-note", "Sube un audio desde el editor para generar historias en vídeo.")
    );
  } else {
    const durRow = el("div", "share-inline-row");
    durRow.appendChild(el("span", "share-inline-label", "Duración"));
    const durPills = makePills(
      [
        { id: "auto", label: "Versos" },
        { id: 5, label: "5s" },
        { id: 10, label: "10s" },
        { id: 15, label: "15s" },
        { id: 30, label: "30s" },
      ],
      (id) => {
        if (id === "auto") {
          applyLyricsToAudio();
        } else {
          state.audioDurationMode = id;
          syncLyricsFromAudioWindow();
        }
        stopPreviewAudio();
        invalidateAndRender();
      }
    );
    durRow.appendChild(durPills.wrap);
    audioSettingsCard.body.appendChild(durRow);

    const exactRow = el("div", "share-inline-row");
    exactRow.appendChild(el("span", "share-inline-label", "Duración exacta (s)"));
    const exactInput = el("input", "field-input share-duration-input");
    exactInput.type = "number";
    exactInput.min = "1";
    exactInput.max = String(MAX_STORY_DURATION);
    exactInput.step = "1";
    exactInput.value = String(clamp(Number(state.audioDurationMode) || 15, 1, MAX_STORY_DURATION));
    exactInput.addEventListener("input", () => {
      const value = Number(exactInput.value);
      if (!Number.isFinite(value) || value <= 0) return;
      state.audioDurationMode = clamp(Math.round(value), 1, MAX_STORY_DURATION);
      syncLyricsFromAudioWindow();
      stopPreviewAudio();
      invalidateAndRender();
    });
    exactRow.appendChild(exactInput);
    audioSettingsCard.body.appendChild(exactRow);
    audioSettingsCard.body.appendChild(
      el(
        "p",
        "share-hint",
        "Si la canción acaba antes, el clip termina justo en el final."
      )
    );

    const startHead = el("div", "share-inline-row");
    startHead.appendChild(el("span", "share-inline-label", "Inicio del clip"));
    const startReadout = el("span", "share-range-value");
    startHead.appendChild(startReadout);
    const startSlider = el("input", "share-start-slider");
    startSlider.type = "range";
    startSlider.min = "0";
    startSlider.max = "180";
    startSlider.step = "0.5";
    startSlider.addEventListener("input", () => {
      const currentWindow = getEffectiveAudioWindow();
      const frozenDuration = clamp(
        Math.round(currentWindow.duration || 15),
        1,
        MAX_STORY_DURATION
      );
      state.audioStart = Number.parseFloat(startSlider.value) || 0;
      if (state.audioDurationMode === "auto") {
        state.audioDurationMode = frozenDuration;
      }
      syncLyricsFromAudioWindow();
      stopPreviewAudio();
      invalidateAndRender();
    });
    audioSettingsCard.body.appendChild(startHead);
    audioSettingsCard.body.appendChild(startSlider);
    audioSettingsCard.body.appendChild(
      el(
        "p",
        "share-hint",
        "Al mover el inicio se recalculan los versos que entran en el clip."
      )
    );

    audioSettingsCard.durPills = durPills;
    audioSettingsCard.exactInput = exactInput;
    audioSettingsCard.startHead = startHead;
    audioSettingsCard.startReadout = startReadout;
    audioSettingsCard.startSlider = startSlider;
  }
  audioPanel.appendChild(audioSettingsCard.root);

  panels.appendChild(disenoPanel);
  panels.appendChild(estiloPanel);
  panels.appendChild(letraPanel);
  panels.appendChild(audioPanel);

  const exportCard = el("section", "share-export-card");
  const exportHead = el("div", "share-export-head");
  const exportCopy = el("div", "share-export-copy");
  exportCopy.appendChild(el("span", "share-export-kicker", "Salida"));
  exportCopy.appendChild(el("h2", "share-export-title", "Publicar historia"));
  exportCopy.appendChild(el("p", "share-export-sub", "1080 × 1920 · Instagram Stories"));
  const exportMeta = el("div", "share-export-meta");
  const exportFormatChip = el("span", "share-export-chip");
  const exportLayoutChip = el("span", "share-export-chip");
  const exportFragmentChip = el("span", "share-export-chip");
  exportMeta.appendChild(exportFormatChip);
  exportMeta.appendChild(exportLayoutChip);
  exportMeta.appendChild(exportFragmentChip);
  exportHead.appendChild(exportCopy);
  exportHead.appendChild(exportMeta);
  const exportActions = el("div", "share-export-actions");
  exportActions.appendChild(downloadBtn);
  exportActions.appendChild(shareBtn);
  exportCard.appendChild(exportHead);
  exportCard.appendChild(exportActions);

  panel.appendChild(tabs);
  panel.appendChild(panels);
  panel.appendChild(exportCard);

  body.appendChild(stage);
  body.appendChild(panel);
  shell.appendChild(topbar);
  shell.appendChild(body);

  function switchTab(id) {
    state.activeTab = id;
    Object.entries(tabBtns).forEach(([key, btn]) => {
      btn.classList.toggle("is-active", key === id);
    });
    Object.entries({ diseno: disenoPanel, estilo: estiloPanel, letra: letraPanel, audio: audioPanel })
      .forEach(([key, node]) => {
        node.hidden = key !== id;
      });
  }

  function clampLyricsSelection() {
    if (!hasLyrics) return;
    state.startLineIndex = clamp(state.startLineIndex, 0, lines.length - 1);
    const maxCount = Math.max(1, lines.length - state.startLineIndex);
    state.lineCount = clamp(state.lineCount || 1, 1, maxCount);
  }

  function applyLyricsToAudio() {
    if (!hasLyrics) return;
    clampLyricsSelection();
    state.audioDurationMode = "auto";
    const first = lines[state.startLineIndex];
    if (first && Number.isFinite(Number(first.start))) {
      state.audioStart = Math.max(0, Number(first.start));
    }
  }

  function changeLineCount(value) {
    if (!hasLyrics) return;
    const maxCount = Math.max(1, lines.length - state.startLineIndex);
    state.lineCount = clamp(Math.round(Number(value) || 1), 1, maxCount);
    applyLyricsToAudio();
    stopPreviewAudio();
    invalidateAndRender();
  }

  function selectVerseIndex(index) {
    if (!hasLyrics) return;
    state.startLineIndex = clamp(index, 0, lines.length - 1);
    const maxCount = Math.max(1, lines.length - state.startLineIndex);
    state.lineCount = clamp(state.lineCount || 1, 1, maxCount);
    applyLyricsToAudio();
    stopPreviewAudio();
    invalidateAndRender();
  }

  function syncLyricsFromAudioWindow() {
    if (!hasLyrics) return;
    const win = getEffectiveAudioWindow();
    if (!win.available) return;
    const timed = lines
      .map((line, index) => ({
        index,
        start: Number(line.start),
        end: Number(line.end),
      }))
      .filter((line) => Number.isFinite(line.start));
    if (!timed.length) return;
    let selected = timed.filter((line) => {
      const lineEnd = Number.isFinite(line.end) ? line.end : line.start + 3;
      return lineEnd > win.start && line.start < win.end;
    });
    if (!selected.length) {
      const next = timed.find((line) => line.start >= win.start) || timed[timed.length - 1];
      selected = next ? [next] : [];
    }
    if (!selected.length) return;
    state.startLineIndex = selected[0].index;
    state.lineCount = clamp(
      selected[selected.length - 1].index - selected[0].index + 1,
      1,
      lines.length - state.startLineIndex
    );
  }

  function getSelectedLines() {
    if (!hasLyrics) return [];
    const start = clamp(state.startLineIndex, 0, lines.length - 1);
    const count = clamp(state.lineCount || 1, 1, lines.length - start);
    return lines.slice(start, start + count);
  }

  function getAutoVersesDuration() {
    const selected = getSelectedLines();
    if (!selected.length) return 0;
    const firstStart = Number(selected[0].start);
    if (!Number.isFinite(firstStart)) return 0;
    let lastEnd = firstStart + 3;
    for (let i = selected.length - 1; i >= 0; i -= 1) {
      const end = Number(selected[i].end);
      const start = Number(selected[i].start);
      if (Number.isFinite(end) && end > firstStart) {
        lastEnd = end;
        break;
      }
      if (Number.isFinite(start) && start >= firstStart) {
        lastEnd = start + 3;
        break;
      }
    }
    return clamp(Math.round((lastEnd - firstStart) * 10) / 10, 2, MAX_STORY_DURATION);
  }

  function getEffectiveAudioWindow() {
    if (!hasAudio) {
      return { start: 0, duration: 0, end: 0, available: false };
    }
    const maxTrack = state.trackDuration > 0 ? state.trackDuration : 600;
    const autoDur = getAutoVersesDuration();
    let desiredDur = state.audioDurationMode === "auto"
      ? (autoDur > 0 ? autoDur : 15)
      : Number(state.audioDurationMode) || 15;
    desiredDur = clamp(desiredDur, 1, MAX_STORY_DURATION);

    const maxStart = Math.max(0, maxTrack - 1);
    const start = clamp(state.audioStart, 0, maxStart);
    const duration = state.trackDuration > 0
      ? clamp(desiredDur, 0.5, Math.max(0.5, state.trackDuration - start))
      : desiredDur;
    return {
      start: Math.round(start * 10) / 10,
      duration: Math.round(duration * 10) / 10,
      end: Math.round((start + duration) * 10) / 10,
      available: true,
    };
  }

  function buildRenderContext() {
    const selected = getSelectedLines();
    const audioWin = getEffectiveAudioWindow();
    const fallbackTrack = {
      artist: item?.artist || "",
      title: track?.title || item?.title || "",
      album: item?.type === "album" ? item.title : "",
      year: item?.year || "",
      coverUrl: item?.coverSrc || track?.coverUrl || null,
      coverDataUrl: null,
      audioSrc: track?.audioSrc || null,
      duration: state.trackDuration || null,
    };
    const baseTrack = baseContext?.track || fallbackTrack;
    return {
      ...(baseContext || {
        version: 1,
        width: 1080,
        height: 1920,
        meta: {
          itemId: item?.id || null,
          trackNumber: track?.number ?? null,
        },
        palette,
      }),
      track: {
        ...baseTrack,
        title: state.title,
        artist: state.artist,
        year: state.year,
      },
      meta: {
        itemId: item?.id || null,
        trackNumber: track?.number ?? null,
        startLineIndex: state.startLineIndex,
        endLineIndex: state.startLineIndex + Math.max(0, selected.length - 1),
      },
      audio: {
        src: track?.audioSrc || null,
        start: audioWin.start,
        duration: audioWin.duration,
        end: audioWin.end,
        maxDuration: MAX_STORY_DURATION,
        available: audioWin.available,
      },
      lyrics: {
        available: hasLyrics,
        include: state.showLyrics && hasLyrics,
        all: lines,
        fragment: selected,
      },
      customImage: state.customImageDataUrl ? { dataUrl: state.customImageDataUrl } : null,
      layout: {
        ...(baseContext?.layout || {}),
        cover: getMovableKind() === "cover" ? getCoverRect() : null,
        card: getMovableKind() === "card" ? getCardRect() : null,
      },
    };
  }

  function getDesignOptions() {
    return {
      layout: state.layout,
      bgMode: state.bgMode,
      themeId: state.themeId,
      customColor: state.customColor,
      photoScrim: state.photoScrim,
      photoFit: state.photoFit,
      showLyrics: state.showLyrics,
      showCoverCard: state.showCoverCard,
      showPlayerBar: state.showPlayerBar,
      coverLayout: getMovableKind() === "cover" ? getCoverRect() : null,
      cardLayout: getMovableKind() === "card" ? getCardRect() : null,
      texts: { title: state.title, artist: state.artist, year: state.year },
    };
  }

  function getExportKey() {
    const audioWin = getEffectiveAudioWindow();
    return JSON.stringify({
      format: state.format,
      design: getDesignOptions(),
      startLineIndex: state.startLineIndex,
      lineCount: state.lineCount,
      customPhotoLen: state.customImageDataUrl ? state.customImageDataUrl.length : 0,
      audioStart: state.format === "video" ? audioWin.start : 0,
      audioDur: state.format === "video" ? audioWin.duration : 0,
    });
  }

  function getActiveTheme() {
    const themes = buildColorThemes(palette);
    if (state.themeId === "custom" && state.customColor) {
      return buildCustomColorTheme(state.customColor);
    }
    return themes.find((theme) => theme.id === state.themeId) || themes[0];
  }

  function applyStageTheme() {
    const theme = getActiveTheme();
    shell.style.setProperty("--share-glow", theme.accent || "#d83a2e");
  }

  function stopAudioRaf() {
    if (audioRafId !== null) {
      cancelAnimationFrame(audioRafId);
      audioRafId = null;
    }
  }

  function renderAudioBar() {
    if (!hasAudio) return;
    const win = getEffectiveAudioWindow();
    audioLabel.textContent = `${formatClock(win.start)} → ${formatClock(win.end)} · ${win.duration.toFixed(0)}s`;
    audioPlayBtn.innerHTML = "";
    audioPlayBtn.appendChild(icon(previewAudio.paused ? "playFilled" : "pause", 14));
    if (previewAudio.paused) {
      audioFill.style.width = "0%";
    }
  }

  function stopPreviewAudio() {
    stopAudioRaf();
    if (!previewAudio.paused) previewAudio.pause();
    renderAudioBar();
  }

  function tickPreviewAudio() {
    if (previewAudio.paused) {
      stopAudioRaf();
      renderAudioBar();
      return;
    }
    const win = getEffectiveAudioWindow();
    const elapsed = Math.max(0, previewAudio.currentTime - win.start);
    const ratio = win.duration > 0 ? clamp(elapsed / win.duration, 0, 1) : 0;
    audioFill.style.width = `${(ratio * 100).toFixed(1)}%`;
    if (previewAudio.currentTime >= win.end || previewAudio.ended) {
      stopPreviewAudio();
      return;
    }
    audioRafId = requestAnimationFrame(tickPreviewAudio);
  }

  audioPlayBtn.addEventListener("click", () => {
    if (!hasAudio) return;
    if (!previewAudio.paused) {
      stopPreviewAudio();
      return;
    }
    const win = getEffectiveAudioWindow();
    previewAudio.currentTime = win.start;
    previewAudio.play()
      .then(() => {
        renderAudioBar();
        audioRafId = requestAnimationFrame(tickPreviewAudio);
      })
      .catch(() => stopPreviewAudio());
  });

  previewAudio.addEventListener("loadedmetadata", () => {
    if (Number.isFinite(previewAudio.duration) && previewAudio.duration > 0) {
      state.trackDuration = previewAudio.duration;
      syncUI();
      scheduleCanvasRender();
    }
  });

  function rebuildSwatches() {
    swatchRow.innerHTML = "";
    swatchButtons = [];
    const themes = buildColorThemes(palette);
    themes.forEach((theme) => {
      const btn = el("button", "share-swatch");
      btn.type = "button";
      btn.title = theme.label;
      btn.setAttribute("aria-label", `Color ${theme.label}`);
      btn.style.background = theme.bg1;
      const accentDot = el("span", "share-swatch-accent");
      accentDot.style.background = theme.accent;
      btn.appendChild(accentDot);
      btn.addEventListener("click", () => {
        state.themeId = theme.id;
        invalidateAndRender();
      });
      swatchButtons.push({ theme, btn });
      swatchRow.appendChild(btn);
    });
    swatchRow.appendChild(customColorLabel);
    syncSwatches();
  }

  function syncSwatches() {
    swatchButtons.forEach(({ theme, btn }) => {
      btn.classList.toggle("is-active", state.themeId === theme.id);
    });
    customColorLabel.classList.toggle("is-active", state.themeId === "custom");
    customColorLabel.style.background = state.customColor;
    customColorDot.style.background = state.customColor;
  }

  async function handlePhotoFile(file) {
    if (!file || !file.type.startsWith("image/")) {
      state.statusKind = "error";
      state.statusText = "Selecciona una imagen válida (PNG, JPG o WebP).";
      syncUI();
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const image = new Image();
      await new Promise((resolve) => {
        image.onload = resolve;
        image.onerror = resolve;
        image.src = dataUrl;
      });
      state.customImageDataUrl = dataUrl;
      state.customImageName = file.name || "Foto subida";
      state.photoFit = image.naturalWidth > image.naturalHeight ? "contain" : "cover";
      state.bgMode = "photo";
      if (state.layout === "cover") state.layout = "card";
      state.statusText = "";
      state.statusKind = "";
      invalidateAndRender();
    } catch (err) {
      state.statusKind = "error";
      state.statusText = err?.message || "No se pudo leer la imagen.";
      syncUI();
    }
  }

  photoInput.addEventListener("change", () => {
    const file = photoInput.files?.[0];
    if (file) handlePhotoFile(file);
    photoInput.value = "";
  });

  photoDrop.addEventListener("dragover", (event) => {
    event.preventDefault();
    photoDrop.classList.add("is-dragover");
  });
  photoDrop.addEventListener("dragleave", () => {
    photoDrop.classList.remove("is-dragover");
  });
  photoDrop.addEventListener("drop", (event) => {
    event.preventDefault();
    photoDrop.classList.remove("is-dragover");
    const file = event.dataTransfer?.files?.[0];
    if (file) handlePhotoFile(file);
  });

  fmtImgBtn.addEventListener("click", () => {
    state.format = "image";
    cachedExport = null;
    state.statusText = "";
    syncUI();
  });
  fmtVidBtn.addEventListener("click", () => {
    if (!hasAudio) return;
    state.format = "video";
    cachedExport = null;
    state.statusText = "";
    syncUI();
  });

  function pointFromEvent(event) {
    const rect = previewCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: 0, y: 0 };
    return {
      x: ((event.clientX - rect.left) / rect.width) * STORY_WIDTH,
      y: ((event.clientY - rect.top) / rect.height) * STORY_HEIGHT,
    };
  }

  function pointInsideRect(point, rect) {
    return (
      point.x >= rect.x &&
      point.x <= rect.x + rect.width &&
      point.y >= rect.y &&
      point.y <= rect.y + rect.height
    );
  }

  function positionDragOutline() {
    const rect = getMovableRect();
    if (!rect) {
      dragOutline.hidden = true;
      return;
    }
    dragOutline.style.left = `${(rect.x / STORY_WIDTH) * 100}%`;
    dragOutline.style.top = `${(rect.y / STORY_HEIGHT) * 100}%`;
    dragOutline.style.width = `${(rect.width / STORY_WIDTH) * 100}%`;
    dragOutline.style.height = `${(rect.height / STORY_HEIGHT) * 100}%`;
  }

  function setDragOutlineVisible(visible) {
    if (!getMovableRect()) {
      dragOutline.hidden = true;
      return;
    }
    dragOutline.hidden = !visible;
  }

  function updateMoveReadout() {
    const rect = getMovableRect();
    if (!rect) return;
    coordX.value.textContent = String(Math.round(rect.x));
    coordY.value.textContent = String(Math.round(rect.y));
    positionDragOutline();
  }

  previewCanvas.addEventListener("pointerdown", (event) => {
    const rect = getMovableRect();
    if (!rect) return;
    const point = pointFromEvent(event);
    if (!pointInsideRect(point, rect)) return;
    dragState = {
      pointerId: event.pointerId,
      offsetX: point.x - rect.x,
      offsetY: point.y - rect.y,
    };
    previewCanvas.setPointerCapture(event.pointerId);
    previewCanvas.classList.add("is-dragging");
    setDragOutlineVisible(true);
    event.preventDefault();
  });

  previewCanvas.addEventListener("pointermove", (event) => {
    const rect = getMovableRect();
    if (!rect) {
      setDragOutlineVisible(false);
      return;
    }
    const point = pointFromEvent(event);
    if (dragState) {
      if (dragState.pointerId !== event.pointerId) return;
      const nextX = clamp(point.x - dragState.offsetX, 0, STORY_WIDTH - rect.width);
      const nextY = clamp(point.y - dragState.offsetY, 0, STORY_HEIGHT - rect.height);
      const snapped = snapMovablePosition(nextX, nextY, rect.width, rect.height);
      if (rect.kind === "cover") {
        state.coverX = snapped.x;
        state.coverY = snapped.y;
      } else {
        state.cardX = snapped.x;
        state.cardY = snapped.y;
      }
      showGuides(snapped.snappedX, snapped.snappedY, true);
      updateMoveReadout();
      scheduleCanvasRender();
      event.preventDefault();
      return;
    }
    const inside = pointInsideRect(point, rect);
    previewCanvas.classList.toggle("is-hovering", inside);
    setDragOutlineVisible(inside);
  });

  function endCanvasDrag(event) {
    if (!dragState) return;
    if (event && dragState.pointerId !== event.pointerId) return;
    if (previewCanvas.hasPointerCapture(dragState.pointerId)) {
      previewCanvas.releasePointerCapture(dragState.pointerId);
    }
    dragState = null;
    previewCanvas.classList.remove("is-dragging");
    hideGuides();
    updateMoveReadout();
    scheduleCanvasRender();
    setDragOutlineVisible(false);
  }

  previewCanvas.addEventListener("pointerup", endCanvasDrag);
  previewCanvas.addEventListener("pointercancel", endCanvasDrag);
  previewCanvas.addEventListener("pointerleave", () => {
    if (dragState) return;
    previewCanvas.classList.remove("is-hovering");
    setDragOutlineVisible(false);
  });

  function syncUI() {
    applyStageTheme();
    sub.textContent = `${state.artist || ""} — ${state.title || ""}`.trim();

    fmtImgBtn.classList.toggle("is-active", state.format === "image");
    fmtVidBtn.classList.toggle("is-active", state.format === "video");

    Object.entries(layoutBtns).forEach(([id, btn]) => {
      btn.classList.toggle("is-active", state.layout === id);
    });

    lyricsToggle.checkbox.checked = state.showLyrics;
    lyricsToggle.hint.textContent = hasLyrics
      ? "Incluye el fragmento de letra seleccionado"
      : "Esta pista no tiene letra guardada";
    coverToggle.row.hidden = state.layout === "cover";
    coverToggle.checkbox.checked = state.showCoverCard;
    playerToggle.row.hidden = state.layout !== "cover";
    playerToggle.checkbox.checked = state.showPlayerBar;

    const movableKind = getMovableKind();
    moveCard.root.hidden = !movableKind;
    if (movableKind) {
      const isCover = movableKind === "cover";
      const movableRect = getMovableRect();
      moveTarget.textContent = isCover ? "Portada" : "Tarjeta";
      moveSize.labelEl.textContent = isCover ? "Tamaño" : "Ancho";
      moveSize.input.min = String(isCover ? COVER_MIN_SIZE : CARD_MIN_WIDTH);
      moveSize.input.max = String(isCover ? COVER_MAX_SIZE : CARD_MAX_WIDTH);
      const activeSize = isCover ? state.coverSize : state.cardWidth;
      moveSize.input.value = String(activeSize);
      moveSize.valueEl.textContent = `${Math.round(activeSize)} px`;
      coordX.value.textContent = String(Math.round(movableRect.x));
      coordY.value.textContent = String(Math.round(movableRect.y));
      Object.entries(moveStep.buttons).forEach(([step, btn]) => {
        btn.classList.toggle("is-active", Number(step) === state.moveStep);
      });
      positionDragOutline();
    } else {
      dragOutline.hidden = true;
    }
    previewCanvas.style.touchAction = movableKind ? "none" : "auto";
    previewCanvas.style.cursor = movableKind ? "grab" : "default";

    Object.entries(bgBtns).forEach(([id, btn]) => {
      btn.classList.toggle("is-active", state.bgMode === id);
    });
    palettePanel.hidden = state.bgMode !== "color";
    photoPanel.hidden = state.bgMode !== "photo";
    syncSwatches();

    if (state.customImageDataUrl) {
      photoTitle.textContent = state.customImageName || "Foto seleccionada";
      photoSub.textContent = "Lista como fondo 9:16";
      photoActions.children[0].lastChild.textContent = "Cambiar";
      photoClearBtn.hidden = false;
      scrimRow.hidden = false;
      fitRow.hidden = false;
    } else {
      photoTitle.textContent = "Sube una foto de tu galería";
      photoSub.textContent = "PNG, JPG o WebP · Se adapta a 9:16";
      photoActions.children[0].lastChild.textContent = "Subir foto";
      photoClearBtn.hidden = true;
      scrimRow.hidden = true;
      fitRow.hidden = true;
    }
    Object.entries(scrimPills.buttons).forEach(([id, btn]) => {
      btn.classList.toggle("is-active", state.photoScrim === id);
    });
    Object.entries(fitPills.buttons).forEach(([id, btn]) => {
      btn.classList.toggle("is-active", state.photoFit === id);
    });

    if (hasLyrics && countInput) {
      clampLyricsSelection();
      const maxCount = Math.max(1, lines.length - state.startLineIndex);
      countInput.max = String(maxCount);
      countInput.value = String(state.lineCount);
      countMax.textContent = `de ${maxCount}`;
      countMinus.disabled = state.lineCount <= 1;
      countPlus.disabled = state.lineCount >= maxCount;
      const endIdx = state.startLineIndex + Math.max(0, state.lineCount - 1);
      let verseIndex = 0;
      letraPanel.querySelectorAll(".share-verse-item").forEach((node) => {
        const isSelected = verseIndex >= state.startLineIndex && verseIndex <= endIdx;
        node.classList.toggle("is-selected", isSelected);
        node.classList.toggle("is-start", verseIndex === state.startLineIndex);
        verseIndex += 1;
      });
    }

    if (audioSettingsCard.durPills) {
      const autoDur = getAutoVersesDuration();
      const autoBtn = audioSettingsCard.durPills.buttons.auto;
      if (autoBtn) {
        autoBtn.hidden = !(autoDur > 0);
        if (state.audioDurationMode === "auto" && autoBtn.hidden) {
          state.audioDurationMode = 15;
        }
      }
      Object.entries(audioSettingsCard.durPills.buttons).forEach(([id, btn]) => {
        btn.classList.toggle("is-active", String(state.audioDurationMode) === id);
      });
      const customValue =
        state.audioDurationMode === "auto"
          ? (autoDur > 0 ? autoDur : 15)
          : Number(state.audioDurationMode) || 15;
      if (document.activeElement !== audioSettingsCard.exactInput) {
        audioSettingsCard.exactInput.value = String(
          clamp(Math.round(customValue), 1, MAX_STORY_DURATION)
        );
      }
      const maxTrack = state.trackDuration > 0 ? Math.max(1, state.trackDuration - 1) : 180;
      audioSettingsCard.startSlider.max = String(Math.floor(maxTrack * 2) / 2);
      const win = getEffectiveAudioWindow();
      audioSettingsCard.startSlider.value = String(win.start);
      audioSettingsCard.startReadout.textContent = `${formatClock(win.start)} → ${formatClock(win.end)} (${win.duration.toFixed(0)}s)`;
    }

    const layoutLabel = LAYOUT_DEFS.find((def) => def.id === state.layout)?.label || "Portada";
    const win = getEffectiveAudioWindow();
    factFormat.textContent = state.format === "video" ? "Vídeo MP4" : "Imagen PNG";
    factLayout.textContent = layoutLabel;
    const fragmentLabel = state.format === "video"
      ? `${win.duration.toFixed(0)}s de audio`
      : (state.showLyrics && hasLyrics
          ? `${state.lineCount} ${state.lineCount === 1 ? "verso" : "versos"}`
          : "Sin versos");
    factFragment.textContent = fragmentLabel;

    exportFormatChip.textContent = state.format === "video" ? "Vídeo MP4" : "Imagen PNG";
    exportLayoutChip.textContent = layoutLabel;
    exportFragmentChip.textContent = fragmentLabel;

    renderAudioBar();

    busyOverlay.hidden = !state.busy;
    busyLabel.textContent = state.busyText;

    downloadBtn.disabled = state.busy;
    shareBtn.disabled = state.busy;
    const label = state.format === "video" ? "Descargar MP4" : "Descargar PNG";
    downloadBtn.lastChild.textContent = label;
    shareBtn.lastChild.textContent = state.format === "video" ? "Compartir vídeo" : "Compartir historia";

    statusLine.classList.toggle("is-error", state.statusKind === "error");
    statusLine.classList.toggle("is-done", state.statusKind === "done");
    if (state.statusText) {
      statusText.textContent = state.statusText;
    } else if (!canShareFiles) {
      statusText.textContent = "Descarga el archivo y súbelo desde Instagram.";
    } else {
      statusText.textContent = "Listo en 1080 × 1920 para Instagram Stories.";
    }

    switchTab(state.activeTab);
  }

  async function renderPreviewCanvasNow() {
    const seq = ++renderSeq;
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready.catch(() => {});
    }
    if (seq !== renderSeq) return;
    await renderStoryToCanvas(previewCanvas, buildRenderContext(), getDesignOptions());
  }

  function scheduleCanvasRender() {
    renderPreviewCanvasNow().catch(() => {});
  }

  function invalidateAndRender() {
    cachedExport = null;
    state.statusText = "";
    state.statusKind = "";
    syncUI();
    scheduleCanvasRender();
  }

  function scheduleTextRender() {
    if (textRenderTimer) clearTimeout(textRenderTimer);
    textRenderTimer = setTimeout(() => {
      textRenderTimer = null;
      invalidateAndRender();
    }, 180);
  }

  async function produceExport() {
    const key = getExportKey();
    if (cachedExport && cachedExport.key === key) return cachedExport;

    const context = buildRenderContext();
    const renderer = createStoryRenderer(getDesignOptions());

    state.busy = true;
    state.statusText = "";
    state.statusKind = "";
    state.busyText = state.format === "video" ? "Generando imagen base..." : "Generando imagen...";
    syncUI();

    try {
      const pngBlob = await renderStoryImage(renderer, context);
      if (state.format === "image") {
        const result = {
          key,
          blob: pngBlob,
          filename: suggestFilename(context, "png"),
        };
        cachedExport = result;
        return result;
      }

      state.busyText = "Mezclando audio y vídeo (MP4)...";
      syncUI();
      const videoBlob = await renderStoryVideo(renderer, context, pngBlob);
      const result = {
        key,
        blob: videoBlob,
        filename: suggestFilename(context, "mp4"),
      };
      cachedExport = result;
      return result;
    } finally {
      state.busy = false;
      state.busyText = "";
      syncUI();
    }
  }

  downloadBtn.addEventListener("click", async () => {
    try {
      const { blob, filename } = await produceExport();
      downloadBlob(blob, filename);
      state.statusKind = "done";
      state.statusText = `Descargado: ${filename}`;
      syncUI();
    } catch (err) {
      state.statusKind = "error";
      state.statusText = err?.message || "No se pudo generar el archivo.";
      syncUI();
    }
  });

  shareBtn.addEventListener("click", async () => {
    try {
      const { blob, filename } = await produceExport();
      const result = await shareBlob(blob, filename, {
        title: state.title || track?.title || item?.title || "Historia",
        text: `${state.artist || ""} — ${state.title || ""}`.trim(),
      });
      if (result === "shared") {
        state.statusKind = "done";
        state.statusText = "Historia compartida.";
      } else if (result === "downloaded") {
        state.statusKind = "done";
        state.statusText = `Descargado: ${filename}`;
      } else {
        state.statusKind = "";
        state.statusText = "Compartir cancelado.";
      }
      syncUI();
    } catch (err) {
      state.statusKind = "error";
      state.statusText = err?.message || "No se pudo compartir.";
      syncUI();
    }
  });

  function onKeyDown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      if (onBack) onBack();
    }
  }
  document.addEventListener("keydown", onKeyDown);

  switchTab(state.activeTab);
  rebuildSwatches();
  syncUI();
  scheduleCanvasRender();

  const initialContextJob = Promise.all([
    buildStoryContext({
      item,
      track,
      startLineIndex: state.startLineIndex,
      maxDuration: 15,
      maxLines: 4,
      includeLyrics: state.showLyrics,
    }),
    coverUrl ? extractPalette(coverUrl, 12).catch(() => []) : Promise.resolve([]),
  ])
    .then(([context, extracted]) => {
      baseContext = context;
      palette = extracted.length ? extracted : context.palette || [];
      if (context.track?.duration && !state.trackDuration) {
        state.trackDuration = context.track.duration;
      }
      rebuildSwatches();
      syncUI();
      scheduleCanvasRender();
    })
    .catch(() => {});

  return {
    viewName: "share",
    getItemId() {
      return item?.id || null;
    },
    unmount() {
      stopPreviewAudio();
      previewAudio.removeAttribute("src");
      previewAudio.load();
      if (textRenderTimer) {
        clearTimeout(textRenderTimer);
        textRenderTimer = null;
      }
      document.removeEventListener("keydown", onKeyDown);
      initialContextJob.catch(() => {});
    },
  };
}
