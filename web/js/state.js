export const appState = {
  items: [],
  groqConfigured: false,
  syncReady: false,
  syncProviderLabel: "",
  playerSettings: {
    defaultOffset: 0.0,
    autoAdvance: true,
    defaultFullMode: false,
  },
  jobs: [],
  filterType: "all", // "all" | "album" | "song"
  searchQuery: "",
  modalOpen: false,
  lastNonSettingsHash: "#/",
  lastNonEditorHash: "#/",
  lastNonTranscribeHash: "#/",
};

export function parseRoute(hash = window.location.hash) {
  const cleaned = (hash || "#/").replace(/^#/, "");
  const parts = cleaned.split("/").filter(Boolean);
  if (parts[0] === "settings") {
    return { view: "settings" };
  }
  if (parts[0] === "transcribe" && parts[1]) {
    const itemId = decodeURIComponent(parts[1]);
    let trackNumber = 1;
    if (parts[2] === "track" && parts[3]) {
      const parsed = Number.parseInt(parts[3], 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        trackNumber = parsed;
      }
    }
    return { view: "transcribe", itemId, trackNumber };
  }
  if (parts[0] === "edit" && parts[1]) {
    const itemId = decodeURIComponent(parts[1]);
    let trackNumber = null;
    if (parts[2] === "track" && parts[3]) {
      const parsed = Number.parseInt(parts[3], 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        trackNumber = parsed;
      }
    }
    return { view: "editor", itemId, trackNumber };
  }
  if (parts[0] === "item" && parts[1]) {
    const itemId = decodeURIComponent(parts[1]);
    let trackNumber = null;
    if (parts[2] === "track" && parts[3]) {
      const parsed = Number.parseInt(parts[3], 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        trackNumber = parsed;
      }
    }
    return { view: "player", itemId, trackNumber };
  }
  return { view: "library" };
}

export function navigateToLibrary() {
  window.location.hash = "#/";
}

export function navigateToSettings() {
  const cur = window.location.hash || "#/";
  if (!cur.startsWith("#/settings")) {
    appState.lastNonSettingsHash = cur;
  }
  window.location.hash = "#/settings";
}

export function navigateBackFromSettings() {
  const target = appState.lastNonSettingsHash;
  window.location.hash = target && !target.startsWith("#/settings") ? target : "#/";
}

export function navigateToEditor(itemId, trackNumber = null) {
  const cur = window.location.hash || "#/";
  if (!cur.startsWith("#/edit")) {
    appState.lastNonEditorHash = cur;
  }
  const base = `#/edit/${encodeURIComponent(itemId)}`;
  window.location.hash = trackNumber ? `${base}/track/${trackNumber}` : base;
}

export function navigateBackFromEditor(itemId) {
  const target = appState.lastNonEditorHash;
  if (target && !target.startsWith("#/edit")) {
    window.location.hash = target;
  } else if (itemId) {
    window.location.hash = `#/item/${encodeURIComponent(itemId)}`;
  } else {
    window.location.hash = "#/";
  }
}

export function navigateToTranscribe(itemId, trackNumber = 1) {
  const cur = window.location.hash || "#/";
  if (!cur.startsWith("#/transcribe")) {
    appState.lastNonTranscribeHash = cur;
  }
  window.location.hash = `#/transcribe/${encodeURIComponent(itemId)}/track/${trackNumber || 1}`;
}

export function navigateBackFromTranscribe(itemId, trackNumber = 1) {
  const target = appState.lastNonTranscribeHash;
  if (target && !target.startsWith("#/transcribe")) {
    window.location.hash = target;
  } else if (itemId) {
    window.location.hash = `#/item/${encodeURIComponent(itemId)}/track/${trackNumber || 1}`;
  } else {
    window.location.hash = "#/";
  }
}

export function navigateToItem(itemId, trackNumber = null) {
  const base = `#/item/${encodeURIComponent(itemId)}`;
  window.location.hash = trackNumber ? `${base}/track/${trackNumber}` : base;
}

export function getInitials(artist, title) {
  const text = `${artist || ""} ${title || ""}`.trim();
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  return (text.slice(0, 2) || "♪").toUpperCase();
}

export function createCoverElement(item, altText = "") {
  const makeFallback = () => {
    const fb = document.createElement("div");
    fb.className = "cover-fallback";
    const span = document.createElement("span");
    span.className = "cover-fallback-initials";
    span.textContent = getInitials(item.artist, item.title);
    fb.appendChild(span);
    return fb;
  };

  if (!item.coverSrc) {
    return makeFallback();
  }

  const img = document.createElement("img");
  img.src = item.coverSrc;
  img.alt = altText || `${item.artist} — ${item.title}`;
  img.loading = "lazy";
  img.addEventListener("error", () => {
    const fb = makeFallback();
    if (img.parentNode) {
      img.replaceWith(fb);
    }
  });
  return img;
}
