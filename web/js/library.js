import { icon } from "./icons.js";
import { appState, createCoverElement, navigateToEditor, navigateToItem } from "./state.js";

function createJobRow(job) {
  const row = document.createElement("div");
  row.className = "job-row";
  if (job.status === "done") row.classList.add("is-done");
  if (job.status === "error") row.classList.add("is-error");

  const info = document.createElement("div");
  info.className = "job-row-info";

  const label = document.createElement("span");
  label.className = "job-row-label";
  label.textContent = job.label || "Trabajo";

  const detail = document.createElement("span");
  detail.className = "job-row-detail";
  detail.textContent = job.detail || job.status;

  info.appendChild(label);
  info.appendChild(detail);
  row.appendChild(info);

  const actions = document.createElement("div");
  actions.className = "job-row-actions";
  if (job.status === "done" && job.itemId) {
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "job-link";
    openBtn.textContent = "Abrir";
    openBtn.addEventListener("click", () => navigateToItem(job.itemId));
    actions.appendChild(openBtn);
  }
  row.appendChild(actions);
  return row;
}

export function mountLibrary(container, callbacks) {
  const { onOpenAddModal, onOpenSettingsModal, onSyncItem, onDeleteItem } = callbacks;

  const shell = document.createElement("div");
  shell.className = "library-shell";

  const header = document.createElement("header");
  header.className = "library-header";

  const titleGroup = document.createElement("div");
  titleGroup.className = "library-title-group";
  const kicker = document.createElement("span");
  kicker.className = "library-kicker";
  kicker.textContent = "Fonoteca · Letras y Audio";
  const h1 = document.createElement("h1");
  h1.className = "library-title";
  h1.textContent = "Biblioteca";
  titleGroup.appendChild(kicker);
  titleGroup.appendChild(h1);

  const headerActions = document.createElement("div");
  headerActions.className = "library-header-actions";

  const settingsBtn = document.createElement("button");
  settingsBtn.type = "button";
  settingsBtn.className = "icon-ghost-btn";
  settingsBtn.title = "Configuración";
  settingsBtn.setAttribute("aria-label", "Configuración");
  settingsBtn.appendChild(icon("settings", 18));
  settingsBtn.addEventListener("click", () => {
    if (onOpenSettingsModal) onOpenSettingsModal();
  });

  const addBtn = document.createElement("button");
  addBtn.type = "button";
  addBtn.className = "primary-btn";
  addBtn.appendChild(icon("plus", 16));
  addBtn.appendChild(document.createTextNode("Añadir"));
  addBtn.addEventListener("click", () => onOpenAddModal());

  headerActions.appendChild(settingsBtn);
  headerActions.appendChild(addBtn);

  header.appendChild(titleGroup);
  header.appendChild(headerActions);

  const toolbar = document.createElement("div");
  toolbar.className = "library-toolbar";

  const controls = document.createElement("div");
  controls.className = "library-controls";

  const searchPill = document.createElement("div");
  searchPill.className = "search-pill";
  const searchIcon = icon("search", 15);
  searchIcon.classList.add("search-pill-icon");
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.className = "library-search";
  searchInput.placeholder = "Filtrar artista o título...";
  searchInput.value = appState.searchQuery;
  searchPill.appendChild(searchIcon);
  searchPill.appendChild(searchInput);

  const pills = document.createElement("div");
  pills.className = "filter-pills";
  const filterDefs = [
    { key: "all", label: "Todo" },
    { key: "album", label: "Álbumes" },
    { key: "song", label: "Canciones" },
  ];
  const pillEls = {};
  filterDefs.forEach(({ key, label }) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "filter-pill";
    btn.textContent = label;
    btn.addEventListener("click", () => {
      appState.filterType = key;
      updatePills();
      renderGrid();
    });
    pillEls[key] = btn;
    pills.appendChild(btn);
  });

  controls.appendChild(searchPill);
  controls.appendChild(pills);

  const jobsBanner = document.createElement("div");
  jobsBanner.className = "jobs-banner";

  const metaRow = document.createElement("div");
  metaRow.className = "library-meta-row";
  metaRow.style.padding = "0";
  const countLabel = document.createElement("span");
  const hintLabel = document.createElement("span");
  metaRow.style.gap = "14px";
  metaRow.appendChild(countLabel);
  metaRow.appendChild(hintLabel);

  toolbar.appendChild(controls);
  toolbar.appendChild(metaRow);

  const gridWrap = document.createElement("div");
  gridWrap.style.marginTop = "20px";

  shell.appendChild(header);
  shell.appendChild(jobsBanner);
  shell.appendChild(toolbar);
  shell.appendChild(gridWrap);

  container.innerHTML = "";
  container.appendChild(shell);

  searchInput.addEventListener("input", () => {
    appState.searchQuery = searchInput.value;
    renderGrid();
  });

  function updatePills() {
    Object.entries(pillEls).forEach(([key, el]) => {
      el.classList.toggle("is-active", appState.filterType === key);
    });
  }

  function renderJobs() {
    jobsBanner.innerHTML = "";
    const relevant = (appState.jobs || []).filter(
      (j) => j.status === "queued" || j.status === "running" || j.status === "error"
    );
    jobsBanner.hidden = relevant.length === 0;
    relevant.slice(0, 3).forEach((job) => {
      jobsBanner.appendChild(createJobRow(job));
    });
  }

  function renderGrid() {
    const q = appState.searchQuery.trim().toLowerCase();
    const filtered = appState.items.filter((item) => {
      if (appState.filterType !== "all" && item.type !== appState.filterType) {
        return false;
      }
      if (!q) return true;
      return (
        (item.title || "").toLowerCase().includes(q) ||
        (item.artist || "").toLowerCase().includes(q)
      );
    });

    const albumsCount = appState.items.filter((i) => i.type === "album").length;
    const songsCount = appState.items.filter((i) => i.type === "song").length;
    countLabel.textContent = `${filtered.length} mostrados · ${albumsCount} álbumes · ${songsCount} canciones`;
    hintLabel.textContent = appState.syncProviderLabel
      ? `Motor: ${appState.syncProviderLabel}`
      : "Genius · Portadas Streaming";

    gridWrap.innerHTML = "";

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      const h2 = document.createElement("h2");
      h2.textContent = appState.items.length === 0 ? "Tu biblioteca está vacía" : "Sin coincidencias";
      const p = document.createElement("p");
      p.textContent =
        appState.items.length === 0
          ? "Añade cualquier álbum o canción desde Genius para empezar."
          : "Prueba otro filtro o añade un nuevo disco o canción.";
      const cta = document.createElement("button");
      cta.type = "button";
      cta.className = "primary-btn";
      cta.appendChild(icon("plus", 16));
      cta.appendChild(document.createTextNode("Añadir desde Genius"));
      cta.addEventListener("click", () => onOpenAddModal());
      empty.appendChild(h2);
      empty.appendChild(p);
      empty.appendChild(cta);
      gridWrap.appendChild(empty);
      return;
    }

    const grid = document.createElement("div");
    grid.className = "library-grid";

    filtered.forEach((item) => {
      const card = document.createElement("article");
      card.className = "media-card";

      const coverFrame = document.createElement("div");
      coverFrame.className = "media-cover-frame";

      const coverWrap = document.createElement("div");
      coverWrap.className = "media-cover-wrap";
      const coverNode = createCoverElement(item);
      if (coverNode.tagName === "IMG") {
        coverNode.className = "media-cover-img";
      }
      coverWrap.appendChild(coverNode);

      const typeBadge = document.createElement("span");
      typeBadge.className = "media-badge media-badge--type";
      typeBadge.textContent =
        item.type === "album" ? `Álbum · ${item.trackCount}` : "Canción";
      coverWrap.appendChild(typeBadge);

      const syncBadge = document.createElement("span");
      syncBadge.className = "media-badge media-badge--sync";
      if (item.trackCount > 0 && item.syncedTrackCount === item.trackCount) {
        syncBadge.classList.add("is-full");
        syncBadge.textContent = item.type === "album" ? `${item.syncedTrackCount}/${item.trackCount} Sync` : "Sync";
      } else if (item.syncedTrackCount > 0) {
        syncBadge.classList.add("is-partial");
        syncBadge.textContent = `${item.syncedTrackCount}/${item.trackCount} Sync`;
      } else {
        syncBadge.textContent = "Solo letra";
      }
      coverWrap.appendChild(syncBadge);

      const playFab = document.createElement("span");
      playFab.className = "media-play-fab";
      playFab.appendChild(icon("playFilled", 16));
      coverWrap.appendChild(playFab);

      coverWrap.addEventListener("click", () => navigateToItem(item.id));
      coverFrame.appendChild(coverWrap);

      const body = document.createElement("div");
      body.className = "media-body";

      const info = document.createElement("div");
      info.className = "media-info";
      info.addEventListener("click", () => navigateToItem(item.id));

      const titleEl = document.createElement("h3");
      titleEl.className = "media-title";
      titleEl.textContent = item.title;
      titleEl.title = item.title;

      const artistEl = document.createElement("div");
      artistEl.className = "media-artist";
      artistEl.textContent = item.year ? `${item.artist} · ${item.year}` : item.artist;

      info.appendChild(titleEl);
      info.appendChild(artistEl);

      const actions = document.createElement("div");
      actions.className = "media-actions";

      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "card-action-btn is-accent";
      openBtn.appendChild(icon("play", 13));
      openBtn.appendChild(document.createTextNode("Abrir"));
      openBtn.addEventListener("click", () => navigateToItem(item.id));
      actions.appendChild(openBtn);

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "card-action-btn";
      editBtn.title = "Editar portada, detalles y letra";
      editBtn.appendChild(icon("edit", 13));
      editBtn.addEventListener("click", () => navigateToEditor(item.id));
      actions.appendChild(editBtn);

      if (appState.syncReady && item.syncedTrackCount < item.trackCount) {
        const syncBtn = document.createElement("button");
        syncBtn.type = "button";
        syncBtn.className = "card-action-btn";
        syncBtn.appendChild(icon("sparkles", 13));
        syncBtn.appendChild(document.createTextNode("Sync"));
        syncBtn.addEventListener("click", () => onSyncItem(item));
        actions.appendChild(syncBtn);
      }

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "card-action-btn is-danger";
      delBtn.title = "Eliminar de la biblioteca";
      delBtn.appendChild(icon("trash", 14));
      delBtn.addEventListener("click", () => onDeleteItem(item));
      actions.appendChild(delBtn);

      body.appendChild(info);
      body.appendChild(actions);

      card.appendChild(coverFrame);
      card.appendChild(body);
      grid.appendChild(card);
    });

    gridWrap.appendChild(grid);
  }

  updatePills();
  renderJobs();
  renderGrid();

  return {
    refresh() {
      renderJobs();
      renderGrid();
    },
    unmount() {},
  };
}
