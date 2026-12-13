'use strict';

const $ = (id) => document.getElementById(id);

const els = Object.fromEntries(
  [
    'miniPill', 'pillWatchDot', 'card', 'dragHeader', 'pinBtn', 'moreBtn', 'morePopover',
    'collapseBtn', 'closeBtn', 'opacitySlider', 'opacityValue', 'directionThumb', 'sourceInput',
    'charCount', 'pasteBtn', 'clearBtn', 'swapBtn', 'progress', 'resultScroll', 'emptyState',
    'loadingState', 'errorState', 'errorText', 'retryBtn', 'resultContent', 'translatedText',
    'phoneticText', 'dictList', 'resultBar', 'engineBadge', 'speakBtn', 'speakIcon', 'copyBtn',
    'copyIcon', 'copyLabel', 'watchBtn', 'toast'
  ].map((id) => [id, $(id)])
);

const modeButtons = [...document.querySelectorAll('[data-mode]')];
const themeButtons = [...document.querySelectorAll('[data-theme-value]')];

let appState = {
  theme: 'light',
  opacity: 0.95,
  alwaysOnTop: true,
  clipboardWatch: false,
  collapsed: false,
  mode: 'auto'
};

let debounceTimer = null;
let requestCounter = 0;
let lastResult = null;
let currentView = 'empty';
let copyResetTimer = null;
let toastTimer = null;

function showToast(msg, duration = 1800) {
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), duration);
}

function updateDirection() {
  const index = Math.max(0, modeButtons.findIndex((b) => b.dataset.mode === appState.mode));
  els.directionThumb.style.transform = `translateX(${index * 100}%)`;

  const detected = appState.mode === 'auto' ? lastResult?.detected : null;
  const detectedMode = detected === 'zh' ? 'zh-en' : detected === 'en' ? 'en-zh' : null;

  for (const button of modeButtons) {
    const active = button.dataset.mode === appState.mode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
    button.classList.toggle('detected', button.dataset.mode === detectedMode);
  }
}

function applyState(next) {
  appState = { ...appState, ...next };
  const theme = appState.theme === 'dark' ? 'dark' : 'light';

  document.documentElement.setAttribute('data-theme', theme);
  for (const button of themeButtons) {
    button.classList.toggle('active', button.dataset.themeValue === theme);
  }

  const pct = Math.round((Number(appState.opacity) || 0.95) * 100);
  els.opacitySlider.value = String(pct);
  els.opacityValue.textContent = `${pct}%`;

  els.pinBtn.classList.toggle('active', Boolean(appState.alwaysOnTop));
  els.pinBtn.setAttribute('aria-pressed', String(Boolean(appState.alwaysOnTop)));
  els.watchBtn.setAttribute('aria-checked', String(Boolean(appState.clipboardWatch)));
  els.pillWatchDot.classList.toggle('hidden', !appState.clipboardWatch);

  els.card.classList.toggle('hidden', Boolean(appState.collapsed));
  els.miniPill.classList.toggle('hidden', !appState.collapsed);
  if (appState.collapsed) togglePopover(false);

  updateDirection();
}

function togglePopover(open = els.morePopover.classList.contains('hidden')) {
  els.morePopover.classList.toggle('hidden', !open);
  els.moreBtn.setAttribute('aria-expanded', String(open));
}

/** view: 'empty' | 'loading' | 'error' | 'result' */
function showView(view) {
  currentView = view;
  // 重新翻译时保留上一条译文（淡化），避免整块闪烁
  const keepStale = view === 'loading' && Boolean(lastResult);

  els.emptyState.classList.toggle('hidden', view !== 'empty');
  els.loadingState.classList.toggle('hidden', view !== 'loading' || keepStale);
  els.errorState.classList.toggle('hidden', view !== 'error');
  els.resultContent.classList.toggle('hidden', view !== 'result' && !keepStale);
  els.resultContent.classList.toggle('stale', keepStale);
  els.progress.classList.toggle('hidden', view !== 'loading');

  const hasResult = view === 'result' && Boolean(lastResult?.translated);
  els.resultBar.classList.toggle('hidden', !hasResult);
  els.swapBtn.disabled = !hasResult;
}

function sizeClass(text) {
  // 汉字比字母宽，按双倍计
  const width = [...text].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e7f ? 2 : 1), 0);
  if (text.includes('\n')) return '';
  if (width <= 22) return 'size-xl';
  if (width <= 90) return 'size-l';
  return '';
}

function renderDict(dict) {
  els.dictList.replaceChildren();
  for (const item of dict) {
    const row = document.createElement('div');
    row.className = 'dict-item';

    const pos = document.createElement('span');
    pos.className = 'dict-pos';
    pos.textContent = item.pos;

    const terms = document.createElement('div');
    terms.className = 'dict-terms';
    for (const term of item.terms) {
      const chip = document.createElement('button');
      chip.className = 'term';
      chip.title = '点击复制';
      chip.textContent = term;
      chip.addEventListener('click', async () => {
        await window.translatorAPI.copyText(term);
        showToast(`已复制「${term}」`);
      });
      terms.appendChild(chip);
    }

    row.append(pos, terms);
    els.dictList.appendChild(row);
  }
  els.dictList.classList.toggle('hidden', dict.length === 0);
}

function renderResult(res) {
  stopSpeaking();
  lastResult = res;
  updateDirection();

  const dict = Array.isArray(res.dict) ? res.dict : [];
  els.translatedText.textContent = res.translated;
  els.translatedText.className = `translated-text ${sizeClass(res.translated)}`;

  const showPhonetic =
    res.phonetic &&
    res.phonetic.toLowerCase() !== res.translated.toLowerCase() &&
    (res.to === 'en' || (res.translated.length <= 8 && dict.length > 0));
  els.phoneticText.textContent = showPhonetic ? res.phonetic : '';
  els.phoneticText.classList.toggle('hidden', !showPhonetic);

  renderDict(dict);
  els.engineBadge.textContent = res.cached ? `${res.engine} · 缓存` : res.engine;
  showView('result');
  els.resultScroll.scrollTop = 0;
}

function updateSourceMeta() {
  const { value } = els.sourceInput;
  const length = [...value.trim()].length;
  els.charCount.textContent = length ? `${length} 字符` : '';
  els.clearBtn.classList.toggle('hidden', !value);
}

function runTranslate(immediate = false) {
  clearTimeout(debounceTimer);
  updateSourceMeta();
  const text = els.sourceInput.value.trim();

  if (!text) {
    requestCounter += 1; // 丢弃仍在路上的请求
    lastResult = null;
    stopSpeaking();
    updateDirection();
    showView('empty');
    return;
  }

  const execute = async () => {
    const seq = ++requestCounter;
    showView('loading');
    try {
      const res = await window.translatorAPI.translate(text, appState.mode);
      if (seq !== requestCounter) return;
      renderResult(res);
    } catch (err) {
      if (seq !== requestCounter) return;
      lastResult = null;
      updateDirection();
      els.errorText.textContent = err?.message || '网络异常，请稍后再试';
      showView('error');
    }
  };

  if (immediate) execute();
  else debounceTimer = setTimeout(execute, 320);
}

async function copyTranslation() {
  if (currentView !== 'result' || !lastResult?.translated) return;
  await window.translatorAPI.copyText(lastResult.translated);

  els.copyBtn.classList.add('copied');
  els.copyIcon.setAttribute('href', '#i-check');
  els.copyLabel.textContent = '已复制';

  clearTimeout(copyResetTimer);
  copyResetTimer = setTimeout(() => {
    els.copyBtn.classList.remove('copied');
    els.copyIcon.setAttribute('href', '#i-copy');
    els.copyLabel.textContent = '复制';
  }, 1500);
}

function setSpeaking(on) {
  els.speakBtn.classList.toggle('active', on);
  els.speakBtn.title = on ? '停止朗读' : '朗读译文';
  els.speakIcon.setAttribute('href', on ? '#i-stop' : '#i-speak');
}

let currentUtterance = null;

function stopSpeaking() {
  currentUtterance = null;
  window.speechSynthesis?.cancel();
  setSpeaking(false);
}

function toggleSpeak() {
  if (currentUtterance) {
    stopSpeaking();
    return;
  }
  if (!lastResult?.translated || !window.speechSynthesis) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(lastResult.translated);
  utter.lang = lastResult.to === 'en' ? 'en-US' : 'zh-CN';
  utter.rate = 0.98;
  utter.onend = utter.onerror = () => {
    if (currentUtterance !== utter) return;
    currentUtterance = null;
    setSpeaking(false);
  };
  currentUtterance = utter;
  setSpeaking(true);
  window.speechSynthesis.speak(utter);
}

/**
 * Custom smooth window dragging via screen coordinates.
 * Distinguishes click (< 4px movement) from drag.
 */
function setupDraggable(element, { onClick = null, ignoreSelector = null } = {}) {
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;

  element.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (ignoreSelector && e.target.closest(ignoreSelector)) return;
    dragging = true;
    moved = false;
    startX = e.screenX;
    startY = e.screenY;
    window.translatorAPI.startDrag(e.screenX, e.screenY);
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    if (!moved && Math.hypot(e.screenX - startX, e.screenY - startY) >= 4) moved = true;
    if (moved) window.translatorAPI.moveDrag(e.screenX, e.screenY);
  });

  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    window.translatorAPI.endDrag();
    if (!moved && typeof onClick === 'function') onClick();
  });
}

async function updateSettings(patch) {
  applyState(await window.translatorAPI.updateSettings(patch));
}

function bindEvents() {
  setupDraggable(els.dragHeader, { ignoreSelector: '.no-drag' });
  setupDraggable(els.miniPill, { onClick: () => window.translatorAPI.setCollapsed(false) });

  els.sourceInput.addEventListener('input', () => runTranslate(false));
  els.sourceInput.addEventListener('keydown', (e) => {
    // isComposing：中文输入法选词时的回车不触发翻译
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      runTranslate(true);
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.isComposing) {
      if (!els.morePopover.classList.contains('hidden')) {
        togglePopover(false);
      } else if (!appState.collapsed) {
        window.translatorAPI.setCollapsed(true);
      }
    } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      copyTranslation();
    }
  });

  for (const button of modeButtons) {
    button.addEventListener('click', async () => {
      if (button.dataset.mode === appState.mode) return;
      await updateSettings({ mode: button.dataset.mode });
      if (els.sourceInput.value.trim()) runTranslate(true);
    });
  }

  els.watchBtn.addEventListener('click', async () => {
    const next = !appState.clipboardWatch;
    await updateSettings({ clipboardWatch: next });
    showToast(next ? '复制即译已开启' : '复制即译已关闭');
  });

  els.moreBtn.addEventListener('click', () => togglePopover());
  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest('#morePopover, #moreBtn')) togglePopover(false);
  });

  els.opacitySlider.addEventListener('input', () => {
    updateSettings({ opacity: Number(els.opacitySlider.value) / 100 });
  });

  for (const button of themeButtons) {
    button.addEventListener('click', () => updateSettings({ theme: button.dataset.themeValue }));
  }

  els.pinBtn.addEventListener('click', async () => {
    const next = !appState.alwaysOnTop;
    await updateSettings({ alwaysOnTop: next });
    showToast(next ? '已置顶' : '已取消置顶');
  });

  els.collapseBtn.addEventListener('click', () => window.translatorAPI.setCollapsed(true));
  els.closeBtn.addEventListener('click', () => window.translatorAPI.hideWindow());

  els.pasteBtn.addEventListener('click', async () => {
    const text = (await window.translatorAPI.readClipboard()).trim();
    if (!text) {
      showToast('剪贴板里没有文字');
      return;
    }
    els.sourceInput.value = text;
    runTranslate(true);
  });

  els.clearBtn.addEventListener('click', () => {
    els.sourceInput.value = '';
    els.sourceInput.focus();
    runTranslate(true);
  });

  els.swapBtn.addEventListener('click', async () => {
    if (!lastResult?.translated) return;
    els.sourceInput.value = lastResult.translated;
    if (appState.mode !== 'auto') {
      await updateSettings({ mode: appState.mode === 'zh-en' ? 'en-zh' : 'zh-en' });
    }
    runTranslate(true);
  });

  els.copyBtn.addEventListener('click', copyTranslation);
  els.speakBtn.addEventListener('click', toggleSpeak);
  els.retryBtn.addEventListener('click', () => runTranslate(true));

  window.translatorAPI.onQuickTranslate(({ text, source }) => {
    els.sourceInput.value = text;
    runTranslate(true);
    if (source === 'clipboard-watch') showToast('已翻译刚复制的内容');
  });

  window.translatorAPI.onFocusInput(() => {
    els.sourceInput.focus();
    els.sourceInput.select();
  });

  window.translatorAPI.onStateSync(applyState);
}

async function init() {
  bindEvents();
  const initial = await window.translatorAPI.getSettings();
  applyState(initial);
  if (!initial.collapsed) els.sourceInput.focus();
}

init();
