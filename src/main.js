'use strict';

const fs = require('fs');
const path = require('path');
const {
  app,
  BrowserWindow,
  clipboard,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  Tray
} = require('electron');
const { translateText } = require('./translator');

// 窗口尺寸 = 可见卡片 + 四周 SHADOW_PAD 的阴影留白（与 styles.css 里 body 的 padding 一致）
const SHADOW_PAD = 20;
const EXPANDED_SIZE = { width: 420, height: 560 };
const COLLAPSED_SIZE = { width: 96, height: 96 };

const DEFAULT_SETTINGS = {
  theme: 'light',
  opacity: 0.95,
  alwaysOnTop: true,
  clipboardWatch: false,
  collapsed: false,
  mode: 'auto',
  position: null
};

let mainWindow = null;
let tray = null;
let settings = { ...DEFAULT_SETTINGS };
let isQuitting = false;
let dragOrigin = null;
let clipboardTimer = null;
let lastClipboardText = '';
let ignoreNextClipboardText = '';

function getSettingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings() {
  try {
    const raw = fs.readFileSync(getSettingsPath(), 'utf8');
    const parsed = JSON.parse(raw);
    settings = { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    settings = { ...DEFAULT_SETTINGS };
  }
}

function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(getSettingsPath()), { recursive: true });
    fs.writeFileSync(getSettingsPath(), JSON.stringify(settings, null, 2), 'utf8');
  } catch {
    // Non-fatal persistence error
  }
}

function getWindowSize(collapsed) {
  return collapsed ? COLLAPSED_SIZE : EXPANDED_SIZE;
}

function clampPositionToDisplays(x, y, width, height) {
  const displays = screen.getAllDisplays();
  const target =
    displays.find((d) => {
      const b = d.workArea;
      return x + width / 2 >= b.x && x + width / 2 <= b.x + b.width && y + height / 2 >= b.y && y + height / 2 <= b.y + b.height;
    }) || screen.getPrimaryDisplay();

  const wa = target.workArea;
  // 允许透明留白伸出屏幕，让可见部分能贴边
  const clampedX = Math.max(wa.x - SHADOW_PAD, Math.min(x, wa.x + wa.width - width + SHADOW_PAD));
  const clampedY = Math.max(wa.y - SHADOW_PAD, Math.min(y, wa.y + wa.height - height + SHADOW_PAD));
  return { x: Math.round(clampedX), y: Math.round(clampedY) };
}

function getInitialBounds() {
  const size = getWindowSize(settings.collapsed);
  const primary = screen.getPrimaryDisplay().workArea;

  if (settings.position && typeof settings.position.x === 'number' && typeof settings.position.y === 'number') {
    const pos = clampPositionToDisplays(settings.position.x, settings.position.y, size.width, size.height);
    return { ...pos, ...size };
  }

  return {
    x: Math.round(primary.x + primary.width - size.width - 8),
    y: Math.round(primary.y + 52),
    width: size.width,
    height: size.height
  };
}

function createTrayIcon() {
  // nativeImage 不支持 SVG，用 PNG；同目录的 tray@2x.png 会在高分屏自动选用
  return nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png'));
}

function applyAlwaysOnTop() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (settings.alwaysOnTop) {
    mainWindow.setAlwaysOnTop(true, 'screen-saver');
  } else {
    mainWindow.setAlwaysOnTop(false);
  }
}

function applyOpacity() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const op = Math.max(0.55, Math.min(1, Number(settings.opacity) || 0.95));
  mainWindow.setOpacity(op);
}

function syncRendererState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('state-sync', { ...settings });
}

function setCollapsedState(collapsed, focusAfter = false) {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const prevBounds = mainWindow.getBounds();
  const prevCollapsed = settings.collapsed;
  settings.collapsed = Boolean(collapsed);
  const nextSize = getWindowSize(settings.collapsed);

  // Keep the top-right anchor steady when collapsing/expanding so the widget stays near the right edge naturally
  let nextX = prevBounds.x;
  let nextY = prevBounds.y;
  if (prevCollapsed !== settings.collapsed) {
    nextX = prevBounds.x + (prevBounds.width - nextSize.width);
  }

  const clamped = clampPositionToDisplays(nextX, nextY, nextSize.width, nextSize.height);
  mainWindow.setBounds({
    x: clamped.x,
    y: clamped.y,
    width: nextSize.width,
    height: nextSize.height
  });

  settings.position = { x: clamped.x, y: clamped.y };
  saveSettings();
  syncRendererState();
  rebuildTrayMenu();

  if (focusAfter && !settings.collapsed) {
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('focus-input');
  }
}

function showAndFocus({ expand = true } = {}) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (expand && settings.collapsed) {
    setCollapsedState(false, true);
    return;
  }
  mainWindow.show();
  applyAlwaysOnTop();
  mainWindow.focus();
  if (!settings.collapsed) {
    mainWindow.webContents.send('focus-input');
  }
}

function triggerClipboardTranslate(source = 'shortcut') {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const text = (clipboard.readText() || '').trim();
  if (!text) {
    showAndFocus({ expand: true });
    return;
  }
  showAndFocus({ expand: true });
  mainWindow.webContents.send('quick-translate', { text, source });
}

function startClipboardWatcher() {
  stopClipboardWatcher();
  lastClipboardText = (clipboard.readText() || '').trim();
  clipboardTimer = setInterval(() => {
    if (!settings.clipboardWatch || !mainWindow || mainWindow.isDestroyed()) return;
    const current = (clipboard.readText() || '').trim();
    if (!current || current === lastClipboardText) return;
    lastClipboardText = current;

    // Ignore text that the user just copied from our own translation result
    if (ignoreNextClipboardText && current === ignoreNextClipboardText) {
      ignoreNextClipboardText = '';
      return;
    }

    // Avoid auto-translating huge dumps (> 1500 chars)
    if (current.length > 1500) return;

    showAndFocus({ expand: true });
    mainWindow.webContents.send('quick-translate', { text: current, source: 'clipboard-watch' });
  }, 650);
}

function stopClipboardWatcher() {
  if (clipboardTimer) {
    clearInterval(clipboardTimer);
    clipboardTimer = null;
  }
}

function rebuildTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    {
      label: mainWindow?.isVisible() ? '显示并聚焦 (Alt+Q)' : '唤出翻译挂件 (Alt+Q)',
      click: () => showAndFocus({ expand: true })
    },
    {
      label: '翻译剪贴板内容 (Alt+T)',
      click: () => triggerClipboardTranslate('tray')
    },
    {
      label: settings.collapsed ? '展开翻译卡片' : '收起为印章',
      click: () => {
        if (!mainWindow.isVisible()) mainWindow.show();
        setCollapsedState(!settings.collapsed, true);
      }
    },
    { type: 'separator' },
    {
      label: '始终置顶',
      type: 'checkbox',
      checked: settings.alwaysOnTop,
      click: () => {
        settings.alwaysOnTop = !settings.alwaysOnTop;
        applyAlwaysOnTop();
        saveSettings();
        syncRendererState();
        rebuildTrayMenu();
      }
    },
    {
      label: '剪贴板自动翻译',
      type: 'checkbox',
      checked: settings.clipboardWatch,
      click: () => {
        settings.clipboardWatch = !settings.clipboardWatch;
        if (settings.clipboardWatch) startClipboardWatcher();
        else stopClipboardWatcher();
        saveSettings();
        syncRendererState();
        rebuildTrayMenu();
      }
    },
    {
      label: settings.theme === 'dark' ? '切换浅色主题' : '切换深色主题',
      click: () => {
        settings.theme = settings.theme === 'dark' ? 'light' : 'dark';
        saveSettings();
        syncRendererState();
        rebuildTrayMenu();
      }
    },
    { type: 'separator' },
    {
      label: '重置挂件位置',
      click: () => {
        settings.position = null;
        const b = getInitialBounds();
        mainWindow.setBounds(b);
        settings.position = { x: b.x, y: b.y };
        saveSettings();
        showAndFocus({ expand: false });
      }
    },
    {
      label: '退出轻译挂件',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(menu);
}

function createWindow() {
  const bounds = getInitialBounds();
  mainWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    alwaysOnTop: settings.alwaysOnTop,
    skipTaskbar: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  mainWindow.once('ready-to-show', () => {
    applyAlwaysOnTop();
    applyOpacity();
    mainWindow.show();
    syncRendererState();
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
      rebuildTrayMenu();
    }
  });
}

function registerShortcuts() {
  globalShortcut.unregisterAll();

  // Alt+Q: Toggle show/hide (or expand if collapsed)
  globalShortcut.register('Alt+Q', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!mainWindow.isVisible()) {
      showAndFocus({ expand: true });
    } else if (settings.collapsed) {
      setCollapsedState(false, true);
    } else if (!mainWindow.isFocused()) {
      showAndFocus({ expand: true });
    } else {
      mainWindow.hide();
      rebuildTrayMenu();
    }
  });

  // Alt+T: Instant translate current clipboard text
  globalShortcut.register('Alt+T', () => {
    triggerClipboardTranslate('shortcut');
  });
}

function registerIpc() {
  ipcMain.handle('translate', async (_event, { text, mode }) => {
    return translateText(text, mode);
  });

  ipcMain.handle('settings:get', () => ({ ...settings }));

  ipcMain.handle('settings:update', (_event, patch) => {
    const prevWatch = settings.clipboardWatch;
    settings = { ...settings, ...patch };
    applyAlwaysOnTop();
    applyOpacity();
    if (settings.clipboardWatch && !prevWatch) {
      startClipboardWatcher();
    } else if (!settings.clipboardWatch && prevWatch) {
      stopClipboardWatcher();
    }
    saveSettings();
    syncRendererState();
    rebuildTrayMenu();
    return { ...settings };
  });

  ipcMain.handle('window:set-collapsed', (_event, collapsed) => {
    setCollapsedState(Boolean(collapsed), !collapsed);
    return { ...settings };
  });

  ipcMain.handle('window:hide', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.hide();
      rebuildTrayMenu();
    }
  });

  ipcMain.handle('app:quit', () => {
    isQuitting = true;
    app.quit();
  });

  ipcMain.on('window:drag-start', (_event, { screenX, screenY }) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const b = mainWindow.getBounds();
    dragOrigin = {
      mouseX: screenX,
      mouseY: screenY,
      winX: b.x,
      winY: b.y,
      // 用设计尺寸而不是 getBounds()：分数缩放下取整会让窗口越拖越大
      ...getWindowSize(settings.collapsed)
    };
  });

  ipcMain.on('window:drag-move', (_event, { screenX, screenY }) => {
    if (!dragOrigin || !mainWindow || mainWindow.isDestroyed()) return;
    const nextX = Math.round(dragOrigin.winX + (screenX - dragOrigin.mouseX));
    const nextY = Math.round(dragOrigin.winY + (screenY - dragOrigin.mouseY));
    mainWindow.setBounds({
      x: nextX,
      y: nextY,
      width: dragOrigin.width,
      height: dragOrigin.height
    });
  });

  ipcMain.on('window:drag-end', () => {
    if (!dragOrigin || !mainWindow || mainWindow.isDestroyed()) return;
    const b = mainWindow.getBounds();
    const clamped = clampPositionToDisplays(b.x, b.y, dragOrigin.width, dragOrigin.height);
    if (clamped.x !== b.x || clamped.y !== b.y) {
      mainWindow.setBounds({
        x: clamped.x,
        y: clamped.y,
        width: dragOrigin.width,
        height: dragOrigin.height
      });
    }
    settings.position = { x: clamped.x, y: clamped.y };
    saveSettings();
    dragOrigin = null;
  });

  ipcMain.handle('clipboard:write', (_event, text) => {
    const clean = String(text || '');
    ignoreNextClipboardText = clean.trim();
    clipboard.writeText(clean);
    return true;
  });

  ipcMain.handle('clipboard:read', () => clipboard.readText() || '');
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showAndFocus({ expand: true });
  });

  app.whenReady().then(() => {
    loadSettings();
    registerIpc();
    createWindow();
    registerShortcuts();

    tray = new Tray(createTrayIcon());
    tray.setToolTip('轻译 · 桌面英汉悬浮翻译 (Alt+Q 唤出 / Alt+T 剪贴板翻译)');
    tray.on('click', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isVisible() && !settings.collapsed) {
        mainWindow.focus();
      } else {
        showAndFocus({ expand: true });
      }
    });
    rebuildTrayMenu();

    if (settings.clipboardWatch) {
      startClipboardWatcher();
    }
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    stopClipboardWatcher();
  });

  app.on('window-all-closed', () => {
    // Keep alive in system tray on Windows
  });
}
