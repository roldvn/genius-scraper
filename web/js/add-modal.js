import {
  searchGenius,
  searchMedia,
  submitAddAlbum,
  submitAddSong,
  submitImportUrl,
  uploadLocalAudio,
} from "./api.js";
import { icon } from "./icons.js";
import { appState, navigateToItem } from "./state.js";

function detectSourceBadge(url) {
  const u = (url || "").toLowerCase();
  if (!u.trim()) return "";
  if (u.includes("open.spotify.com")) return "Spotify detectado";
  if (u.includes("soundcloud.com")) return "SoundCloud detectado";
  if (u.includes("youtube.com") || u.includes("youtu.be")) return "YouTube detectado";
  if (u.includes("genius.com/albums/")) return "Álbum de Genius detectado";
  if (u.includes("genius.com/")) return "Canción de Genius detectada";
  if (u.startsWith("http://") || u.startsWith("https://")) return "Enlace multimedia";
  return "";
}

export function openAddModal(modalRoot, { onJobSubmitted }) {
  appState.modalOpen = true;
  let activeTab = "search"; // "search" | "url" | "local"
  let searchFilter = "all";
  let searchTimer = null;
  let activeJobId = null;

  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";

  const card = document.createElement("div");
  card.className = "modal-card";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-label", "Añadir álbum o canción");

  const header = document.createElement("div");
  header.className = "modal-header";
  const h2 = document.createElement("h2");
  h2.className = "modal-title";
  h2.textContent = "Añadir a la biblioteca";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "modal-close";
  closeBtn.setAttribute("aria-label", "Cerrar");
  closeBtn.appendChild(icon("x", 16));
  header.appendChild(h2);
  header.appendChild(closeBtn);

  const tabs = document.createElement("div");
  tabs.className = "modal-tabs";
  const tabSearch = document.createElement("button");
  tabSearch.type = "button";
  tabSearch.className = "modal-tab is-active";
  tabSearch.textContent = "Buscar";
  const tabUrl = document.createElement("button");
  tabUrl.type = "button";
  tabUrl.className = "modal-tab";
  tabUrl.textContent = "URL / Streaming";
  const tabLocal = document.createElement("button");
  tabLocal.type = "button";
  tabLocal.className = "modal-tab";
  tabLocal.textContent = "Audio local";

  tabs.appendChild(tabSearch);
  tabs.appendChild(tabUrl);
  tabs.appendChild(tabLocal);

  const body = document.createElement("div");
  body.className = "modal-body";

  // --- Tab 1: Búsqueda multi-fuente (Genius + SoundCloud / YouTube) ---
  const searchPane = document.createElement("div");
  searchPane.className = "field-group";
  searchPane.style.gap = "12px";

  const searchBarRow = document.createElement("div");
  searchBarRow.className = "search-bar-row";

  const queryInput = document.createElement("input");
  queryInput.type = "search";
  queryInput.className = "field-input";
  queryInput.placeholder = "Ej: Cuervos bby demon, Rosalía Motomami...";

  const searchOptionsRow = document.createElement("div");
  searchOptionsRow.className = "search-bar-row";

  const sourceSelect = document.createElement("select");
  sourceSelect.className = "field-select";
  sourceSelect.style.width = "190px";
  [
    ["all", "Todo (Genius + SoundCloud)"],
    ["genius", "Genius"],
    ["soundcloud", "SoundCloud"],
    ["youtube", "YouTube"],
  ].forEach(([val, lbl]) => {
    const opt = document.createElement("option");
    opt.value = val;
    opt.textContent = lbl;
    sourceSelect.appendChild(opt);
  });

  const kindSelect = document.createElement("select");
  kindSelect.className = "field-select";
  kindSelect.style.width = "140px";
  [
    ["all", "Todo"],
    ["album", "Álbumes"],
    ["song", "Canciones"],
  ].forEach(([val, lbl]) => {
    const opt = document.createElement("option");
    opt.value = val;
    opt.textContent = lbl;
    kindSelect.appendChild(opt);
  });

  searchBarRow.appendChild(queryInput);
  searchOptionsRow.appendChild(sourceSelect);
  searchOptionsRow.appendChild(kindSelect);

  const resultsBox = document.createElement("div");
  resultsBox.className = "search-results";
  const initialMsg = document.createElement("div");
  initialMsg.style.color = "var(--muted)";
  initialMsg.style.fontSize = "0.86rem";
  initialMsg.textContent =
    "Busca en Genius, SoundCloud (yt-dlp) o YouTube. Pega una URL en la pestaña Streaming para importar directo.";
  resultsBox.appendChild(initialMsg);

  searchPane.appendChild(searchBarRow);
  searchPane.appendChild(searchOptionsRow);
  searchPane.appendChild(resultsBox);

  // --- Tab 2: URL / Streaming (Spotify, SoundCloud, YouTube, Genius or Manual) ---
  const urlPane = document.createElement("form");
  urlPane.className = "field-group";
  urlPane.style.gap = "12px";
  urlPane.hidden = true;

  const urlHeaderRow = document.createElement("div");
  urlHeaderRow.className = "secret-row";
  const urlLbl = document.createElement("label");
  urlLbl.className = "field-label";
  urlLbl.textContent = "URL (Spotify, SoundCloud, YouTube o Genius)";
  const sourcePill = document.createElement("span");
  sourcePill.className = "secret-badge";
  sourcePill.hidden = true;
  urlHeaderRow.appendChild(urlLbl);
  urlHeaderRow.appendChild(sourcePill);

  const urlInput = document.createElement("input");
  urlInput.type = "url";
  urlInput.className = "field-input";
  urlInput.placeholder = "https://open.spotify.com/..., https://soundcloud.com/..., https://genius.com/...";

  const urlGroup = document.createElement("div");
  urlGroup.className = "field-group";
  urlGroup.appendChild(urlHeaderRow);
  urlGroup.appendChild(urlInput);

  const rowFields = document.createElement("div");
  rowFields.className = "field-row";

  const typeGroup = document.createElement("div");
  typeGroup.className = "field-group";
  const typeLbl = document.createElement("label");
  typeLbl.className = "field-label";
  typeLbl.textContent = "Tipo (si no usas URL)";
  const manualType = document.createElement("select");
  manualType.className = "field-select";
  [
    ["album", "Álbum"],
    ["song", "Canción"],
  ].forEach(([val, lbl]) => {
    const opt = document.createElement("option");
    opt.value = val;
    opt.textContent = lbl;
    manualType.appendChild(opt);
  });
  typeGroup.appendChild(typeLbl);
  typeGroup.appendChild(manualType);

  const artistGroup = document.createElement("div");
  artistGroup.className = "field-group";
  const artistLbl = document.createElement("label");
  artistLbl.className = "field-label";
  artistLbl.textContent = "Artista (opcional con URL)";
  const artistInput = document.createElement("input");
  artistInput.type = "text";
  artistInput.className = "field-input";
  artistInput.placeholder = "Ej: Diego 900";
  artistGroup.appendChild(artistLbl);
  artistGroup.appendChild(artistInput);

  rowFields.appendChild(typeGroup);
  rowFields.appendChild(artistGroup);

  const titleGroup = document.createElement("div");
  titleGroup.className = "field-group";
  const titleLbl = document.createElement("label");
  titleLbl.className = "field-label";
  titleLbl.textContent = "Título (opcional con URL)";
  const titleInput = document.createElement("input");
  titleInput.type = "text";
  titleInput.className = "field-input";
  titleInput.placeholder = "Ej: Ángel Mercado";
  titleGroup.appendChild(titleLbl);
  titleGroup.appendChild(titleInput);

  const tryGeniusLabel = document.createElement("label");
  tryGeniusLabel.className = "checkbox-row";
  const tryGeniusCheck = document.createElement("input");
  tryGeniusCheck.type = "checkbox";
  tryGeniusCheck.checked = true;
  const tgCopy = document.createElement("div");
  const tgTitle = document.createElement("div");
  tgTitle.className = "checkbox-title";
  tgTitle.textContent = "Buscar letra en Genius primero";
  const tgHint = document.createElement("div");
  tgHint.className = "checkbox-hint";
  tgHint.textContent = "Si no existe letra en Genius y Whisper está activo, se generará una transcripción borrador.";
  tgCopy.appendChild(tgTitle);
  tgCopy.appendChild(tgHint);
  tryGeniusLabel.appendChild(tryGeniusCheck);
  tryGeniusLabel.appendChild(tgCopy);

  const urlFooter = document.createElement("div");
  urlFooter.className = "modal-footer";
  const submitUrlBtn = document.createElement("button");
  submitUrlBtn.type = "submit";
  submitUrlBtn.className = "primary-btn";
  submitUrlBtn.appendChild(icon("link", 15));
  submitUrlBtn.appendChild(document.createTextNode("Importar"));
  urlFooter.appendChild(submitUrlBtn);

  urlPane.appendChild(urlGroup);
  urlPane.appendChild(rowFields);
  urlPane.appendChild(titleGroup);
  urlPane.appendChild(tryGeniusLabel);
  urlPane.appendChild(urlFooter);

  // --- Tab 3: Local Audio Upload ---
  const localPane = document.createElement("form");
  localPane.className = "field-group";
  localPane.style.gap = "12px";
  localPane.hidden = true;

  const audioFileGroup = document.createElement("div");
  audioFileGroup.className = "field-group";
  const audioFileLbl = document.createElement("label");
  audioFileLbl.className = "field-label";
  audioFileLbl.textContent = "Archivo de audio (MP3, M4A, WAV, FLAC, OGG)";
  const audioFileInput = document.createElement("input");
  audioFileInput.type = "file";
  audioFileInput.className = "field-input";
  audioFileInput.accept = ".mp3,.m4a,.wav,.flac,.ogg,.opus,.webm,audio/*";
  audioFileInput.required = true;
  audioFileGroup.appendChild(audioFileLbl);
  audioFileGroup.appendChild(audioFileInput);

  const localRow = document.createElement("div");
  localRow.className = "field-row";
  const localArtistInp = document.createElement("input");
  localArtistInp.type = "text";
  localArtistInp.className = "field-input";
  localArtistInp.placeholder = "Artista";
  localArtistInp.required = true;
  const localTitleInp = document.createElement("input");
  localTitleInp.type = "text";
  localTitleInp.className = "field-input";
  localTitleInp.placeholder = "Título de la canción";
  localTitleInp.required = true;

  const laGroup = document.createElement("div");
  laGroup.className = "field-group";
  const laLbl = document.createElement("label");
  laLbl.className = "field-label";
  laLbl.textContent = "Artista";
  laGroup.appendChild(laLbl);
  laGroup.appendChild(localArtistInp);

  const ltGroup = document.createElement("div");
  ltGroup.className = "field-group";
  const ltLbl = document.createElement("label");
  ltLbl.className = "field-label";
  ltLbl.textContent = "Título";
  ltGroup.appendChild(ltLbl);
  ltGroup.appendChild(localTitleInp);

  localRow.appendChild(laGroup);
  localRow.appendChild(ltGroup);

  const localCoverGroup = document.createElement("div");
  localCoverGroup.className = "field-group";
  const localCoverLbl = document.createElement("label");
  localCoverLbl.className = "field-label";
  localCoverLbl.textContent = "Portada (opcional; si la omites se buscará automáticamente)";
  const localCoverInput = document.createElement("input");
  localCoverInput.type = "file";
  localCoverInput.className = "field-input";
  localCoverInput.accept = "image/png,image/jpeg,image/webp,image/gif";
  localCoverGroup.appendChild(localCoverLbl);
  localCoverGroup.appendChild(localCoverInput);

  const localFooter = document.createElement("div");
  localFooter.className = "modal-footer";
  const submitLocalBtn = document.createElement("button");
  submitLocalBtn.type = "submit";
  submitLocalBtn.className = "primary-btn";
  submitLocalBtn.appendChild(icon("fileAudio", 15));
  submitLocalBtn.appendChild(document.createTextNode("Subir canción"));
  localFooter.appendChild(submitLocalBtn);

  localPane.appendChild(audioFileGroup);
  localPane.appendChild(localRow);
  localPane.appendChild(localCoverGroup);
  localPane.appendChild(localFooter);

  // --- Shared Sync / Whisper Toggle ---
  const syncLabel = document.createElement("label");
  syncLabel.className = "checkbox-row";
  const syncCheck = document.createElement("input");
  syncCheck.type = "checkbox";
  syncCheck.disabled = !appState.syncReady;
  const syncCopy = document.createElement("div");
  const syncTitle = document.createElement("div");
  syncTitle.className = "checkbox-title";
  syncTitle.textContent = "Sincronizar / transcribir audio con Whisper";
  const syncHint = document.createElement("div");
  syncHint.className = "checkbox-hint";
  syncHint.textContent = appState.syncReady
    ? `Motor activo: ${appState.syncProviderLabel || "Whisper"}.`
    : "Configura un motor Whisper en Ajustes para habilitarlo automáticamente.";
  syncCopy.appendChild(syncTitle);
  syncCopy.appendChild(syncHint);
  syncLabel.appendChild(syncCheck);
  syncLabel.appendChild(syncCopy);

  // --- Status box ---
  const statusBox = document.createElement("div");
  statusBox.className = "modal-status";
  statusBox.hidden = true;

  body.appendChild(searchPane);
  body.appendChild(urlPane);
  body.appendChild(localPane);
  body.appendChild(syncLabel);
  body.appendChild(statusBox);

  card.appendChild(header);
  card.appendChild(tabs);
  card.appendChild(body);
  backdrop.appendChild(card);

  modalRoot.innerHTML = "";
  modalRoot.appendChild(backdrop);

  function close() {
    if (searchTimer) clearTimeout(searchTimer);
    document.removeEventListener("keydown", onKeyDown);
    modalRoot.innerHTML = "";
    appState.modalOpen = false;
  }

  function onKeyDown(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  }
  document.addEventListener("keydown", onKeyDown);
  closeBtn.addEventListener("click", close);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  function switchTab(next) {
    activeTab = next;
    tabSearch.classList.toggle("is-active", next === "search");
    tabUrl.classList.toggle("is-active", next === "url");
    tabLocal.classList.toggle("is-active", next === "local");
    searchPane.hidden = next !== "search";
    urlPane.hidden = next !== "url";
    localPane.hidden = next !== "local";
    if (next === "search") queryInput.focus();
    else if (next === "url") urlInput.focus();
    else localArtistInp.focus();
  }

  tabSearch.addEventListener("click", () => switchTab("search"));
  tabUrl.addEventListener("click", () => switchTab("url"));
  tabLocal.addEventListener("click", () => switchTab("local"));

  urlInput.addEventListener("input", () => {
    const badge = detectSourceBadge(urlInput.value);
    sourcePill.hidden = !badge;
    sourcePill.textContent = badge;
    if (badge) sourcePill.classList.add("is-ok");
  });

  audioFileInput.addEventListener("change", () => {
    const file = audioFileInput.files?.[0];
    if (file && !localTitleInp.value.trim()) {
      localTitleInp.value = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
    }
  });

  function showStatus(msg, mode = "running", itemId = null) {
    statusBox.hidden = false;
    statusBox.className = "modal-status";
    if (mode === "error") statusBox.classList.add("is-error");
    if (mode === "done") statusBox.classList.add("is-done");
    statusBox.innerHTML = "";

    const txt = document.createElement("span");
    txt.textContent = msg;
    statusBox.appendChild(txt);

    if (mode === "done" && itemId) {
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "job-link";
      openBtn.textContent = "Abrir ahora →";
      openBtn.addEventListener("click", () => {
        close();
        navigateToItem(itemId);
      });
      statusBox.appendChild(openBtn);
    }
  }

  async function triggerGeniusImport(kind, payload) {
    try {
      showStatus("Enviando trabajo...", "running");
      const resp =
        kind === "album" ? await submitAddAlbum(payload) : await submitAddSong(payload);
      activeJobId = resp.jobId;
      showStatus("Procesando en segundo plano...", "running");
      if (onJobSubmitted) onJobSubmitted(resp.job);
    } catch (err) {
      showStatus(err.message || "Error al importar", "error");
    }
  }

  let searchSeq = 0;

  function formatDuration(sec) {
    if (typeof sec !== "number" || !isFinite(sec) || sec <= 0) return "";
    const m = Math.floor(sec / 60);
    const s = Math.round(sec % 60);
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  async function triggerMediaImport(hit) {
    try {
      showStatus("Enviando importación...", "running");
      const resp = await submitImportUrl({
        url: hit.url,
        artist: hit.artist || null,
        title: hit.title || null,
        syncAudio: syncCheck.checked,
        tryGenius: true,
        transcribeIfMissing: syncCheck.checked,
      });
      activeJobId = resp.jobId;
      showStatus("Importando en segundo plano...", "running");
      if (onJobSubmitted) onJobSubmitted(resp.job);
    } catch (err) {
      showStatus(err.message || "Error al importar", "error");
    }
  }

  function renderHit(hit) {
    const row = document.createElement("div");
    row.className = "search-hit";

    const cov = document.createElement("div");
    cov.className = "search-hit-cover";
    if (hit.coverUrl) {
      const img = document.createElement("img");
      img.src = hit.coverUrl;
      img.alt = hit.title;
      cov.appendChild(img);
    }

    const info = document.createElement("div");
    info.className = "search-hit-info";
    const title = document.createElement("div");
    title.className = "search-hit-title";
    title.textContent = hit.title;

    const meta = document.createElement("div");
    meta.className = "search-hit-meta";
    const badge = document.createElement("span");
    badge.className = "search-hit-type";
    const source = hit.source || "genius";
    if (source === "genius") {
      badge.textContent = hit.type === "album" ? "Álbum" : "Canción";
    } else {
      badge.textContent = source === "soundcloud" ? "SoundCloud" : "YouTube";
    }
    meta.appendChild(badge);
    const bits = [hit.artist];
    if (source === "genius" && hit.year) bits.push(hit.year);
    if (source !== "genius" && hit.duration) bits.push(formatDuration(hit.duration));
    meta.appendChild(document.createTextNode(bits.filter(Boolean).join(" · ")));

    info.appendChild(title);
    info.appendChild(meta);

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "search-hit-btn";
    addBtn.textContent = "Añadir";
    addBtn.addEventListener("click", () => {
      if (source === "genius") {
        triggerGeniusImport(hit.type, {
          url: hit.url,
          artist: hit.artist,
          title: hit.title,
          syncAudio: syncCheck.checked,
        });
      } else {
        triggerMediaImport(hit);
      }
    });

    row.appendChild(cov);
    row.appendChild(info);
    row.appendChild(addBtn);
    return row;
  }

  function renderGroup(title, list) {
    if (!list.length) return;
    if (title) {
      const heading = document.createElement("div");
      heading.className = "search-group-title";
      heading.textContent = `${title} · ${list.length}`;
      resultsBox.appendChild(heading);
    }
    list.forEach((hit) => resultsBox.appendChild(renderHit(hit)));
  }

  async function runSearch() {
    const q = queryInput.value.trim();
    const seq = ++searchSeq;
    if (!q) {
      resultsBox.innerHTML = "";
      resultsBox.appendChild(initialMsg);
      return;
    }
    const source = sourceSelect.value;
    kindSelect.style.display = source === "soundcloud" || source === "youtube" ? "none" : "";

    resultsBox.innerHTML = "";
    const loading = document.createElement("div");
    loading.style.color = "var(--muted)";
    loading.style.fontSize = "0.86rem";
    loading.textContent =
      source === "genius"
        ? "Buscando en Genius..."
        : source === "soundcloud"
          ? "Buscando en SoundCloud..."
          : source === "youtube"
            ? "Buscando en YouTube..."
            : "Buscando en Genius y SoundCloud...";
    resultsBox.appendChild(loading);

    let geniusHits = [];
    let mediaHits = [];
    let mediaSource = "soundcloud";
    let errorMsg = "";
    try {
      if (source === "genius") {
        const data = await searchGenius(q, searchFilter);
        geniusHits = (data.results || []).map((h) => ({ ...h, source: "genius" }));
      } else if (source === "soundcloud" || source === "youtube") {
        mediaSource = source;
        const data = await searchMedia(q, source, 20);
        mediaHits = data.results || [];
      } else {
        const [geniusRes, scRes] = await Promise.allSettled([
          searchGenius(q, searchFilter),
          searchMedia(q, "soundcloud", 20),
        ]);
        if (geniusRes.status === "fulfilled") {
          geniusHits = (geniusRes.value.results || []).map((h) => ({
            ...h,
            source: "genius",
          }));
        }
        if (scRes.status === "fulfilled") {
          mediaHits = scRes.value.results || [];
        } else if (geniusRes.status !== "fulfilled") {
          errorMsg = scRes.reason?.message || "Error al buscar";
        }
      }
    } catch (err) {
      errorMsg = err.message || "Error al buscar";
    }

    if (seq !== searchSeq) return;

    resultsBox.innerHTML = "";
    if (geniusHits.length === 0 && mediaHits.length === 0) {
      const none = document.createElement("div");
      none.style.color = errorMsg ? "#f39a90" : "var(--muted)";
      none.style.fontSize = "0.86rem";
      none.textContent = errorMsg
        ? `Error al buscar: ${errorMsg}`
        : "Sin resultados. Prueba otra fuente (SoundCloud/YouTube) o pega la URL en Streaming.";
      resultsBox.appendChild(none);
      return;
    }
    const grouped = source === "all";
    renderGroup(grouped ? (mediaSource === "youtube" ? "YouTube" : "SoundCloud") : "", mediaHits);
    renderGroup(grouped ? "Genius" : "", geniusHits);
  }

  function scheduleSearch() {
    if (searchTimer) clearTimeout(searchTimer);
    const source = sourceSelect.value;
    const delay = source === "genius" ? 320 : 650;
    const q = queryInput.value.trim();
    if (q.length < 2) {
      resultsBox.innerHTML = "";
      resultsBox.appendChild(initialMsg);
      return;
    }
    searchTimer = setTimeout(runSearch, delay);
  }

  queryInput.addEventListener("input", scheduleSearch);
  sourceSelect.addEventListener("change", () => {
    kindSelect.style.display =
      sourceSelect.value === "soundcloud" || sourceSelect.value === "youtube" ? "none" : "";
    if (queryInput.value.trim()) runSearch();
  });
  kindSelect.addEventListener("change", () => {
    searchFilter = kindSelect.value;
    if (queryInput.value.trim()) runSearch();
  });

  urlPane.addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = urlInput.value.trim();
    const artist = artistInput.value.trim() || null;
    const title = titleInput.value.trim() || null;

    if (url) {
      try {
        showStatus("Enviando importación...", "running");
        const resp = await submitImportUrl({
          url,
          artist,
          title,
          syncAudio: syncCheck.checked,
          tryGenius: tryGeniusCheck.checked,
          transcribeIfMissing: syncCheck.checked,
        });
        activeJobId = resp.jobId;
        showStatus("Importando en segundo plano...", "running");
        if (onJobSubmitted) onJobSubmitted(resp.job);
      } catch (err) {
        showStatus(err.message || "Error al importar URL", "error");
      }
      return;
    }

    triggerGeniusImport(manualType.value, {
      artist,
      title,
      syncAudio: syncCheck.checked,
    });
  });

  localPane.addEventListener("submit", async (e) => {
    e.preventDefault();
    const audioFile = audioFileInput.files?.[0];
    if (!audioFile) return;

    submitLocalBtn.disabled = true;
    showStatus("Subiendo y procesando audio...", "running");
    try {
      const form = new FormData();
      form.append("audio", audioFile);
      form.append("artist", localArtistInp.value.trim());
      form.append("title", localTitleInp.value.trim());
      form.append("transcribe", syncCheck.checked ? "true" : "false");
      const covFile = localCoverInput.files?.[0];
      if (covFile) {
        form.append("cover", covFile);
      }
      const res = await uploadLocalAudio(form);
      if (res.jobId) {
        activeJobId = res.jobId;
        showStatus("Audio subido; transcribiendo con Whisper...", "running");
        if (onJobSubmitted) onJobSubmitted(res.job);
      } else if (res.item?.id) {
        if (onJobSubmitted) onJobSubmitted(null);
        showStatus(`Listo: ${res.item.title}`, "done", res.item.id);
      }
    } catch (err) {
      showStatus(err.message || "Error al subir audio", "error");
    } finally {
      submitLocalBtn.disabled = false;
    }
  });

  queryInput.focus();

  return {
    updateFromJobs(jobs) {
      if (!activeJobId) return;
      const job = jobs.find((j) => j.id === activeJobId);
      if (!job) return;
      if (job.status === "done") {
        showStatus(`Listo: ${job.label}`, "done", job.itemId);
      } else if (job.status === "error") {
        showStatus(`Error: ${job.error || job.detail}`, "error");
      } else {
        showStatus(`${job.label} — ${job.detail}`, "running");
      }
    },
    close,
  };
}
