export const STORY_WIDTH = 1080;
export const STORY_HEIGHT = 1920;
export const MAX_STORY_DURATION = 30;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function toFiniteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function rgbToHex(r, g, b) {
  return `#${[r, g, b]
    .map((v) => clamp(v, 0, 255).toString(16).padStart(2, "0"))
    .join("")}`;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`No se pudo cargar la imagen: ${src}`));
    img.src = src;
  });
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("No se pudo leer el archivo."));
    reader.readAsDataURL(blob);
  });
}

export function hasTimings(lines) {
  return Array.isArray(lines) && lines.some((line) => Number.isFinite(Number(line.start)));
}

export function computeFragment(lines, startLineIndex = 0, maxDuration = 15, maxLines = 6) {
  const source = Array.isArray(lines) ? lines : [];
  if (!source.length) {
    return { start: 0, duration: 0, lines: [], startLineIndex: 0, endLineIndex: -1 };
  }
  const startIndex = clamp(Number(startLineIndex) || 0, 0, source.length - 1);
  const first = source[startIndex];
  const start = Math.max(0, Number(first.start) || 0);
  let end = Number.isFinite(Number(first.end)) ? Number(first.end) : start + 2;
  const chosen = [first];
  for (let i = startIndex + 1; i < source.length && chosen.length < maxLines; i += 1) {
    const line = source[i];
    const lineStart = Number(line.start);
    const lineEnd = Number.isFinite(Number(line.end)) ? Number(line.end) : lineStart + 2;
    if (!Number.isFinite(lineStart) || lineEnd - start > maxDuration) break;
    chosen.push(line);
    end = lineEnd;
  }
  const duration = Math.min(maxDuration, Math.max(0, end - start));
  return {
    start: round3(start),
    duration: round3(duration),
    lines: chosen,
    startLineIndex: startIndex,
    endLineIndex: startIndex + chosen.length - 1,
  };
}

export async function getCoverDataUrl(url) {
  if (!url) return null;
  try {
    const response = await fetch(url, { cache: "force-cache" });
    if (!response.ok) return null;
    return await blobToDataUrl(await response.blob());
  } catch {
    return null;
  }
}

export async function getCoverInfo(url) {
  const dataUrl = await getCoverDataUrl(url);
  if (!dataUrl) return null;
  try {
    const img = await loadImage(dataUrl);
    return {
      dataUrl,
      width: img.naturalWidth || img.width || null,
      height: img.naturalHeight || img.height || null,
    };
  } catch {
    return { dataUrl, width: null, height: null };
  }
}

export async function extractPalette(url, count = 5) {
  if (!url) return [];
  const img = await loadImage(url);
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return [];
  ctx.drawImage(img, 0, 0, size, size);
  let pixels;
  try {
    pixels = ctx.getImageData(0, 0, size, size).data;
  } catch {
    return [];
  }
  const buckets = new Map();
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    const key = `${r >> 4}-${g >> 4}-${b >> 4}`;
    const entry = buckets.get(key) || { r: 0, g: 0, b: 0, n: 0 };
    entry.r += r;
    entry.g += g;
    entry.b += b;
    entry.n += 1;
    buckets.set(key, entry);
  }
  return [...buckets.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, clamp(count, 1, 12))
    .map((entry) => rgbToHex(
      Math.round(entry.r / entry.n),
      Math.round(entry.g / entry.n),
      Math.round(entry.b / entry.n)
    ));
}

const COVER_FIT_MODES = new Set(["cover", "contain", "fill"]);

export function normalizeCoverLayout(
  cover,
  { canvasWidth = STORY_WIDTH, canvasHeight = STORY_HEIGHT, imageAspect = null } = {}
) {
  if (!cover || typeof cover !== "object") return null;
  const aspect = toFiniteNumber(imageAspect);
  const safeAspect = aspect && aspect > 0 ? aspect : null;

  let width = toFiniteNumber(cover.width);
  let height = toFiniteNumber(cover.height);
  if (width == null && height != null && safeAspect) width = height * safeAspect;
  if (height == null && width != null && safeAspect) height = width / safeAspect;

  const x = toFiniteNumber(cover.x);
  const y = toFiniteNumber(cover.y);
  if (width == null || height == null || x == null || y == null) return null;

  const cw = toFiniteNumber(canvasWidth) ?? STORY_WIDTH;
  const ch = toFiniteNumber(canvasHeight) ?? STORY_HEIGHT;
  width = clamp(width, 1, Math.max(1, cw));
  height = clamp(height, 1, Math.max(1, ch));

  return {
    x: round3(clamp(x, 0, Math.max(0, cw - width))),
    y: round3(clamp(y, 0, Math.max(0, ch - height))),
    width: round3(width),
    height: round3(height),
    fit: COVER_FIT_MODES.has(cover.fit) ? cover.fit : "cover",
    opacity: round3(clamp(toFiniteNumber(cover.opacity) ?? 1, 0, 1)),
  };
}

export function normalizeStoryLayout(layout, options = {}) {
  const source = layout && typeof layout === "object" ? layout : {};
  return {
    ...source,
    cover: normalizeCoverLayout(source.cover, options),
  };
}

export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("No se pudo leer el archivo."));
    reader.readAsDataURL(file);
  });
}

export async function buildStoryContext({
  item,
  track,
  startLineIndex = 0,
  maxDuration = 15,
  maxLines = 6,
  customImageDataUrl = null,
  includeLyrics = true,
  layout = null,
  coverLayout = null,
} = {}) {
  const lines = Array.isArray(track?.lines) ? track.lines : [];
  const fragment = computeFragment(lines, startLineIndex, maxDuration, maxLines);
  const coverUrl = item?.coverSrc || track?.coverUrl || null;
  const [coverInfo, palette] = await Promise.all([
    getCoverInfo(coverUrl),
    extractPalette(coverUrl).catch(() => []),
  ]);
  const coverDataUrl = coverInfo?.dataUrl || null;
  const coverAspect =
    coverInfo?.width && coverInfo?.height ? coverInfo.width / coverInfo.height : null;
  const requestedLayout = layout || (coverLayout ? { cover: coverLayout } : null);
  const normalizedLayout = normalizeStoryLayout(requestedLayout, { imageAspect: coverAspect });

  return {
    version: 1,
    width: STORY_WIDTH,
    height: STORY_HEIGHT,
    meta: {
      itemId: item?.id || null,
      trackNumber: track?.number ?? null,
      startLineIndex: fragment.startLineIndex,
      endLineIndex: fragment.endLineIndex,
    },
    track: {
      artist: item?.artist || "",
      title: track?.title || item?.title || "",
      album: item?.type === "album" ? item.title : "",
      year: item?.year || "",
      coverUrl,
      coverDataUrl,
      coverWidth: coverInfo?.width ?? null,
      coverHeight: coverInfo?.height ?? null,
      audioSrc: track?.audioSrc || null,
      duration: Number(track?.duration) || null,
    },
    audio: {
      src: track?.audioSrc || null,
      start: fragment.start,
      duration: fragment.duration,
      end: round3(fragment.start + fragment.duration),
      maxDuration,
      available: Boolean(track?.audioSrc) && fragment.duration > 0,
    },
    lyrics: {
      available: fragment.lines.length > 0,
      include: Boolean(includeLyrics),
      all: lines,
      fragment: fragment.lines,
    },
    customImage: customImageDataUrl ? { dataUrl: customImageDataUrl } : null,
    palette,
    layout: normalizedLayout,
    fragment,
  };
}

export function canvasToBlob(canvas, type = "image/png", quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("No se pudo exportar el canvas."))),
      type,
      quality
    );
  });
}

export async function rasterizeSvg(svg, width = STORY_WIDTH, height = STORY_HEIGHT) {
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas no disponible.");
    ctx.drawImage(img, 0, 0, width, height);
    return await canvasToBlob(canvas, "image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function renderStoryImage(renderer, context) {
  const output = await renderer(context);
  if (output instanceof Blob) return output;
  if (output instanceof HTMLCanvasElement) return canvasToBlob(output, "image/png");
  if (typeof output === "string") return rasterizeSvg(output, context.width, context.height);
  throw new Error("El renderer debe devolver un Blob, un canvas o un string SVG.");
}

export async function createStoryVideo(itemId, trackNumber, imageBlob, start, duration) {
  const form = new FormData();
  form.append("image", imageBlob, "story.png");
  form.append("start", String(start));
  form.append("duration", String(duration));
  const response = await fetch(
    `/api/items/${encodeURIComponent(itemId)}/tracks/${trackNumber}/share/video`,
    { method: "POST", body: form }
  );
  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const payload = await response.json();
      if (payload?.detail) detail = payload.detail;
    } catch {
      // ignore
    }
    throw new Error(detail);
  }
  return response.blob();
}

export async function renderStoryVideo(renderer, context, imageBlob = null) {
  if (!context.audio.available) {
    throw new Error("La pista no tiene audio o marcas de tiempo para el fragmento.");
  }
  const image = imageBlob || (await renderStoryImage(renderer, context));
  return createStoryVideo(
    context.meta.itemId,
    context.meta.trackNumber,
    image,
    context.audio.start,
    context.audio.duration
  );
}

export function isFileShareSupported() {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function"
  );
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function shareBlob(blob, filename, { title = "", text = "" } = {}) {
  const file = new File([blob], filename, { type: blob.type || "application/octet-stream" });
  if (isFileShareSupported() && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title, text });
      return "shared";
    } catch (err) {
      if (err?.name === "AbortError") return "cancelled";
    }
  }
  downloadBlob(blob, filename);
  return "downloaded";
}

export function suggestFilename(context, extension) {
  const base = `${context?.track?.artist || ""} - ${context?.track?.title || ""}`.trim() || "story";
  const safe = base.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
  return `${safe} - story.${extension}`;
}
