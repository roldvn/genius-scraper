import { icon } from "./icons.js";
import { appState } from "./state.js";

let dialogRoot = null;

function ensureRoot() {
  if (!dialogRoot) {
    dialogRoot = document.createElement("div");
    dialogRoot.id = "dialogRoot";
    document.body.appendChild(dialogRoot);
  }
  return dialogRoot;
}

function openDialog({
  title = "",
  message = "",
  confirmLabel = "Aceptar",
  cancelLabel = "Cancelar",
  alertOnly = false,
} = {}) {
  return new Promise((resolve) => {
    const root = ensureRoot();
    const previousModalState = appState.modalOpen;
    appState.modalOpen = true;
    root.innerHTML = "";

    const backdrop = document.createElement("div");
    backdrop.className = "dialog-backdrop";

    const card = document.createElement("div");
    card.className = "dialog-card";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.setAttribute("aria-label", title || "Diálogo");

    const head = document.createElement("div");
    head.className = "dialog-head";
    const iconWrap = document.createElement("span");
    iconWrap.className = "dialog-icon";
    iconWrap.appendChild(icon("alertCircle", 18));
    const heading = document.createElement("h2");
    heading.className = "dialog-title";
    heading.textContent = title || (alertOnly ? "Aviso" : "¿Continuar?");
    head.appendChild(iconWrap);
    head.appendChild(heading);

    const messageEl = document.createElement("div");
    messageEl.className = "dialog-message";
    messageEl.textContent = message || "";

    const actions = document.createElement("div");
    actions.className = "dialog-actions";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "secondary-btn";
    cancelBtn.textContent = cancelLabel;

    const confirmBtn = document.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.className = alertOnly ? "primary-btn" : "primary-btn dialog-confirm";
    confirmBtn.textContent = confirmLabel;

    function cleanup(result) {
      document.removeEventListener("keydown", onKeyDown, true);
      appState.modalOpen = previousModalState;
      root.innerHTML = "";
      resolve(result);
    }

    function onKeyDown(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cleanup(alertOnly);
      }
    }

    cancelBtn.addEventListener("click", () => cleanup(false));
    confirmBtn.addEventListener("click", () => cleanup(true));
    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop) cleanup(alertOnly);
    });
    document.addEventListener("keydown", onKeyDown, true);

    if (!alertOnly) actions.appendChild(cancelBtn);
    actions.appendChild(confirmBtn);
    card.appendChild(head);
    if (message) card.appendChild(messageEl);
    card.appendChild(actions);
    backdrop.appendChild(card);
    root.appendChild(backdrop);
    confirmBtn.focus();
  });
}

export function confirmDialog(options = {}) {
  return openDialog({ ...options, alertOnly: false });
}

export function alertDialog(options = {}) {
  return openDialog({
    ...options,
    alertOnly: true,
    confirmLabel: options.confirmLabel || "Aceptar",
  });
}
