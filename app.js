(() => {
  'use strict';

  const SOURCES = [
    { key: 'windows', label: 'Windows', color: '#2563eb' },
    { key: 'chrome', label: 'Chrome', color: '#059669' },
    { key: 'android', label: 'Android', color: '#7c3aed' },
    { key: 'location', label: '移動・場所', color: '#ea580c' },
    { key: 'wellness', label: 'ウェルネス', color: '#0d9488' },
    { key: 'comments', label: 'コメント', color: '#db2777' },
  ];

  const ZOOM_LEVELS = [48, 72, 108, 156, 220]; // px per hour
  const STORAGE_KEY = 'life_timeline_settings_v1';

  const isGasHosted = () =>
    typeof window.google !== 'undefined' &&
    window.google.script &&
    window.google.script.run;

  const state = {
    date: getTodayStr(),
    events: [],
    comments: [],
    activeLanes: new Set(SOURCES.map((s) => s.key)),
    search: '',
    view: 'timeline', // 'timeline' | 'list'
    zoomIdx: 1,
    selectedItem: null, // { type: 'event'|'comment'|'group', data }
    settings: loadSettings(),
  };

  function loadSettings() {
    const params = new URLSearchParams(window.location.search || '');
    const qEndpoint = (params.get('endpoint') || '').trim();
    const qToken = (params.get('token') || '').trim();
    const initEndpoint =
      qEndpoint ||
      (typeof window.__INIT_ENDPOINT__ === 'string' ? window.__INIT_ENDPOINT__.trim() : '');
    const initToken =
      qToken ||
      (typeof window.__INIT_TOKEN__ === 'string' ? window.__INIT_TOKEN__.trim() : '');

    const isLocalOrigin =
      !isGasHosted() &&
      window.location.origin &&
      (window.location.origin.includes('127.0.0.1') || window.location.origin.includes('localhost'));

    const defaults = {
      mode: isLocalOrigin && !initEndpoint ? 'local' : 'gas',
      endpoint: initEndpoint || (isLocalOrigin ? `${window.location.origin}/api` : ''),
      token: initToken || (isLocalOrigin && !initEndpoint ? 'local-dev-token' : ''),
      dark: false,
      minDurationSec: 60,
      zoomIdx: 1,
      hiddenLanes: [],
    };
    let merged = defaults;
    try {
      const raw = localStorage.getItem(STORAGE_KEY) || sessionStorage.getItem(STORAGE_KEY);
      if (raw) merged = { ...defaults, ...JSON.parse(raw) };
    } catch {
      try {
        const raw = sessionStorage.getItem(STORAGE_KEY);
        if (raw) merged = { ...defaults, ...JSON.parse(raw) };
      } catch {
        // storage unavailable in restricted iframe
      }
    }
    if (initEndpoint) {
      merged = { ...merged, mode: 'gas', endpoint: initEndpoint };
    }
    if (initToken) {
      merged = { ...merged, mode: 'gas', token: initToken };
    }
    if (typeof merged.zoomIdx !== 'number' || merged.zoomIdx < 0 || merged.zoomIdx >= ZOOM_LEVELS.length) {
      merged.zoomIdx = 1;
    }
    return merged;
  }

  function saveSettings(next) {
    state.settings = { ...state.settings, ...next };
    const serialized = JSON.stringify(state.settings);
    try {
      localStorage.setItem(STORAGE_KEY, serialized);
    } catch {
      try {
        sessionStorage.setItem(STORAGE_KEY, serialized);
      } catch {
        // memory-only fallback
      }
    }
  }

  // ---------- Date / Time Helpers ----------
  function getTodayStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function shiftDate(dateStr, deltaDays) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d + deltaDays);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  }

  function parseMinutesOfDay(isoStr, baseDateStr) {
    if (!isoStr) return 0;
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return 0;
    const [by, bm, bd] = baseDateStr.split('-').map(Number);
    const dayStart = new Date(by, bm - 1, bd, 0, 0, 0, 0);
    const diffMin = (d.getTime() - dayStart.getTime()) / 60000;
    return Math.max(0, Math.min(1440, diffMin));
  }

  function formatTimeHHMM(isoStr) {
    if (!isoStr) return '--:--';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '--:--';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function formatDuration(startIso, endIso) {
    const s = new Date(startIso).getTime();
    const e = new Date(endIso || startIso).getTime();
    if (Number.isNaN(s) || Number.isNaN(e) || e <= s) return '0分';
    const totalSec = Math.round((e - s) / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const sec = totalSec % 60;
    if (h > 0) return `${h}時間${m}分`;
    if (m > 0) return `${m}分${sec > 0 && m < 5 ? sec + '秒' : ''}`;
    return `${sec}秒`;
  }

  function formatShortMinutes(totalMin) {
    const m = Math.round(totalMin);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    const rem = m % 60;
    return rem > 0 ? `${h}h${rem}m` : `${h}h`;
  }

  function makeLocalIso(dateStr, hhmm) {
    const safe = hhmm && /^\d{2}:\d{2}/.test(hhmm) ? hhmm : '00:00';
    return `${dateStr}T${safe}:00+09:00`;
  }

  function minutesToHHMM(min) {
    const clamped = Math.max(0, Math.min(1439, Math.round(min)));
    const h = Math.floor(clamped / 60);
    const m = clamped % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  // ---------- API Client ----------
  async function apiCall(payload, overrideSettings = null) {
    const cfg = overrideSettings || state.settings;
    const req = { ...payload, token: cfg.token };

    if (isGasHosted() && cfg.mode === 'gas') {
      return new Promise((resolve, reject) => {
        window.google.script.run
          .withSuccessHandler(resolve)
          .withFailureHandler((err) => reject(new Error(err.message || String(err))))
          .apiHandle(req);
      });
    }

    const url = cfg.endpoint;
    if (!url) throw new Error('API URL が設定されていません。⚙ 設定から入力してください。');

    const isRead = ['ping', 'dates', 'day'].includes(req.action);
    if (isRead) {
      const u = new URL(url);
      Object.entries(req).forEach(([k, v]) => {
        if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
      });
      const res = await fetch(u.toString(), { method: 'GET', redirect: 'follow' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    } else {
      // GAS で CORS プリフライトを避けるため text/plain を使用
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(req),
        redirect: 'follow',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }
  }

  // ---------- DOM Refs ----------
  const $ = (id) => document.getElementById(id);
  const el = {
    connectionBadge: $('connectionBadge'),
    datePicker: $('datePicker'),
    prevDayBtn: $('prevDayBtn'),
    nextDayBtn: $('nextDayBtn'),
    todayBtn: $('todayBtn'),
    refreshBtn: $('refreshBtn'),
    viewTimelineBtn: $('viewTimelineBtn'),
    viewListBtn: $('viewListBtn'),
    addCommentBtn: $('addCommentBtn'),
    csvExportBtn: $('csvExportBtn'),
    toggleDetailBtn: $('toggleDetailBtn'),
    themeBtn: $('themeBtn'),
    settingsBtn: $('settingsBtn'),
    laneFilters: $('laneFilters'),
    minDurationSelect: $('minDurationSelect'),
    searchInput: $('searchInput'),
    zoomControls: $('zoomControls'),
    zoomOutBtn: $('zoomOutBtn'),
    zoomInBtn: $('zoomInBtn'),
    zoomValue: $('zoomValue'),
    timelineView: $('timelineView'),
    timelineHeader: $('timelineHeader'),
    timelineScroll: $('timelineScroll'),
    timelineCanvas: $('timelineCanvas'),
    timeAxis: $('timeAxis'),
    nowLine: $('nowLine'),
    nowLabel: $('nowLabel'),
    listView: $('listView'),
    feedList: $('feedList'),
    detailPanel: $('detailPanel'),
    hideDetailPanelBtn: $('hideDetailPanelBtn'),
    detailEmpty: $('detailEmpty'),
    detailContent: $('detailContent'),
    closeDetailBtn: $('closeDetailBtn'),
    detailSourceBadge: $('detailSourceBadge'),
    detailTitle: $('detailTitle'),
    detailSubtitle: $('detailSubtitle'),
    detailUrl: $('detailUrl'),
    detailStart: $('detailStart'),
    detailEnd: $('detailEnd'),
    detailDuration: $('detailDuration'),
    detailExtraMeta: $('detailExtraMeta'),
    groupItemsSection: $('groupItemsSection'),
    groupItemsCount: $('groupItemsCount'),
    groupItemsList: $('groupItemsList'),
    deleteItemBtn: $('deleteItemBtn'),
    linkedCommentsSection: $('linkedCommentsSection'),
    linkedCommentList: $('linkedCommentList'),
    inlineCommentForm: $('inlineCommentForm'),
    inlineCommentText: $('inlineCommentText'),
    inlineCommentTags: $('inlineCommentTags'),
    inlineCommentSubmitBtn: $('inlineCommentSubmitBtn'),
    sideCommentCount: $('sideCommentCount'),
    sideCommentList: $('sideCommentList'),
    commentModal: $('commentModal'),
    commentModalTitle: $('commentModalTitle'),
    commentForm: $('commentForm'),
    commentSubmitBtn: $('commentSubmitBtn'),
    editCommentId: $('editCommentId'),
    commentTime: $('commentTime'),
    commentEndTime: $('commentEndTime'),
    commentText: $('commentText'),
    commentTags: $('commentTags'),
    csvModal: $('csvModal'),
    csvForm: $('csvForm'),
    csvRangePreset: $('csvRangePreset'),
    csvCustomRow: $('csvCustomRow'),
    csvFromDate: $('csvFromDate'),
    csvToDate: $('csvToDate'),
    csvSaveDrive: $('csvSaveDrive'),
    csvStatusMsg: $('csvStatusMsg'),
    csvRunBtn: $('csvRunBtn'),
    settingsModal: $('settingsModal'),
    settingsForm: $('settingsForm'),
    apiMode: $('apiMode'),
    apiEndpoint: $('apiEndpoint'),
    apiToken: $('apiToken'),
    testConnectionBtn: $('testConnectionBtn'),
    testResult: $('testResult'),
    hoverTooltip: $('hoverTooltip'),
    toast: $('toast'),
  };

  function showTooltip(e, timeText, titleText, subText) {
    if (!el.hoverTooltip) return;
    el.hoverTooltip.innerHTML = '';
    const tEl = document.createElement('div');
    tEl.className = 'tt-time';
    tEl.textContent = timeText;
    const mEl = document.createElement('div');
    mEl.textContent = titleText;
    el.hoverTooltip.append(tEl, mEl);
    if (subText) {
      const sEl = document.createElement('div');
      sEl.className = 'tt-sub';
      sEl.textContent = subText;
      el.hoverTooltip.appendChild(sEl);
    }
    el.hoverTooltip.classList.remove('hidden');
    moveTooltip(e);
  }

  function moveTooltip(e) {
    if (!el.hoverTooltip || el.hoverTooltip.classList.contains('hidden')) return;
    const pad = 14;
    const w = el.hoverTooltip.offsetWidth || 240;
    const h = el.hoverTooltip.offsetHeight || 60;
    let x = e.clientX + pad;
    let y = e.clientY + pad;
    if (x + w > window.innerWidth - 8) x = Math.max(8, e.clientX - w - pad);
    if (y + h > window.innerHeight - 8) y = Math.max(8, e.clientY - h - pad);
    el.hoverTooltip.style.left = `${x}px`;
    el.hoverTooltip.style.top = `${y}px`;
  }

  function hideTooltip() {
    if (el.hoverTooltip) el.hoverTooltip.classList.add('hidden');
  }

  let toastTimer = null;
  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.add('hidden'), 2800);
  }

  // ---------- Data Loading (キャッシュ即表示 ＋ 更新完了の瞬間に差し替え) ----------
  const DAY_CACHE_PREFIX = 'lt_day_cache_v1_';
  let loadSeq = 0;

  function readDayCache(dateStr) {
    try {
      const raw = localStorage.getItem(DAY_CACHE_PREFIX + dateStr);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.events) && Array.isArray(parsed.comments)) {
        return parsed;
      }
    } catch (_e) {}
    return null;
  }

  function writeDayCache(dateStr, events, comments) {
    try {
      localStorage.setItem(
        DAY_CACHE_PREFIX + dateStr,
        JSON.stringify({ events, comments, savedAt: Date.now() })
      );
      // 古いキャッシュが増えすぎないよう直近5日分だけ残す
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(DAY_CACHE_PREFIX)) keys.push(k);
      }
      if (keys.length > 5) {
        keys.sort().slice(0, keys.length - 5).forEach((k) => {
          try { localStorage.removeItem(k); } catch (_e) {}
        });
      }
    } catch (_e) {}
  }

  async function loadDay({ showToastOnSuccess = false } = {}) {
    const reqDate = state.date;
    const mySeq = ++loadSeq;
    el.datePicker.value = reqDate;
    updateConnectionBadge();

    // キャッシュがあり、かつ画面がまだ空（初回ロード）または別日付への切替直後ならキャッシュを即描画
    const cached = readDayCache(reqDate);
    if (cached && state.loadedDate !== reqDate) {
      state.events = cached.events;
      state.comments = cached.comments;
      state.loadedDate = reqDate;
      render();
    }

    if (el.refreshBtn) el.refreshBtn.classList.add('is-loading');
    try {
      const res = await apiCall({ action: 'day', date: reqDate });
      if (mySeq !== loadSeq) return; // より新しいリクエストを優先
      if (!res.ok) throw new Error(res.error || 'データ取得に失敗しました');

      const nextEvents = Array.isArray(res.data?.events) ? res.data.events : [];
      const nextComments = Array.isArray(res.data?.comments) ? res.data.comments : [];
      writeDayCache(reqDate, nextEvents, nextComments);

      // 現在のスクロール位置を保持したまま、最新データが揃った瞬間に一括差し替え
      const prevScrollTop = el.timelineScroll ? el.timelineScroll.scrollTop : 0;
      const prevScrollLeft = el.timelineScroll ? el.timelineScroll.scrollLeft : 0;
      const wasSameDate = state.loadedDate === reqDate;

      state.events = nextEvents;
      state.comments = nextComments;
      state.loadedDate = reqDate;
      render();

      if (wasSameDate && el.timelineScroll) {
        el.timelineScroll.scrollTop = prevScrollTop;
        el.timelineScroll.scrollLeft = prevScrollLeft;
      }
      if (showToastOnSuccess) {
        showToast('最新データに更新しました');
      }
    } catch (err) {
      if (mySeq !== loadSeq) return;
      // 読み込みエラー時も既存のタイムライン項目は消さずにそのまま残す
      showToast(`読み込みエラー: ${err.message}`);
    } finally {
      if (mySeq === loadSeq && el.refreshBtn) {
        el.refreshBtn.classList.remove('is-loading');
      }
    }
  }

  function updateConnectionBadge() {
    if (state.settings.mode === 'gas') {
      el.connectionBadge.textContent = 'Google Drive';
      el.connectionBadge.className = 'badge badge-gas';
    } else {
      el.connectionBadge.textContent = 'ローカル';
      el.connectionBadge.className = 'badge badge-local';
    }
  }

  // ---------- Short Event Folding & Clean Vertical Layout ----------
  function buildLaneItems(rawEvents, minSec, dateStr) {
    const mapped = rawEvents
      .map((ev) => {
        const startMin = parseMinutesOfDay(ev.start, dateStr);
        const endMin = Math.max(startMin, parseMinutesOfDay(ev.end || ev.start, dateStr));
        const durSec = Math.max(0, (new Date(ev.end || ev.start).getTime() - new Date(ev.start).getTime()) / 1000);
        return { raw: ev, startMin, endMin, durSec, isGroup: false };
      })
      .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);

    if (!minSec || minSec <= 0) {
      return mapped;
    }

    const result = [];
    let shortBuf = [];

    const flushShortBuf = () => {
      if (shortBuf.length === 0) return;
      const first = shortBuf[0];
      const last = shortBuf[shortBuf.length - 1];
      const uniqueTitles = [];
      for (const s of shortBuf) {
        const t = s.raw.title || '(無題)';
        if (!uniqueTitles.includes(t)) uniqueTitles.push(t);
      }
      const totalSec = shortBuf.reduce((acc, s) => acc + s.durSec, 0);
      const durLabel = totalSec >= 60 ? `${Math.round(totalSec / 60)}分` : `${Math.round(totalSec)}秒`;

      if (shortBuf.length === 1) {
        result.push({
          isGroup: true,
          startMin: first.startMin,
          endMin: Math.max(first.endMin, first.startMin + 0.5),
          raw: {
            id: `grp-${first.raw.id}`,
            source: first.raw.source,
            title: `📦 ${first.raw.title || '(無題)'}`,
            subtitle: `短い操作 (${durLabel})`,
            start: first.raw.start,
            end: first.raw.end || first.raw.start,
            items: [first.raw],
          },
        });
      } else {
        const preview = uniqueTitles.slice(0, 3).join(' / ') + (uniqueTitles.length > 3 ? ' …' : '');
        result.push({
          isGroup: true,
          startMin: first.startMin,
          endMin: Math.max(last.endMin, first.startMin + 1),
          raw: {
            id: `grp-${first.raw.id}-${shortBuf.length}`,
            source: first.raw.source,
            title: `📦 細かい操作 (${shortBuf.length}件・計${durLabel})`,
            subtitle: preview,
            start: first.raw.start,
            end: last.raw.end || last.raw.start,
            items: shortBuf.map((s) => s.raw),
          },
        });
      }
      shortBuf = [];
    };

    for (const item of mapped) {
      if (item.durSec < minSec) {
        const prev = shortBuf[shortBuf.length - 1];
        // 前の短い操作から 3 分以内なら同じ折りたたみ塊へまとめる
        if (prev && item.startMin - prev.endMin > 3) {
          flushShortBuf();
        }
        shortBuf.push(item);
      } else {
        flushShortBuf();
        result.push(item);
      }
    }
    flushShortBuf();
    return result;
  }

  function layoutIntervals(items, { splitOnRealOverlapOnly = true } = {}) {
    const sorted = [...items].sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);
    const active = [];
    const placed = [];

    for (const item of sorted) {
      const eps = 0.15; // 約9秒の微小誤差は連続扱い（横分割しない）
      for (let i = active.length - 1; i >= 0; i--) {
        const compareEnd = splitOnRealOverlapOnly ? active[i].endMin - eps : active[i].visualEnd;
        if (compareEnd <= item.startMin) active.splice(i, 1);
      }
      const usedCols = new Set(active.map((x) => x.col));
      let col = 0;
      while (usedCols.has(col)) col++;
      const visualEnd = Math.max(item.endMin, item.startMin + (splitOnRealOverlapOnly ? 0.5 : 14));
      const entry = { ...item, col, visualEnd, nextStartMin: null };
      active.push(entry);
      placed.push(entry);
    }

    // 真の重複クラスタごとに最大列数を決定
    for (const p of placed) {
      let maxCol = p.col;
      for (const other of placed) {
        const pEnd = splitOnRealOverlapOnly ? p.endMin - 0.15 : p.visualEnd;
        const oEnd = splitOnRealOverlapOnly ? other.endMin - 0.15 : other.visualEnd;
        if (other.startMin < pEnd && oEnd > p.startMin) {
          if (other.col > maxCol) maxCol = other.col;
        }
      }
      p.colCount = maxCol + 1;
    }

    // 同じ列内で直後に続くブロックの開始時刻を記録（縦の重なりを防止）
    const byCol = {};
    for (const p of placed) {
      if (!byCol[p.col]) byCol[p.col] = [];
      byCol[p.col].push(p);
    }
    Object.values(byCol).forEach((colList) => {
      colList.sort((a, b) => a.startMin - b.startMin);
      for (let i = 0; i < colList.length - 1; i++) {
        colList[i].nextStartMin = colList[i + 1].startMin;
      }
    });

    return placed;
  }

  function matchesSearch(text) {
    if (!state.search) return true;
    return String(text || '').toLowerCase().includes(state.search.toLowerCase());
  }

  // ---------- Rendering ----------
  function render() {
    updateLaneVisibility();
    renderSideComments();

    if (state.view === 'timeline') {
      el.timelineView.classList.remove('hidden');
      el.listView.classList.add('hidden');
      el.zoomControls.classList.remove('hidden');
      renderTimeline();
    } else {
      el.timelineView.classList.add('hidden');
      el.listView.classList.remove('hidden');
      el.zoomControls.classList.add('hidden');
      renderListView();
    }

    if (state.selectedItem && state.selectedItem.type !== 'group') {
      // Refresh selected item data if still exists
      const list = state.selectedItem.type === 'event' ? state.events : state.comments;
      const fresh = list.find((x) => x.id === state.selectedItem.data.id);
      if (fresh) {
        state.selectedItem.data = fresh;
        renderDetailPanel();
      } else {
        clearSelection();
      }
    }
  }

  function updateLaneVisibility() {
    const visibleCount = SOURCES.filter((s) => state.activeLanes.has(s.key)).length || 1;
    const cols = `58px repeat(${visibleCount}, minmax(140px, 1fr))`;
    el.timelineHeader.style.gridTemplateColumns = cols;
    el.timelineCanvas.style.gridTemplateColumns = cols;
    const inner = $('timelineInner');
    if (inner) {
      inner.style.minWidth = `${58 + visibleCount * 140}px`;
    }

    SOURCES.forEach((s) => {
      const hidden = !state.activeLanes.has(s.key);
      const head = el.timelineHeader.querySelector(`[data-lane="${s.key}"]`);
      const col = $(`lane-${s.key}`);
      if (head) head.classList.toggle('lane-hidden', hidden);
      if (col) col.classList.toggle('lane-hidden', hidden);
    });
  }

  function renderTimeline() {
    const hourHeight = ZOOM_LEVELS[state.zoomIdx];
    const totalHeight = hourHeight * 24;
    el.timelineCanvas.style.height = `${totalHeight}px`;
    el.timelineCanvas.style.setProperty('--hour-height', `${hourHeight}px`);
    el.zoomValue.textContent = `${Math.round((hourHeight / 72) * 100)}%`;

    // Time axis
    el.timeAxis.innerHTML = '';
    for (let h = 0; h < 24; h++) {
      const tick = document.createElement('div');
      tick.className = 'time-tick';
      tick.style.top = `${h * hourHeight}px`;
      tick.style.height = `${hourHeight}px`;
      tick.textContent = `${String(h).padStart(2, '0')}:00`;
      el.timeAxis.appendChild(tick);
    }

    // Map comment counts per eventId
    const linkedCount = {};
    state.comments.forEach((c) => {
      if (c.eventId) linkedCount[c.eventId] = (linkedCount[c.eventId] || 0) + 1;
    });

    // Clear lanes
    SOURCES.forEach((s) => {
      const lane = $(`lane-${s.key}`);
      if (lane) lane.innerHTML = '';
    });

    // Render event lanes
    const minSec = Number(state.settings.minDurationSec ?? 60);
    ['windows', 'chrome', 'android', 'location', 'wellness'].forEach((src) => {
      const lane = $(`lane-${src}`);
      if (!lane || !state.activeLanes.has(src)) return;

      const rawSrcEvents = state.events.filter((ev) => ev.source === src);
      // 移動・場所とウェルネスレーンは折りたたまずそのまま表示
      const laneMinSec = src === 'location' || src === 'wellness' ? 0 : minSec;
      const items = buildLaneItems(rawSrcEvents, laneMinSec, state.date);
      const placed = layoutIntervals(items, { splitOnRealOverlapOnly: true });

      for (const p of placed) {
        const ev = p.raw;
        const isGroup = Boolean(p.isGroup);
        const top = (p.startMin / 60) * hourHeight;
        const rawH = ((p.endMin - p.startMin) / 60) * hourHeight;
        const maxH =
          p.nextStartMin !== null
            ? Math.max(6, ((p.nextStartMin - p.startMin) / 60) * hourHeight - 1)
            : 9999;
        const height = Math.max(6, Math.min(Math.max(rawH, 20), maxH));
        const widthPct = 100 / p.colCount;
        const leftPct = p.col * widthPct;

        const block = document.createElement('div');
        block.className = `event-block src-${src}`;
        if (isGroup) block.classList.add('is-group');
        if (height < 15) block.classList.add('is-sliver');
        else if (height < 24) block.classList.add('is-compact');

        const selType = isGroup ? 'group' : 'event';
        if (state.selectedItem?.type === selType && state.selectedItem.data.id === ev.id) {
          block.classList.add('selected');
        }

        const searchTarget = isGroup
          ? `${ev.title} ${ev.subtitle} ${(ev.items || []).map((x) => `${x.title} ${x.subtitle} ${x.url}`).join(' ')}`
          : `${ev.title} ${ev.subtitle} ${ev.url}`;
        if (!matchesSearch(searchTarget)) block.classList.add('dimmed');

        block.style.top = `${top}px`;
        block.style.height = `${height}px`;
        block.style.left = `calc(${leftPct}% + 2px)`;
        block.style.width = `calc(${widthPct}% - 4px)`;

        const titleEl = document.createElement('div');
        titleEl.className = 'ev-title';
        titleEl.textContent = ev.title || '(無題)';
        block.appendChild(titleEl);

        if (height >= 34) {
          const subEl = document.createElement('div');
          subEl.className = 'ev-sub';
          subEl.textContent = `${formatTimeHHMM(ev.start)}–${formatTimeHHMM(ev.end)} ${ev.subtitle || ''}`;
          block.appendChild(subEl);
        }

        if (!isGroup && linkedCount[ev.id]) {
          const badge = document.createElement('span');
          badge.className = 'ev-comment-badge';
          badge.textContent = `💬${linkedCount[ev.id]}`;
          block.appendChild(badge);
        }

        const ttTime = `${formatTimeHHMM(ev.start)} – ${formatTimeHHMM(ev.end)} (${formatDuration(ev.start, ev.end)})`;
        block.addEventListener('mouseenter', (e) => showTooltip(e, ttTime, ev.title || '(無題)', ev.subtitle || ev.url || ''));
        block.addEventListener('mousemove', moveTooltip);
        block.addEventListener('mouseleave', hideTooltip);

        block.addEventListener('click', (e) => {
          e.stopPropagation();
          hideTooltip();
          selectItem(selType, ev);
        });
        lane.appendChild(block);
      }
    });

    // Render comments lane
    const cLane = $('lane-comments');
    if (cLane && state.activeLanes.has('comments')) {
      const cItems = state.comments.map((c) => {
        const s = parseMinutesOfDay(c.timestamp, state.date);
        const e = c.end ? parseMinutesOfDay(c.end, state.date) : s + 10;
        return { raw: c, startMin: s, endMin: Math.max(s + 10, e) };
      });
      const placed = layoutIntervals(cItems, { splitOnRealOverlapOnly: false });
      for (const p of placed) {
        const c = p.raw;
        const top = (p.startMin / 60) * hourHeight;
        const height = Math.max(28, ((p.endMin - p.startMin) / 60) * hourHeight);
        const widthPct = 100 / p.colCount;
        const leftPct = p.col * widthPct;

        const block = document.createElement('div');
        block.className = 'event-block src-comments';
        if (state.selectedItem?.type === 'comment' && state.selectedItem.data.id === c.id) {
          block.classList.add('selected');
        }
        const matched = matchesSearch(`${c.text} ${(c.tags || []).join(' ')}`);
        if (!matched) block.classList.add('dimmed');

        block.style.top = `${top}px`;
        block.style.height = `${height}px`;
        block.style.left = `calc(${leftPct}% + 2px)`;
        block.style.width = `calc(${widthPct}% - 4px)`;

        const titleEl = document.createElement('div');
        titleEl.className = 'ev-title';
        titleEl.textContent = `💬 ${c.text}`;
        block.appendChild(titleEl);

        const subEl = document.createElement('div');
        subEl.className = 'ev-sub';
        const tagStr = c.tags?.length ? ` #${c.tags.join(' #')}` : '';
        subEl.textContent = `${formatTimeHHMM(c.timestamp)}${c.end ? '–' + formatTimeHHMM(c.end) : ''}${tagStr}`;
        block.appendChild(subEl);

        block.addEventListener('click', (e) => {
          e.stopPropagation();
          selectItem('comment', c);
        });
        cLane.appendChild(block);
      }
    }

    updateNowLine();
  }

  function updateNowLine() {
    if (state.date !== getTodayStr()) {
      el.nowLine.classList.add('hidden');
      return;
    }
    const now = new Date();
    const min = now.getHours() * 60 + now.getMinutes();
    const hourHeight = ZOOM_LEVELS[state.zoomIdx];
    el.nowLine.style.top = `${(min / 60) * hourHeight}px`;
    el.nowLabel.textContent = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    el.nowLine.classList.remove('hidden');
  }

  function renderListView() {
    const combined = [];
    state.events.forEach((ev) => {
      if (!state.activeLanes.has(ev.source)) return;
      if (!matchesSearch(`${ev.title} ${ev.subtitle} ${ev.url}`)) return;
      combined.push({ type: 'event', time: ev.start, data: ev });
    });
    if (state.activeLanes.has('comments')) {
      state.comments.forEach((c) => {
        if (!matchesSearch(`${c.text} ${(c.tags || []).join(' ')}`)) return;
        combined.push({ type: 'comment', time: c.timestamp, data: c });
      });
    }
    combined.sort((a, b) => (a.time < b.time ? -1 : 1));

    el.feedList.innerHTML = '';
    if (combined.length === 0) {
      el.feedList.innerHTML = `<div class="detail-empty"><div class="empty-icon">📭</div><h3>この日の記録はまだありません</h3><p>監視アプリを起動するか、「デモ表示」または「＋ コメント追加」で動作を確認できます。</p></div>`;
      return;
    }

    for (const item of combined) {
      const card = document.createElement('div');
      const src = item.type === 'event' ? item.data.source : 'comments';
      card.className = `feed-item src-${src}`;

      const timeBox = document.createElement('div');
      timeBox.className = 'feed-time';
      if (item.type === 'event') {
        timeBox.textContent = `${formatTimeHHMM(item.data.start)} – ${formatTimeHHMM(item.data.end)}`;
      } else {
        timeBox.textContent = formatTimeHHMM(item.data.timestamp);
      }

      const body = document.createElement('div');
      body.className = 'feed-body';

      const title = document.createElement('div');
      title.className = 'feed-title';
      title.textContent = item.type === 'event' ? item.data.title : `💬 ${item.data.text}`;

      const sub = document.createElement('div');
      sub.className = 'feed-sub';
      if (item.type === 'event') {
        sub.textContent = `${src.toUpperCase()} · ${formatDuration(item.data.start, item.data.end)}${item.data.subtitle ? ' · ' + item.data.subtitle : ''}`;
      } else {
        sub.textContent = item.data.tags?.length ? `タグ: ${item.data.tags.join(', ')}` : 'コメント';
      }

      body.append(title, sub);
      card.append(timeBox, body);
      card.addEventListener('click', () => selectItem(item.type, item.data));
      el.feedList.appendChild(card);
    }
  }

  function renderSideComments() {
    el.sideCommentCount.textContent = String(state.comments.length);
    el.sideCommentList.innerHTML = '';
    if (state.comments.length === 0) {
      el.sideCommentList.innerHTML = '<p style="font-size:12px;color:var(--text-muted);margin:0;">まだコメントがありません。</p>';
      return;
    }
    state.comments.forEach((c) => {
      el.sideCommentList.appendChild(createCommentCard(c));
    });
  }

  function createCommentCard(c) {
    const card = document.createElement('div');
    card.className = 'comment-card';
    const head = document.createElement('div');
    head.className = 'comment-card-head';
    head.innerHTML = `<span>${formatTimeHHMM(c.timestamp)}${c.end ? ' – ' + formatTimeHHMM(c.end) : ''}</span><span>編集</span>`;
    const body = document.createElement('div');
    body.className = 'comment-card-text';
    body.textContent = c.text;
    card.append(head, body);

    if (c.tags && c.tags.length) {
      const row = document.createElement('div');
      row.className = 'tag-row';
      c.tags.forEach((t) => {
        const pill = document.createElement('span');
        pill.className = 'tag-pill';
        pill.textContent = `#${t}`;
        row.appendChild(pill);
      });
      card.appendChild(row);
    }

    card.addEventListener('click', () => selectItem('comment', c));
    return card;
  }

  // ---------- Detail Panel ----------
  function applyDetailPanelVisibility(hidden, persist = false) {
    if (el.detailPanel) {
      el.detailPanel.classList.toggle('panel-hidden', hidden);
    }
    if (el.toggleDetailBtn) {
      el.toggleDetailBtn.textContent = hidden ? '詳細を表示' : '詳細を隠す';
    }
    if (persist) {
      saveSettings({ hideDetailPanel: hidden });
    }
  }

  function selectItem(type, data) {
    state.selectedItem = { type, data };
    if (el.detailPanel) {
      el.detailPanel.classList.remove('panel-hidden');
      el.detailPanel.classList.add('mobile-open');
    }
    if (el.toggleDetailBtn) {
      el.toggleDetailBtn.textContent = '詳細を隠す';
    }
    renderDetailPanel();
    if (state.view === 'timeline') renderTimeline();
  }

  function clearSelection() {
    state.selectedItem = null;
    if (el.detailPanel) {
      el.detailPanel.classList.remove('mobile-open');
      if (state.settings.hideDetailPanel) {
        el.detailPanel.classList.add('panel-hidden');
        if (el.toggleDetailBtn) el.toggleDetailBtn.textContent = '詳細を表示';
      }
    }
    el.detailEmpty.classList.remove('hidden');
    el.detailContent.classList.add('hidden');
    if (state.view === 'timeline') renderTimeline();
  }

  function renderDetailPanel() {
    if (!state.selectedItem) {
      clearSelection();
      return;
    }
    el.detailEmpty.classList.add('hidden');
    el.detailContent.classList.remove('hidden');

    const { type, data } = state.selectedItem;
    if (type === 'group') {
      const meta = SOURCES.find((s) => s.key === data.source) || SOURCES[0];
      el.detailSourceBadge.textContent = `${meta.label}（折りたたみ）`;
      el.detailSourceBadge.style.background = meta.color;
      el.detailTitle.textContent = data.title || '細かい操作';
      el.detailSubtitle.textContent = '各項目をクリックすると詳細表示・コメント追加ができます';
      el.detailUrl.classList.add('hidden');
      el.detailStart.textContent = formatTimeHHMM(data.start);
      el.detailEnd.textContent = formatTimeHHMM(data.end);
      el.detailDuration.textContent = formatDuration(data.start, data.end);
      el.detailExtraMeta.classList.add('hidden');
      el.deleteItemBtn.classList.add('hidden');
      el.linkedCommentsSection.classList.add('hidden');

      const items = Array.isArray(data.items) ? data.items : [];
      el.groupItemsCount.textContent = String(items.length);
      el.groupItemsList.innerHTML = '';
      items.forEach((ev) => {
        const row = document.createElement('div');
        row.className = 'group-sub-item';
        const timeDiv = document.createElement('div');
        timeDiv.className = 'group-sub-time';
        timeDiv.textContent = `${formatTimeHHMM(ev.start)} – ${formatTimeHHMM(ev.end)} (${formatDuration(ev.start, ev.end)})`;
        const titleDiv = document.createElement('div');
        titleDiv.className = 'group-sub-title';
        titleDiv.textContent = ev.title || '(無題)';
        row.append(timeDiv, titleDiv);
        if (ev.subtitle) {
          const subDiv = document.createElement('div');
          subDiv.className = 'group-sub-time';
          subDiv.textContent = ev.subtitle;
          row.appendChild(subDiv);
        }
        row.addEventListener('click', () => selectItem('event', ev));
        el.groupItemsList.appendChild(row);
      });
      el.groupItemsSection.classList.remove('hidden');
      return;
    }

    el.groupItemsSection.classList.add('hidden');
    el.deleteItemBtn.classList.remove('hidden');

    if (type === 'event') {
      const meta = SOURCES.find((s) => s.key === data.source) || SOURCES[0];
      el.detailSourceBadge.textContent = meta.label;
      el.detailSourceBadge.style.background = meta.color;
      el.detailTitle.textContent = data.title || '(無題)';
      el.detailSubtitle.textContent = data.subtitle || '';
      if (data.url) {
        el.detailUrl.href = data.url;
        el.detailUrl.textContent = data.url;
        el.detailUrl.classList.remove('hidden');
      } else {
        el.detailUrl.classList.add('hidden');
      }
      el.detailStart.textContent = formatTimeHHMM(data.start);
      el.detailEnd.textContent = formatTimeHHMM(data.end);
      el.detailDuration.textContent = formatDuration(data.start, data.end);

      if (data.meta && Object.keys(data.meta).length > 0) {
        if (data.meta.docText) {
          el.detailExtraMeta.textContent = String(data.meta.docText);
        } else {
          el.detailExtraMeta.textContent = Object.entries(data.meta)
            .map(([k, v]) => `${k}: ${v}`)
            .join('\n');
        }
        el.detailExtraMeta.classList.remove('hidden');
      } else {
        el.detailExtraMeta.classList.add('hidden');
      }

      el.linkedCommentsSection.classList.remove('hidden');
      const linked = state.comments.filter((c) => c.eventId === data.id);
      el.linkedCommentList.innerHTML = '';
      if (linked.length === 0) {
        el.linkedCommentList.innerHTML = '<p style="font-size:12px;color:var(--text-muted);margin:0 0 6px;">この項目に紐づくコメントはまだありません。</p>';
      } else {
        linked.forEach((c) => el.linkedCommentList.appendChild(createCommentCard(c)));
      }
    } else {
      el.detailSourceBadge.textContent = 'コメント';
      el.detailSourceBadge.style.background = '#db2777';
      el.detailTitle.textContent = data.text;
      el.detailSubtitle.textContent = data.tags?.length ? `タグ: ${data.tags.map((t) => '#' + t).join(' ')}` : '';
      el.detailUrl.classList.add('hidden');
      el.detailStart.textContent = formatTimeHHMM(data.timestamp);
      el.detailEnd.textContent = data.end ? formatTimeHHMM(data.end) : '—';
      el.detailDuration.textContent = data.end ? formatDuration(data.timestamp, data.end) : 'ポイント';
      el.detailExtraMeta.classList.add('hidden');
      el.linkedCommentsSection.classList.add('hidden');
    }
  }

  // ---------- Comment CRUD ----------
  function addMinutesHHMM(hhmm, deltaMin) {
    const m = String(hhmm || '').match(/^(\d{2}):(\d{2})/);
    if (!m) return '';
    const total = Math.min(1439, parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + deltaMin);
    return minutesToHHMM(total);
  }

  let endTimeTouched = false;

  function openCommentModal({ comment = null, defaultStartHHMM = null } = {}) {
    endTimeTouched = false;
    if (comment) {
      el.commentModalTitle.textContent = 'コメントを編集';
      el.editCommentId.value = comment.id;
      el.commentTime.value = formatTimeHHMM(comment.timestamp);
      el.commentEndTime.value = comment.end
        ? formatTimeHHMM(comment.end)
        : addMinutesHHMM(el.commentTime.value, 10);
      el.commentText.value = comment.text;
      el.commentTags.value = (comment.tags || []).join(', ');
      endTimeTouched = true;
    } else {
      el.commentModalTitle.textContent = 'コメントを追加';
      el.editCommentId.value = '';
      const now = new Date();
      const startVal =
        defaultStartHHMM ||
        `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      el.commentTime.value = startVal;
      el.commentEndTime.value = addMinutesHHMM(startVal, 10);
      el.commentText.value = '';
      el.commentTags.value = '';
    }
    el.commentModal.classList.remove('hidden');
    setTimeout(() => el.commentText.focus(), 50);
  }

  function parseTags(str) {
    return String(str || '')
      .split(/[,、\s]+/)
      .map((s) => s.replace(/^#/, '').trim())
      .filter(Boolean);
  }

  let isSavingComment = false;
  let isDeletingItem = false;

  async function saveCommentFromModal(e) {
    e.preventDefault();
    if (isSavingComment) return;
    const editId = el.editCommentId.value;
    const text = el.commentText.value.trim();
    if (!text) return;

    const timestamp = makeLocalIso(state.date, el.commentTime.value);
    const endVal = el.commentEndTime.value || addMinutesHHMM(el.commentTime.value, 10);
    const end = endVal ? makeLocalIso(state.date, endVal) : null;
    const tags = parseTags(el.commentTags.value);
    const submitBtn = el.commentSubmitBtn;
    const origLabel = submitBtn ? submitBtn.textContent : '保存する';

    isSavingComment = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '保存中...';
    }

    try {
      let res;
      if (editId) {
        res = await apiCall({ action: 'update_comment', date: state.date, id: editId, text, timestamp, end, tags });
      } else {
        const clientId = `cmt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        res = await apiCall({
          action: 'add_comment',
          date: state.date,
          comment: { id: clientId, timestamp, end, text, tags, eventId: null },
        });
      }
      if (!res.ok) throw new Error(res.error || '保存に失敗しました');
      el.commentModal.classList.add('hidden');
      showToast(editId ? 'コメントを更新しました' : 'コメントを追加しました');
      await loadDay();
    } catch (err) {
      showToast(`保存エラー: ${err.message}`);
    } finally {
      isSavingComment = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = origLabel;
      }
    }
  }

  async function saveInlineComment(e) {
    e.preventDefault();
    if (isSavingComment) return;
    if (!state.selectedItem || state.selectedItem.type !== 'event') return;
    const text = el.inlineCommentText.value.trim();
    if (!text) return;
    const ev = state.selectedItem.data;
    const tags = parseTags(el.inlineCommentTags.value);
    const submitBtn = el.inlineCommentSubmitBtn;
    const origLabel = submitBtn ? submitBtn.textContent : 'コメントを保存';

    isSavingComment = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '保存中...';
    }

    try {
      const clientId = `cmt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const res = await apiCall({
        action: 'add_comment',
        date: state.date,
        comment: { id: clientId, timestamp: ev.start, end: ev.end, text, tags, eventId: ev.id },
      });
      if (!res.ok) throw new Error(res.error || '保存に失敗しました');
      el.inlineCommentText.value = '';
      el.inlineCommentTags.value = '';
      showToast('コメントを保存しました');
      await loadDay();
    } catch (err) {
      showToast(`保存エラー: ${err.message}`);
    } finally {
      isSavingComment = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = origLabel;
      }
    }
  }

  async function deleteSelectedItem() {
    if (isDeletingItem || !state.selectedItem) return;
    const { type, data } = state.selectedItem;
    if (!confirm(type === 'comment' ? 'このコメントを削除しますか？' : 'この記録を削除しますか？')) return;

    isDeletingItem = true;
    el.deleteItemBtn.disabled = true;
    try {
      const action = type === 'comment' ? 'delete_comment' : 'delete_event';
      const res = await apiCall({ action, date: state.date, id: data.id });
      if (!res.ok) throw new Error(res.error || '削除に失敗しました');
      clearSelection();
      showToast('削除しました');
      await loadDay();
    } catch (err) {
      showToast(`削除エラー: ${err.message}`);
    } finally {
      isDeletingItem = false;
      el.deleteItemBtn.disabled = false;
    }
  }

  // ---------- CSV Export ----------
  function openCsvModal() {
    if (!el.csvModal) return;
    el.csvFromDate.value = shiftDate(state.date, -6);
    el.csvToDate.value = state.date;
    el.csvStatusMsg.classList.add('hidden');
    el.csvCustomRow.classList.toggle('hidden', el.csvRangePreset.value !== 'custom');
    el.csvModal.classList.remove('hidden');
  }

  async function runCsvExport(e) {
    e.preventDefault();
    const preset = el.csvRangePreset.value;
    let from = '';
    let to = '';
    if (preset === 'today') {
      from = state.date;
      to = state.date;
    } else if (preset === '7days') {
      from = shiftDate(state.date, -6);
      to = state.date;
    } else if (preset === '30days') {
      from = shiftDate(state.date, -29);
      to = state.date;
    } else if (preset === 'custom') {
      from = el.csvFromDate.value || '';
      to = el.csvToDate.value || '';
    }
    const saveToDrive = Boolean(el.csvSaveDrive && el.csvSaveDrive.checked);

    el.csvRunBtn.disabled = true;
    el.csvRunBtn.textContent = 'CSV生成中...';
    el.csvStatusMsg.textContent = 'Google Drive からデータを集計しています...';
    el.csvStatusMsg.className = 'test-result';
    el.csvStatusMsg.classList.remove('hidden');

    try {
      const res = await apiCall({ action: 'export_csv', from, to, saveToDrive });
      if (!res.ok) throw new Error(res.error || 'CSV出力に失敗しました');
      const csvText = res.csv || '';
      const fileName = res.fileName || `LifeTimeline_${state.date}.csv`;
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);

      const driveNote = saveToDrive ? '（Google Drive の exports フォルダにも保存済み）' : '';
      el.csvStatusMsg.textContent = `出力完了: ${fileName}（${res.rowCount || 0}行 / ${res.dayCount || 0}日分）${driveNote}`;
      el.csvStatusMsg.className = 'test-result ok';
      showToast(`CSV をダウンロードしました (${res.rowCount || 0}行)`);
    } catch (err) {
      el.csvStatusMsg.textContent = `出力失敗: ${err.message}`;
      el.csvStatusMsg.className = 'test-result err';
    } finally {
      el.csvRunBtn.disabled = false;
      el.csvRunBtn.textContent = 'CSVをダウンロード';
    }
  }

  // ---------- Settings ----------
  function openSettingsModal() {
    el.apiMode.value = state.settings.mode;
    el.apiEndpoint.value = state.settings.endpoint || '';
    el.apiToken.value = state.settings.token || '';
    const urlGroup = $('gasUrlGroup');
    if (urlGroup) {
      urlGroup.classList.toggle('hidden', isGasHosted() && el.apiMode.value === 'gas');
    }
    el.testResult.classList.add('hidden');
    el.settingsModal.classList.remove('hidden');
  }

  async function testConnection() {
    const testCfg = {
      mode: el.apiMode.value,
      endpoint: el.apiEndpoint.value.trim(),
      token: el.apiToken.value.trim(),
    };
    el.testResult.textContent = '接続テスト中...';
    el.testResult.className = 'test-result';
    el.testResult.classList.remove('hidden');
    try {
      const res = await apiCall({ action: 'ping' }, testCfg);
      if (!res.ok) throw new Error(res.error || '認証エラー');
      el.testResult.textContent = `接続成功: ${res.service} (保存先: ${res.folder})`;
      el.testResult.className = 'test-result ok';
    } catch (err) {
      el.testResult.textContent = `接続失敗: ${err.message}`;
      el.testResult.className = 'test-result err';
    }
  }

  // ---------- Event Wiring ----------
  function bindEvents() {
    el.prevDayBtn.addEventListener('click', () => {
      state.date = shiftDate(state.date, -1);
      clearSelection();
      loadDay();
    });
    el.nextDayBtn.addEventListener('click', () => {
      state.date = shiftDate(state.date, 1);
      clearSelection();
      loadDay();
    });
    el.todayBtn.addEventListener('click', () => {
      state.date = getTodayStr();
      clearSelection();
      loadDay();
    });
    el.datePicker.addEventListener('change', (e) => {
      if (e.target.value) {
        state.date = e.target.value;
        clearSelection();
        loadDay();
      }
    });
    el.refreshBtn.addEventListener('click', () => {
      loadDay({ showToastOnSuccess: true });
    });

    if (el.toggleDetailBtn) {
      el.toggleDetailBtn.addEventListener('click', () => {
        const currentlyHidden = el.detailPanel?.classList.contains('panel-hidden');
        applyDetailPanelVisibility(!currentlyHidden, true);
      });
    }
    if (el.hideDetailPanelBtn) {
      el.hideDetailPanelBtn.addEventListener('click', () => {
        applyDetailPanelVisibility(true, true);
      });
    }

    el.viewTimelineBtn.addEventListener('click', () => {
      state.view = 'timeline';
      el.viewTimelineBtn.classList.add('active');
      el.viewListBtn.classList.remove('active');
      render();
    });
    el.viewListBtn.addEventListener('click', () => {
      state.view = 'list';
      el.viewListBtn.classList.add('active');
      el.viewTimelineBtn.classList.remove('active');
      render();
    });

    el.laneFilters.addEventListener('click', (e) => {
      const chip = e.target.closest('.filter-chip');
      if (!chip) return;
      const src = chip.dataset.source;
      if (state.activeLanes.has(src)) {
        if (state.activeLanes.size > 1) {
          state.activeLanes.delete(src);
          chip.classList.remove('active');
        }
      } else {
        state.activeLanes.add(src);
        chip.classList.add('active');
      }
      const hiddenLanes = SOURCES.map((s) => s.key).filter((k) => !state.activeLanes.has(k));
      saveSettings({ hiddenLanes });
      render();
    });

    el.searchInput.addEventListener('input', (e) => {
      state.search = e.target.value.trim();
      render();
    });

    if (el.minDurationSelect) {
      el.minDurationSelect.addEventListener('change', (e) => {
        saveSettings({ minDurationSec: Number(e.target.value) || 0 });
        if (state.selectedItem?.type === 'group') clearSelection();
        render();
      });
    }

    el.zoomOutBtn.addEventListener('click', () => {
      if (state.zoomIdx > 0) {
        state.zoomIdx--;
        saveSettings({ zoomIdx: state.zoomIdx });
        renderTimeline();
      }
    });
    el.zoomInBtn.addEventListener('click', () => {
      if (state.zoomIdx < ZOOM_LEVELS.length - 1) {
        state.zoomIdx++;
        saveSettings({ zoomIdx: state.zoomIdx });
        renderTimeline();
      }
    });

    // Empty timeline click -> add comment at clicked time
    SOURCES.forEach((s) => {
      const lane = $(`lane-${s.key}`);
      lane.addEventListener('click', (e) => {
        if (e.target !== lane) return;
        const rect = lane.getBoundingClientRect();
        const y = e.clientY - rect.top;
        const hourHeight = ZOOM_LEVELS[state.zoomIdx];
        const min = Math.floor(((y / hourHeight) * 60) / 5) * 5;
        openCommentModal({ defaultStartHHMM: minutesToHHMM(min) });
      });
    });

    el.addCommentBtn.addEventListener('click', () => openCommentModal());
    if (el.csvExportBtn) el.csvExportBtn.addEventListener('click', openCsvModal);
    if (el.csvRangePreset) {
      el.csvRangePreset.addEventListener('change', () => {
        el.csvCustomRow.classList.toggle('hidden', el.csvRangePreset.value !== 'custom');
      });
    }
    if (el.csvForm) el.csvForm.addEventListener('submit', runCsvExport);
    el.commentForm.addEventListener('submit', saveCommentFromModal);
    el.commentTime.addEventListener('change', () => {
      if (!endTimeTouched && el.commentTime.value) {
        el.commentEndTime.value = addMinutesHHMM(el.commentTime.value, 10);
      }
    });
    el.commentEndTime.addEventListener('change', () => {
      endTimeTouched = true;
    });
    el.inlineCommentForm.addEventListener('submit', saveInlineComment);
    el.deleteItemBtn.addEventListener('click', deleteSelectedItem);
    el.closeDetailBtn.addEventListener('click', clearSelection);

    // Double-click detail title to edit comment
    el.detailTitle.addEventListener('dblclick', () => {
      if (state.selectedItem?.type === 'comment') {
        openCommentModal({ comment: state.selectedItem.data });
      }
    });

    el.themeBtn.addEventListener('click', () => {
      const dark = !document.body.classList.contains('dark');
      document.body.classList.toggle('dark', dark);
      el.themeBtn.textContent = dark ? '☀️' : '🌙';
      saveSettings({ dark });
    });

    el.settingsBtn.addEventListener('click', openSettingsModal);
    el.apiMode.addEventListener('change', () => {
      const urlGroup = $('gasUrlGroup');
      if (urlGroup) {
        urlGroup.classList.toggle('hidden', isGasHosted() && el.apiMode.value === 'gas');
      }
      if (el.apiMode.value === 'local' && !el.apiEndpoint.value.includes('127.0.0.1')) {
        el.apiEndpoint.value = 'http:\x2f\x2f127.0.0.1:8765/api';
        if (!el.apiToken.value) el.apiToken.value = 'local-dev-token';
      }
    });
    el.testConnectionBtn.addEventListener('click', testConnection);
    el.settingsForm.addEventListener('submit', (e) => {
      e.preventDefault();
      saveSettings({
        mode: el.apiMode.value,
        endpoint: el.apiEndpoint.value.trim(),
        token: el.apiToken.value.trim(),
      });
      el.settingsModal.classList.add('hidden');
      showToast('設定を保存しました');
      loadDay();
    });

    // Modal close triggers
    document.querySelectorAll('[data-close]').forEach((node) => {
      node.addEventListener('click', () => {
        const target = $(node.dataset.close);
        if (target) target.classList.add('hidden');
      });
    });

    // Edit button for selected comment inside detail panel
    const editBtn = document.createElement('button');
    editBtn.id = 'editCommentBtn';
    editBtn.className = 'btn btn-subtle btn-small hidden';
    editBtn.textContent = 'コメントを編集';
    editBtn.addEventListener('click', () => {
      if (state.selectedItem?.type === 'comment') {
        openCommentModal({ comment: state.selectedItem.data });
      }
    });
    el.deleteItemBtn.parentElement.prepend(editBtn);

    const origRenderDetail = renderDetailPanel;
    // Wrap selection display so edit button shows only for comments
    const observer = new MutationObserver(() => {
      editBtn.classList.toggle('hidden', state.selectedItem?.type !== 'comment');
    });
    observer.observe(el.detailContent, { attributes: true, subtree: true, childList: true });
    void origRenderDetail;
  }

  function scrollToHour(hour) {
    const hourHeight = ZOOM_LEVELS[state.zoomIdx];
    el.timelineScroll.scrollTop = Math.max(0, hour * hourHeight - 20);
  }

  // ---------- Init ----------
  function init() {
    if (typeof state.settings.zoomIdx === 'number') {
      state.zoomIdx = Math.max(0, Math.min(ZOOM_LEVELS.length - 1, state.settings.zoomIdx));
    }
    if (Array.isArray(state.settings.hiddenLanes) && state.settings.hiddenLanes.length > 0) {
      const hiddenSet = new Set(state.settings.hiddenLanes);
      const nextActive = new Set(SOURCES.map((s) => s.key).filter((k) => !hiddenSet.has(k)));
      if (nextActive.size > 0) {
        state.activeLanes = nextActive;
      }
    }
    el.laneFilters.querySelectorAll('.filter-chip').forEach((chip) => {
      const src = chip.dataset.source;
      chip.classList.toggle('active', state.activeLanes.has(src));
    });
    if (state.settings.dark) {
      document.body.classList.add('dark');
      el.themeBtn.textContent = '☀️';
    }
    if (el.minDurationSelect) {
      el.minDurationSelect.value = String(state.settings.minDurationSec ?? 60);
    }
    applyDetailPanelVisibility(Boolean(state.settings.hideDetailPanel), false);
    window.__ltRefresh = () => loadDay({ showToastOnSuccess: true });

    bindEvents();
    const initialCached = readDayCache(state.date);
    if (initialCached) {
      state.events = initialCached.events;
      state.comments = initialCached.comments;
      state.loadedDate = state.date;
    }
    render();
    const nowHour = Math.max(0, new Date().getHours() - 2);
    scrollToHour(nowHour);

    loadDay();
    setInterval(updateNowLine, 30000);
  }

  init();
})();
