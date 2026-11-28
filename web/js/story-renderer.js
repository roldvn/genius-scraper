import { STORY_HEIGHT, STORY_WIDTH } from "./share-engine.js";

const DISPLAY_FONT = "'Space Grotesk', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif";
const BODY_FONT = "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif";

const MAX_IMAGE_CACHE = 6;
const imageCache = new Map();
let cachedGrainPattern = null;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function hexToRgb(hex) {
  const clean = String(hex || "").trim().replace(/^#/, "");
  const full = clean.length === 3
    ? clean.split("").map((c) => c + c).join("")
    : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    return { r: 216, g: 58, b: 46 };
  }
  return {
    r: Number.parseInt(full.slice(0, 2), 16),
    g: Number.parseInt(full.slice(2, 4), 16),
    b: Number.parseInt(full.slice(4, 6), 16),
  };
}

export function rgbToHex(r, g, b) {
  return `#${[r, g, b]
    .map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0"))
    .join("")}`;
}

export function rgbToHsl(r, g, b) {
  const rn = clamp(r, 0, 255) / 255;
  const gn = clamp(g, 0, 255) / 255;
  const bn = clamp(b, 0, 255) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) {
    return { h: 0, s: 0, l: l * 100 };
  }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return { h: (h / 6) * 360, s: s * 100, l: l * 100 };
}

export function hslToRgb(h, s, l) {
  const hn = (((h % 360) + 360) % 360) / 360;
  const sn = clamp(s, 0, 100) / 100;
  const ln = clamp(l, 0, 100) / 100;
  if (sn === 0) {
    const v = Math.round(ln * 255);
    return { r: v, g: v, b: v };
  }
  const hue2rgb = (p, q, t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
  const p = 2 * ln - q;
  return {
    r: Math.round(hue2rgb(p, q, hn + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, hn) * 255),
    b: Math.round(hue2rgb(p, q, hn - 1 / 3) * 255),
  };
}

function hslToHex(h, s, l) {
  const { r, g, b } = hslToRgb(h, s, l);
  return rgbToHex(r, g, b);
}

export function relativeLuminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  const toLin = (c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

export function colorDistance(hexA, hexB) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

export function pickInkForBg(bgHex) {
  const lum = relativeLuminance(bgHex);
  const isLight = lum > 0.36;
  return isLight
    ? {
        isLight: true,
        ink: "#141312",
        muted: "rgba(20, 19, 18, 0.68)",
        subtle: "rgba(20, 19, 18, 0.38)",
        border: "rgba(20, 19, 18, 0.14)",
      }
    : {
        isLight: false,
        ink: "#f6f4ef",
        muted: "rgba(246, 244, 239, 0.72)",
        subtle: "rgba(246, 244, 239, 0.36)",
        border: "rgba(246, 244, 239, 0.18)",
      };
}

function rgbaFromHex(hex, alpha) {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Construye 6 temas editoriales contrastados a partir de la paleta extraída de la portada.
 */
export function buildColorThemes(rawPalette = []) {
  const candidates = (Array.isArray(rawPalette) ? rawPalette : [])
    .filter((hex) => typeof hex === "string" && /^#?[0-9a-fA-F]{6}$/.test(hex.trim()))
    .map((hex) => (hex.startsWith("#") ? hex.toLowerCase() : `#${hex.toLowerCase()}`));

  const deduped = [];
  for (const hex of candidates) {
    if (deduped.every((existing) => colorDistance(existing, hex) > 55)) {
      deduped.push(hex);
    }
  }

  const enriched = deduped.map((hex) => {
    const { r, g, b } = hexToRgb(hex);
    return { hex, ...rgbToHsl(r, g, b) };
  });

  const nonExtreme = enriched.filter((c) => c.l > 12 && c.l < 88);
  const dominantObj = nonExtreme[0] || enriched[0] || { hex: "#2a1b19", h: 7, s: 25, l: 13 };
  const vibrantObj = [...(nonExtreme.length ? nonExtreme : enriched)]
    .sort((a, b) => (b.s * (1 - Math.abs(b.l - 52) / 60)) - (a.s * (1 - Math.abs(a.l - 52) / 60)))[0]
    || { hex: "#d83a2e", h: 4, s: 69, l: 51 };

  const secondaryPool = enriched.filter(
    (c) => colorDistance(c.hex, dominantObj.hex) > 65 && colorDistance(c.hex, vibrantObj.hex) > 55
  );
  const secondaryObj = secondaryPool[0]
    || enriched.find((c) => colorDistance(c.hex, dominantObj.hex) > 55)
    || {
      hex: hslToHex((dominantObj.h + 36) % 360, clamp(dominantObj.s + 14, 24, 65), clamp(dominantObj.l, 22, 42)),
      h: (dominantObj.h + 36) % 360,
      s: clamp(dominantObj.s + 14, 24, 65),
      l: clamp(dominantObj.l, 22, 42),
    };

  const deepBg1 = hslToHex(dominantObj.h, clamp(dominantObj.s, 14, 48), 10);
  const deepBg2 = hslToHex(dominantObj.h, clamp(dominantObj.s, 12, 40), 17);
  const deepAccent = hslToHex(vibrantObj.h, clamp(vibrantObj.s, 48, 86), clamp(vibrantObj.l, 52, 66));

  const gradBg1 = hslToHex(dominantObj.h, clamp(dominantObj.s, 22, 62), clamp(dominantObj.l, 18, 32));
  const gradBg2 = hslToHex(secondaryObj.h, clamp(secondaryObj.s, 24, 64), clamp(secondaryObj.l, 14, 28));

  const vibBg1 = hslToHex(vibrantObj.h, clamp(vibrantObj.s, 45, 82), clamp(vibrantObj.l, 34, 52));
  const vibBg2 = hslToHex(vibrantObj.h, clamp(vibrantObj.s, 40, 76), clamp(vibrantObj.l - 14, 18, 38));
  const vibInk = pickInkForBg(vibBg1);
  const vibAccent = vibInk.isLight
    ? hslToHex(vibrantObj.h, clamp(vibrantObj.s, 55, 85), 24)
    : "#f6f4ef";

  const secBg1 = hslToHex(secondaryObj.h, clamp(secondaryObj.s, 30, 70), clamp(secondaryObj.l, 28, 48));
  const secBg2 = hslToHex(secondaryObj.h, clamp(secondaryObj.s, 28, 66), clamp(secondaryObj.l - 14, 15, 34));
  const secInk = pickInkForBg(secBg1);
  const secAccent = secInk.isLight
    ? hslToHex(vibrantObj.h, clamp(vibrantObj.s, 55, 85), 36)
    : hslToHex(vibrantObj.h, clamp(vibrantObj.s, 55, 88), 64);

  const paperBg1 = hslToHex(dominantObj.h, clamp(dominantObj.s * 0.35, 8, 26), 94);
  const paperBg2 = hslToHex(dominantObj.h, clamp(dominantObj.s * 0.4, 10, 28), 89);
  const paperAccent = hslToHex(vibrantObj.h, clamp(vibrantObj.s, 52, 85), clamp(vibrantObj.l, 36, 48));

  const obsAccent = enriched.length ? deepAccent : "#d83a2e";

  return [
    {
      id: "deep",
      label: "Nocturno",
      swatch: deepBg2,
      bg1: deepBg1,
      bg2: deepBg2,
      glow: deepAccent,
      accent: deepAccent,
      ink: "#f6f4ef",
      muted: "rgba(246, 244, 239, 0.72)",
      subtle: "rgba(246, 244, 239, 0.36)",
      border: "rgba(246, 244, 239, 0.16)",
      isLight: false,
      cardBg: "rgba(18, 16, 16, 0.72)",
    },
    {
      id: "atmosphere",
      label: "Atmósfera",
      swatch: gradBg1,
      bg1: gradBg1,
      bg2: gradBg2,
      glow: deepAccent,
      accent: "#f6f4ef",
      ink: "#f8f6f2",
      muted: "rgba(248, 246, 242, 0.74)",
      subtle: "rgba(248, 246, 242, 0.4)",
      border: "rgba(248, 246, 242, 0.2)",
      isLight: false,
      cardBg: "rgba(14, 13, 13, 0.68)",
    },
    {
      id: "vibrant",
      label: "Acento",
      swatch: vibBg1,
      bg1: vibBg1,
      bg2: vibBg2,
      glow: vibBg1,
      accent: vibAccent,
      ink: vibInk.ink,
      muted: vibInk.muted,
      subtle: vibInk.subtle,
      border: vibInk.border,
      isLight: vibInk.isLight,
      cardBg: vibInk.isLight ? "rgba(246, 244, 239, 0.78)" : "rgba(13, 12, 12, 0.68)",
    },
    {
      id: "secondary",
      label: "Contraste",
      swatch: secBg1,
      bg1: secBg1,
      bg2: secBg2,
      glow: deepAccent,
      accent: secAccent,
      ink: secInk.ink,
      muted: secInk.muted,
      subtle: secInk.subtle,
      border: secInk.border,
      isLight: secInk.isLight,
      cardBg: secInk.isLight ? "rgba(246, 244, 239, 0.78)" : "rgba(13, 12, 12, 0.68)",
    },
    {
      id: "paper",
      label: "Papel",
      swatch: paperBg1,
      bg1: paperBg1,
      bg2: paperBg2,
      glow: paperAccent,
      accent: paperAccent,
      ink: "#141312",
      muted: "rgba(20, 19, 18, 0.68)",
      subtle: "rgba(20, 19, 18, 0.38)",
      border: "rgba(20, 19, 18, 0.14)",
      isLight: true,
      cardBg: "rgba(255, 253, 249, 0.84)",
    },
    {
      id: "obsidian",
      label: "Obsidiana",
      swatch: "#0d0c0c",
      bg1: "#0d0c0c",
      bg2: "#161414",
      glow: obsAccent,
      accent: obsAccent,
      ink: "#f6f4ef",
      muted: "rgba(246, 244, 239, 0.68)",
      subtle: "rgba(246, 244, 239, 0.34)",
      border: "rgba(246, 244, 239, 0.14)",
      isLight: false,
      cardBg: "rgba(21, 20, 20, 0.8)",
    },
  ];
}

export function buildCustomColorTheme(hex) {
  const clean = /^#?[0-9a-fA-F]{6}$/.test(String(hex || "").trim())
    ? (hex.startsWith("#") ? hex : `#${hex}`)
    : "#241918";
  const { r, g, b } = hexToRgb(clean);
  const { h, s, l } = rgbToHsl(r, g, b);
  const bg2 = hslToHex(h, clamp(s, 0, 90), clamp(l > 50 ? l - 10 : l - 8, 5, 92));
  const ink = pickInkForBg(clean);
  const accent = ink.isLight
    ? hslToHex(h, clamp(s + 15, 35, 85), 32)
    : hslToHex(h, clamp(s + 18, 45, 90), 66);
  return {
    id: "custom",
    label: "Libre",
    swatch: clean,
    bg1: clean,
    bg2,
    glow: accent,
    accent,
    ink: ink.ink,
    muted: ink.muted,
    subtle: ink.subtle,
    border: ink.border,
    isLight: ink.isLight,
    cardBg: ink.isLight ? "rgba(246, 244, 239, 0.82)" : "rgba(13, 12, 12, 0.72)",
  };
}

function loadCachedImage(src) {
  if (!src) return Promise.resolve(null);
  if (imageCache.has(src)) {
    const cached = imageCache.get(src);
    imageCache.delete(src);
    imageCache.set(src, cached);
    return cached;
  }
  const promise = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
  imageCache.set(src, promise);
  if (imageCache.size > MAX_IMAGE_CACHE) {
    const oldestKey = imageCache.keys().next().value;
    imageCache.delete(oldestKey);
  }
  return promise;
}

function getGrainPattern(ctx) {
  if (cachedGrainPattern) return cachedGrainPattern;
  const tile = document.createElement("canvas");
  tile.width = 160;
  tile.height = 160;
  const tctx = tile.getContext("2d");
  if (!tctx) return null;
  const imgData = tctx.createImageData(tile.width, tile.height);
  const data = imgData.data;
  let seed = 1337;
  for (let i = 0; i < data.length; i += 4) {
    seed = (seed * 16807) % 2147483647;
    const v = seed & 255;
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 10;
  }
  tctx.putImageData(imgData, 0, 0);
  cachedGrainPattern = ctx.createPattern(tile, "repeat");
  return cachedGrainPattern;
}

function roundedRectPath(ctx, x, y, w, h, r) {
  const radius = clamp(r, 0, Math.min(w, h) / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawImageCover(ctx, img, x, y, w, h) {
  drawImageFit(ctx, img, x, y, w, h, "cover");
}

function drawImageFit(ctx, img, x, y, w, h, fit = "cover") {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  if (fit === "fill") {
    ctx.drawImage(img, x, y, w, h);
    return;
  }
  if (fit === "contain") {
    const scale = Math.min(w / iw, h / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    return;
  }
  const scale = Math.max(w / iw, h / ih);
  const sw = w / scale;
  const sh = h / scale;
  const sx = (iw - sw) / 2;
  const sy = (ih - sh) / 2;
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

/**
 * Desenfoque compatible con iOS Safari sin depender de ctx.filter.
 */
function drawBlurredCover(ctx, img, width, height) {
  const step1 = document.createElement("canvas");
  step1.width = 24;
  step1.height = 42;
  const s1 = step1.getContext("2d");
  if (s1) {
    s1.imageSmoothingEnabled = true;
    s1.imageSmoothingQuality = "high";
    drawImageCover(s1, img, 0, 0, step1.width, step1.height);
  }

  const step2 = document.createElement("canvas");
  step2.width = 78;
  step2.height = 138;
  const s2 = step2.getContext("2d");
  if (s2) {
    s2.imageSmoothingEnabled = true;
    s2.imageSmoothingQuality = "high";
    s2.drawImage(step1, 0, 0, step2.width, step2.height);
  }

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(step2, -40, -60, width + 80, height + 120);
  ctx.restore();
}

function getInitials(artist, title) {
  const text = `${artist || ""} ${title || ""}`.trim();
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  return (text.slice(0, 2) || "♪").toUpperCase();
}

function drawCoverArtwork(ctx, coverImg, x, y, size, radius, track, accentColor, borderColor) {
  return drawCoverArtworkRect(
    ctx,
    coverImg,
    { x, y, width: size, height: size, fit: "cover", opacity: 1 },
    radius,
    track,
    accentColor,
    borderColor
  );
}

function drawCoverArtworkRect(ctx, coverImg, rect, radius, track, accentColor, borderColor) {
  const x = Number(rect?.x) || 0;
  const y = Number(rect?.y) || 0;
  const w = Math.max(1, Number(rect?.width) || 1);
  const h = Math.max(1, Number(rect?.height) || 1);
  const base = Math.min(w, h);
  const fit = rect?.fit || "cover";
  const opacity = rect?.opacity == null ? 1 : clamp(Number(rect.opacity), 0, 1);
  const corner = Math.min(radius, base / 2);

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.shadowColor = "rgba(0, 0, 0, 0.48)";
  ctx.shadowBlur = base * 0.12;
  ctx.shadowOffsetY = base * 0.04;
  roundedRectPath(ctx, x, y, w, h, corner);
  ctx.fillStyle = "#181615";
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.globalAlpha = opacity;
  roundedRectPath(ctx, x, y, w, h, corner);
  ctx.clip();

  if (coverImg) {
    drawImageFit(ctx, coverImg, x, y, w, h, fit);
  } else {
    ctx.fillStyle = "#171514";
    ctx.fillRect(x, y, w, h);

    const cx = x + w / 2;
    const cy = y + h / 2;

    ctx.strokeStyle = "rgba(246, 244, 239, 0.1)";
    ctx.lineWidth = Math.max(1.5, base * 0.006);
    ctx.beginPath();
    ctx.arc(cx, cy, base * 0.34, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = rgbaFromHex(accentColor, 0.45);
    ctx.beginPath();
    ctx.arc(cx, cy, base * 0.11, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = "#f6f4ef";
    ctx.font = `700 ${Math.round(base * 0.24)}px ${DISPLAY_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(getInitials(track?.artist, track?.title), cx, cy + base * 0.01);
  }
  ctx.restore();

  ctx.save();
  ctx.globalAlpha = opacity;
  roundedRectPath(ctx, x, y, w, h, corner);
  ctx.strokeStyle = borderColor || "rgba(246, 244, 239, 0.16)";
  ctx.lineWidth = Math.max(1.5, base * 0.004);
  ctx.stroke();
  ctx.restore();
}

function wrapTextLines(ctx, text, maxWidth, maxLines = 10) {
  const clean = String(text || "").trim();
  if (!clean) return [];
  const words = clean.split(/\s+/);
  const lines = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else if (current) {
      lines.push(current);
      current = word;
      if (lines.length >= maxLines) break;
    } else {
      let truncated = word;
      while (truncated.length > 1 && ctx.measureText(`${truncated}…`).width > maxWidth) {
        truncated = truncated.slice(0, -1);
      }
      lines.push(`${truncated}…`);
      current = "";
      if (lines.length >= maxLines) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  } else if (current && lines.length === maxLines) {
    let last = lines[lines.length - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
      last = last.slice(0, -1);
    }
    lines[lines.length - 1] = `${last}…`;
  }
  return lines;
}

function truncateLine(ctx, text, maxWidth) {
  const clean = String(text || "").trim();
  if (!clean) return "";
  if (ctx.measureText(clean).width <= maxWidth) return clean;
  let cut = clean;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return `${cut.trimEnd()}…`;
}

function formatClock(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "00:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function drawLyricsBlock(
  ctx,
  verses,
  {
    x,
    y,
    maxWidth,
    maxHeight,
    align = "left",
    ink = "#f6f4ef",
    accent = "#d83a2e",
    verticalAlign = "center",
    maxFontSize = 64,
    minFontSize = 32,
    useShadow = false,
    showAccentBar = true,
  }
) {
  const cleanVerses = (verses || [])
    .map((v) => String(v?.text ?? v ?? "").trim())
    .filter(Boolean);
  if (!cleanVerses.length) return;

  let chosen = null;
  for (let fontSize = maxFontSize; fontSize >= minFontSize; fontSize -= 2) {
    ctx.font = `700 ${fontSize}px ${BODY_FONT}`;
    const lineHeight = Math.round(fontSize * 1.24);
    const verseGap = Math.round(fontSize * 0.34);
    const wrapped = cleanVerses.map((verse) => wrapTextLines(ctx, verse, maxWidth, 4));
    const totalLines = wrapped.reduce((acc, arr) => acc + arr.length, 0);
    const barOverhead = showAccentBar ? 26 : 0;
    const totalH =
      barOverhead +
      totalLines * lineHeight +
      Math.max(0, wrapped.length - 1) * verseGap;
    if (totalH <= maxHeight || fontSize === minFontSize) {
      chosen = { fontSize, lineHeight, verseGap, wrapped, totalH };
      break;
    }
  }

  if (!chosen) return;

  let startY = y;
  if (verticalAlign === "center") {
    startY = y + Math.max(0, (maxHeight - chosen.totalH) / 2);
  } else if (verticalAlign === "bottom") {
    startY = y + Math.max(0, maxHeight - chosen.totalH);
  }

  ctx.save();
  if (useShadow) {
    ctx.shadowColor = "rgba(0, 0, 0, 0.58)";
    ctx.shadowBlur = 22;
    ctx.shadowOffsetY = 4;
  }

  let cursorY = startY;
  if (showAccentBar) {
    const barW = 54;
    const barX = align === "center" ? x + (maxWidth - barW) / 2 : x;
    roundedRectPath(ctx, barX, cursorY, barW, 5, 3);
    ctx.fillStyle = accent;
    ctx.fill();
    cursorY += 26;
  }

  ctx.font = `700 ${chosen.fontSize}px ${BODY_FONT}`;
  ctx.fillStyle = ink;
  ctx.textAlign = align === "center" ? "center" : "left";
  ctx.textBaseline = "top";
  const drawX = align === "center" ? x + maxWidth / 2 : x;

  chosen.wrapped.forEach((lines, vIdx) => {
    lines.forEach((line) => {
      if (cursorY + chosen.lineHeight <= y + maxHeight + 12) {
        ctx.fillText(line, drawX, cursorY);
      }
      cursorY += chosen.lineHeight;
    });
    if (vIdx < chosen.wrapped.length - 1) {
      cursorY += chosen.verseGap;
    }
  });
  ctx.restore();
}

function drawFloatingSongCard(ctx, context, coverImg, theme, { x, y, width }) {
  const height = 172;
  const radius = 30;
  const isOverDark = !theme.isLight || theme._forceDarkText;

  ctx.save();
  ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
  ctx.shadowBlur = 40;
  ctx.shadowOffsetY = 14;
  roundedRectPath(ctx, x, y, width, height, radius);
  ctx.fillStyle = theme.cardBg || "rgba(15, 14, 14, 0.78)";
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundedRectPath(ctx, x, y, width, height, radius);
  ctx.strokeStyle = isOverDark ? "rgba(246, 244, 239, 0.16)" : "rgba(20, 19, 18, 0.12)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();

  const coverSize = 124;
  const pad = 24;
  drawCoverArtwork(
    ctx,
    coverImg,
    x + pad,
    y + pad,
    coverSize,
    18,
    context.track,
    theme.accent,
    theme.border
  );

  const textX = x + pad + coverSize + 26;
  const textMaxW = width - pad * 2 - coverSize - 26 - 68;
  const inkPrimary = isOverDark ? "#f6f4ef" : "#141312";
  const inkMuted = isOverDark ? "rgba(246, 244, 239, 0.68)" : "rgba(20, 19, 18, 0.65)";
  const inkSubtle = isOverDark ? "rgba(246, 244, 239, 0.46)" : "rgba(20, 19, 18, 0.45)";

  ctx.save();
  ctx.textAlign = "left";
  ctx.textBaseline = "top";

  const hasSub = Boolean(context.track?.album || context.track?.year);
  const titleY = hasSub ? y + 34 : y + 48;

  ctx.font = `700 34px ${DISPLAY_FONT}`;
  ctx.fillStyle = inkPrimary;
  ctx.fillText(truncateLine(ctx, context.track?.title || "", textMaxW), textX, titleY);

  ctx.font = `500 24px ${BODY_FONT}`;
  ctx.fillStyle = inkMuted;
  ctx.fillText(truncateLine(ctx, context.track?.artist || "", textMaxW), textX, titleY + 46);

  if (hasSub) {
    const albumMeta = [context.track?.album, context.track?.year].filter(Boolean).join(" · ");
    ctx.font = `500 19px ${BODY_FONT}`;
    ctx.fillStyle = inkSubtle;
    ctx.fillText(truncateLine(ctx, albumMeta, textMaxW), textX, titleY + 84);
  }

  // Mini barras de pulso musical decorativas
  const eqX = x + width - pad - 34;
  const eqBaseY = y + height / 2 + 16;
  const barHeights = [18, 32, 24, 14];
  ctx.fillStyle = theme.accent || "#d83a2e";
  barHeights.forEach((bh, i) => {
    roundedRectPath(ctx, eqX + i * 9, eqBaseY - bh, 5, bh, 2.5);
    ctx.fill();
  });
  ctx.restore();
}

function drawPlayerIcon(ctx, kind, cx, cy, color, scale = 1) {
  const dir = kind === "prev" ? -1 : 1;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 2.8;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(dir * 10, -10);
  ctx.lineTo(dir * 10, 10);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(dir * 2, 0);
  ctx.lineTo(-dir * 9, -10);
  ctx.lineTo(-dir * 9, 10);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawMusicPlayer(ctx, context, theme, { x, y, width }) {
  const innerW = width;
  const accentInk = pickInkForBg(theme.accent).ink;
  const total = Number(context.track?.duration) || Number(context.audio?.start) + Number(context.audio?.duration) || 180;
  const elapsed = clamp(Number(context.audio?.start) || 0, 0, total);
  const ratio = total > 0 ? elapsed / total : 0;

  ctx.save();
  ctx.textBaseline = "middle";
  ctx.font = `700 36px ${DISPLAY_FONT}`;
  ctx.fillStyle = theme.ink;
  ctx.textAlign = "left";
  ctx.fillText(formatClock(elapsed), x, y + 24);
  ctx.fillStyle = theme.muted;
  ctx.textAlign = "right";
  ctx.fillText(formatClock(total), x + innerW, y + 24);
  ctx.restore();

  const barY = y + 62;
  const barHeight = 10;
  roundedRectPath(ctx, x, barY, innerW, barHeight, barHeight / 2);
  ctx.fillStyle = theme.isLight ? "rgba(20, 19, 18, 0.16)" : "rgba(246, 244, 239, 0.18)";
  ctx.fill();
  if (ratio > 0) {
    roundedRectPath(ctx, x, barY, Math.max(barHeight, innerW * ratio), barHeight, barHeight / 2);
    ctx.fillStyle = theme.accent;
    ctx.fill();
  }

  const controlsY = y + 128;
  const centerX = x + width / 2;
  drawPlayerIcon(ctx, "prev", centerX - 76, controlsY, theme.muted, 1.35);

  ctx.save();
  ctx.beginPath();
  ctx.arc(centerX, controlsY, 36, 0, Math.PI * 2);
  ctx.fillStyle = theme.accent;
  ctx.fill();
  ctx.fillStyle = accentInk;
  roundedRectPath(ctx, centerX - 10, controlsY - 13, 8, 26, 2.5);
  ctx.fill();
  roundedRectPath(ctx, centerX + 3, controlsY - 13, 8, 26, 2.5);
  ctx.fill();
  ctx.restore();

  drawPlayerIcon(ctx, "next", centerX + 76, controlsY, theme.muted, 1.35);
}

function drawFooterMeta(ctx, context, theme, y = 1755) {
  const meta = [context.track?.album, context.track?.year].filter(Boolean).join(" · ");
  if (!meta) return;
  ctx.save();
  ctx.font = `600 20px ${DISPLAY_FONT}`;
  ctx.fillStyle = theme.subtle;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillText(truncateLine(ctx, meta, 760), STORY_WIDTH / 2, y);
  ctx.restore();
}

function drawBackground(ctx, { bgMode, theme, coverImg, customImg, photoScrim = "medium", photoFit = "cover" }) {
  if (bgMode === "photo" && customImg) {
    if (photoFit === "contain") {
      ctx.fillStyle = theme.bg1;
      ctx.fillRect(0, 0, STORY_WIDTH, STORY_HEIGHT);
      drawImageFit(ctx, customImg, 0, 0, STORY_WIDTH, STORY_HEIGHT, "contain");
    } else {
      drawImageCover(ctx, customImg, 0, 0, STORY_WIDTH, STORY_HEIGHT);
    }
    const scrimAlpha = { light: 0.22, medium: 0.42, strong: 0.62 }[photoScrim] ?? 0.42;
    ctx.fillStyle = `rgba(10, 9, 9, ${scrimAlpha})`;
    ctx.fillRect(0, 0, STORY_WIDTH, STORY_HEIGHT);
    return;
  }

  if ((bgMode === "blur" || bgMode === "photo") && coverImg) {
    drawBlurredCover(ctx, coverImg, STORY_WIDTH, STORY_HEIGHT);
    ctx.fillStyle = "rgba(10, 9, 9, 0.52)";
    ctx.fillRect(0, 0, STORY_WIDTH, STORY_HEIGHT);
  } else {
    ctx.fillStyle = theme.bg1;
    ctx.fillRect(0, 0, STORY_WIDTH, STORY_HEIGHT);
  }

  const grain = getGrainPattern(ctx);
  if (grain) {
    ctx.save();
    ctx.fillStyle = grain;
    ctx.fillRect(0, 0, STORY_WIDTH, STORY_HEIGHT);
    ctx.restore();
  }
}

export async function renderStoryToCanvas(canvas, context, options = {}) {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D no disponible.");

  const layout = options.layout || "cover";
  const bgMode = options.bgMode || "color";
  const photoScrim = options.photoScrim || "medium";
  const photoFit = options.photoFit || "cover";
  const cardPosition = options.cardPosition || "bottom";
  const showLyrics = Boolean(options.showLyrics) && Array.isArray(context?.lyrics?.fragment) && context.lyrics.fragment.length > 0;
  const showCoverCard = options.showCoverCard !== false;
  const showPlayerBar = Boolean(options.showPlayerBar);

  const themes = buildColorThemes(context?.palette || []);
  let baseTheme;
  if (options.themeId === "custom" && options.customColor) {
    baseTheme = buildCustomColorTheme(options.customColor);
  } else {
    baseTheme = themes.find((t) => t.id === options.themeId) || themes[0];
  }

  const isPhotoOrBlur = bgMode === "blur" || (bgMode === "photo" && Boolean(context?.customImage?.dataUrl || context?.track?.coverDataUrl || context?.track?.coverUrl));
  const activeTheme = isPhotoOrBlur
    ? {
        ...baseTheme,
        ink: "#f6f4ef",
        muted: "rgba(246, 244, 239, 0.78)",
        subtle: "rgba(246, 244, 239, 0.45)",
        border: "rgba(246, 244, 239, 0.22)",
        isLight: false,
        _forceDarkText: true,
        cardBg: "rgba(14, 13, 13, 0.76)",
      }
    : baseTheme;

  const coverSrc = context?.track?.coverDataUrl || context?.track?.coverUrl || null;
  const customSrc = context?.customImage?.dataUrl || null;

  const [coverImg, customImg] = await Promise.all([
    loadCachedImage(coverSrc),
    bgMode === "photo" && customSrc ? loadCachedImage(customSrc) : Promise.resolve(null),
  ]);

  ctx.save();
  ctx.setTransform(canvas.width / STORY_WIDTH, 0, 0, canvas.height / STORY_HEIGHT, 0, 0);

  drawBackground(ctx, {
    bgMode,
    theme: activeTheme,
    coverImg,
    customImg,
    photoScrim,
    photoFit,
  });

  const verses = showLyrics ? context.lyrics.fragment : [];
  const useTextShadow = bgMode === "photo" || bgMode === "blur";

  if (layout === "cover") {
    if (!showLyrics) {
      const coverRect = context?.layout?.cover || {
        x: (STORY_WIDTH - 680) / 2,
        y: 445,
        width: 680,
        height: 680,
        fit: "cover",
        opacity: 1,
      };
      drawCoverArtworkRect(
        ctx,
        coverImg,
        coverRect,
        34,
        context.track,
        activeTheme.accent,
        activeTheme.border
      );

      const textAbove = coverRect.y + coverRect.height > 1320;
      const textCenterX = coverRect.x + coverRect.width / 2;
      const textMaxWidth = clamp(
        2 * Math.min(textCenterX, STORY_WIDTH - textCenterX) - 96,
        320,
        860
      );
      const titleLines = wrapTextLines(ctx, context.track?.title || "", textMaxWidth, 2);
      const titleHeight = titleLines.length * 62;
      const blockHeight = titleHeight + 12 + 30;
      const blockTop = textAbove
        ? coverRect.y - 56 - blockHeight
        : coverRect.y + coverRect.height + 56;

      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.font = `700 52px ${DISPLAY_FONT}`;
      ctx.fillStyle = activeTheme.ink;
      let cursorY = blockTop;
      titleLines.forEach((line) => {
        ctx.fillText(line, textCenterX, cursorY);
        cursorY += 62;
      });

      ctx.font = `500 30px ${BODY_FONT}`;
      ctx.fillStyle = activeTheme.muted;
      const artistSub = [context.track?.artist, context.track?.album].filter(Boolean).join(" · ");
      ctx.fillText(truncateLine(ctx, artistSub, textMaxWidth), textCenterX, cursorY + 12);
      ctx.restore();

      if (showPlayerBar) {
        drawMusicPlayer(ctx, context, activeTheme, { x: 80, y: 1560, width: 920 });
      }
    } else {
      const coverSize = 440;
      const coverX = (STORY_WIDTH - coverSize) / 2;
      const coverY = 250;
      drawCoverArtwork(
        ctx,
        coverImg,
        coverX,
        coverY,
        coverSize,
        28,
        context.track,
        activeTheme.accent,
        activeTheme.border
      );

      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.font = `700 40px ${DISPLAY_FONT}`;
      ctx.fillStyle = activeTheme.ink;
      ctx.fillText(truncateLine(ctx, context.track?.title || "", 860), STORY_WIDTH / 2, coverY + coverSize + 38);

      ctx.font = `500 25px ${BODY_FONT}`;
      ctx.fillStyle = activeTheme.muted;
      ctx.fillText(truncateLine(ctx, context.track?.artist || "", 860), STORY_WIDTH / 2, coverY + coverSize + 90);
      ctx.restore();

      drawLyricsBlock(ctx, verses, {
        x: 96,
        y: 880,
        maxWidth: STORY_WIDTH - 192,
        maxHeight: showPlayerBar ? 620 : 740,
        align: "center",
        ink: activeTheme.ink,
        accent: activeTheme.accent,
        verticalAlign: "center",
        maxFontSize: 54,
        minFontSize: 30,
        useShadow: useTextShadow,
        showAccentBar: true,
      });

      if (showPlayerBar) {
        drawMusicPlayer(ctx, context, activeTheme, { x: 80, y: 1560, width: 920 });
      }
    }
    if (!showPlayerBar) {
      drawFooterMeta(ctx, context, activeTheme, 1760);
    }
  } else if (layout === "lyrics") {
    let bodyTop = 285;
    if (showCoverCard) {
      const headerX = 88;
      const headerY = 255;
      drawCoverArtwork(
        ctx,
        coverImg,
        headerX,
        headerY,
        104,
        20,
        context.track,
        activeTheme.accent,
        activeTheme.border
      );
      ctx.save();
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.font = `700 34px ${DISPLAY_FONT}`;
      ctx.fillStyle = activeTheme.ink;
      ctx.fillText(truncateLine(ctx, context.track?.title || "", 760), headerX + 130, headerY + 14);
      ctx.font = `500 25px ${BODY_FONT}`;
      ctx.fillStyle = activeTheme.muted;
      ctx.fillText(truncateLine(ctx, context.track?.artist || "", 760), headerX + 130, headerY + 58);
      ctx.restore();
      bodyTop = 420;
    }

    if (verses.length > 0) {
      drawLyricsBlock(ctx, verses, {
        x: 88,
        y: bodyTop,
        maxWidth: STORY_WIDTH - 176,
        maxHeight: 1620 - bodyTop,
        align: "left",
        ink: activeTheme.ink,
        accent: activeTheme.accent,
        verticalAlign: "center",
        maxFontSize: 66,
        minFontSize: 34,
        useShadow: useTextShadow,
        showAccentBar: true,
      });
    } else {
      ctx.save();
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.font = `700 58px ${DISPLAY_FONT}`;
      ctx.fillStyle = activeTheme.ink;
      const titleLines = wrapTextLines(ctx, context.track?.title || "", 880, 3);
      let cy = 860 - ((titleLines.length - 1) * 70) / 2;
      titleLines.forEach((line) => {
        ctx.fillText(line, 88, cy);
        cy += 70;
      });
      ctx.restore();
    }
    drawFooterMeta(ctx, context, activeTheme, 1755);
  } else if (layout === "card") {
    const CARD_HEIGHT = 172;
    const cardLayout = context?.layout?.card;
    const cardW = clamp(Number(cardLayout?.width) || 904, 600, 1000);
    const cardX = Number.isFinite(Number(cardLayout?.x))
      ? Number(cardLayout.x)
      : (STORY_WIDTH - cardW) / 2;
    const cardYMap = {
      top: 250,
      center: showLyrics ? 1050 : 874,
      bottom: 1475,
    };
    const cardY = Number.isFinite(Number(cardLayout?.y))
      ? Number(cardLayout.y)
      : (cardYMap[cardPosition] ?? cardYMap.bottom);

    if (showLyrics) {
      let lyricsY = 390;
      let lyricsH = 1100;
      let vAlign = "center";
      if (showCoverCard) {
        if (cardY > 960) {
          lyricsY = 360;
          lyricsH = Math.max(300, cardY - 40 - lyricsY);
          vAlign = "bottom";
        } else {
          lyricsY = cardY + CARD_HEIGHT + 60;
          lyricsH = Math.max(300, 1720 - lyricsY);
          vAlign = "center";
        }
      }
      drawLyricsBlock(ctx, verses, {
        x: 92,
        y: lyricsY,
        maxWidth: STORY_WIDTH - 184,
        maxHeight: lyricsH,
        align: "left",
        ink: activeTheme.ink,
        accent: activeTheme.accent,
        verticalAlign: vAlign,
        maxFontSize: 60,
        minFontSize: 32,
        useShadow: true,
        showAccentBar: true,
      });
    }

    if (showCoverCard) {
      drawFloatingSongCard(ctx, context, coverImg, activeTheme, {
        x: cardX,
        y: cardY,
        width: cardW,
      });
    }

    if (showCoverCard || showLyrics) {
      drawFooterMeta(ctx, context, activeTheme, 1760);
    }
  }

  ctx.restore();
  return canvas;
}

export function createStoryRenderer(designOptions = {}) {
  return async (context) => {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
    const canvas = document.createElement("canvas");
    canvas.width = STORY_WIDTH;
    canvas.height = STORY_HEIGHT;
    await renderStoryToCanvas(canvas, context, designOptions);
    return canvas;
  };
}
