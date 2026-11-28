import {
  deleteItem,
  fetchItem,
  fetchJobs,
  fetchLibrary,
  submitSync,
} from "./api.js";
import { openAddModal } from "./add-modal.js";
import { alertDialog, confirmDialog } from "./dialog.js";
import { mountEditor } from "./editor.js";
import { mountLibrary } from "./library.js";
import { mountPlayer } from "./player.js";
import { mountSettings } from "./settings.js";
import { mountShareView } from "./share-view.js";
import {
  appState,
  navigateBackFromEditor,
  navigateBackFromSettings,
  navigateBackFromShare,
  navigateToLibrary,
  navigateToSettings,
  navigateToShare,
  parseRoute,
} from "./state.js";

const appRoot = document.getElementById("app");
const modalRoot = document.getElementById("modalRoot");

let currentView = null;
let activeModal = null;
let pollTimer = null;
let knownDoneJobIds = new Set();

async function refreshLibraryData() {
  const data = await fetchLibrary();
  appState.items = data.items || [];
  appState.syncReady = Boolean(data.syncReady ?? data.groqConfigured);
  appState.groqConfigured = appState.syncReady;
  appState.syncProviderLabel = data.syncProviderLabel || "";
  if (data.playerSettings) {
    appState.playerSettings = data.playerSettings;
  }
  if (currentView && typeof currentView.refresh === "function") {
    currentView.refresh();
  }
}

async function pollJobsOnce() {
  try {
    const data = await fetchJobs();
    const jobs = data.jobs || [];
    appState.jobs = jobs;

    if (activeModal) {
      activeModal.updateFromJobs(jobs);
    }

    let finishedAny = false;
    const finishedItemIds = new Set();
    jobs.forEach((job) => {
      if ((job.status === "done" || job.status === "error") && !knownDoneJobIds.has(job.id)) {
        knownDoneJobIds.add(job.id);
        if (job.status === "done") {
          finishedAny = true;
          if (job.itemId) finishedItemIds.add(job.itemId);
        }
      }
    });

    if (finishedAny) {
      await refreshLibraryData();
      if (
        currentView &&
        typeof currentView.getItemId === "function" &&
        finishedItemIds.has(currentView.getItemId())
      ) {
        const updatedItem = await fetchItem(currentView.getItemId());
        currentView.updateItem(updatedItem);
      }
    } else if (currentView && typeof currentView.refresh === "function") {
      currentView.refresh();
    }

    const hasRunning = jobs.some((j) => j.status === "queued" || j.status === "running");
    if (hasRunning) {
      schedulePoll();
    } else {
      stopPoll();
    }
  } catch {
    stopPoll();
  }
}

function schedulePoll() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = setTimeout(pollJobsOnce, 1200);
}

function stopPoll() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function startPollingJobs() {
  pollJobsOnce();
}

function handleOpenAddModal() {
  activeModal = openAddModal(modalRoot, {
    onJobSubmitted() {
      startPollingJobs();
    },
  });
}

function handleOpenSettingsModal() {
  navigateToSettings();
}

function handleOpenShareModal({ item, track, lineIndex }) {
  navigateToShare(item?.id, track?.number ?? null, lineIndex);
}

async function handleSettingsSaved(updatedSettings) {
  const st = updatedSettings?.status || {};
  appState.syncReady = Boolean(st.syncReady);
  appState.groqConfigured = appState.syncReady;
  appState.syncProviderLabel = st.syncProviderLabel || "";
  if (updatedSettings?.player) {
    appState.playerSettings = updatedSettings.player;
  }
  await refreshLibraryData();
}

async function handleSyncItem(item) {
  try {
    await submitSync(item.id, { onlyUnsynced: true });
    startPollingJobs();
  } catch (err) {
    await alertDialog({
      title: "No se pudo sincronizar",
      message: err.message || "No se pudo iniciar la sincronización.",
    });
  }
}

async function handleSyncFromPlayer(itemId, trackNumber) {
  try {
    const body = trackNumber ? { trackNumber } : { onlyUnsynced: true };
    await submitSync(itemId, body);
    startPollingJobs();
  } catch (err) {
    await alertDialog({
      title: "No se pudo sincronizar",
      message: err.message || "No se pudo iniciar la sincronización.",
    });
  }
}

async function handleDeleteItem(item) {
  const confirmed = await confirmDialog({
    title: "Eliminar ítem",
    message: `¿Eliminar "${item.artist} — ${item.title}" de la biblioteca?`,
    confirmLabel: "Eliminar",
  });
  if (!confirmed) return;
  try {
    await deleteItem(item.id);
    await refreshLibraryData();
  } catch (err) {
    await alertDialog({
      title: "No se pudo eliminar",
      message: err.message || "No se pudo eliminar.",
    });
  }
}

async function renderRoute() {
  const route = parseRoute();

  if (route.view === "settings") {
    if (currentView) {
      currentView.unmount();
      currentView = null;
    }
    document.title = "Configuración — Stichos";
    currentView = mountSettings(appRoot, {
      onBack: navigateBackFromSettings,
      onSaved: handleSettingsSaved,
    });
    return;
  }

  if (route.view === "share") {
    if (currentView) {
      currentView.unmount();
      currentView = null;
    }
    try {
      const item = await fetchItem(route.itemId);
      const tracks = Array.isArray(item.tracks) ? item.tracks : [];
      const track =
        tracks.find((entry) => Number(entry.number) === Number(route.trackNumber)) ||
        tracks[0] ||
        null;
      document.title = `Compartir historia · ${item.artist} — ${track?.title || item.title}`;
      currentView = mountShareView(appRoot, {
        item,
        track,
        trackNumber: track?.number ?? route.trackNumber ?? null,
        initialLineIndex: route.lineIndex,
        onBack: () => navigateBackFromShare(item.id, track?.number ?? route.trackNumber),
      });
    } catch {
      navigateToLibrary();
    }
    return;
  }

  if (route.view === "editor") {
    if (currentView) {
      currentView.unmount();
      currentView = null;
    }
    document.title = "Editar — Stichos";
    currentView = mountEditor(appRoot, route.itemId, route.trackNumber, {
      onBack: navigateBackFromEditor,
      initialTab: route.initialTab,
      onJobStarted() {
        startPollingJobs();
      },
      async onItemChanged() {
        await refreshLibraryData();
      },
    });
    return;
  }

  if (route.view === "player") {
    if (
      currentView &&
      currentView.viewName === "player" &&
      currentView.getItemId() === route.itemId
    ) {
      return;
    }

    if (currentView) {
      currentView.unmount();
      currentView = null;
    }

    try {
      const item = await fetchItem(route.itemId);
      document.title = `${item.artist} — ${item.title}`;
      currentView = mountPlayer(appRoot, item, route.trackNumber, {
        onRequestSync: handleSyncFromPlayer,
        onOpenSettings: handleOpenSettingsModal,
        onOpenShare: handleOpenShareModal,
      });
    } catch {
      navigateToLibrary();
    }
    return;
  }

  if (currentView) {
    currentView.unmount();
    currentView = null;
  }

  document.title = "Stichos";
  currentView = mountLibrary(appRoot, {
    onOpenAddModal: handleOpenAddModal,
    onOpenSettingsModal: handleOpenSettingsModal,
    onSyncItem: handleSyncItem,
    onDeleteItem: handleDeleteItem,
  });
}

async function init() {
  await refreshLibraryData();
  const jobsData = await fetchJobs().catch(() => ({ jobs: [] }));
  appState.jobs = jobsData.jobs || [];
  appState.jobs.forEach((j) => {
    if (j.status === "done" || j.status === "error") {
      knownDoneJobIds.add(j.id);
    }
  });
  if (appState.jobs.some((j) => j.status === "queued" || j.status === "running")) {
    startPollingJobs();
  }
  await renderRoute();
  window.addEventListener("hashchange", renderRoute);
}

init();
