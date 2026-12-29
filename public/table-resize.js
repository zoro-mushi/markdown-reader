export const TABLE_WIDTHS_KEY = 'moye_table_widths';
export const MIN_COL_WIDTH = 56;
export const MAX_COL_WIDTH = 1200;
export const MAX_STORED_COL_WIDTH = 2400;
export const AUTO_FIT_MAX_WIDTH = 420;
export const MAX_STORED_DOCS = 50;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function clampColWidth(width, min = MIN_COL_WIDTH, max = MAX_COL_WIDTH) {
  if (!Number.isFinite(width)) return min;
  return Math.round(Math.max(min, Math.min(max, width)));
}

export function isLongHeaderText(text, limit = 16) {
  const s = String(text || '').trim();
  let score = 0;
  for (const ch of s) {
    score += ch.codePointAt(0) <= 0x7f ? 0.55 : 1;
  }
  return score > limit;
}

export function tableFingerprint(headers) {
  const list = Array.isArray(headers) ? headers : [];
  const input = list.map(h => String(h || '').trim()).join('\u001f');
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${list.length}:${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function tableStorageKey(index, headers) {
  return `${index}:${tableFingerprint(headers)}`;
}

function findSavedEntry(docTables, index, headers) {
  if (!isPlainObject(docTables) || !Array.isArray(headers) || headers.length === 0) return null;
  const exactKey = tableStorageKey(index, headers);
  if (Object.hasOwn(docTables, exactKey) && Array.isArray(docTables[exactKey]) && docTables[exactKey].length === headers.length) {
    return { key: exactKey, widths: [...docTables[exactKey]] };
  }
  const suffix = `:${tableFingerprint(headers)}`;
  const matches = Object.entries(docTables).filter(([key, widths]) =>
    key.endsWith(suffix) && Array.isArray(widths) && widths.length === headers.length);
  if (matches.length === 1) {
    return { key: matches[0][0], widths: [...matches[0][1]] };
  }
  return null;
}

export function findSavedTableWidths(docTables, index, headers) {
  return findSavedEntry(docTables, index, headers)?.widths || null;
}

export function validateTableWidthsStore(value) {
  if (!isPlainObject(value)) return false;
  return Object.values(value).every(entry => {
    if (!isPlainObject(entry)) return false;
    if (entry.updatedAt !== undefined && !Number.isFinite(entry.updatedAt)) return false;
    if (!isPlainObject(entry.tables)) return false;
    return Object.values(entry.tables).every(widths =>
      Array.isArray(widths) && widths.length > 0 &&
      widths.every(w => Number.isFinite(w) && w >= MIN_COL_WIDTH && w <= MAX_STORED_COL_WIDTH));
  });
}

export function pruneTableWidthsStore(store, maxDocs = MAX_STORED_DOCS) {
  if (!isPlainObject(store)) return {};
  const entries = Object.entries(store).filter(([, entry]) =>
    isPlainObject(entry) && isPlainObject(entry.tables) && Object.keys(entry.tables).length > 0);
  if (entries.length > maxDocs) {
    entries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
    entries.length = Math.max(0, maxDocs);
  }
  const next = {};
  for (const [docId, entry] of entries) {
    const tables = {};
    for (const [key, widths] of Object.entries(entry.tables)) tables[key] = [...widths];
    next[docId] = {
      ...(entry.updatedAt !== undefined ? { updatedAt: entry.updatedAt } : {}),
      tables
    };
  }
  return next;
}

export function getTableColWidths(table) {
  if (!table || !table.classList?.contains('is-resized')) return null;
  const headerCells = table.tHead?.rows[0]?.cells || table.rows[0]?.cells;
  const colgroup = table.querySelector(':scope > colgroup');
  if (!headerCells?.length || !colgroup) return null;
  const cols = [...colgroup.querySelectorAll('col')];
  if (cols.length !== headerCells.length) return null;
  const widths = cols.map(col => parseFloat(col.style.width));
  if (widths.some(w => !Number.isFinite(w) || w <= 0)) return null;
  return widths.map(w => Math.round(w));
}

function cloneStore(source) {
  const copy = {};
  for (const [docId, entry] of Object.entries(source || {})) {
    if (!isPlainObject(entry) || !isPlainObject(entry.tables)) continue;
    const tables = {};
    for (const [key, widths] of Object.entries(entry.tables)) {
      if (Array.isArray(widths)) tables[key] = [...widths];
    }
    copy[docId] = {
      ...(entry.updatedAt !== undefined ? { updatedAt: entry.updatedAt } : {}),
      tables
    };
  }
  return copy;
}

export function initTableResize({ loadPreference, savePreference, currentDocId } = {}) {
  let store = loadPreference?.(TABLE_WIDTHS_KEY, {}, JSON.parse, validateTableWidthsStore) || {};
  let sessionController = null;
  let resizeObserver = null;
  let activeDrag = null;

  function readLatestStore() {
    try {
      const raw = localStorage.getItem(TABLE_WIDTHS_KEY);
      if (raw === null) return {};
      const parsed = JSON.parse(raw);
      if (validateTableWidthsStore(parsed)) return cloneStore(parsed);
    } catch {
      // Fall back to in-memory snapshot when storage is unavailable or corrupted.
    }
    return cloneStore(store);
  }

  function persistTable(exactKey, matchedKey, nextWidths) {
    const docId = currentDocId?.() || '';
    if (!docId) return;
    const next = readLatestStore();
    const existing = next[docId];
    const tables = existing ? { ...existing.tables } : {};
    if (matchedKey && matchedKey !== exactKey) delete tables[matchedKey];
    if (nextWidths) {
      tables[exactKey] = nextWidths.map(w => clampColWidth(w, MIN_COL_WIDTH, MAX_STORED_COL_WIDTH));
      next[docId] = { updatedAt: Date.now(), tables };
    } else {
      delete tables[exactKey];
      if (Object.keys(tables).length === 0) delete next[docId];
      else next[docId] = { updatedAt: Date.now(), tables };
    }
    store = pruneTableWidthsStore(next);
    savePreference?.(TABLE_WIDTHS_KEY, JSON.stringify(store));
  }

  function finishDrag(cancelled = false) {
    if (!activeDrag) return;
    const drag = activeDrag;
    activeDrag = null;
    drag.escapeController?.abort();
    if (drag.handle.hasPointerCapture?.(drag.pointerId)) {
      drag.handle.releasePointerCapture(drag.pointerId);
    }
    drag.box.classList.remove('is-resizing');
    drag.handle.classList.remove('is-active');
    drag.guide.style.display = '';
    document.body.classList.remove('resizing-table-col');
    if (cancelled) {
      if (drag.wasResized && drag.prevWidths) drag.applyWidths(drag.prevWidths);
      else drag.clearDomWidths();
      return;
    }
    if (drag.moved) drag.commit();
  }

  function resetSession() {
    finishDrag(true);
    sessionController?.abort();
    sessionController = new AbortController();
    resizeObserver?.disconnect();
    resizeObserver = new ResizeObserver(entries => {
      for (const entry of entries) {
        entry.target.__syncTableFrame?.();
      }
    });
    window.addEventListener('blur', () => finishDrag(false), { signal: sessionController.signal });
  }

  function enhance({ table, box, frame, scroll, resetBtn, tableIndex, readCellText }) {
    if (!sessionController || !resizeObserver) resetSession();
    const signal = sessionController.signal;
    const headerRow = table.tHead?.rows[0] || table.rows[0];
    const headerCells = headerRow ? [...headerRow.cells] : [];
    if (!headerCells.length) return;

    const guide = document.createElement('div');
    guide.className = 'table-resize-guide';
    guide.setAttribute('aria-hidden', 'true');
    frame.append(guide);

    const headers = headerCells.map(cell => (readCellText ? readCellText(cell) : cell.textContent.trim()));
    const exactKey = tableStorageKey(tableIndex, headers);
    const docId = currentDocId?.() || '';
    const savedEntry = docId ? findSavedEntry(store[docId]?.tables, tableIndex, headers) : null;
    let matchedKey = savedEntry?.key || null;

    let colgroup = null;
    let cols = [];
    let widths = null;
    const handles = [];

    function maxColumnWidth() {
      return Math.min(MAX_STORED_COL_WIDTH, Math.max(MAX_COL_WIDTH, Math.round(scroll.clientWidth * 0.95)));
    }

    function updateHandleAria() {
      const maxW = maxColumnWidth();
      handles.forEach((handle, i) => {
        const current = widths ? widths[i] : Math.round(headerCells[i].getBoundingClientRect().width);
        handle.setAttribute('aria-valuemin', String(MIN_COL_WIDTH));
        handle.setAttribute('aria-valuemax', String(maxW));
        if (Number.isFinite(current) && current > 0) {
          handle.setAttribute('aria-valuenow', String(current));
          handle.setAttribute('aria-valuetext', `${current} 像素`);
        }
      });
    }

    function syncFrameState() {
      if (!table.isConnected || !scroll.isConnected) return;
      frame.classList.toggle('can-scroll-left', scroll.scrollLeft > 1);
      frame.classList.toggle('can-scroll-right', scroll.scrollLeft + scroll.clientWidth < scroll.scrollWidth - 1);
      frame.classList.toggle('is-scrolled-y', scroll.scrollTop > 1);
      table.classList.toggle('is-narrower', table.classList.contains('is-resized') && table.offsetWidth < scroll.clientWidth - 1);
      updateHandleAria();
    }

    scroll.__syncTableFrame = syncFrameState;
    table.__syncTableFrame = syncFrameState;
    scroll.addEventListener('scroll', syncFrameState, { passive: true, signal });
    resizeObserver.observe(scroll);
    resizeObserver.observe(table);

    function ensureColgroup() {
      if (colgroup && colgroup.isConnected) return;
      colgroup = document.createElement('colgroup');
      cols = headerCells.map(() => {
        const col = document.createElement('col');
        colgroup.append(col);
        return col;
      });
      table.prepend(colgroup);
    }

    function applyWidths(nextWidths) {
      ensureColgroup();
      widths = nextWidths.map(w => clampColWidth(w, MIN_COL_WIDTH, MAX_STORED_COL_WIDTH));
      let total = 0;
      widths.forEach((w, i) => {
        cols[i].style.width = `${w}px`;
        total += w;
      });
      table.style.width = `${total}px`;
      table.classList.add('is-resized');
      resetBtn.hidden = false;
      syncFrameState();
    }

    function ensureLocked() {
      if (table.classList.contains('is-resized') && widths) return;
      const measured = headerCells.map(th =>
        clampColWidth(th.getBoundingClientRect().width, MIN_COL_WIDTH, MAX_STORED_COL_WIDTH));
      applyWidths(measured);
    }

    function clearDomWidths() {
      colgroup?.remove();
      colgroup = null;
      cols = [];
      widths = null;
      table.style.width = '';
      table.classList.remove('is-resized', 'is-narrower');
      resetBtn.hidden = true;
      syncFrameState();
    }

    function commit() {
      if (!widths) return;
      persistTable(exactKey, matchedKey, widths);
      matchedKey = exactKey;
    }

    function resetWidths() {
      finishDrag(false);
      clearDomWidths();
      persistTable(exactKey, matchedKey, null);
      matchedKey = null;
    }

    function setColumnWidth(colIndex, width) {
      ensureLocked();
      const clamped = clampColWidth(width, MIN_COL_WIDTH, maxColumnWidth());
      widths[colIndex] = clamped;
      cols[colIndex].style.width = `${clamped}px`;
      const total = widths.reduce((sum, w) => sum + w, 0);
      table.style.width = `${total}px`;
      syncFrameState();
    }

    function positionGuide(colIndex) {
      const thRect = headerCells[colIndex].getBoundingClientRect();
      const frameRect = frame.getBoundingClientRect();
      const raw = thRect.right - frameRect.left - 1;
      const x = Math.max(0, Math.min(Math.max(0, frame.clientWidth - 2), raw));
      guide.style.left = `${x}px`;
    }

    function autoFitColumn(colIndex) {
      const samples = [headerCells[colIndex]];
      const bodyRows = Array.from(table.rows).filter(row => row !== headerRow);
      const limit = Math.min(bodyRows.length, 150);
      const richCells = [];
      const textCells = [];
      for (let i = 0; i < limit; i++) {
        const cell = bodyRows[i].cells[colIndex];
        if (!cell) continue;
        if (richCells.length < 10 && cell.querySelector('.katex,img,code')) {
          richCells.push(cell);
        }
        textCells.push({ cell, length: (cell.textContent || '').trim().length });
      }
      textCells.sort((a, b) => b.length - a.length);
      const picked = new Set(samples);
      for (const cell of richCells) {
        if (!picked.has(cell)) { picked.add(cell); samples.push(cell); }
      }
      for (const { cell } of textCells.slice(0, 8)) {
        if (!picked.has(cell)) { picked.add(cell); samples.push(cell); }
      }

      const probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden;white-space:nowrap;pointer-events:none;width:max-content;';
      document.body.append(probe);
      let maxMeasured = MIN_COL_WIDTH;
      try {
        for (const cell of samples) {
          const style = getComputedStyle(cell);
          probe.style.font = style.font;
          probe.style.fontVariantNumeric = style.fontVariantNumeric;
          probe.style.letterSpacing = style.letterSpacing;
          const clone = cell.cloneNode(true);
          clone.querySelectorAll('.table-col-resizer,.table-resize-guide,button,[hidden]').forEach(el => el.remove());
          probe.replaceChildren(...clone.childNodes);
          const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
          const measured = Math.ceil(probe.getBoundingClientRect().width) + padding + 6;
          if (measured > maxMeasured) maxMeasured = measured;
        }
      } finally {
        probe.remove();
      }
      const fitted = clampColWidth(maxMeasured, MIN_COL_WIDTH, AUTO_FIT_MAX_WIDTH);
      ensureLocked();
      setColumnWidth(colIndex, fitted);
      commit();
    }

    headerCells.forEach((th, colIndex) => {
      th.classList.toggle('is-long-header', isLongHeaderText(headers[colIndex]));
      const handle = document.createElement('div');
      handle.className = 'table-col-resizer';
      handle.setAttribute('role', 'separator');
      handle.setAttribute('tabindex', '0');
      handle.setAttribute('aria-orientation', 'vertical');
      handle.setAttribute('aria-label', `调整第 ${colIndex + 1} 列宽度${headers[colIndex] ? `（${headers[colIndex]}）` : ''}`);
      handle.setAttribute('aria-valuemin', String(MIN_COL_WIDTH));
      handle.setAttribute('aria-valuemax', String(MAX_COL_WIDTH));
      handle.title = '拖动调整列宽；双击自适应内容；方向键微调';
      handles.push(handle);
      th.append(handle);

      handle.addEventListener('pointerdown', event => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.stopPropagation();
        finishDrag(false);
        handle.focus({ preventScroll: true });
        const escapeController = new AbortController();
        activeDrag = {
          colIndex,
          handle,
          box,
          guide,
          pointerId: event.pointerId,
          startX: event.clientX,
          startWidth: Math.round(th.getBoundingClientRect().width),
          moved: false,
          wasResized: table.classList.contains('is-resized'),
          prevWidths: widths ? [...widths] : null,
          escapeController,
          applyWidths,
          clearDomWidths,
          commit
        };
        window.addEventListener('keydown', keyEvent => {
          if (keyEvent.key !== 'Escape') return;
          keyEvent.preventDefault();
          keyEvent.stopPropagation();
          finishDrag(true);
        }, { capture: true, signal: escapeController.signal });
        handle.setPointerCapture?.(event.pointerId);
        box.classList.add('is-resizing');
        handle.classList.add('is-active');
        guide.style.display = 'block';
        document.body.classList.add('resizing-table-col');
        positionGuide(colIndex);
      }, { signal });

      handle.addEventListener('pointermove', event => {
        if (!activeDrag || activeDrag.handle !== handle || event.pointerId !== activeDrag.pointerId) return;
        const delta = event.clientX - activeDrag.startX;
        if (!activeDrag.moved) {
          if (Math.abs(delta) < 2) return;
          activeDrag.moved = true;
          ensureLocked();
        }
        setColumnWidth(colIndex, activeDrag.startWidth + delta);
        positionGuide(colIndex);
      }, { signal });

      handle.addEventListener('pointerup', event => {
        if (activeDrag?.handle !== handle || event.pointerId !== activeDrag.pointerId) return;
        finishDrag(false);
      }, { signal });

      handle.addEventListener('pointercancel', event => {
        if (activeDrag?.handle !== handle || event.pointerId !== activeDrag.pointerId) return;
        finishDrag(true);
      }, { signal });

      handle.addEventListener('lostpointercapture', event => {
        if (activeDrag?.handle !== handle || event.pointerId !== activeDrag.pointerId) return;
        finishDrag(false);
      }, { signal });

      handle.addEventListener('click', event => {
        event.stopPropagation();
      }, { signal });

      handle.addEventListener('dblclick', event => {
        event.preventDefault();
        event.stopPropagation();
        autoFitColumn(colIndex);
      }, { signal });

      handle.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Enter') {
          autoFitColumn(colIndex);
          return;
        }
        ensureLocked();
        const step = event.shiftKey ? 32 : 8;
        const nextWidth = event.key === 'Home' ? MIN_COL_WIDTH
          : event.key === 'End' ? maxColumnWidth()
            : widths[colIndex] + (event.key === 'ArrowRight' ? step : -step);
        setColumnWidth(colIndex, nextWidth);
        commit();
      }, { signal });
    });

    resetBtn.onclick = () => resetWidths();

    if (savedEntry) {
      applyWidths(savedEntry.widths);
    } else {
      syncFrameState();
    }
    requestAnimationFrame(syncFrameState);
  }

  return { resetSession, enhance };
}
