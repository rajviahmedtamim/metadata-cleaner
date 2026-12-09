const MAX_FILES = 50;
const MAX_BYTES = 500 * 1024 * 1024;
const $ = (id) => document.getElementById(id);

let items = [];
let busy = false;

const SVG_DOWNLOAD = `<svg class="btn-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
const SVG_CHECK = `<svg class="btn-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatMs(ms) {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function setNotice(msg) {
  const el = $("notice");
  el.textContent = msg || "";
  el.hidden = !msg;
}

function setProgress(visible, text = "", pct = 0) {
  $("progress-wrap").hidden = !visible;
  if (visible) {
    $("progress-text").textContent = text;
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    $("progress-pct").textContent = `${clamped}%`;
    $("progress-fill").style.width = `${clamped}%`;
  }
}

function detectSupported(b) {
  if (b.length < 12) return false;
  const str = (s, e) => String.fromCharCode(...b.subarray(s, e));
  if (b[0] === 0xff && b[1] === 0xd8) return true;
  if (b[0] === 0x89 && str(1, 4) === "PNG") return true;
  if (str(0, 4) === "RIFF" && str(8, 12) === "WEBP") return true;
  const box = str(4, 8), brand = str(8, 12);
  if (["ftyp", "moov", "mdat", "wide"].includes(box) && !/^(heic|heix|mif1|avif)/.test(brand)) return true;
  return false;
}

function uniqueName(stem, ext, excludeItem) {
  let name = `${stem}.${ext}`;
  for (let n = 2; items.some((i) => i !== excludeItem && i.name === name); n++) {
    name = `${stem}-${n}.${ext}`;
  }
  return name;
}

function createRow(file) {
  const li = document.createElement("li");
  li.className = "file-item";

  const row = document.createElement("div");
  row.className = "file-row";

  const box = document.createElement("input");
  box.type = "checkbox";
  box.className = "row-check";
  box.checked = true;
  box.disabled = true;
  box.setAttribute("aria-label", `Select ${file.name}`);
  box.onchange = refresh;

  const isVideo = file.type.startsWith("video/") || /\.(mp4|mov)$/i.test(file.name);
  const thumb = document.createElement(isVideo ? "video" : "img");
  thumb.className = "thumb";
  const thumbUrl = URL.createObjectURL(file);
  thumb.src = thumbUrl;
  if (isVideo) {
    thumb.muted = true;
    thumb.preload = "metadata";
  } else {
    thumb.alt = "";
  }

  const info = document.createElement("div");
  info.className = "file-info";

  const nameEl = document.createElement("span");
  nameEl.className = "file-name";
  nameEl.textContent = file.name;
  nameEl.title = file.name;

  const metaEl = document.createElement("div");
  metaEl.className = "file-meta";
  metaEl.textContent = `${formatBytes(file.size)} · Waiting to check…`;

  info.append(nameEl, metaEl);

  const right = document.createElement("div");
  right.className = "file-right";

  const badge = document.createElement("span");
  badge.className = "badge checking";
  badge.innerHTML = `<span class="spinner"></span><span>Queued</span>`;

  const dlBtn = document.createElement("button");
  dlBtn.type = "button";
  dlBtn.className = "btn btn-row-dl";
  dlBtn.hidden = true;
  dlBtn.innerHTML = `${SVG_DOWNLOAD}<span>Download</span>`;

  const rmBtn = document.createElement("button");
  rmBtn.type = "button";
  rmBtn.className = "btn-remove";
  rmBtn.title = "Remove file";
  rmBtn.setAttribute("aria-label", `Remove ${file.name}`);
  rmBtn.textContent = "×";

  right.append(badge, dlBtn, rmBtn);
  row.append(box, thumb, info, right);
  li.append(row);
  $("list").append(li);

  let detailsEl = null;

  const item = {
    file,
    li,
    box,
    dlBtn,
    rmBtn,
    state: "checking", // checking | ready | cleaning | cleaned | error
    input: null,
    found: [],
    data: null,
    mime: null,
    name: null,
    downloaded: false,
    setMeta(text) {
      metaEl.textContent = text;
    },
    setBadge(text, kind, spinning = false) {
      badge.className = `badge ${kind}`;
      badge.innerHTML = "";
      if (spinning) {
        const sp = document.createElement("span");
        sp.className = "spinner";
        badge.append(sp);
      }
      const span = document.createElement("span");
      span.textContent = text;
      badge.append(span);
    },
    setActive(on) {
      li.classList.toggle("active", on);
    },
    setDownloaded(on) {
      item.downloaded = on;
      dlBtn.classList.toggle("saved", on);
      dlBtn.innerHTML = on ? `${SVG_CHECK}<span>Downloaded</span>` : `${SVG_DOWNLOAD}<span>Download</span>`;
    },
    showDetails(found) {
      if (detailsEl) detailsEl.remove();
      if (!found.length) return;
      detailsEl = document.createElement("details");
      detailsEl.className = "file-details";
      const summary = document.createElement("summary");
      const hasRisk = found.some((f) => f.risk);
      summary.textContent = `${found.length} metadata item${found.length === 1 ? "" : "s"} detected${hasRisk ? " · includes GPS location" : ""}`;
      if (hasRisk) summary.className = "risk";
      const dl = document.createElement("dl");
      for (const f of found) {
        const dt = document.createElement("dt");
        const dd = document.createElement("dd");
        dt.textContent = f.label;
        dd.textContent = f.value;
        dl.append(dt, dd);
      }
      detailsEl.append(summary, dl);
      li.append(detailsEl);
    },
    release() {
      URL.revokeObjectURL(thumbUrl);
      item.input = null;
      item.data = null;
    }
  };

  dlBtn.onclick = () => {
    if (!item.data) return;
    save(item.data, item.mime, item.name);
    item.setDownloaded(true);
  };

  rmBtn.onclick = () => {
    if (busy) return;
    item.release();
    li.remove();
    items = items.filter((x) => x !== item);
    if (!items.length) {
      $("panel").hidden = true;
      $("drop").classList.remove("compact");
      setNotice("");
    }
    refresh();
  };

  return item;
}

const nextFrame = () => new Promise((r) => setTimeout(r, 16));

async function addFiles(fileList) {
  if (busy) return;
  const files = [...fileList];
  if (!files.length) return;

  const room = MAX_FILES - items.length;
  if (room <= 0) {
    setNotice(`Batch limit is ${MAX_FILES} files. Clear or remove files to add more.`);
    return;
  }
  setNotice(
    files.length > room
      ? `Limit is ${MAX_FILES} files at once. Added ${room} file${room === 1 ? "" : "s"}; ${files.length - room} skipped.`
      : ""
  );

  const batch = files.slice(0, room).map((f) => {
    const it = createRow(f);
    items.push(it);
    return it;
  });

  $("panel").hidden = false;
  $("drop").classList.add("compact");
  busy = true;
  refresh();

  for (let idx = 0; idx < batch.length; idx++) {
    const item = batch[idx];
    item.setActive(true);
    item.setBadge("Checking…", "checking", true);
    item.setMeta(`${formatBytes(item.file.size)} · Inspecting metadata…`);
    setProgress(
      true,
      `Checking ${idx + 1} of ${batch.length}: ${item.file.name}`,
      (idx / batch.length) * 100
    );
    await nextFrame();

    const t0 = performance.now();
    try {
      if (item.file.size > MAX_BYTES) throw new Error("Exceeds 500 MB limit");
      const buf = await item.file.arrayBuffer();
      const input = new Uint8Array(buf);
      if (!detectSupported(input)) throw new Error("Unsupported format");

      let found = [];
      try {
        found = inspect(input);
      } catch (_) {}

      const elapsed = performance.now() - t0;
      item.input = input;
      item.found = found;
      item.state = "ready";
      item.box.disabled = false;
      item.box.checked = true;
      item.showDetails(found);
      item.setMeta(
        `${formatBytes(item.file.size)} · Checked in ${formatMs(elapsed)}${
          found.length ? ` · ${found.length} detail${found.length === 1 ? "" : "s"} found` : " · No metadata detected"
        }`
      );
      item.setBadge(found.length ? `Ready · ${found.length} found` : "Ready", "ready");
    } catch (err) {
      const elapsed = performance.now() - t0;
      item.state = "error";
      item.box.checked = false;
      item.box.disabled = true;
      item.setMeta(`${formatBytes(item.file.size)} · Failed in ${formatMs(elapsed)}`);
      item.setBadge(err.message || "Error", "error");
    }
    item.setActive(false);
    setProgress(true, `Checked ${idx + 1} of ${batch.length}`, ((idx + 1) / batch.length) * 100);
    refresh();
  }

  busy = false;
  setProgress(false);
  refresh();
}

async function runClean() {
  if (busy) return;
  const targets = items.filter((i) => i.state === "ready" && i.box.checked);
  if (!targets.length) return;

  busy = true;
  refresh();

  for (let idx = 0; idx < targets.length; idx++) {
    const item = targets[idx];
    item.state = "cleaning";
    item.setActive(true);
    item.setBadge("Cleaning…", "cleaning", true);
    item.setMeta(`${formatBytes(item.file.size)} · Stripping metadata…`);
    setProgress(
      true,
      `Cleaning ${idx + 1} of ${targets.length}: ${item.file.name}`,
      (idx / targets.length) * 100
    );

    const t0 = performance.now();
    const timer = setInterval(() => {
      const sec = ((performance.now() - t0) / 1000).toFixed(1);
      item.setBadge(`Cleaning… ${sec}s`, "cleaning", true);
    }, 250);

    await nextFrame();

    try {
      const out = Cleaner.clean(item.input);
      const left = inspect(out.data);
      const elapsed = performance.now() - t0;
      const saved = Math.max(0, item.file.size - out.data.length);
      const stem = item.file.name.replace(/\.[^.]*$/, "");

      item.name = uniqueName(`${stem}-clean`, out.ext, item);
      item.data = out.data;
      item.mime = out.mime;
      item.input = null; // free original bytes
      item.state = "cleaned";
      item.dlBtn.hidden = false;
      item.setDownloaded(false);

      const savedText = saved > 0 ? ` · -${formatBytes(saved)}` : "";
      item.setMeta(
        `${formatBytes(out.data.length)}${savedText} · Cleaned in ${formatMs(elapsed)}`
      );

      if (left.length) {
        item.setBadge(`Cleaned (${left.length} remain)`, "warn");
      } else if (item.found.length) {
        item.setBadge(`Cleaned · ${item.found.length} removed`, "ok");
      } else {
        item.setBadge("Cleaned · Verified", "ok");
      }
    } catch (err) {
      item.state = "error";
      item.box.checked = false;
      item.box.disabled = true;
      item.setBadge(err.message || "Clean failed", "error");
    } finally {
      clearInterval(timer);
      item.setActive(false);
    }

    setProgress(true, `Cleaned ${idx + 1} of ${targets.length}`, ((idx + 1) / targets.length) * 100);
    refresh();
  }

  busy = false;
  setProgress(false);
  refresh();
}

function refresh() {
  const total = items.length;
  const totalBytes = items.reduce((s, i) => s + i.file.size, 0);
  const selectable = items.filter((i) => i.state === "ready" || i.state === "cleaned");
  const selected = selectable.filter((i) => i.box.checked);
  const readySelected = items.filter((i) => i.state === "ready" && i.box.checked);
  const cleanedAll = items.filter((i) => i.state === "cleaned");
  const cleanedSelected = cleanedAll.filter((i) => i.box.checked);
  const totalMetadata = items.reduce((s, i) => s + (i.found ? i.found.length : 0), 0);

  $("count-label").textContent = `${total} file${total === 1 ? "" : "s"} loaded`;
  $("meta-summary").textContent = total
    ? `${formatBytes(totalBytes)} · ${totalMetadata} metadata item${totalMetadata === 1 ? "" : "s"} detected`
    : "";

  $("all").disabled = busy || !selectable.length;
  $("all").checked = selectable.length > 0 && selected.length === selectable.length;
  $("all").indeterminate = selected.length > 0 && selected.length < selectable.length;

  $("add-more").disabled = busy || items.length >= MAX_FILES;
  $("reset").disabled = busy;
  items.forEach((i) => {
    i.rmBtn.disabled = busy;
    if (i.state === "ready" || i.state === "cleaned") i.box.disabled = busy;
    i.dlBtn.disabled = busy;
  });

  // Clean button
  const cleanBtn = $("clean-btn");
  cleanBtn.disabled = busy || !readySelected.length;
  cleanBtn.hidden = !items.some((i) => i.state === "ready") && cleanedAll.length > 0;
  $("clean-btn-label").textContent = readySelected.length
    ? `Clean Metadata (${readySelected.length})`
    : "Clean Metadata";

  // Download button
  const dlBtn = $("download-btn");
  dlBtn.hidden = cleanedAll.length === 0;
  dlBtn.disabled = busy || !cleanedSelected.length;
  if (cleanedSelected.length > 1) {
    const zipBytes = cleanedSelected.reduce((s, i) => s + i.data.length, 0);
    $("download-btn-label").textContent = `Download All (${cleanedSelected.length} as ZIP · ${formatBytes(zipBytes)})`;
  } else if (cleanedSelected.length === 1) {
    $("download-btn-label").textContent = "Download File";
  } else {
    $("download-btn-label").textContent = "Download Selected";
  }

  // Status hints
  if (busy) {
    $("list-hint").textContent = "Processing batch…";
    $("footer-status").textContent = "Working locally on your device…";
  } else if (cleanedAll.length && !items.some((i) => i.state === "ready")) {
    $("list-hint").textContent = "Download individual files on the right, or all at once below";
    $("footer-status").textContent = `${cleanedAll.length} of ${total} cleaned · ${cleanedSelected.length} selected for download`;
  } else if (readySelected.length) {
    $("list-hint").textContent = "Review detected metadata, then click Clean Metadata";
    $("footer-status").textContent = `${readySelected.length} file${readySelected.length === 1 ? "" : "s"} ready to clean`;
  } else {
    $("list-hint").textContent = "Select files to clean or download";
    $("footer-status").textContent = "No files selected";
  }
}

function save(bytes, mime, name) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// Event bindings
$("clean-btn").onclick = runClean;

$("download-btn").onclick = () => {
  const picked = items.filter((i) => i.state === "cleaned" && i.box.checked);
  if (!picked.length) return;
  if (picked.length === 1) {
    save(picked[0].data, picked[0].mime, picked[0].name);
  } else {
    save(Cleaner.zip(picked), "application/zip", "cleaned-files.zip");
  }
  picked.forEach((i) => i.setDownloaded(true));
};

$("all").onchange = (e) => {
  items.forEach((i) => {
    if (i.state === "ready" || i.state === "cleaned") i.box.checked = e.target.checked;
  });
  refresh();
};

$("add-more").onclick = () => {
  if (!busy) $("input").click();
};

$("reset").onclick = () => {
  if (busy) return;
  items.forEach((i) => i.release());
  items = [];
  $("list").replaceChildren();
  $("panel").hidden = true;
  $("drop").classList.remove("compact");
  setNotice("");
  setProgress(false);
  refresh();
};

$("input").onchange = (e) => {
  addFiles(e.target.files).then(() => { e.target.value = ""; });
};

window.addEventListener("paste", (e) => {
  if (e.clipboardData && e.clipboardData.files.length) addFiles(e.clipboardData.files);
});

for (const type of ["dragover", "dragleave", "drop"]) {
  window.addEventListener(type, (e) => {
    e.preventDefault();
    $("drop").classList.toggle("over", type === "dragover");
    if (type === "drop" && e.dataTransfer && e.dataTransfer.files.length) {
      addFiles(e.dataTransfer.files);
    }
  });
}
