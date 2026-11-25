import { searchGenius, submitAddAlbum, submitAddSong } from "./api.js";
import { icon } from "./icons.js";
import { appState, navigateToItem } from "./state.js";

export function openAddModal(modalRoot, { onJobSubmitted }) {
  appState.modalOpen = true;
  let activeTab = "search"; // "search" | "manual"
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
  tabSearch.textContent = "Buscar en Genius";
  const tabManual = document.createElement("button");
  tabManual.type = "button";
  tabManual.className = "modal-tab";
  tabManual.textContent = "URL o Manual";
  tabs.appendChild(tabSearch);
  tabs.appendChild(tabManual);

  const body = document.createElement("div");
  body.className = "modal-body";

  // --- Tab 1: Search ---
  const searchPane = document.createElement("div");
  searchPane.className = "field-group";
  searchPane.style.gap = "12px";

  const searchBarRow = document.createElement("div");
  searchBarRow.className = "search-bar-row";

  const queryInput = document.createElement("input");
  queryInput.type = "search";
  queryInput.className = "field-input";
  queryInput.placeholder = "Ej: Rosalía Motomami, C. Tangana, Bad Bunny...";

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
  searchBarRow.appendChild(kindSelect);

  const resultsBox = document.createElement("div");
  resultsBox.className = "search-results";
  const initialMsg = document.createElement("div");
  initialMsg.style.color = "var(--muted)";
  initialMsg.style.fontSize = "0.86rem";
  initialMsg.textContent = "Escribe para buscar álbumes o canciones en Genius.";
  resultsBox.appendChild(initialMsg);

  searchPane.appendChild(searchBarRow);
  searchPane.appendChild(resultsBox);

  // --- Tab 2: Manual / URL ---
  const manualPane = document.createElement("form");
  manualPane.className = "field-group";
  manualPane.style.gap = "12px";
  manualPane.hidden = true;

  const urlGroup = document.createElement("div");
  urlGroup.className = "field-group";
  const urlLbl = document.createElement("label");
  urlLbl.className = "field-label";
  urlLbl.textContent = "URL de Genius (opcional si rellenas artista y título)";
  const urlInput = document.createElement("input");
  urlInput.type = "url";
  urlInput.className = "field-input";
  urlInput.placeholder = "https://genius.com/albums/... o https://genius.com/...-lyrics";
  urlGroup.appendChild(urlLbl);
  urlGroup.appendChild(urlInput);

  const rowFields = document.createElement("div");
  rowFields.className = "field-row";

  const typeGroup = document.createElement("div");
  typeGroup.className = "field-group";
  const typeLbl = document.createElement("label");
  typeLbl.className = "field-label";
  typeLbl.textContent = "Tipo";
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
  artistLbl.textContent = "Artista";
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
  titleLbl.textContent = "Título";
  const titleInput = document.createElement("input");
  titleInput.type = "text";
  titleInput.className = "field-input";
  titleInput.placeholder = "Ej: Ángel Mercado";
  titleGroup.appendChild(titleLbl);
  titleGroup.appendChild(titleInput);

  const ytGroup = document.createElement("div");
  ytGroup.className = "field-group";
  ytGroup.hidden = true;
  const ytLbl = document.createElement("label");
  ytLbl.className = "field-label";
  ytLbl.textContent = "URL de YouTube (opcional, solo canción)";
  const ytInput = document.createElement("input");
  ytInput.type = "url";
  ytInput.className = "field-input";
  ytInput.placeholder = "https://www.youtube.com/watch?v=...";
  ytGroup.appendChild(ytLbl);
  ytGroup.appendChild(ytInput);

  const manualFooter = document.createElement("div");
  manualFooter.className = "modal-footer";
  const submitManualBtn = document.createElement("button");
  submitManualBtn.type = "submit";
  submitManualBtn.className = "primary-btn";
  submitManualBtn.textContent = "Importar";
  manualFooter.appendChild(submitManualBtn);

  manualPane.appendChild(urlGroup);
  manualPane.appendChild(rowFields);
  manualPane.appendChild(titleGroup);
  manualPane.appendChild(ytGroup);
  manualPane.appendChild(manualFooter);

  // --- Shared Sync Toggle ---
  const syncLabel = document.createElement("label");
  syncLabel.className = "checkbox-row";
  const syncCheck = document.createElement("input");
  syncCheck.type = "checkbox";
  syncCheck.disabled = !appState.syncReady;
  const syncCopy = document.createElement("div");
  const syncTitle = document.createElement("div");
  syncTitle.className = "checkbox-title";
  syncTitle.textContent = "Descargar audio y sincronizar con Whisper";
  const syncHint = document.createElement("div");
  syncHint.className = "checkbox-hint";
  syncHint.textContent = appState.syncReady
    ? `Motor activo: ${appState.syncProviderLabel || "Whisper"}. Si se desmarca, solo guarda portada y letras.`
    : "Configura un motor Whisper en Ajustes para habilitar la sincronización automática.";
  syncCopy.appendChild(syncTitle);
  syncCopy.appendChild(syncHint);
  syncLabel.appendChild(syncCheck);
  syncLabel.appendChild(syncCopy);

  // --- Status box ---
  const statusBox = document.createElement("div");
  statusBox.className = "modal-status";
  statusBox.hidden = true;

  body.appendChild(searchPane);
  body.appendChild(manualPane);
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
    tabManual.classList.toggle("is-active", next === "manual");
    searchPane.hidden = next !== "search";
    manualPane.hidden = next !== "manual";
    if (next === "search") {
      queryInput.focus();
    } else {
      urlInput.focus();
    }
  }

  tabSearch.addEventListener("click", () => switchTab("search"));
  tabManual.addEventListener("click", () => switchTab("manual"));

  urlInput.addEventListener("input", () => {
    const val = urlInput.value.toLowerCase();
    if (val.includes("genius.com/albums/")) {
      manualType.value = "album";
    } else if (val.includes("genius.com/") && val.includes("-lyrics")) {
      manualType.value = "song";
    }
    ytGroup.hidden = manualType.value !== "song";
  });

  manualType.addEventListener("change", () => {
    ytGroup.hidden = manualType.value !== "song";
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

  async function triggerImport(kind, payload) {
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

  async function runSearch() {
    const q = queryInput.value.trim();
    if (!q) {
      resultsBox.innerHTML = "";
      resultsBox.appendChild(initialMsg);
      return;
    }
    resultsBox.innerHTML = "";
    const loading = document.createElement("div");
    loading.style.color = "var(--muted)";
    loading.style.fontSize = "0.86rem";
    loading.textContent = "Buscando en Genius...";
    resultsBox.appendChild(loading);

    try {
      const data = await searchGenius(q, searchFilter);
      const hits = data.results || [];
      resultsBox.innerHTML = "";
      if (hits.length === 0) {
        const none = document.createElement("div");
        none.style.color = "var(--muted)";
        none.style.fontSize = "0.86rem";
        none.textContent = "Sin resultados en Genius. Prueba la pestaña URL o Manual.";
        resultsBox.appendChild(none);
        return;
      }

      hits.forEach((hit) => {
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
        badge.textContent = hit.type === "album" ? "Álbum" : "Canción";
        meta.appendChild(badge);
        meta.appendChild(
          document.createTextNode(hit.year ? `${hit.artist} · ${hit.year}` : hit.artist)
        );

        info.appendChild(title);
        info.appendChild(meta);

        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "search-hit-btn";
        addBtn.textContent = "Añadir";
        addBtn.addEventListener("click", () => {
          triggerImport(hit.type, {
            url: hit.url,
            artist: hit.artist,
            title: hit.title,
            syncAudio: syncCheck.checked,
          });
        });

        row.appendChild(cov);
        row.appendChild(info);
        row.appendChild(addBtn);
        resultsBox.appendChild(row);
      });
    } catch (err) {
      resultsBox.innerHTML = "";
      const errEl = document.createElement("div");
      errEl.style.color = "#f39a90";
      errEl.style.fontSize = "0.86rem";
      errEl.textContent = `Error al buscar: ${err.message}`;
      resultsBox.appendChild(errEl);
    }
  }

  queryInput.addEventListener("input", () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 320);
  });

  kindSelect.addEventListener("change", () => {
    searchFilter = kindSelect.value;
    if (queryInput.value.trim()) runSearch();
  });

  manualPane.addEventListener("submit", (e) => {
    e.preventDefault();
    const url = urlInput.value.trim() || null;
    const artist = artistInput.value.trim() || null;
    const title = titleInput.value.trim() || null;
    const kind = manualType.value;
    const payload = {
      url,
      artist,
      title,
      syncAudio: syncCheck.checked,
    };
    if (kind === "song" && ytInput.value.trim()) {
      payload.youtubeUrl = ytInput.value.trim();
    }
    triggerImport(kind, payload);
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
