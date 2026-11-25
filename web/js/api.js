async function request(url, options = {}) {
  const resp = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  let payload = null;
  try {
    payload = await resp.json();
  } catch {
    payload = null;
  }
  if (!resp.ok) {
    const msg = (payload && (payload.detail || payload.error)) || `HTTP ${resp.status}`;
    throw new Error(msg);
  }
  return payload;
}

export function fetchLibrary() {
  return request("/api/library");
}

export function fetchItem(itemId) {
  return request(`/api/items/${encodeURIComponent(itemId)}`);
}

export function deleteItem(itemId) {
  return request(`/api/items/${encodeURIComponent(itemId)}`, { method: "DELETE" });
}

export function searchGenius(query, type = "all") {
  const params = new URLSearchParams({ q: query, type });
  return request(`/api/search?${params.toString()}`);
}

export function submitAddAlbum(body) {
  return request("/api/items/album", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function submitAddSong(body) {
  return request("/api/items/song", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function submitSync(itemId, body = {}) {
  return request(`/api/items/${encodeURIComponent(itemId)}/sync`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function fetchJobs() {
  return request("/api/jobs");
}

export function fetchJob(jobId) {
  return request(`/api/jobs/${encodeURIComponent(jobId)}`);
}

export function fetchSettings() {
  return request("/api/settings");
}

export function updateSettings(body) {
  return request("/api/settings", {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export function testWhisperBackend(body = null) {
  return request("/api/settings/test-whisper", {
    method: "POST",
    body: JSON.stringify(body || {}),
  });
}
