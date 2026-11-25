import {
  deleteItem,
  deleteItemCover,
  deleteTrack,
  deleteTrackAudio,
  fetchItem,
  fetchTrackDiff,
  refreshItemCover,
  refreshTrackGenius,
  revertTrackToGenius,
  updateItemMetadata,
  updateTrackLyrics,
  uploadItemCover,
} from "./api.js";
import { icon } from "./icons.js";
import {
  createCoverElement,
  navigateToItem,
  navigateToLibrary,
  navigateToTranscribe,
} from "./state.js";

function pad2(n) {
  return String(n).padStart(2, "0");
}

export function mountEditor(container, itemId, initialTrackNumber, { onBack, onItemChanged }) {
  let item = null;
  let activeTab = "details"; // "details" | "lyrics" | "diff"
  let selectedTrackNum = initialTrackNumber || 1;
  let diffPayload = null;
  let feedbackTimer = null;

  const shell = document.createElement("div");
  shell.className = "editor-shell";

  const topbar = document.createElement("header");
  topbar.className = "editor-topbar";

  const topLeft = document.createElement("div");
  topLeft.className = "editor-top-left";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "back-lib-btn";
  backBtn.appendChild(icon("arrowLeft", 15));
  backBtn.appendChild(document.createTextNode("Volver"));
  backBtn.addEventListener("click", () => {
    if (onBack) onBack(itemId);
  });

  const titleGroup = document.createElement("div");
  titleGroup.className = "editor-title-group";
  const kicker = document.createElement("span");
  kicker.className = "editor-kicker";
  kicker.textContent = "Editor";
  const heading = document.createElement("h1");
  heading.className = "editor-title";
  heading.textContent = "Cargando...";
  titleGroup.appendChild(kicker);
  titleGroup.appendChild(heading);

  topLeft.appendChild(backBtn);
  topLeft.appendChild(titleGroup);

  const rightBar = document.createElement("div");
  rightBar.className = "editor-btn-group";

  const savedPill = document.createElement("span");
  savedPill.className = "settings-save-pill";
  savedPill.hidden = true;
  savedPill.textContent = "Guardado";

  const studioBtn = document.createElement("button");
  studioBtn.type = "button";
  studioBtn.className = "secondary-btn";
  studioBtn.appendChild(icon("mic", 14));
  studioBtn.appendChild(document.createTextNode("Estudio de transcripción"));
  studioBtn.addEventListener("click", () => navigateToTranscribe(itemId, selectedTrackNum));

  const openPlayerBtn = document.createElement("button");
  openPlayerBtn.type = "button";
  openPlayerBtn.className = "secondary-btn";
  openPlayerBtn.appendChild(icon("play", 14));
  openPlayerBtn.appendChild(document.createTextNode("Abrir reproductor"));
  openPlayerBtn.addEventListener("click", () => navigateToItem(itemId, selectedTrackNum));

  rightBar.appendChild(savedPill);
  rightBar.appendChild(studioBtn);
  rightBar.appendChild(openPlayerBtn);

  topbar.appendChild(topLeft);
  topbar.appendChild(rightBar);

  const tabsRow = document.createElement("div");
  tabsRow.className = "editor-tabs";
  const tabDefs = [
    ["details", "Detalles y portada", "disc"],
    ["lyrics", "Editar letra", "edit"],
    ["diff", "Comparar con Genius", "gitCompare"],
  ];
  const tabBtns = {};
  tabDefs.forEach(([key, lbl, ic]) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "editor-tab-btn" + (key === activeTab ? " is-active" : "");
    btn.appendChild(icon(ic, 15));
    btn.appendChild(document.createTextNode(lbl));
    btn.addEventListener("click", () => switchTab(key));
    tabBtns[key] = btn;
    tabsRow.appendChild(btn);
  });

  const body = document.createElement("div");
  const loadingCard = document.createElement("div");
  loadingCard.className = "editor-card";
  loadingCard.style.color = "var(--muted)";
  loadingCard.textContent = "Cargando datos...";
  body.appendChild(loadingCard);

  shell.appendChild(topbar);
  shell.appendChild(tabsRow);
  shell.appendChild(body);

  container.innerHTML = "";
  container.appendChild(shell);

  function showSaved(msg = "Guardado") {
    savedPill.textContent = msg;
    savedPill.hidden = false;
    if (feedbackTimer) clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => {
      savedPill.hidden = true;
    }, 2600);
  }

  function currentTrack() {
    const tracks = item?.tracks || [];
    return tracks.find((t) => t.number === selectedTrackNum) || tracks[0] || null;
  }

  function switchTab(next) {
    activeTab = next;
    Object.entries(tabBtns).forEach(([k, btn]) => {
      btn.classList.toggle("is-active", k === next);
    });
    renderActiveTab();
  }

  function renderDetailsTab() {
    const card = document.createElement("section");
    card.className = "editor-card";

    const grid = document.createElement("div");
    grid.className = "editor-meta-grid";

    // Left: Cover upload & refresh
    const coverBox = document.createElement("div");
    coverBox.className = "cover-editor-box";

    const dropzone = document.createElement("div");
    dropzone.className = "cover-dropzone";
    dropzone.title = "Haz clic o arrastra una imagen para cambiar la portada";
    dropzone.appendChild(createCoverElement(item));

    const overlay = document.createElement("div");
    overlay.className = "cover-dropzone-overlay";
    overlay.appendChild(icon("upload", 22));
    const ovTxt = document.createElement("span");
    ovTxt.textContent = "Subir portada";
    overlay.appendChild(ovTxt);
    dropzone.appendChild(overlay);

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/png,image/jpeg,image/webp,image/gif";
    fileInput.hidden = true;

    const coverStatus = document.createElement("div");
    coverStatus.style.fontSize = "0.8rem";
    coverStatus.style.color = "var(--muted)";

    async function handleFileUpload(file) {
      if (!file) return;
      coverStatus.style.color = "var(--muted)";
      coverStatus.textContent = "Subiendo imagen...";
      try {
        item = await uploadItemCover(item.id, file);
        showSaved("Portada actualizada");
        if (onItemChanged) await onItemChanged(item);
        renderActiveTab();
      } catch (err) {
        coverStatus.style.color = "#f39a90";
        coverStatus.textContent = err.message;
      }
    }

    dropzone.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => {
      if (fileInput.files && fileInput.files[0]) {
        handleFileUpload(fileInput.files[0]);
      }
    });
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("is-dragover");
    });
    dropzone.addEventListener("dragleave", () => {
      dropzone.classList.remove("is-dragover");
    });
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("is-dragover");
      const file = e.dataTransfer?.files?.[0];
      if (file) handleFileUpload(file);
    });

    const coverActions = document.createElement("div");
    coverActions.className = "cover-actions-col";

    const uploadBtn = document.createElement("button");
    uploadBtn.type = "button";
    uploadBtn.className = "secondary-btn";
    uploadBtn.appendChild(icon("upload", 14));
    uploadBtn.appendChild(document.createTextNode("Elegir imagen propia"));
    uploadBtn.addEventListener("click", () => fileInput.click());

    const refreshStreamBtn = document.createElement("button");
    refreshStreamBtn.type = "button";
    refreshStreamBtn.className = "secondary-btn";
    refreshStreamBtn.appendChild(icon("refreshCw", 14));
    refreshStreamBtn.appendChild(document.createTextNode("Buscar en Spotify / Deezer"));
    refreshStreamBtn.addEventListener("click", async () => {
      refreshStreamBtn.disabled = true;
      coverStatus.style.color = "var(--muted)";
      coverStatus.textContent = "Buscando carátula HD...";
      try {
        item = await refreshItemCover(item.id, "auto");
        showSaved("Carátula actualizada");
        if (onItemChanged) await onItemChanged(item);
        renderActiveTab();
      } catch (err) {
        coverStatus.style.color = "#f39a90";
        coverStatus.textContent = err.message;
      } finally {
        refreshStreamBtn.disabled = false;
      }
    });

    coverActions.appendChild(uploadBtn);
    coverActions.appendChild(refreshStreamBtn);

    if (item.coverSrc) {
      const removeCoverBtn = document.createElement("button");
      removeCoverBtn.type = "button";
      removeCoverBtn.className = "secondary-btn";
      removeCoverBtn.appendChild(icon("trash", 14));
      removeCoverBtn.appendChild(document.createTextNode("Quitar portada"));
      removeCoverBtn.addEventListener("click", async () => {
        if (!window.confirm("¿Quitar la portada actual?")) return;
        removeCoverBtn.disabled = true;
        try {
          item = await deleteItemCover(item.id);
          showSaved("Portada eliminada");
          if (onItemChanged) await onItemChanged(item);
          renderActiveTab();
        } catch (err) {
          coverStatus.style.color = "#f39a90";
          coverStatus.textContent = err.message;
        } finally {
          removeCoverBtn.disabled = false;
        }
      });
      coverActions.appendChild(removeCoverBtn);
    }

    coverBox.appendChild(dropzone);
    coverBox.appendChild(fileInput);
    coverBox.appendChild(coverActions);
    coverBox.appendChild(coverStatus);

    // Right: Metadata & Track titles
    const fieldsCol = document.createElement("div");
    fieldsCol.className = "field-group";
    fieldsCol.style.gap = "14px";

    const artistInput = document.createElement("input");
    artistInput.type = "text";
    artistInput.className = "field-input";
    artistInput.value = item.artist || "";

    const titleInput = document.createElement("input");
    titleInput.type = "text";
    titleInput.className = "field-input";
    titleInput.value = item.title || "";

    const yearInput = document.createElement("input");
    yearInput.type = "text";
    yearInput.className = "field-input";
    yearInput.value = item.year || "";
    yearInput.placeholder = "Ej: 2025";

    const mkField = (lblText, input) => {
      const g = document.createElement("div");
      g.className = "field-group";
      const l = document.createElement("label");
      l.className = "field-label";
      l.textContent = lblText;
      g.appendChild(l);
      g.appendChild(input);
      return g;
    };

    const row = document.createElement("div");
    row.className = "field-row";
    row.appendChild(mkField("Artista", artistInput));
    row.appendChild(mkField("Año", yearInput));

    fieldsCol.appendChild(mkField("Título", titleInput));
    fieldsCol.appendChild(row);

    const trackInputs = [];
    if ((item.tracks || []).length > 0) {
      const tracksGroup = document.createElement("div");
      tracksGroup.className = "field-group";
      const tl = document.createElement("label");
      tl.className = "field-label";
      tl.textContent = item.type === "album" ? "Pistas del álbum" : "Pista y audio";
      tracksGroup.appendChild(tl);

      const list = document.createElement("div");
      list.className = "track-titles-list";
      item.tracks.forEach((t) => {
        const tRow = document.createElement("div");
        tRow.className = "track-title-row";
        const num = document.createElement("span");
        num.className = "track-title-num";
        num.textContent = pad2(t.number);
        const inp = document.createElement("input");
        inp.type = "text";
        inp.className = "field-input";
        inp.value = t.title || "";
        trackInputs.push({ number: t.number, input: inp });

        const rowActions = document.createElement("div");
        rowActions.className = "track-row-actions";

        if (t.audioSrc) {
          const delAudioBtn = document.createElement("button");
          delAudioBtn.type = "button";
          delAudioBtn.className = "track-mini-btn";
          delAudioBtn.title = "Eliminar audio y marcas de tiempo de esta pista";
          delAudioBtn.appendChild(icon("volumeX", 14));
          delAudioBtn.addEventListener("click", async () => {
            if (!window.confirm(`¿Eliminar el audio descargado de "${t.title}"? Se conservará la letra.`)) return;
            try {
              item = await deleteTrackAudio(item.id, t.number);
              showSaved("Audio de pista eliminado");
              if (onItemChanged) await onItemChanged(item);
              renderActiveTab();
            } catch (err) {
              errMsg.hidden = false;
              errMsg.textContent = err.message;
            }
          });
          rowActions.appendChild(delAudioBtn);
        }

        if (item.tracks.length > 1) {
          const delTrackBtn = document.createElement("button");
          delTrackBtn.type = "button";
          delTrackBtn.className = "track-mini-btn is-danger";
          delTrackBtn.title = "Eliminar pista del álbum";
          delTrackBtn.appendChild(icon("trash", 14));
          delTrackBtn.addEventListener("click", async () => {
            if (!window.confirm(`¿Eliminar definitivamente la pista "${t.title}" del álbum?`)) return;
            try {
              item = await deleteTrack(item.id, t.number);
              if (selectedTrackNum > item.tracks.length) {
                selectedTrackNum = Math.max(1, item.tracks.length);
              }
              showSaved("Pista eliminada");
              if (onItemChanged) await onItemChanged(item);
              renderActiveTab();
            } catch (err) {
              errMsg.hidden = false;
              errMsg.textContent = err.message;
            }
          });
          rowActions.appendChild(delTrackBtn);
        }

        tRow.appendChild(num);
        tRow.appendChild(inp);
        tRow.appendChild(rowActions);
        list.appendChild(tRow);
      });
      tracksGroup.appendChild(list);
      fieldsCol.appendChild(tracksGroup);
    }

    const errMsg = document.createElement("div");
    errMsg.className = "modal-status is-error";
    errMsg.hidden = true;

    const saveRow = document.createElement("div");
    saveRow.className = "editor-action-row";
    saveRow.style.justifyContent = "flex-end";
    const saveMetaBtn = document.createElement("button");
    saveMetaBtn.type = "button";
    saveMetaBtn.className = "primary-btn";
    saveMetaBtn.appendChild(icon("check", 15));
    saveMetaBtn.appendChild(document.createTextNode("Guardar detalles"));
    saveRow.appendChild(saveMetaBtn);

    saveMetaBtn.addEventListener("click", async () => {
      saveMetaBtn.disabled = true;
      errMsg.hidden = true;
      try {
        const payload = {
          artist: artistInput.value.trim(),
          title: titleInput.value.trim(),
          year: yearInput.value.trim(),
        };
        if (trackInputs.length > 0) {
          payload.tracks = trackInputs.map((ti) => ({
            number: ti.number,
            title: ti.input.value.trim(),
          }));
        }
        item = await updateItemMetadata(item.id, payload);
        heading.textContent = `${item.artist} — ${item.title}`;
        showSaved("Detalles guardados");
        if (onItemChanged) await onItemChanged(item);
        renderActiveTab();
      } catch (err) {
        errMsg.hidden = false;
        errMsg.textContent = err.message;
      } finally {
        saveMetaBtn.disabled = false;
      }
    });

    fieldsCol.appendChild(errMsg);
    fieldsCol.appendChild(saveRow);

    grid.appendChild(coverBox);
    grid.appendChild(fieldsCol);
    card.appendChild(grid);

    const dangerCard = document.createElement("section");
    dangerCard.className = "danger-card";
    const dangerInfo = document.createElement("div");
    const dTitle = document.createElement("strong");
    dTitle.style.display = "block";
    dTitle.style.marginBottom = "3px";
    dTitle.textContent = item.type === "album" ? "Eliminar álbum de la biblioteca" : "Eliminar canción de la biblioteca";
    const dSub = document.createElement("span");
    dSub.style.fontSize = "0.82rem";
    dSub.style.color = "var(--muted)";
    dSub.textContent = "Borra sus letras, portada, audios descargados y caché de sincronización.";
    dangerInfo.appendChild(dTitle);
    dangerInfo.appendChild(dSub);

    const delItemBtn = document.createElement("button");
    delItemBtn.type = "button";
    delItemBtn.className = "danger-btn";
    delItemBtn.appendChild(icon("trash", 14));
    delItemBtn.appendChild(document.createTextNode("Eliminar ítem"));
    delItemBtn.addEventListener("click", async () => {
      if (!window.confirm(`¿Eliminar definitivamente "${item.artist} — ${item.title}"?`)) return;
      delItemBtn.disabled = true;
      try {
        await deleteItem(item.id);
        if (onItemChanged) await onItemChanged(null);
        navigateToLibrary();
      } catch (err) {
        errMsg.hidden = false;
        errMsg.textContent = err.message;
        delItemBtn.disabled = false;
      }
    });

    dangerCard.appendChild(dangerInfo);
    dangerCard.appendChild(delItemBtn);

    body.innerHTML = "";
    body.appendChild(card);
    body.appendChild(dangerCard);
  }

  function makeTrackPickerRow(onChangeTrack) {
    const row = document.createElement("div");
    row.className = "editor-track-bar";

    const picker = document.createElement("div");
    picker.className = "editor-track-picker";

    const track = currentTrack();
    if ((item.tracks || []).length > 1) {
      const sel = document.createElement("select");
      sel.className = "field-select";
      item.tracks.forEach((t) => {
        const opt = document.createElement("option");
        opt.value = String(t.number);
        opt.textContent = `${pad2(t.number)}. ${t.title}${t.lyricsEdited ? " (editada)" : ""}`;
        if (t.number === selectedTrackNum) opt.selected = true;
        sel.appendChild(opt);
      });
      sel.addEventListener("change", () => {
        selectedTrackNum = Number.parseInt(sel.value, 10) || 1;
        diffPayload = null;
        onChangeTrack();
      });
      picker.appendChild(sel);
    } else if (track) {
      const titleSpan = document.createElement("strong");
      titleSpan.textContent = track.title;
      picker.appendChild(titleSpan);
    }

    const badge = document.createElement("span");
    badge.className = "edited-badge" + (track?.lyricsEdited ? " is-edited" : "");
    badge.textContent = track?.lyricsEdited
      ? "Modificada respecto a Genius"
      : track?.hasGeniusSnapshot
        ? "Igual que Genius"
        : "Letra principal";

    row.appendChild(picker);
    row.appendChild(badge);
    return row;
  }

  function renderLyricsTab() {
    const card = document.createElement("section");
    card.className = "editor-card";
    const track = currentTrack();

    card.appendChild(makeTrackPickerRow(() => renderLyricsTab()));

    const hint = document.createElement("div");
    hint.className = "settings-note";
    hint.textContent =
      "Tu versión es siempre la principal en el reproductor. Usa líneas entre corchetes como [Verso 1] o [Estribillo] para separar secciones; las marcas de tiempo ya sincronizadas se conservarán automáticamente.";

    const textarea = document.createElement("textarea");
    textarea.className = "lyrics-textarea";
    textarea.value = track?.rawText || "";
    textarea.placeholder = "[Verso 1]\nEscribe o pega la letra aquí...";

    const errMsg = document.createElement("div");
    errMsg.className = "modal-status is-error";
    errMsg.hidden = true;

    const actions = document.createElement("div");
    actions.className = "editor-action-row";

    const leftBtns = document.createElement("div");
    leftBtns.className = "editor-btn-group";
    const compareBtn = document.createElement("button");
    compareBtn.type = "button";
    compareBtn.className = "secondary-btn";
    compareBtn.appendChild(icon("gitCompare", 14));
    compareBtn.appendChild(document.createTextNode("Comparar con Genius"));
    compareBtn.addEventListener("click", () => switchTab("diff"));

    const openStudioBtn = document.createElement("button");
    openStudioBtn.type = "button";
    openStudioBtn.className = "secondary-btn";
    openStudioBtn.appendChild(icon("mic", 14));
    openStudioBtn.appendChild(document.createTextNode("Transcribir con audio"));
    openStudioBtn.addEventListener("click", () => {
      if (track) navigateToTranscribe(item.id, track.number);
    });

    leftBtns.appendChild(compareBtn);
    leftBtns.appendChild(openStudioBtn);

    const rightBtns = document.createElement("div");
    rightBtns.className = "editor-btn-group";
    const saveLyricsBtn = document.createElement("button");
    saveLyricsBtn.type = "button";
    saveLyricsBtn.className = "primary-btn";
    saveLyricsBtn.appendChild(icon("check", 15));
    saveLyricsBtn.appendChild(document.createTextNode("Guardar letra"));
    rightBtns.appendChild(saveLyricsBtn);

    saveLyricsBtn.addEventListener("click", async () => {
      if (!track) return;
      saveLyricsBtn.disabled = true;
      errMsg.hidden = true;
      try {
        item = await updateTrackLyrics(item.id, track.number, textarea.value);
        diffPayload = null;
        showSaved("Letra guardada");
        if (onItemChanged) await onItemChanged(item);
        renderLyricsTab();
      } catch (err) {
        errMsg.hidden = false;
        errMsg.textContent = err.message;
      } finally {
        saveLyricsBtn.disabled = false;
      }
    });

    actions.appendChild(leftBtns);
    actions.appendChild(rightBtns);

    card.appendChild(hint);
    card.appendChild(textarea);
    card.appendChild(errMsg);
    card.appendChild(actions);

    body.innerHTML = "";
    body.appendChild(card);
  }

  async function applyBlockFromGenius(blockIdx) {
    if (!diffPayload) return;
    const blocks = diffPayload.diff?.blocks || [];
    const newLines = [];
    blocks.forEach((b, i) => {
      const txt = i === blockIdx ? b.rightText : b.leftText;
      if (txt) {
        newLines.push(...txt.split("\n"));
      }
    });
    const mergedRaw = newLines.join("\n");
    item = await updateTrackLyrics(item.id, selectedTrackNum, mergedRaw);
    diffPayload = await fetchTrackDiff(item.id, selectedTrackNum);
    showSaved("Bloque aplicado");
    if (onItemChanged) await onItemChanged(item);
    renderDiffContent();
  }

  function renderDiffContent() {
    const card = document.createElement("section");
    card.className = "editor-card";

    card.appendChild(
      makeTrackPickerRow(() => {
        loadAndRenderDiff();
      })
    );

    const track = currentTrack();
    const diff = diffPayload?.diff;

    const toolbar = document.createElement("div");
    toolbar.className = "editor-action-row";

    const leftTools = document.createElement("div");
    leftTools.className = "editor-btn-group";

    const checkGeniusBtn = document.createElement("button");
    checkGeniusBtn.type = "button";
    checkGeniusBtn.className = "secondary-btn";
    checkGeniusBtn.appendChild(icon("refreshCw", 14));
    checkGeniusBtn.appendChild(document.createTextNode("Consultar Genius ahora"));
    leftTools.appendChild(checkGeniusBtn);

    const rightTools = document.createElement("div");
    rightTools.className = "editor-btn-group";
    const revertBtn = document.createElement("button");
    revertBtn.type = "button";
    revertBtn.className = "secondary-btn";
    revertBtn.disabled = !diffPayload?.hasGeniusSnapshot || diff?.identical;
    revertBtn.appendChild(icon("undo", 14));
    revertBtn.appendChild(document.createTextNode("Volver a la letra de Genius"));
    rightTools.appendChild(revertBtn);

    toolbar.appendChild(leftTools);
    toolbar.appendChild(rightTools);
    card.appendChild(toolbar);

    const errMsg = document.createElement("div");
    errMsg.className = "modal-status is-error";
    errMsg.hidden = true;
    card.appendChild(errMsg);

    checkGeniusBtn.addEventListener("click", async () => {
      if (!track) return;
      checkGeniusBtn.disabled = true;
      errMsg.hidden = true;
      try {
        diffPayload = await refreshTrackGenius(item.id, track.number);
        item = await fetchItem(item.id);
        showSaved("Genius consultado");
        renderDiffContent();
      } catch (err) {
        errMsg.hidden = false;
        errMsg.textContent = err.message;
      } finally {
        checkGeniusBtn.disabled = false;
      }
    });

    revertBtn.addEventListener("click", async () => {
      if (!track) return;
      const ok = window.confirm(
        `¿Restaurar toda la letra de "${track.title}" a la versión de Genius? Se conservarán las marcas de tiempo.`
      );
      if (!ok) return;
      revertBtn.disabled = true;
      errMsg.hidden = true;
      try {
        item = await revertTrackToGenius(item.id, track.number);
        diffPayload = await fetchTrackDiff(item.id, track.number);
        showSaved("Letra restaurada a Genius");
        if (onItemChanged) await onItemChanged(item);
        renderDiffContent();
      } catch (err) {
        errMsg.hidden = false;
        errMsg.textContent = err.message;
      } finally {
        revertBtn.disabled = false;
      }
    });

    if (diff) {
      const banner = document.createElement("div");
      banner.className = "diff-banner" + (diff.identical ? " is-identical" : "");

      const statsWrap = document.createElement("div");
      statsWrap.className = "diff-stats";
      if (diff.identical) {
        const okTxt = document.createElement("span");
        okTxt.style.color = "#7ee0a8";
        okTxt.style.fontWeight = "600";
        okTxt.textContent = diffPayload.hasGeniusSnapshot
          ? "Tu letra es idéntica a la de Genius."
          : "No hay copia previa de Genius; pulsa «Consultar Genius ahora» para comprobar cambios online.";
        statsWrap.appendChild(okTxt);
      } else {
        const s = diff.stats || {};
        if (s.changed) {
          const p = document.createElement("span");
          p.className = "diff-stat-pill is-changed";
          p.textContent = `${s.changed} modificadas`;
          statsWrap.appendChild(p);
        }
        if (s.added) {
          const p = document.createElement("span");
          p.className = "diff-stat-pill is-added";
          p.textContent = `${s.added} en Genius`;
          statsWrap.appendChild(p);
        }
        if (s.removed) {
          const p = document.createElement("span");
          p.className = "diff-stat-pill is-removed";
          p.textContent = `${s.removed} solo en tu letra`;
          statsWrap.appendChild(p);
        }
      }
      banner.appendChild(statsWrap);
      card.appendChild(banner);

      const headCols = document.createElement("div");
      headCols.className = "diff-head-cols";
      const hLeft = document.createElement("span");
      hLeft.textContent = "Tu letra (Principal)";
      const hRight = document.createElement("span");
      hRight.textContent = "Genius";
      headCols.appendChild(hLeft);
      headCols.appendChild(hRight);
      card.appendChild(headCols);

      const blocksWrap = document.createElement("div");
      blocksWrap.className = "diff-blocks";

      (diff.blocks || []).forEach((block, idx) => {
        const blockEl = document.createElement("div");
        blockEl.className = "diff-block" + (block.type === "diff" ? " is-diff" : "");

        if (block.type === "diff") {
          const bBar = document.createElement("div");
          bBar.className = "diff-block-bar";
          const bTitle = document.createElement("span");
          bTitle.textContent = "Diferencia detectada";
          const useBtn = document.createElement("button");
          useBtn.type = "button";
          useBtn.className = "diff-use-btn";
          useBtn.textContent = "Usar este bloque de Genius";
          useBtn.addEventListener("click", async () => {
            useBtn.disabled = true;
            try {
              await applyBlockFromGenius(idx);
            } catch (err) {
              errMsg.hidden = false;
              errMsg.textContent = err.message;
              useBtn.disabled = false;
            }
          });
          bBar.appendChild(bTitle);
          bBar.appendChild(useBtn);
          blockEl.appendChild(bBar);
        }

        (block.rows || []).forEach((r) => {
          const rowEl = document.createElement("div");
          rowEl.className = `diff-row is-${r.type}`;

          const leftCell = document.createElement("div");
          leftCell.className = "diff-cell diff-cell--left";
          const lNum = document.createElement("span");
          lNum.className = "diff-lnum";
          lNum.textContent = r.leftNum ? String(r.leftNum) : "";
          const lTxt = document.createElement("span");
          lTxt.className = "diff-ltxt";
          lTxt.textContent = r.left !== null ? r.left : "";
          leftCell.appendChild(lNum);
          leftCell.appendChild(lTxt);

          const rightCell = document.createElement("div");
          rightCell.className = "diff-cell diff-cell--right";
          const rNum = document.createElement("span");
          rNum.className = "diff-lnum";
          rNum.textContent = r.rightNum ? String(r.rightNum) : "";
          const rTxt = document.createElement("span");
          rTxt.className = "diff-ltxt";
          rTxt.textContent = r.right !== null ? r.right : "";
          rightCell.appendChild(rNum);
          rightCell.appendChild(rTxt);

          rowEl.appendChild(leftCell);
          rowEl.appendChild(rightCell);
          blockEl.appendChild(rowEl);
        });

        blocksWrap.appendChild(blockEl);
      });

      card.appendChild(blocksWrap);
    }

    body.innerHTML = "";
    body.appendChild(card);
  }

  async function loadAndRenderDiff() {
    const loading = document.createElement("div");
    loading.className = "editor-card";
    loading.style.color = "var(--muted)";
    loading.textContent = "Cargando comparación...";
    body.innerHTML = "";
    body.appendChild(loading);

    try {
      diffPayload = await fetchTrackDiff(item.id, selectedTrackNum);
      renderDiffContent();
    } catch (err) {
      loading.style.color = "#f39a90";
      loading.textContent = `Error al cargar diff: ${err.message}`;
    }
  }

  function renderActiveTab() {
    if (!item) return;
    if (activeTab === "details") {
      renderDetailsTab();
    } else if (activeTab === "lyrics") {
      renderLyricsTab();
    } else {
      loadAndRenderDiff();
    }
  }

  fetchItem(itemId)
    .then((loaded) => {
      item = loaded;
      const tracks = item.tracks || [];
      if (!tracks.some((t) => t.number === selectedTrackNum) && tracks[0]) {
        selectedTrackNum = tracks[0].number;
      }
      heading.textContent = `${item.artist} — ${item.title}`;
      renderActiveTab();
    })
    .catch((err) => {
      body.innerHTML = "";
      const errCard = document.createElement("div");
      errCard.className = "editor-card";
      errCard.style.color = "#f39a90";
      errCard.textContent = `No se pudo abrir el editor: ${err.message}`;
      body.appendChild(errCard);
    });

  return {
    viewName: "editor",
    getItemId() {
      return itemId;
    },
    unmount() {
      if (feedbackTimer) clearTimeout(feedbackTimer);
    },
  };
}
