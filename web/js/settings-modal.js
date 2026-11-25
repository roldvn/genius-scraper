import { fetchSettings, testWhisperBackend, updateSettings } from "./api.js";
import { icon } from "./icons.js";
import { appState } from "./state.js";

function makeField(labelText, inputEl, rightNode = null) {
  const group = document.createElement("div");
  group.className = "field-group";

  if (rightNode) {
    const row = document.createElement("div");
    row.className = "secret-row";
    const lbl = document.createElement("label");
    lbl.className = "field-label";
    lbl.textContent = labelText;
    row.appendChild(lbl);
    row.appendChild(rightNode);
    group.appendChild(row);
  } else {
    const lbl = document.createElement("label");
    lbl.className = "field-label";
    lbl.textContent = labelText;
    group.appendChild(lbl);
  }

  group.appendChild(inputEl);
  return group;
}

function makeSelect(options, currentVal) {
  const select = document.createElement("select");
  select.className = "field-select";
  options.forEach(([val, text]) => {
    const opt = document.createElement("option");
    opt.value = val;
    opt.textContent = text;
    if (val === currentVal) opt.selected = true;
    select.appendChild(opt);
  });
  return select;
}

export async function openSettingsModal(modalRoot, { onSaved }) {
  appState.modalOpen = true;
  let activeTab = "whisper";
  let clearGroqKey = false;
  let clearOpenaiKey = false;
  let clearSpotifySecret = false;

  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";

  const card = document.createElement("div");
  card.className = "modal-card";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-label", "Ajustes");

  const header = document.createElement("div");
  header.className = "modal-header";
  const h2 = document.createElement("h2");
  h2.className = "modal-title";
  h2.textContent = "Configuración";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "modal-close";
  closeBtn.setAttribute("aria-label", "Cerrar");
  closeBtn.appendChild(icon("x", 16));
  header.appendChild(h2);
  header.appendChild(closeBtn);

  const tabs = document.createElement("div");
  tabs.className = "modal-tabs";
  const tabDefs = [
    ["whisper", "Whisper"],
    ["media", "Portadas y Audio"],
    ["player", "Reproductor"],
  ];
  const tabBtns = {};
  tabDefs.forEach(([key, lbl]) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "modal-tab" + (key === "whisper" ? " is-active" : "");
    btn.textContent = lbl;
    tabs.appendChild(btn);
    tabBtns[key] = btn;
  });

  const body = document.createElement("div");
  body.className = "modal-body";
  const loadingMsg = document.createElement("div");
  loadingMsg.style.color = "var(--muted)";
  loadingMsg.textContent = "Cargando configuración...";
  body.appendChild(loadingMsg);

  card.appendChild(header);
  card.appendChild(tabs);
  card.appendChild(body);
  backdrop.appendChild(card);

  modalRoot.innerHTML = "";
  modalRoot.appendChild(backdrop);

  function close() {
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

  let data;
  try {
    data = await fetchSettings();
  } catch (err) {
    body.innerHTML = "";
    const errDiv = document.createElement("div");
    errDiv.className = "modal-status is-error";
    errDiv.textContent = `No se pudo cargar la configuración: ${err.message}`;
    body.appendChild(errDiv);
    return { close };
  }

  const st = data.status || {};
  let provider = data.whisper.provider || "groq";

  // --- Tab 1: Whisper ---
  const whisperPane = document.createElement("div");
  whisperPane.className = "field-group";
  whisperPane.style.gap = "14px";

  const providerGrid = document.createElement("div");
  providerGrid.className = "provider-grid";
  const providerMeta = [
    ["groq", "Groq API", "Rápido en la nube"],
    ["openai", "OpenAI / API", "OpenAI, LM Studio..."],
    ["local", "Whisper Local", "Sin red (CPU / GPU)"],
  ];
  const providerPills = {};
  providerMeta.forEach(([key, title, sub]) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "provider-pill" + (provider === key ? " is-active" : "");
    const t = document.createElement("span");
    t.className = "provider-pill-title";
    t.textContent = title;
    const s = document.createElement("span");
    s.className = "provider-pill-sub";
    s.textContent = sub;
    btn.appendChild(t);
    btn.appendChild(s);
    btn.addEventListener("click", () => {
      provider = key;
      updateProviderUI();
    });
    providerPills[key] = btn;
    providerGrid.appendChild(btn);
  });

  // Groq fields
  const groqBox = document.createElement("div");
  groqBox.className = "field-group";
  groqBox.style.gap = "12px";

  const groqRight = document.createElement("div");
  groqRight.style.display = "flex";
  groqRight.style.alignItems = "center";
  groqRight.style.gap = "6px";
  const groqBadge = document.createElement("span");
  groqBadge.className = "secret-badge" + (st.hasGroqApiKey ? " is-ok" : "");
  groqBadge.textContent =
    st.groqApiKeySource === "settings"
      ? `Guardada (${st.groqApiKeyHint})`
      : st.groqApiKeySource === "env"
        ? `Desde .env (${st.groqApiKeyHint})`
        : "Sin clave";
  groqRight.appendChild(groqBadge);
  if (st.groqApiKeySource === "settings") {
    const clr = document.createElement("button");
    clr.type = "button";
    clr.className = "secret-clear-btn";
    clr.textContent = "Borrar";
    clr.addEventListener("click", () => {
      clearGroqKey = true;
      groqKeyInput.value = "";
      groqBadge.className = "secret-badge";
      groqBadge.textContent = "Se borrará al guardar";
    });
    groqRight.appendChild(clr);
  }

  const groqKeyInput = document.createElement("input");
  groqKeyInput.type = "password";
  groqKeyInput.className = "field-input";
  groqKeyInput.placeholder = st.hasGroqApiKey
    ? "Dejar vacío para mantener la clave actual"
    : "gsk_...";

  const groqModelInput = document.createElement("input");
  groqModelInput.type = "text";
  groqModelInput.className = "field-input";
  groqModelInput.value = data.whisper.groqModel || "whisper-large-v3";

  groqBox.appendChild(makeField("Groq API Key", groqKeyInput, groqRight));
  groqBox.appendChild(makeField("Modelo Groq", groqModelInput));

  // OpenAI-compatible fields
  const openaiBox = document.createElement("div");
  openaiBox.className = "field-group";
  openaiBox.style.gap = "12px";

  const openaiUrlInput = document.createElement("input");
  openaiUrlInput.type = "url";
  openaiUrlInput.className = "field-input";
  openaiUrlInput.value = data.whisper.openaiBaseUrl || "https://api.openai.com/v1";
  openaiUrlInput.placeholder = "https://api.openai.com/v1 o http://localhost:8080/v1";

  const openaiRight = document.createElement("div");
  openaiRight.style.display = "flex";
  openaiRight.style.alignItems = "center";
  openaiRight.style.gap = "6px";
  const openaiBadge = document.createElement("span");
  openaiBadge.className = "secret-badge" + (st.hasOpenaiApiKey ? " is-ok" : "");
  openaiBadge.textContent =
    st.openaiApiKeySource === "settings"
      ? `Guardada (${st.openaiApiKeyHint})`
      : st.openaiApiKeySource === "env"
        ? `Desde .env (${st.openaiApiKeyHint})`
        : "Opcional para API local";
  openaiRight.appendChild(openaiBadge);
  if (st.openaiApiKeySource === "settings") {
    const clr = document.createElement("button");
    clr.type = "button";
    clr.className = "secret-clear-btn";
    clr.textContent = "Borrar";
    clr.addEventListener("click", () => {
      clearOpenaiKey = true;
      openaiKeyInput.value = "";
      openaiBadge.className = "secret-badge";
      openaiBadge.textContent = "Se borrará al guardar";
    });
    openaiRight.appendChild(clr);
  }

  const openaiKeyInput = document.createElement("input");
  openaiKeyInput.type = "password";
  openaiKeyInput.className = "field-input";
  openaiKeyInput.placeholder = st.hasOpenaiApiKey
    ? "Dejar vacío para mantener la clave actual"
    : "sk-... (opcional si es servidor local)";

  const openaiModelInput = document.createElement("input");
  openaiModelInput.type = "text";
  openaiModelInput.className = "field-input";
  openaiModelInput.value = data.whisper.openaiModel || "whisper-1";

  openaiBox.appendChild(makeField("URL base (OpenAI-compatible)", openaiUrlInput));
  openaiBox.appendChild(makeField("API Key", openaiKeyInput, openaiRight));
  openaiBox.appendChild(makeField("Modelo", openaiModelInput));

  // Local Whisper fields
  const localBox = document.createElement("div");
  localBox.className = "field-group";
  localBox.style.gap = "12px";

  const localStatusNote = document.createElement("div");
  localStatusNote.className = "settings-note";
  const lw = st.localWhisper || {};
  localStatusNote.textContent = lw.installed
    ? `Motor detectado en este entorno: ${lw.engine}.`
    : "No hay paquete local instalado. Para usar Whisper sin internet ejecuta: uv add faster-whisper";

  const localRow = document.createElement("div");
  localRow.className = "field-row";
  const localModelSel = makeSelect(
    [
      ["tiny", "tiny (muy rápido)"],
      ["base", "base"],
      ["small", "small (equilibrado)"],
      ["medium", "medium"],
      ["large-v3", "large-v3 (máx. precisión)"],
      ["large-v3-turbo", "large-v3-turbo"],
    ],
    data.whisper.localModel || "small"
  );
  const localDeviceSel = makeSelect(
    [
      ["auto", "Automático"],
      ["cpu", "CPU"],
      ["cuda", "CUDA (GPU NVIDIA)"],
    ],
    data.whisper.localDevice || "auto"
  );
  localRow.appendChild(makeField("Tamaño de modelo", localModelSel));
  localRow.appendChild(makeField("Dispositivo", localDeviceSel));

  const localComputeSel = makeSelect(
    [
      ["auto", "Automático"],
      ["int8", "int8 (menos RAM)"],
      ["float16", "float16 (GPU)"],
      ["float32", "float32"],
    ],
    data.whisper.localComputeType || "auto"
  );

  localBox.appendChild(localStatusNote);
  localBox.appendChild(localRow);
  localBox.appendChild(makeField("Precisión de cómputo", localComputeSel));

  const langSel = makeSelect(
    [
      ["auto", "Detectar automáticamente (recomendado)"],
      ["es", "Español (es)"],
      ["en", "Inglés (en)"],
      ["fr", "Francés (fr)"],
      ["pt", "Portugués (pt)"],
      ["it", "Italiano (it)"],
      ["de", "Alemán (de)"],
    ],
    data.whisper.language || "auto"
  );

  const testRow = document.createElement("div");
  testRow.style.display = "flex";
  testRow.style.alignItems = "center";
  testRow.style.justifyContent = "space-between";
  testRow.style.gap = "12px";

  const testBtn = document.createElement("button");
  testBtn.type = "button";
  testBtn.className = "secondary-btn";
  testBtn.appendChild(icon("key", 14));
  testBtn.appendChild(document.createTextNode("Probar motor"));

  const testStatus = document.createElement("span");
  testStatus.style.fontSize = "0.82rem";
  testStatus.style.color = "var(--muted)";

  testRow.appendChild(testBtn);
  testRow.appendChild(testStatus);

  whisperPane.appendChild(providerGrid);
  whisperPane.appendChild(groqBox);
  whisperPane.appendChild(openaiBox);
  whisperPane.appendChild(localBox);
  whisperPane.appendChild(makeField("Idioma por defecto en transcripción", langSel));
  whisperPane.appendChild(testRow);

  // --- Tab 2: Portadas y Audio ---
  const mediaPane = document.createElement("div");
  mediaPane.className = "field-group";
  mediaPane.style.gap = "14px";
  mediaPane.hidden = true;

  const coverSourceSel = makeSelect(
    [
      ["auto", "Automático (Spotify → Deezer HD → Genius)"],
      ["spotify", "Spotify (si hay credenciales o URL) → Genius"],
      ["deezer", "Deezer HD (1000×1000 sin clave) → Genius"],
      ["genius", "Solo Genius"],
    ],
    data.audio.coverSource || "auto"
  );

  const qualitySel = makeSelect(
    [
      ["128K", "128 kbps (ligero)"],
      ["192K", "192 kbps (recomendado)"],
      ["320K", "320 kbps (máxima calidad)"],
    ],
    data.audio.quality || "192K"
  );

  const spRight = document.createElement("div");
  spRight.style.display = "flex";
  spRight.style.alignItems = "center";
  spRight.style.gap = "6px";
  const spBadge = document.createElement("span");
  spBadge.className = "secret-badge" + (st.hasSpotifyCredentials ? " is-ok" : "");
  spBadge.textContent =
    st.spotifySource === "settings"
      ? "Guardadas"
      : st.spotifySource === "env"
        ? "Desde .env"
        : "Opcional";
  spRight.appendChild(spBadge);
  if (st.spotifySource === "settings") {
    const clr = document.createElement("button");
    clr.type = "button";
    clr.className = "secret-clear-btn";
    clr.textContent = "Borrar";
    clr.addEventListener("click", () => {
      clearSpotifySecret = true;
      spIdInput.value = "";
      spSecretInput.value = "";
      spBadge.className = "secret-badge";
      spBadge.textContent = "Se borrarán al guardar";
    });
    spRight.appendChild(clr);
  }

  const spIdInput = document.createElement("input");
  spIdInput.type = "text";
  spIdInput.className = "field-input";
  spIdInput.value = data.spotify.clientId || "";
  spIdInput.placeholder = "Spotify Client ID";

  const spSecretInput = document.createElement("input");
  spSecretInput.type = "password";
  spSecretInput.className = "field-input";
  spSecretInput.placeholder = st.hasSpotifyCredentials
    ? "Dejar vacío para mantener el secret actual"
    : "Spotify Client Secret";

  const spNote = document.createElement("div");
  spNote.className = "settings-note";
  spNote.textContent =
    "Sin credenciales de Spotify, el modo Automático usa Deezer HD (1000×1000) con las mismas carátulas oficiales de distribución que Spotify.";

  mediaPane.appendChild(makeField("Fuente preferida de carátulas", coverSourceSel));
  mediaPane.appendChild(makeField("Calidad de descarga MP3 (yt-dlp)", qualitySel));
  mediaPane.appendChild(makeField("Spotify Client ID", spIdInput, spRight));
  mediaPane.appendChild(makeField("Spotify Client Secret", spSecretInput));
  mediaPane.appendChild(spNote);

  // --- Tab 3: Reproductor ---
  const playerPane = document.createElement("div");
  playerPane.className = "field-group";
  playerPane.style.gap = "14px";
  playerPane.hidden = true;

  const offsetWrap = document.createElement("div");
  offsetWrap.className = "range-row";
  const offsetRange = document.createElement("input");
  offsetRange.type = "range";
  offsetRange.min = "-2";
  offsetRange.max = "2";
  offsetRange.step = "0.1";
  offsetRange.value = String(data.player.defaultOffset ?? 0);
  const offsetValueLabel = document.createElement("span");
  offsetValueLabel.className = "range-value";
  const fmtOffset = (v) => {
    const n = Number.parseFloat(v) || 0;
    return `${n > 0 ? "+" : ""}${n.toFixed(1)}s`;
  };
  offsetValueLabel.textContent = fmtOffset(offsetRange.value);
  offsetRange.addEventListener("input", () => {
    offsetValueLabel.textContent = fmtOffset(offsetRange.value);
  });
  offsetWrap.appendChild(offsetRange);
  offsetWrap.appendChild(offsetValueLabel);

  const autoAdvLabel = document.createElement("label");
  autoAdvLabel.className = "checkbox-row";
  const autoAdvCheck = document.createElement("input");
  autoAdvCheck.type = "checkbox";
  autoAdvCheck.checked = Boolean(data.player.autoAdvance);
  const autoAdvText = document.createElement("div");
  const autoAdvTitle = document.createElement("div");
  autoAdvTitle.className = "checkbox-title";
  autoAdvTitle.textContent = "Avanzar automáticamente a la siguiente pista";
  const autoAdvHint = document.createElement("div");
  autoAdvHint.className = "checkbox-hint";
  autoAdvHint.textContent = "Al terminar una canción sincronizada, reproduce la siguiente del álbum.";
  autoAdvText.appendChild(autoAdvTitle);
  autoAdvText.appendChild(autoAdvHint);
  autoAdvLabel.appendChild(autoAdvCheck);
  autoAdvLabel.appendChild(autoAdvText);

  const fullDefLabel = document.createElement("label");
  fullDefLabel.className = "checkbox-row";
  const fullDefCheck = document.createElement("input");
  fullDefCheck.type = "checkbox";
  fullDefCheck.checked = Boolean(data.player.defaultFullMode);
  const fullDefText = document.createElement("div");
  const fullDefTitle = document.createElement("div");
  fullDefTitle.className = "checkbox-title";
  fullDefTitle.textContent = "Abrir pistas en modo Letra completa por defecto";
  const fullDefHint = document.createElement("div");
  fullDefHint.className = "checkbox-hint";
  fullDefHint.textContent = "Si se desmarca, abre en el modo Teleprompter verso a verso.";
  fullDefText.appendChild(fullDefTitle);
  fullDefText.appendChild(fullDefHint);
  fullDefLabel.appendChild(fullDefCheck);
  fullDefLabel.appendChild(fullDefText);

  playerPane.appendChild(makeField("Offset inicial de sincronización", offsetWrap));
  playerPane.appendChild(autoAdvLabel);
  playerPane.appendChild(fullDefLabel);

  // --- Save feedback & Footer ---
  const saveStatus = document.createElement("div");
  saveStatus.className = "modal-status";
  saveStatus.hidden = true;

  const footer = document.createElement("div");
  footer.className = "modal-footer";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "secondary-btn";
  cancelBtn.textContent = "Cancelar";
  cancelBtn.addEventListener("click", close);

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "primary-btn";
  saveBtn.appendChild(icon("check", 15));
  saveBtn.appendChild(document.createTextNode("Guardar cambios"));

  footer.appendChild(cancelBtn);
  footer.appendChild(saveBtn);

  body.innerHTML = "";
  body.appendChild(whisperPane);
  body.appendChild(mediaPane);
  body.appendChild(playerPane);
  body.appendChild(saveStatus);
  body.appendChild(footer);

  function updateProviderUI() {
    Object.entries(providerPills).forEach(([k, el]) => {
      el.classList.toggle("is-active", k === provider);
    });
    groqBox.hidden = provider !== "groq";
    openaiBox.hidden = provider !== "openai";
    localBox.hidden = provider !== "local";
    testStatus.textContent = "";
  }

  function switchTab(next) {
    activeTab = next;
    Object.entries(tabBtns).forEach(([k, el]) => {
      el.classList.toggle("is-active", k === next);
    });
    whisperPane.hidden = next !== "whisper";
    mediaPane.hidden = next !== "media";
    playerPane.hidden = next !== "player";
  }

  Object.entries(tabBtns).forEach(([k, el]) => {
    el.addEventListener("click", () => switchTab(k));
  });

  function collectPayload() {
    return {
      whisper: {
        provider,
        groqApiKey: groqKeyInput.value.trim(),
        groqModel: groqModelInput.value.trim() || "whisper-large-v3",
        openaiBaseUrl: openaiUrlInput.value.trim() || "https://api.openai.com/v1",
        openaiApiKey: openaiKeyInput.value.trim(),
        openaiModel: openaiModelInput.value.trim() || "whisper-1",
        localModel: localModelSel.value,
        localDevice: localDeviceSel.value,
        localComputeType: localComputeSel.value,
        language: langSel.value,
        clearGroqApiKey: clearGroqKey,
        clearOpenaiApiKey: clearOpenaiKey,
      },
      spotify: {
        clientId: spIdInput.value.trim(),
        clientSecret: spSecretInput.value.trim(),
        clearSpotifySecret,
      },
      audio: {
        coverSource: coverSourceSel.value,
        quality: qualitySel.value,
      },
      player: {
        defaultOffset: Number.parseFloat(offsetRange.value) || 0.0,
        autoAdvance: autoAdvCheck.checked,
        defaultFullMode: fullDefCheck.checked,
      },
    };
  }

  testBtn.addEventListener("click", async () => {
    testBtn.disabled = true;
    testStatus.style.color = "var(--muted)";
    testStatus.textContent = "Comprobando...";
    try {
      const res = await testWhisperBackend(collectPayload());
      testStatus.style.color = res.ok ? "#7ee0a8" : "#f39a90";
      testStatus.textContent = res.message;
    } catch (err) {
      testStatus.style.color = "#f39a90";
      testStatus.textContent = err.message;
    } finally {
      testBtn.disabled = false;
    }
  });

  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    saveStatus.hidden = true;
    try {
      const updated = await updateSettings(collectPayload());
      if (onSaved) await onSaved(updated);
      close();
    } catch (err) {
      saveStatus.hidden = false;
      saveStatus.className = "modal-status is-error";
      saveStatus.textContent = err.message || "Error al guardar.";
    } finally {
      saveBtn.disabled = false;
    }
  });

  updateProviderUI();
  return { close };
}
