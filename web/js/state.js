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
};

export function parseRoute(hash = window.location.hash) {
  const cleaned = (hash || "#/").replace(/^#/, "");
  const parts = cleaned.split("/").filter(Boolean);
  if (parts[0] === "settings") {
    return { view: "settings" };
  }
  if (parts[0] === "share" && parts[1]) {
    const itemId = decodeURIComponent(parts[1]);
    let trackNumber = null;
    let lineIndex = -1;
    if (parts[2] === "track" && parts[3]) {
      const parsed = Number.parseInt(parts[3], 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        trackNumber = parsed;
      }
    }
    if (parts[4] === "line" && parts[5]) {
      const parsed = Number.parseInt(parts[5], 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        lineIndex = parsed;
      }
    }
    return { view: "share", itemId, trackNumber, lineIndex };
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
    const initialTab = parts[4] === "timing" ? "timing" : null;
    return { view: "editor", itemId, trackNumber, initialTab };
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

export function navigateToShare(itemId, trackNumber = null, lineIndex = -1) {
  const base = `#/share/${encodeURIComponent(itemId)}`;
  const withTrack = trackNumber ? `${base}/track/${trackNumber}` : base;
  window.location.hash =
    Number.isInteger(lineIndex) && lineIndex >= 0
      ? `${withTrack}/line/${lineIndex}`
      : withTrack;
}

export function navigateBackFromShare(itemId, trackNumber = null) {
  if (!itemId) {
    window.location.hash = "#/";
    return;
  }
  const base = `#/item/${encodeURIComponent(itemId)}`;
  window.location.hash = trackNumber ? `${base}/track/${trackNumber}` : base;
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

export function navigateToTiming(itemId, trackNumber = 1) {
  window.location.hash = `#/edit/${encodeURIComponent(itemId)}/track/${trackNumber || 1}/timing`;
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
