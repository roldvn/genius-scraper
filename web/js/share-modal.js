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
import { appState } from "./state.js";
import {
  buildColorThemes,
  createStoryRenderer,
  renderStoryToCanvas,
} from "./story-renderer.js";

function pad2(n) {
  return String(n).padStart(2, "0");
}

function formatClock(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${pad2(m)}:${pad2(s)}`;
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

const COVER_MIN_SIZE = 320;
const COVER_MAX_SIZE = 900;
const COVER_DEFAULT_SIZE = 680;
const COVER_POSITIONS = [
  "top-left", "top-center", "top-right",
  "middle-left", "middle-center", "middle-right",
  "bottom-left", "bottom-center", "bottom-right",
];

function coverRectFor(position, size) {
  const sizePx = clamp(Number(size) || COVER_DEFAULT_SIZE, COVER_MIN_SIZE, COVER_MAX_SIZE);
  const [row = "middle", col = "center"] = String(position || "middle-center").split("-");
  const margin = 80;
  const xMap = {
    left: margin,
    center: (STORY_WIDTH - sizePx) / 2,
    right: STORY_WIDTH - margin - sizePx,
  };
  const yMap = { top: 280, middle: 445, bottom: 660 };
  return {
    x: Math.round(clamp(xMap[col] ?? xMap.center, 0, STORY_WIDTH - sizePx) * 10) / 10,
    y: Math.round(clamp(yMap[row] ?? yMap.middle, 0, STORY_HEIGHT - sizePx) * 10) / 10,
    width: sizePx,
    height: sizePx,
    fit: "cover",
    opacity: 1,
  };
}

const CARD_MIN_WIDTH = 600;
const CARD_MAX_WIDTH = 1000;
const CARD_HEIGHT = 172;

function cardPresetRect(position, width, hasLyrics) {
  const w = clamp(Number(width) || 904, CARD_MIN_WIDTH, CARD_MAX_WIDTH);
  const yMap = { top: 250, center: hasLyrics ? 1050 : 874, bottom: 1475 };
  return { x: (STORY_WIDTH - w) / 2, y: yMap[position] ?? yMap.bottom, width: w };
}

export function openShareModal(
  modalRoot,
  { item, track, initialLineIndex = -1, onPauseMainAudio }
) {
  appState.modalOpen = true;

  const lines = Array.isArray(track?.lines) ? track.lines : [];
  const hasLyrics = lines.length > 0;
  const hasAudio = Boolean(track?.audioSrc);
  const hasAnySynced = lines.some((l) => Number.isFinite(Number(l?.start)));
  const safeStartLine = hasLyrics
    ? clamp(initialLineIndex >= 0 ? initialLineIndex : 0, 0, lines.length - 1)
    : 0;

  const initialLayout = hasLyrics && initialLineIndex >= 0 ? "lyrics" : "cover";
  const initialFrag = computeFragment(lines, safeStartLine, 15, 4);
  const initialLineCount = hasLyrics
    ? clamp(initialFrag.lines.length || 3, 1, Math.min(4, lines.length))
    : 0;

  const state = {
    format: "image", // "image" | "video"
    layout: initialLayout, // "cover" | "lyrics" | "card"
    bgMode: "color", // "color" | "blur" | "photo"
    themeId: "deep",
    customColor: "#33223b",
    photoScrim: "medium", // "light" | "medium" | "strong"
    customImageDataUrl: null,
    customImageName: "",
    showLyrics: hasLyrics && initialLayout !== "cover",
    showCoverCard: true,
    cardPosition: "bottom", // "top" | "center" | "bottom"
    coverPosition: "middle-center",
    coverSize: COVER_DEFAULT_SIZE,
    title: track?.title || item?.title || "",
    artist: item?.artist || "",
    year: item?.year || "",
    cardWidth: 904,
    cardX: (STORY_WIDTH - 904) / 2,
    cardY: 1475,
    cardStep: 1,
    startLineIndex: safeStartLine,
    lineCount: initialLineCount,
    audioDurationMode:
      hasAnySynced && initialFrag.duration >= 4 && initialFrag.duration <= 20
        ? "auto"
        : 15, // "auto" | 5 | 10 | 15 | 30
    audioStart: Number.isFinite(Number(lines[safeStartLine]?.start))
      ? Math.max(0, Number(lines[safeStartLine].start))
      : 0,
    trackDuration: Number(track?.duration) || 0,
    busy: false,
    busyText: "",
    statusText: "",
    statusKind: "", // "" | "done" | "error"
  };

  let baseContext = null;
  let palette = [];
  let renderSeq = 0;
  let cachedExport = null; // { key, blob, filename }
  let audioRafId = null;
  let textRenderTimer = null;

  const previewAudio = document.createElement("audio");
  previewAudio.preload = "metadata";
  if (hasAudio) {
    previewAudio.src = track.audioSrc;
  }

  // --- Modal DOM ---
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";

  const card = document.createElement("div");
  card.className = "modal-card share-modal-card share-modal-card--fullscreen";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-label", `Compartir ${track?.title || item?.title || ""}`);

  // Header
  const header = document.createElement("div");
  header.className = "modal-header share-modal-header";

  const titleWrap = document.createElement("div");
  titleWrap.className = "share-header-titles";
  const h2 = document.createElement("h2");
  h2.className = "modal-title";
  h2.textContent = "Compartir historia";
  const sub = document.createElement("div");
  sub.className = "share-header-sub";
  sub.textContent = `${item?.artist || ""} — ${track?.title || item?.title || ""}`;
  titleWrap.appendChild(h2);
  titleWrap.appendChild(sub);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "modal-close";
  closeBtn.setAttribute("aria-label", "Cerrar");
  closeBtn.appendChild(icon("x", 16));

  header.appendChild(titleWrap);
  header.appendChild(closeBtn);

  // Body (2 columns)
  const body = document.createElement("div");
  body.className = "share-modal-body";

  // Left: Preview + Audio Preview Bar
  const previewCol = document.createElement("div");
  previewCol.className = "share-preview-col";

  const previewFrame = document.createElement("div");
  previewFrame.className = "share-preview-frame";

  const previewCanvas = document.createElement("canvas");
  previewCanvas.className = "share-preview-canvas";
  previewCanvas.width = 540;
  previewCanvas.height = 960;

  const busyOverlay = document.createElement("div");
  busyOverlay.className = "share-busy-overlay";
  busyOverlay.hidden = true;
  const spinner = document.createElement("span");
  spinner.className = "share-spinner";
  const busyLabel = document.createElement("span");
  busyLabel.className = "share-busy-label";
  busyOverlay.appendChild(spinner);
  busyOverlay.appendChild(busyLabel);

  previewFrame.appendChild(previewCanvas);
  previewFrame.appendChild(busyOverlay);

  const audioBar = document.createElement("div");
  audioBar.className = "share-audio-bar";
  audioBar.hidden = !hasAudio;

  const audioPlayBtn = document.createElement("button");
  audioPlayBtn.type = "button";
  audioPlayBtn.className = "share-audio-play";
  audioPlayBtn.setAttribute("aria-label", "Escuchar fragmento");
  audioPlayBtn.appendChild(icon("playFilled", 14));

  const audioMetaWrap = document.createElement("div");
  audioMetaWrap.className = "share-audio-meta";
  const audioLabel = document.createElement("div");
  audioLabel.className = "share-audio-label";
  const audioTrackRail = document.createElement("div");
  audioTrackRail.className = "share-audio-rail";
  const audioTrackFill = document.createElement("div");
  audioTrackFill.className = "share-audio-fill";
  audioTrackRail.appendChild(audioTrackFill);
  audioMetaWrap.appendChild(audioLabel);
  audioMetaWrap.appendChild(audioTrackRail);

  audioBar.appendChild(audioPlayBtn);
  audioBar.appendChild(audioMetaWrap);

  previewCol.appendChild(previewFrame);
  previewCol.appendChild(audioBar);

  // Right: Controls
  const controlsCol = document.createElement("div");
  controlsCol.className = "share-controls-col";

  // 1. Formato
  const formatSec = document.createElement("section");
  formatSec.className = "share-section";
  const formatTitle = document.createElement("div");
  formatTitle.className = "share-section-title";
  formatTitle.textContent = "Formato";
  const formatSeg = document.createElement("div");
  formatSeg.className = "share-segmented";

  const fmtImgBtn = document.createElement("button");
  fmtImgBtn.type = "button";
  fmtImgBtn.className = "share-seg-btn";
  fmtImgBtn.appendChild(icon("image", 15));
  fmtImgBtn.appendChild(document.createTextNode("Imagen PNG"));

  const fmtVidBtn = document.createElement("button");
  fmtVidBtn.type = "button";
  fmtVidBtn.className = "share-seg-btn";
  fmtVidBtn.appendChild(icon("film", 15));
  fmtVidBtn.appendChild(document.createTextNode("Vídeo MP4"));
  if (!hasAudio) {
    fmtVidBtn.disabled = true;
    fmtVidBtn.title = "Esta pista no tiene audio descargado";
  }

  formatSeg.appendChild(fmtImgBtn);
  formatSeg.appendChild(fmtVidBtn);
  formatSec.appendChild(formatTitle);
  formatSec.appendChild(formatSeg);

  if (!hasAudio) {
    const noAudioHint = document.createElement("p");
    noAudioHint.className = "share-hint";
    noAudioHint.textContent = "Esta pista aún no tiene audio local, por lo que solo puedes exportar como imagen.";
    formatSec.appendChild(noAudioHint);
  }

  // 2. Composición / Diseño
  const layoutSec = document.createElement("section");
  layoutSec.className = "share-section";
  const layoutTitle = document.createElement("div");
  layoutTitle.className = "share-section-title";
  layoutTitle.textContent = "Diseño";
  const layoutGrid = document.createElement("div");
  layoutGrid.className = "share-layout-grid";

  const layoutDefs = [
    { id: "cover", label: "Portada", sub: "Carátula protagonista", iconName: "disc" },
    { id: "lyrics", label: "Versos", sub: "Tipografía editorial", iconName: "quote" },
    { id: "card", label: "Tarjeta", sub: "Ideal sobre foto", iconName: "layers" },
  ];
  const layoutBtns = {};
  layoutDefs.forEach((def) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "share-layout-card";
    const head = document.createElement("span");
    head.className = "share-layout-head";
    head.appendChild(icon(def.iconName, 15));
    head.appendChild(document.createTextNode(def.label));
    const subSpan = document.createElement("span");
    subSpan.className = "share-layout-sub";
    subSpan.textContent = def.sub;
    btn.appendChild(head);
    btn.appendChild(subSpan);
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
  layoutSec.appendChild(layoutTitle);
  layoutSec.appendChild(layoutGrid);

  // 2b. Carátula (posición y tamaño)
  const coverSec = document.createElement("section");
  coverSec.className = "share-section";
  const coverTitle = document.createElement("div");
  coverTitle.className = "share-section-title";
  coverTitle.textContent = "Carátula";
  const coverHint = document.createElement("p");
  coverHint.className = "share-hint";
  coverHint.textContent = "Posición y tamaño de la carátula. Solo se aplica al diseño Portada sin versos.";
  const coverGrid = document.createElement("div");
  coverGrid.className = "share-cover-grid";
  const coverPosBtns = {};
  COVER_POSITIONS.forEach((position) => {
    const [row, col] = position.split("-");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "share-cover-pos";
    btn.title = position;
    btn.setAttribute("aria-label", position);
    const dot = document.createElement("span");
    dot.className = "share-cover-pos-dot";
    dot.style.left = col === "left" ? "26%" : col === "right" ? "74%" : "50%";
    dot.style.top = row === "top" ? "26%" : row === "bottom" ? "74%" : "50%";
    btn.appendChild(dot);
    btn.addEventListener("click", () => {
      state.coverPosition = position;
      invalidateAndRender();
    });
    coverPosBtns[position] = btn;
    coverGrid.appendChild(btn);
  });
  const coverSizeRow = document.createElement("div");
  coverSizeRow.className = "share-cover-size";
  const coverSizeLabel = document.createElement("span");
  coverSizeLabel.className = "share-cover-size-label";
  coverSizeLabel.textContent = "Tamaño";
  const coverSizeRange = document.createElement("input");
  coverSizeRange.type = "range";
  coverSizeRange.min = String(COVER_MIN_SIZE);
  coverSizeRange.max = String(COVER_MAX_SIZE);
  coverSizeRange.step = "10";
  coverSizeRange.value = String(state.coverSize);
  const coverSizeValue = document.createElement("span");
  coverSizeValue.className = "share-cover-size-value";
  coverSizeValue.textContent = `${state.coverSize} px`;
  coverSizeRange.addEventListener("input", () => {
    state.coverSize = Number(coverSizeRange.value);
    coverSizeValue.textContent = `${state.coverSize} px`;
    invalidateAndRender();
  });
  coverSizeRow.appendChild(coverSizeLabel);
  coverSizeRow.appendChild(coverSizeRange);
  coverSizeRow.appendChild(coverSizeValue);
  coverSec.appendChild(coverTitle);
  coverSec.appendChild(coverHint);
  coverSec.appendChild(coverGrid);
  coverSec.appendChild(coverSizeRow);

  // 2c. Textos editables de la historia
  const textsSec = document.createElement("section");
  textsSec.className = "share-section";
  const textsTitle = document.createElement("div");
  textsTitle.className = "share-section-title";
  textsTitle.textContent = "Textos";
  const textsHint = document.createElement("p");
  textsHint.className = "share-hint";
  textsHint.textContent = "Edita el título, artistas y año que aparecen en la historia.";
  const textsGrid = document.createElement("div");
  textsGrid.className = "share-text-grid";

  function makeTextField(labelText, initial, onInput, fullWidth = false) {
    const group = document.createElement("div");
    group.className = "field-group" + (fullWidth ? " share-text-full" : "");
    const label = document.createElement("label");
    label.className = "field-label";
    label.textContent = labelText;
    const input = document.createElement("input");
    input.type = "text";
    input.className = "field-input";
    input.value = initial || "";
    input.addEventListener("input", () => onInput(input.value));
    group.appendChild(label);
    group.appendChild(input);
    return group;
  }

  textsGrid.appendChild(makeTextField("Título", state.title, (v) => {
    state.title = v;
    scheduleTextRender();
  }, true));
  textsGrid.appendChild(makeTextField("Artistas", state.artist, (v) => {
    state.artist = v;
    scheduleTextRender();
  }, true));
  textsGrid.appendChild(makeTextField("Año", state.year, (v) => {
    state.year = v;
    scheduleTextRender();
  }));

  textsSec.appendChild(textsTitle);
  textsSec.appendChild(textsHint);
  textsSec.appendChild(textsGrid);

  // 3. Fondo
  const bgSec = document.createElement("section");
  bgSec.className = "share-section";
  const bgTitle = document.createElement("div");
  bgTitle.className = "share-section-title";
  bgTitle.textContent = "Fondo";
  const bgSeg = document.createElement("div");
  bgSeg.className = "share-segmented share-segmented--3";

  const bgBtns = {};
  [
    { id: "color", label: "Colores" },
    { id: "blur", label: "Portada difuminada" },
    { id: "photo", label: "Foto propia" },
  ].forEach((def) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "share-seg-btn";
    btn.textContent = def.label;
    btn.addEventListener("click", () => {
      state.bgMode = def.id;
      if (def.id === "photo" && !state.customImageDataUrl) {
        photoInput.click();
      }
      invalidateAndRender();
    });
    bgBtns[def.id] = btn;
    bgSeg.appendChild(btn);
  });

  // Palette swatches
  const palettePanel = document.createElement("div");
  palettePanel.className = "share-subpanel";
  const swatchRow = document.createElement("div");
  swatchRow.className = "share-swatch-row";

  const customColorLabel = document.createElement("label");
  customColorLabel.className = "share-swatch share-swatch--custom";
  customColorLabel.title = "Elegir color personalizado";
  const customColorInput = document.createElement("input");
  customColorInput.type = "color";
  customColorInput.value = state.customColor;
  customColorInput.setAttribute("aria-label", "Color de fondo personalizado");
  const customColorDot = document.createElement("span");
  customColorDot.className = "share-swatch-inner";
  customColorLabel.appendChild(customColorInput);
  customColorLabel.appendChild(customColorDot);

  customColorInput.addEventListener("input", () => {
    state.customColor = customColorInput.value;
    state.themeId = "custom";
    invalidateAndRender();
  });

  palettePanel.appendChild(swatchRow);

  // Photo upload panel
  const photoPanel = document.createElement("div");
  photoPanel.className = "share-subpanel";

  const photoInput = document.createElement("input");
  photoInput.type = "file";
  photoInput.accept = "image/*";
  photoInput.hidden = true;

  const photoDrop = document.createElement("div");
  photoDrop.className = "share-photo-drop";

  const photoDropInfo = document.createElement("div");
  photoDropInfo.className = "share-photo-info";
  const photoDropTitle = document.createElement("span");
  photoDropTitle.className = "share-photo-title";
  const photoDropSub = document.createElement("span");
  photoDropSub.className = "share-photo-sub";
  photoDropInfo.appendChild(photoDropTitle);
  photoDropInfo.appendChild(photoDropSub);

  const photoActions = document.createElement("div");
  photoActions.className = "share-photo-actions";
  const photoChooseBtn = document.createElement("button");
  photoChooseBtn.type = "button";
  photoChooseBtn.className = "secondary-btn share-mini-btn";
  photoChooseBtn.appendChild(icon("upload", 14));
  const photoChooseLabel = document.createElement("span");
  photoChooseBtn.appendChild(photoChooseLabel);

  const photoClearBtn = document.createElement("button");
  photoClearBtn.type = "button";
  photoClearBtn.className = "secondary-btn share-mini-btn";
  photoClearBtn.appendChild(icon("trash", 14));
  photoClearBtn.appendChild(document.createTextNode("Quitar"));

  photoActions.appendChild(photoChooseBtn);
  photoActions.appendChild(photoClearBtn);
  photoDrop.appendChild(photoDropInfo);
  photoDrop.appendChild(photoActions);

  const scrimRow = document.createElement("div");
  scrimRow.className = "share-inline-row";
  const scrimLabel = document.createElement("span");
  scrimLabel.className = "share-inline-label";
  scrimLabel.textContent = "Oscurecimiento de foto";
  const scrimPills = document.createElement("div");
  scrimPills.className = "share-pills";
  const scrimBtns = {};
  [
    { id: "light", label: "Suave" },
    { id: "medium", label: "Medio" },
    { id: "strong", label: "Fuerte" },
  ].forEach((s) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "share-pill-btn";
    btn.textContent = s.label;
    btn.addEventListener("click", () => {
      state.photoScrim = s.id;
      invalidateAndRender();
    });
    scrimBtns[s.id] = btn;
    scrimPills.appendChild(btn);
  });
  scrimRow.appendChild(scrimLabel);
  scrimRow.appendChild(scrimPills);

  photoPanel.appendChild(photoInput);
  photoPanel.appendChild(photoDrop);
  photoPanel.appendChild(scrimRow);

  bgSec.appendChild(bgTitle);
  bgSec.appendChild(bgSeg);
  bgSec.appendChild(palettePanel);
  bgSec.appendChild(photoPanel);

  // 4. Elementos visibles
  const elementsSec = document.createElement("section");
  elementsSec.className = "share-section";
  const elementsTitle = document.createElement("div");
  elementsTitle.className = "share-section-title";
  elementsTitle.textContent = "Elementos en pantalla";

  const toggleGrid = document.createElement("div");
  toggleGrid.className = "share-toggle-list";

  const lyricsToggleRow = document.createElement("label");
  lyricsToggleRow.className = "share-toggle-row";
  const lyricsCheckbox = document.createElement("input");
  lyricsCheckbox.type = "checkbox";
  const lyricsToggleText = document.createElement("div");
  const lyricsToggleMain = document.createElement("div");
  lyricsToggleMain.className = "share-toggle-title";
  lyricsToggleMain.textContent = "Mostrar versos";
  const lyricsToggleHint = document.createElement("div");
  lyricsToggleHint.className = "share-toggle-hint";
  lyricsToggleHint.textContent = hasLyrics
    ? "Incluye el fragmento de letra seleccionado"
    : "Esta pista no tiene letra guardada";
  lyricsToggleText.appendChild(lyricsToggleMain);
  lyricsToggleText.appendChild(lyricsToggleHint);
  lyricsToggleRow.appendChild(lyricsCheckbox);
  lyricsToggleRow.appendChild(lyricsToggleText);
  if (!hasLyrics) {
    lyricsCheckbox.disabled = true;
  }

  const coverToggleRow = document.createElement("label");
  coverToggleRow.className = "share-toggle-row";
  const coverCheckbox = document.createElement("input");
  coverCheckbox.type = "checkbox";
  const coverToggleText = document.createElement("div");
  const coverToggleMain = document.createElement("div");
  coverToggleMain.className = "share-toggle-title";
  coverToggleMain.textContent = "Mostrar portada y canción";
  const coverToggleHint = document.createElement("div");
  coverToggleHint.className = "share-toggle-hint";
  coverToggleHint.textContent = "Carátula con título y artista";
  coverToggleText.appendChild(coverToggleMain);
  coverToggleText.appendChild(coverToggleHint);
  coverToggleRow.appendChild(coverCheckbox);
  coverToggleRow.appendChild(coverToggleText);

  toggleGrid.appendChild(lyricsToggleRow);
  toggleGrid.appendChild(coverToggleRow);
  elementsSec.appendChild(elementsTitle);
  elementsSec.appendChild(toggleGrid);

  // 4b. Tarjeta: posición y tamaño finos
  const cardEditSec = document.createElement("section");
  cardEditSec.className = "share-section";
  const cardEditTitle = document.createElement("div");
  cardEditTitle.className = "share-section-title";
  cardEditTitle.textContent = "Tarjeta";
  const cardEditHint = document.createElement("p");
  cardEditHint.className = "share-hint";
  cardEditHint.textContent = "Ajusta el tamaño y la posición del recuadro de canción. Las flechas mueven 1 px.";

  const cardPosRow = document.createElement("div");
  cardPosRow.className = "share-inline-row";
  const cardPosLabel = document.createElement("span");
  cardPosLabel.className = "share-inline-label";
  cardPosLabel.textContent = "Posición";
  const cardPosPills = document.createElement("div");
  cardPosPills.className = "share-pills";
  const cardPosBtns = {};
  [
    { id: "top", label: "Arriba" },
    { id: "center", label: "Centro" },
    { id: "bottom", label: "Abajo" },
  ].forEach((pos) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "share-pill-btn";
    btn.textContent = pos.label;
    btn.addEventListener("click", () => {
      state.cardPosition = pos.id;
      const rect = cardPresetRect(pos.id, state.cardWidth, state.showLyrics);
      state.cardX = rect.x;
      state.cardY = rect.y;
      invalidateAndRender();
    });
    cardPosBtns[pos.id] = btn;
    cardPosPills.appendChild(btn);
  });
  cardPosRow.appendChild(cardPosLabel);
  cardPosRow.appendChild(cardPosPills);

  const cardSizeRow = document.createElement("div");
  cardSizeRow.className = "share-cover-size";
  const cardSizeLabel = document.createElement("span");
  cardSizeLabel.className = "share-cover-size-label";
  cardSizeLabel.textContent = "Tamaño";
  const cardSizeRange = document.createElement("input");
  cardSizeRange.type = "range";
  cardSizeRange.min = String(CARD_MIN_WIDTH);
  cardSizeRange.max = String(CARD_MAX_WIDTH);
  cardSizeRange.step = "10";
  cardSizeRange.value = String(state.cardWidth);
  const cardSizeValue = document.createElement("span");
  cardSizeValue.className = "share-cover-size-value";
  cardSizeValue.textContent = `${state.cardWidth} px`;
  cardSizeRange.addEventListener("input", () => {
    state.cardWidth = Number(cardSizeRange.value);
    if (["top", "center", "bottom"].includes(state.cardPosition)) {
      const rect = cardPresetRect(state.cardPosition, state.cardWidth, state.showLyrics);
      state.cardX = rect.x;
      state.cardY = rect.y;
    } else {
      state.cardX = clamp(state.cardX, 0, STORY_WIDTH - state.cardWidth);
      state.cardY = clamp(state.cardY, 0, STORY_HEIGHT - CARD_HEIGHT);
    }
    invalidateAndRender();
  });
  cardSizeRow.appendChild(cardSizeLabel);
  cardSizeRow.appendChild(cardSizeRange);
  cardSizeRow.appendChild(cardSizeValue);

  const cardMoveRow = document.createElement("div");
  cardMoveRow.className = "share-card-move-row";
  const cardPad = document.createElement("div");
  cardPad.className = "share-card-pad";
  const moveCard = (dx, dy) => {
    state.cardPosition = "custom";
    const step = state.cardStep || 1;
    state.cardX = Math.round(clamp(state.cardX + dx * step, 0, STORY_WIDTH - state.cardWidth));
    state.cardY = Math.round(clamp(state.cardY + dy * step, 0, STORY_HEIGHT - CARD_HEIGHT));
    invalidateAndRender();
  };
  [
    { label: "↑", col: 2, row: 1, dx: 0, dy: -1 },
    { label: "←", col: 1, row: 2, dx: -1, dy: 0 },
    { label: "→", col: 3, row: 2, dx: 1, dy: 0 },
    { label: "↓", col: 2, row: 3, dx: 0, dy: 1 },
  ].forEach((def) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "share-card-arrow";
    btn.textContent = def.label;
    btn.style.gridColumn = String(def.col);
    btn.style.gridRow = String(def.row);
    btn.title = "Mover 1 px";
    btn.addEventListener("click", () => moveCard(def.dx, def.dy));
    cardPad.appendChild(btn);
  });
  const cardPadCenter = document.createElement("span");
  cardPadCenter.className = "share-card-pad-center";
  cardPadCenter.style.gridColumn = "2";
  cardPadCenter.style.gridRow = "2";
  cardPad.appendChild(cardPadCenter);

  const cardMoveInfo = document.createElement("div");
  cardMoveInfo.className = "share-card-move-info";
  const cardReadout = document.createElement("div");
  cardReadout.className = "share-card-readout";
  const cardCenterBtn = document.createElement("button");
  cardCenterBtn.type = "button";
  cardCenterBtn.className = "secondary-btn share-mini-btn";
  cardCenterBtn.textContent = "Centrar";
  cardCenterBtn.addEventListener("click", () => {
    state.cardPosition = "center";
    const rect = cardPresetRect("center", state.cardWidth, state.showLyrics);
    state.cardX = rect.x;
    state.cardY = rect.y;
    invalidateAndRender();
  });
  const cardStepHint = document.createElement("div");
  cardStepHint.className = "share-card-step-hint";
  cardStepHint.textContent = "1 px por toque";
  cardMoveInfo.appendChild(cardReadout);
  cardMoveInfo.appendChild(cardCenterBtn);
  cardMoveInfo.appendChild(cardStepHint);
  cardMoveRow.appendChild(cardPad);
  cardMoveRow.appendChild(cardMoveInfo);

  const cardStepRow = document.createElement("div");
  cardStepRow.className = "share-inline-row";
  const cardStepLabel = document.createElement("span");
  cardStepLabel.className = "share-inline-label";
  cardStepLabel.textContent = "Paso";
  const cardStepPills = document.createElement("div");
  cardStepPills.className = "share-pills";
  const cardStepBtns = {};
  [1, 10, 50, 100].forEach((step) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "share-pill-btn";
    btn.textContent = `${step} px`;
    btn.addEventListener("click", () => {
      state.cardStep = step;
      syncUI();
    });
    cardStepBtns[step] = btn;
    cardStepPills.appendChild(btn);
  });
  cardStepRow.appendChild(cardStepLabel);
  cardStepRow.appendChild(cardStepPills);

  cardEditSec.appendChild(cardEditTitle);
  cardEditSec.appendChild(cardEditHint);
  cardEditSec.appendChild(cardPosRow);
  cardEditSec.appendChild(cardSizeRow);
  cardEditSec.appendChild(cardStepRow);
  cardEditSec.appendChild(cardMoveRow);

  // 5. Selector de versos
  const versesSec = document.createElement("section");
  versesSec.className = "share-section";
  const versesHead = document.createElement("div");
  versesHead.className = "share-section-head";
  const versesTitle = document.createElement("div");
  versesTitle.className = "share-section-title";
  versesTitle.textContent = "Fragmento de letra";

  const countPills = document.createElement("div");
  countPills.className = "share-pills";
  const countBtns = {};
  [1, 2, 3, 4, 6].forEach((n) => {
    if (n > Math.max(1, lines.length) && n !== 1) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "share-pill-btn";
    btn.textContent = `${n} v`;
    btn.title = `Mostrar ${n} ${n === 1 ? "verso" : "versos"}`;
    btn.addEventListener("click", () => {
      state.lineCount = Math.min(n, lines.length);
      invalidateAndRender();
    });
    countBtns[n] = btn;
    countPills.appendChild(btn);
  });

  versesHead.appendChild(versesTitle);
  versesHead.appendChild(countPills);

  const verseList = document.createElement("div");
  verseList.className = "share-verse-list";
  const verseItemEls = lines.map((line, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "share-verse-item";
    const numSpan = document.createElement("span");
    numSpan.className = "share-verse-num";
    numSpan.textContent = pad2(idx + 1);
    const txtSpan = document.createElement("span");
    txtSpan.className = "share-verse-text";
    txtSpan.textContent = line.text || "";
    btn.appendChild(numSpan);
    btn.appendChild(txtSpan);
    if (Number.isFinite(Number(line.start))) {
      const timeSpan = document.createElement("span");
      timeSpan.className = "share-verse-time";
      timeSpan.textContent = formatClock(Number(line.start));
      btn.appendChild(timeSpan);
    }
    btn.addEventListener("click", () => {
      state.startLineIndex = idx;
      if (Number.isFinite(Number(line.start))) {
        state.audioStart = Math.max(0, Number(line.start));
      }
      stopPreviewAudio();
      invalidateAndRender();
    });
    verseList.appendChild(btn);
    return btn;
  });

  versesSec.appendChild(versesHead);
  versesSec.appendChild(verseList);

  // 6. Audio del vídeo
  const audioSec = document.createElement("section");
  audioSec.className = "share-section";
  const audioTitle = document.createElement("div");
  audioTitle.className = "share-section-title";
  audioTitle.textContent = "Fragmento de audio";

  const durRow = document.createElement("div");
  durRow.className = "share-inline-row";
  const durLabel = document.createElement("span");
  durLabel.className = "share-inline-label";
  durLabel.textContent = "Duración";
  const durPills = document.createElement("div");
  durPills.className = "share-pills";
  const durBtns = {};
  [
    { id: "auto", label: "Versos" },
    { id: 5, label: "5s" },
    { id: 10, label: "10s" },
    { id: 15, label: "15s" },
    { id: 30, label: "30s" },
  ].forEach((opt) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "share-pill-btn";
    btn.textContent = opt.label;
    btn.addEventListener("click", () => {
      state.audioDurationMode = opt.id;
      stopPreviewAudio();
      invalidateAndRender();
    });
    durBtns[String(opt.id)] = btn;
    durPills.appendChild(btn);
  });
  durRow.appendChild(durLabel);
  durRow.appendChild(durPills);

  const durCustomRow = document.createElement("div");
  durCustomRow.className = "share-inline-row";
  const durCustomLabel = document.createElement("span");
  durCustomLabel.className = "share-inline-label";
  durCustomLabel.textContent = "Duración exacta (s)";
  const durCustomInput = document.createElement("input");
  durCustomInput.type = "number";
  durCustomInput.min = "1";
  durCustomInput.max = String(MAX_STORY_DURATION);
  durCustomInput.step = "1";
  durCustomInput.className = "field-input share-duration-input";
  durCustomInput.value = String(clamp(Number(state.audioDurationMode) || 15, 1, MAX_STORY_DURATION));
  durCustomInput.addEventListener("input", () => {
    const value = Number(durCustomInput.value);
    if (!Number.isFinite(value) || value <= 0) return;
    state.audioDurationMode = clamp(Math.round(value), 1, MAX_STORY_DURATION);
    stopPreviewAudio();
    invalidateAndRender();
  });
  durCustomRow.appendChild(durCustomLabel);
  durCustomRow.appendChild(durCustomInput);

  const durCustomHint = document.createElement("p");
  durCustomHint.className = "share-hint";
  durCustomHint.textContent = "Si la canción acaba antes, el clip termina justo en el final.";

  const startRangeGroup = document.createElement("div");
  startRangeGroup.className = "share-range-group";
  const startRangeHead = document.createElement("div");
  startRangeHead.className = "share-inline-row";
  const startRangeLbl = document.createElement("span");
  startRangeLbl.className = "share-inline-label";
  startRangeLbl.textContent = "Inicio del clip";
  const startRangeReadout = document.createElement("span");
  startRangeReadout.className = "share-range-readout";
  startRangeHead.appendChild(startRangeLbl);
  startRangeHead.appendChild(startRangeReadout);

  const startSlider = document.createElement("input");
  startSlider.type = "range";
  startSlider.min = "0";
  startSlider.max = "180";
  startSlider.step = "0.5";
  startSlider.addEventListener("input", () => {
    state.audioStart = Number.parseFloat(startSlider.value) || 0;
    stopPreviewAudio();
    invalidateAndRender();
  });

  startRangeGroup.appendChild(startRangeHead);
  startRangeGroup.appendChild(startSlider);

  audioSec.appendChild(audioTitle);
  audioSec.appendChild(durRow);
  audioSec.appendChild(durCustomRow);
  audioSec.appendChild(durCustomHint);
  audioSec.appendChild(startRangeGroup);

  controlsCol.appendChild(formatSec);
  controlsCol.appendChild(layoutSec);
  controlsCol.appendChild(coverSec);
  controlsCol.appendChild(textsSec);
  controlsCol.appendChild(bgSec);
  controlsCol.appendChild(elementsSec);
  controlsCol.appendChild(cardEditSec);
  controlsCol.appendChild(versesSec);
  controlsCol.appendChild(audioSec);

  body.appendChild(previewCol);
  body.appendChild(controlsCol);

  // Footer
  const footer = document.createElement("div");
  footer.className = "share-modal-footer";

  const statusLine = document.createElement("div");
  statusLine.className = "share-status-line";

  const footerActions = document.createElement("div");
  footerActions.className = "share-footer-actions";

  const canShareFiles = isFileShareSupported();

  const downloadBtn = document.createElement("button");
  downloadBtn.type = "button";
  downloadBtn.className = canShareFiles ? "secondary-btn share-action-btn" : "primary-btn share-action-btn";

  const shareBtn = document.createElement("button");
  shareBtn.type = "button";
  shareBtn.className = "primary-btn share-action-btn";
  shareBtn.hidden = !canShareFiles;
  shareBtn.appendChild(icon("share2", 15));
  const shareBtnText = document.createElement("span");
  shareBtnText.textContent = "Compartir";
  shareBtn.appendChild(shareBtnText);

  footerActions.appendChild(downloadBtn);
  footerActions.appendChild(shareBtn);
  footer.appendChild(statusLine);
  footer.appendChild(footerActions);

  card.appendChild(header);
  card.appendChild(body);
  card.appendChild(footer);
  backdrop.appendChild(card);

  modalRoot.innerHTML = "";
  modalRoot.appendChild(backdrop);

  // --- Computed helpers ---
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
      const st = Number(selected[i].start);
      if (Number.isFinite(end) && end > firstStart) {
        lastEnd = end;
        break;
      }
      if (Number.isFinite(st) && st >= firstStart) {
        lastEnd = st + 3;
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
        cover:
          state.layout === "cover" && !state.showLyrics
            ? coverRectFor(state.coverPosition, state.coverSize)
            : null,
        card:
          state.layout === "card" && state.showCoverCard
            ? { x: state.cardX, y: state.cardY, width: state.cardWidth }
            : null,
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
      showLyrics: state.showLyrics,
      showCoverCard: state.showCoverCard,
      cardPosition: state.cardPosition,
      coverLayout:
        state.layout === "cover" && !state.showLyrics
          ? coverRectFor(state.coverPosition, state.coverSize)
          : null,
      cardLayout:
        state.layout === "card" && state.showCoverCard
          ? { x: state.cardX, y: state.cardY, width: state.cardWidth }
          : null,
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

  // --- Preview audio playback ---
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
      audioTrackFill.style.width = "0%";
    }
  }

  function stopPreviewAudio() {
    stopAudioRaf();
    if (!previewAudio.paused) {
      previewAudio.pause();
    }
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
    audioTrackFill.style.width = `${(ratio * 100).toFixed(1)}%`;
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
    if (onPauseMainAudio) onPauseMainAudio();
    const win = getEffectiveAudioWindow();
    previewAudio.currentTime = win.start;
    previewAudio.play()
      .then(() => {
        renderAudioBar();
        audioRafId = requestAnimationFrame(tickPreviewAudio);
      })
      .catch(() => {
        stopPreviewAudio();
      });
  });

  previewAudio.addEventListener("loadedmetadata", () => {
    if (Number.isFinite(previewAudio.duration) && previewAudio.duration > 0) {
      state.trackDuration = previewAudio.duration;
      syncUI();
      scheduleCanvasRender();
    }
  });

  // --- Palette swatches rendering ---
  function renderSwatches() {
    const themes = buildColorThemes(palette);
    swatchRow.innerHTML = "";
    themes.forEach((theme) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "share-swatch";
      if (state.themeId === theme.id) btn.classList.add("is-active");
      btn.title = theme.label;
      btn.setAttribute("aria-label", `Color ${theme.label}`);
      btn.style.background = `linear-gradient(135deg, ${theme.bg1} 0%, ${theme.bg2} 100%)`;
      const accentDot = document.createElement("span");
      accentDot.className = "share-swatch-accent";
      accentDot.style.background = theme.accent;
      btn.appendChild(accentDot);
      btn.addEventListener("click", () => {
        state.themeId = theme.id;
        invalidateAndRender();
      });
      swatchRow.appendChild(btn);
    });

    customColorLabel.classList.toggle("is-active", state.themeId === "custom");
    customColorDot.style.background = state.customColor;
    swatchRow.appendChild(customColorLabel);
  }

  // --- Photo upload handlers ---
  async function handlePhotoFile(file) {
    if (!file || !file.type.startsWith("image/")) {
      state.statusKind = "error";
      state.statusText = "Selecciona una imagen válida (PNG, JPG o WebP).";
      syncUI();
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      state.customImageDataUrl = dataUrl;
      state.customImageName = file.name || "Foto subida";
      state.bgMode = "photo";
      if (state.layout === "cover") {
        state.layout = "card";
      }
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
  photoChooseBtn.addEventListener("click", () => photoInput.click());
  photoClearBtn.addEventListener("click", () => {
    state.customImageDataUrl = null;
    state.customImageName = "";
    if (state.bgMode === "photo") {
      state.bgMode = "color";
    }
    invalidateAndRender();
  });

  photoDrop.addEventListener("dragover", (e) => {
    e.preventDefault();
    photoDrop.classList.add("is-dragover");
  });
  photoDrop.addEventListener("dragleave", () => {
    photoDrop.classList.remove("is-dragover");
  });
  photoDrop.addEventListener("drop", (e) => {
    e.preventDefault();
    photoDrop.classList.remove("is-dragover");
    const file = e.dataTransfer?.files?.[0];
    if (file) handlePhotoFile(file);
  });

  // --- Controls events ---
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

  lyricsCheckbox.addEventListener("change", () => {
    state.showLyrics = lyricsCheckbox.checked;
    invalidateAndRender();
  });
  coverCheckbox.addEventListener("change", () => {
    state.showCoverCard = coverCheckbox.checked;
    invalidateAndRender();
  });

  // --- UI sync & canvas rendering ---
  function syncUI() {
    sub.textContent = `${state.artist || ""} — ${state.title || ""}`.trim();
    fmtImgBtn.classList.toggle("is-active", state.format === "image");
    fmtVidBtn.classList.toggle("is-active", state.format === "video");

    Object.entries(layoutBtns).forEach(([id, btn]) => {
      btn.classList.toggle("is-active", state.layout === id);
    });

    Object.entries(bgBtns).forEach(([id, btn]) => {
      btn.classList.toggle("is-active", state.bgMode === id);
    });

    palettePanel.hidden = state.bgMode !== "color";
    photoPanel.hidden = state.bgMode !== "photo";
    renderSwatches();

    coverSec.hidden = !(state.layout === "cover" && !state.showLyrics);
    Object.entries(coverPosBtns).forEach(([position, btn]) => {
      btn.classList.toggle("is-active", position === state.coverPosition);
    });
    coverSizeRange.value = String(state.coverSize);
    coverSizeValue.textContent = `${state.coverSize} px`;

    if (state.customImageDataUrl) {
      photoDropTitle.textContent = state.customImageName || "Foto seleccionada";
      photoDropSub.textContent = "Lista como fondo 9:16";
      photoChooseLabel.textContent = "Cambiar";
      photoClearBtn.hidden = false;
      scrimRow.hidden = false;
    } else {
      photoDropTitle.textContent = "Sube una foto de tu galería";
      photoDropSub.textContent = "PNG, JPG o WebP · Se adapta a 9:16";
      photoChooseLabel.textContent = "Subir foto";
      photoClearBtn.hidden = true;
      scrimRow.hidden = true;
    }
    Object.entries(scrimBtns).forEach(([id, btn]) => {
      btn.classList.toggle("is-active", state.photoScrim === id);
    });

    lyricsCheckbox.checked = state.showLyrics;
    coverToggleRow.hidden = state.layout === "cover";
    coverCheckbox.checked = state.showCoverCard;
    cardEditSec.hidden = !(state.layout === "card" && state.showCoverCard);
    Object.entries(cardPosBtns).forEach(([id, btn]) => {
      btn.classList.toggle("is-active", state.cardPosition === id);
    });
    cardSizeRange.value = String(state.cardWidth);
    cardSizeValue.textContent = `${Math.round(state.cardWidth)} px`;
    cardReadout.textContent = `X ${Math.round(state.cardX)} · Y ${Math.round(state.cardY)} · ${Math.round(state.cardWidth)} px`;
    Object.entries(cardStepBtns).forEach(([step, btn]) => {
      btn.classList.toggle("is-active", Number(step) === state.cardStep);
    });
    cardStepHint.textContent = `Mueve ${state.cardStep} px por toque`;

    versesSec.hidden = !hasLyrics || (!state.showLyrics && !(state.format === "video" && hasAnySynced));
    Object.entries(countBtns).forEach(([n, btn]) => {
      btn.classList.toggle("is-active", state.lineCount === Number(n));
    });
    const endIdx = state.startLineIndex + Math.max(0, state.lineCount - 1);
    verseItemEls.forEach((el, idx) => {
      const isSelected = idx >= state.startLineIndex && idx <= endIdx;
      el.classList.toggle("is-selected", isSelected);
      el.classList.toggle("is-start", idx === state.startLineIndex);
    });

    audioSec.hidden = !(hasAudio && state.format === "video");
    const autoDur = getAutoVersesDuration();
    const autoBtn = durBtns.auto;
    if (autoBtn) {
      autoBtn.hidden = !(autoDur > 0 && state.showLyrics);
      if (state.audioDurationMode === "auto" && autoBtn.hidden) {
        state.audioDurationMode = 15;
      }
    }
    Object.entries(durBtns).forEach(([id, btn]) => {
      btn.classList.toggle("is-active", String(state.audioDurationMode) === id);
    });
    const customDurValue =
      state.audioDurationMode === "auto"
        ? (autoDur > 0 ? autoDur : 15)
        : Number(state.audioDurationMode) || 15;
    if (document.activeElement !== durCustomInput) {
      durCustomInput.value = String(
        clamp(Math.round(customDurValue), 1, MAX_STORY_DURATION)
      );
    }

    const maxTrack = state.trackDuration > 0 ? Math.max(1, state.trackDuration - 1) : 180;
    startSlider.max = String(Math.floor(maxTrack * 2) / 2);
    const win = getEffectiveAudioWindow();
    startSlider.value = String(win.start);
    startRangeReadout.textContent = `${formatClock(win.start)} → ${formatClock(win.end)} (${win.duration.toFixed(0)}s)`;

    renderAudioBar();

    // Footer & busy state
    busyOverlay.hidden = !state.busy;
    busyLabel.textContent = state.busyText;

    downloadBtn.innerHTML = "";
    downloadBtn.appendChild(icon("download", 15));
    downloadBtn.appendChild(
      document.createTextNode(state.format === "video" ? "Descargar MP4" : "Descargar PNG")
    );
    downloadBtn.disabled = state.busy;
    shareBtn.disabled = state.busy;
    shareBtnText.textContent = state.format === "video" ? "Compartir vídeo" : "Compartir imagen";

    statusLine.className = "share-status-line";
    if (state.statusKind === "error") statusLine.classList.add("is-error");
    if (state.statusKind === "done") statusLine.classList.add("is-done");
    if (state.statusText) {
      statusLine.textContent = state.statusText;
    } else if (!canShareFiles) {
      statusLine.textContent = "Descarga el archivo y súbelo desde Instagram.";
    } else {
      statusLine.textContent = "Listo en 1080×1920 para Instagram Stories.";
    }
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

  // --- Export & Share ---
  async function produceExport() {
    const key = getExportKey();
    if (cachedExport && cachedExport.key === key) {
      return cachedExport;
    }

    const ctx = buildRenderContext();
    const renderer = createStoryRenderer(getDesignOptions());

    state.busy = true;
    state.statusText = "";
    state.statusKind = "";
    state.busyText = state.format === "video" ? "Generando imagen base..." : "Generando imagen...";
    syncUI();

    try {
      const pngBlob = await renderStoryImage(renderer, ctx);
      if (state.format === "image") {
        const result = {
          key,
          blob: pngBlob,
          filename: suggestFilename(ctx, "png"),
        };
        cachedExport = result;
        return result;
      }

      state.busyText = "Mezclando audio y vídeo (MP4)...";
      syncUI();
      const videoBlob = await renderStoryVideo(renderer, ctx, pngBlob);
      const result = {
        key,
        blob: videoBlob,
        filename: suggestFilename(ctx, "mp4"),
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
      const res = await shareBlob(blob, filename, {
        title: state.title || track?.title || item?.title || "Historia",
        text: `${state.artist || ""} — ${state.title || ""}`.trim(),
      });
      if (res === "shared") {
        state.statusKind = "done";
        state.statusText = "Historia compartida.";
      } else if (res === "downloaded") {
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

  // --- Close lifecycle ---
  function close() {
    stopPreviewAudio();
    previewAudio.removeAttribute("src");
    previewAudio.load();
    document.removeEventListener("keydown", onKeyDown);
    appState.modalOpen = false;
    modalRoot.innerHTML = "";
  }

  function onKeyDown(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  }

  closeBtn.addEventListener("click", close);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  document.addEventListener("keydown", onKeyDown);

  // Initial sync & context load
  syncUI();
  scheduleCanvasRender();

  const coverUrl = item?.coverSrc || track?.coverUrl || null;
  Promise.all([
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
    .then(([ctx, extracted]) => {
      baseContext = ctx;
      palette = extracted.length ? extracted : ctx.palette || [];
      if (ctx.track?.duration && !state.trackDuration) {
        state.trackDuration = ctx.track.duration;
      }
      syncUI();
      scheduleCanvasRender();
    })
    .catch(() => {});

  return { close };
}
