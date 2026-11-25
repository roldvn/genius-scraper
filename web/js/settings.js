import { fetchSettings, testWhisperBackend, updateSettings } from "./api.js";
import { icon } from "./icons.js";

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

export function mountSettings(container, { onBack, onSaved }) {
  let activeSection = "whisper";
  let clearGroqKey = false;
  let clearOpenaiKey = false;
  let clearSpotifySecret = false;
  let saveBannerTimer = null;

  const shell = document.createElement("div");
  shell.className = "settings-shell";

  const topbar = document.createElement("header");
  topbar.className = "settings-topbar";

  const topLeft = document.createElement("div");
  topLeft.className = "settings-top-left";

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "back-lib-btn";
  backBtn.appendChild(icon("arrowLeft", 15));
  backBtn.appendChild(document.createTextNode("Volver"));
  backBtn.addEventListener("click", () => {
    if (onBack) onBack();
  });

  const headingGroup = document.createElement("div");
  headingGroup.className = "settings-heading-group";
  const title = document.createElement("h1");
  title.className = "settings-title";
  title.textContent = "Configuración";
  const sub = document.createElement("div");
  sub.className = "settings-sub";
  sub.textContent = "Motor de transcripción Whisper, carátulas, audio y reproductor";
  headingGroup.appendChild(title);
  headingGroup.appendChild(sub);

  topLeft.appendChild(backBtn);
  topLeft.appendChild(headingGroup);

  const topActions = document.createElement("div");
  topActions.className = "settings-top-actions";
  const savedPill = document.createElement("span");
  savedPill.className = "settings-save-pill";
  savedPill.hidden = true;
  savedPill.textContent = "Cambios guardados";
  topActions.appendChild(savedPill);

  topbar.appendChild(topLeft);
  topbar.appendChild(topActions);

  const layout = document.createElement("div");
  layout.className = "settings-layout";

  const nav = document.createElement("nav");
  nav.className = "settings-nav";
  nav.setAttribute("aria-label", "Secciones de configuración");

  const content = document.createElement("div");
  content.className = "settings-content";
  const loadingCard = document.createElement("div");
  loadingCard.className = "settings-card";
  loadingCard.style.color = "var(--muted)";
  loadingCard.textContent = "Cargando configuración...";
  content.appendChild(loadingCard);

  layout.appendChild(nav);
  layout.appendChild(content);

  shell.appendChild(topbar);
  shell.appendChild(layout);

  container.innerHTML = "";
  container.appendChild(shell);

  function renderForm(data) {
    const st = data.status || {};
    let provider = data.whisper.provider || "groq";

    const navDefs = [
      ["whisper", "Whisper", "sparkles"],
      ["media", "Portadas y audio", "disc"],
      ["player", "Reproductor", "sliders"],
    ];
    const navBtns = {};
    nav.innerHTML = "";
    navDefs.forEach(([key, label, iconName]) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "settings-nav-btn" + (key === activeSection ? " is-active" : "");
      btn.appendChild(icon(iconName, 16));
      btn.appendChild(document.createTextNode(label));
      btn.addEventListener("click", () => switchSection(key));
      navBtns[key] = btn;
      nav.appendChild(btn);
    });

    // --- Section 1: Whisper ---
    const whisperCard = document.createElement("section");
    whisperCard.className = "settings-card";

    const wHeader = document.createElement("div");
    wHeader.className = "settings-card-header";
    const wTitle = document.createElement("h2");
    wTitle.className = "settings-card-title";
    wTitle.textContent = "Motor de transcripción Whisper";
    const wDesc = document.createElement("p");
    wDesc.className = "settings-card-desc";
    wDesc.textContent = "Elige entre Groq en la nube, una API OpenAI-compatible o Whisper ejecutándose en tu equipo.";
    wHeader.appendChild(wTitle);
    wHeader.appendChild(wDesc);

    const providerGrid = document.createElement("div");
    providerGrid.className = "provider-grid";
    const providerMeta = [
      ["groq", "Groq API", "Rápido en la nube"],
      ["openai", "OpenAI / API", "OpenAI, LM Studio..."],
      ["local", "Whisper Local", "Sin red (CPU / GPU)"],
    ];
    const providerPills = {};
    providerMeta.forEach(([key, pTitle, pSub]) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "provider-pill" + (provider === key ? " is-active" : "");
      const t = document.createElement("span");
      t.className = "provider-pill-title";
      t.textContent = pTitle;
      const s = document.createElement("span");
      s.className = "provider-pill-sub";
      s.textContent = pSub;
      btn.appendChild(t);
      btn.appendChild(s);
      btn.addEventListener("click", () => {
        provider = key;
        updateProviderUI();
      });
      providerPills[key] = btn;
      providerGrid.appendChild(btn);
    });

    // Groq box
    const groqBox = document.createElement("div");
    groqBox.className = "field-group";
    groqBox.style.gap = "14px";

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

    // OpenAI box
    const openaiBox = document.createElement("div");
    openaiBox.className = "field-group";
    openaiBox.style.gap = "14px";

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

    // Local box
    const localBox = document.createElement("div");
    localBox.className = "field-group";
    localBox.style.gap = "14px";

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

    const testBar = document.createElement("div");
    testBar.className = "settings-test-bar";

    const testBtn = document.createElement("button");
    testBtn.type = "button";
    testBtn.className = "secondary-btn";
    testBtn.appendChild(icon("key", 14));
    testBtn.appendChild(document.createTextNode("Probar motor"));

    const testMsg = document.createElement("span");
    testMsg.className = "settings-test-msg";

    testBar.appendChild(testBtn);
    testBar.appendChild(testMsg);

    whisperCard.appendChild(wHeader);
    whisperCard.appendChild(providerGrid);
    whisperCard.appendChild(groqBox);
    whisperCard.appendChild(openaiBox);
    whisperCard.appendChild(localBox);
    whisperCard.appendChild(makeField("Idioma por defecto en transcripción", langSel));
    whisperCard.appendChild(testBar);

    // --- Section 2: Media ---
    const mediaCard = document.createElement("section");
    mediaCard.className = "settings-card";
    mediaCard.hidden = true;

    const mHeader = document.createElement("div");
    mHeader.className = "settings-card-header";
    const mTitle = document.createElement("h2");
    mTitle.className = "settings-card-title";
    mTitle.textContent = "Portadas y descarga de audio";
    const mDesc = document.createElement("p");
    mDesc.className = "settings-card-desc";
    mDesc.textContent = "Prioridad para las carátulas oficiales y calidad del MP3 descargado.";
    mHeader.appendChild(mTitle);
    mHeader.appendChild(mDesc);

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
      "Sin credenciales de Spotify, el modo Automático obtiene las mismas carátulas oficiales de distribución vía Deezer HD (1000×1000).";

    mediaCard.appendChild(mHeader);
    mediaCard.appendChild(makeField("Fuente preferida de carátulas", coverSourceSel));
    mediaCard.appendChild(makeField("Calidad de descarga MP3 (yt-dlp)", qualitySel));
    mediaCard.appendChild(makeField("Spotify Client ID", spIdInput, spRight));
    mediaCard.appendChild(makeField("Spotify Client Secret", spSecretInput));
    mediaCard.appendChild(spNote);

    // --- Section 3: Player ---
    const playerCard = document.createElement("section");
    playerCard.className = "settings-card";
    playerCard.hidden = true;

    const pHeader = document.createElement("div");
    pHeader.className = "settings-card-header";
    const pTitle = document.createElement("h2");
    pTitle.className = "settings-card-title";
    pTitle.textContent = "Preferencias del reproductor";
    const pDesc = document.createElement("p");
    pDesc.className = "settings-card-desc";
    pDesc.textContent = "Comportamiento por defecto al abrir álbumes o canciones.";
    pHeader.appendChild(pTitle);
    pHeader.appendChild(pDesc);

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

    playerCard.appendChild(pHeader);
    playerCard.appendChild(makeField("Offset inicial de sincronización", offsetWrap));
    playerCard.appendChild(autoAdvLabel);
    playerCard.appendChild(fullDefLabel);

    const saveStatus = document.createElement("div");
    saveStatus.className = "modal-status is-error";
    saveStatus.hidden = true;

    const footerBar = document.createElement("div");
    footerBar.className = "settings-footer-bar";

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "primary-btn";
    saveBtn.appendChild(icon("check", 16));
    saveBtn.appendChild(document.createTextNode("Guardar cambios"));
    footerBar.appendChild(saveBtn);

    content.innerHTML = "";
    content.appendChild(whisperCard);
    content.appendChild(mediaCard);
    content.appendChild(playerCard);
    content.appendChild(saveStatus);
    content.appendChild(footerBar);

    function updateProviderUI() {
      Object.entries(providerPills).forEach(([k, el]) => {
        el.classList.toggle("is-active", k === provider);
      });
      groqBox.hidden = provider !== "groq";
      openaiBox.hidden = provider !== "openai";
      localBox.hidden = provider !== "local";
      testMsg.textContent = "";
      testMsg.className = "settings-test-msg";
    }

    function switchSection(next) {
      activeSection = next;
      Object.entries(navBtns).forEach(([k, el]) => {
        el.classList.toggle("is-active", k === next);
      });
      whisperCard.hidden = next !== "whisper";
      mediaCard.hidden = next !== "media";
      playerCard.hidden = next !== "player";
    }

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
      testMsg.className = "settings-test-msg";
      testMsg.textContent = "Comprobando...";
      try {
        const res = await testWhisperBackend(collectPayload());
        testMsg.className = "settings-test-msg " + (res.ok ? "is-ok" : "is-error");
        testMsg.textContent = res.message;
      } catch (err) {
        testMsg.className = "settings-test-msg is-error";
        testMsg.textContent = err.message;
      } finally {
        testBtn.disabled = false;
      }
    });

    saveBtn.addEventListener("click", async () => {
      saveBtn.disabled = true;
      saveStatus.hidden = true;
      try {
        const updated = await updateSettings(collectPayload());
        clearGroqKey = false;
        clearOpenaiKey = false;
        clearSpotifySecret = false;
        if (onSaved) await onSaved(updated);
        renderForm(updated);
        savedPill.hidden = false;
        if (saveBannerTimer) clearTimeout(saveBannerTimer);
        saveBannerTimer = setTimeout(() => {
          savedPill.hidden = true;
        }, 2800);
      } catch (err) {
        saveStatus.hidden = false;
        saveStatus.textContent = err.message || "Error al guardar.";
      } finally {
        saveBtn.disabled = false;
      }
    });

    updateProviderUI();
    switchSection(activeSection);
  }

  fetchSettings()
    .then(renderForm)
    .catch((err) => {
      content.innerHTML = "";
      const errCard = document.createElement("div");
      errCard.className = "settings-card";
      errCard.style.color = "#f39a90";
      errCard.textContent = `No se pudo cargar la configuración: ${err.message}`;
      content.appendChild(errCard);
    });

  return {
    unmount() {
      if (saveBannerTimer) clearTimeout(saveBannerTimer);
    },
  };
}
