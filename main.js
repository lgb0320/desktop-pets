const { app, BrowserWindow, dialog, ipcMain, Menu, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ALLOWED_EXTENSIONS = new Set(['.webp', '.webm', '.mp4', '.mov', '.gif']);
const IMAGE_EXTENSIONS = new Set(['.webp', '.gif']);

let petWindow;
let panelWindow;
let dragSession = null;
let dragTimer = null;

function getConfigPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function getAssetsDir() {
  return path.join(app.getPath('userData'), 'assets');
}

function defaultConfig() {
  return {
    currentAssetId: null,
    petSize: 220,
    idleIntervalMs: 32000,
    assets: [],
    interactions: [
      {
        id: 'pat',
        label: '摸摸',
        replies: ['汪！土豆收到摸摸啦', '今天也是软乎乎的小狗', '再摸一下会更开心']
      },
      {
        id: 'snack',
        label: '投喂',
        replies: ['好耶，土豆开饭！', '这个味道我喜欢', '尾巴已经摇起来了']
      },
      {
        id: 'play',
        label: '玩耍',
        replies: ['冲呀！', '土豆已经准备好追球了', '陪你玩一小会儿']
      }
    ],
    idleMessages: ['土豆在这里陪你', '要不要休息一下？', '汪，今天也辛苦啦']
  };
}

function ensureStorage() {
  fs.mkdirSync(getAssetsDir(), { recursive: true });
  const configPath = getConfigPath();
  if (!fs.existsSync(configPath)) {
    saveConfig(defaultConfig());
  }
}

function loadConfig() {
  ensureStorage();
  try {
    const raw = fs.readFileSync(getConfigPath(), 'utf8');
    const parsed = JSON.parse(raw);
    return normalizeConfig(parsed);
  } catch (error) {
    const fallback = defaultConfig();
    saveConfig(fallback);
    return fallback;
  }
}

function normalizeConfig(config) {
  const fallback = defaultConfig();
  const safe = {
    ...fallback,
    ...config,
    assets: Array.isArray(config.assets) ? config.assets : [],
    interactions: Array.isArray(config.interactions) && config.interactions.length
      ? config.interactions
      : fallback.interactions,
    idleMessages: Array.isArray(config.idleMessages) && config.idleMessages.length
      ? config.idleMessages
      : fallback.idleMessages
  };

  safe.petSize = clampNumber(safe.petSize, 140, 420, fallback.petSize);
  safe.idleIntervalMs = clampNumber(safe.idleIntervalMs, 10000, 180000, fallback.idleIntervalMs);
  safe.assets = safe.assets
    .filter((asset) => asset && asset.id && asset.fileName)
    .map((asset) => ({
      id: String(asset.id),
      name: String(asset.name || asset.fileName),
      fileName: path.basename(String(asset.fileName)),
      type: asset.type === 'video' ? 'video' : 'image',
      addedAt: asset.addedAt || new Date().toISOString()
    }));

  safe.interactions = safe.interactions
    .filter((item) => item && String(item.label || '').trim())
    .slice(0, 12)
    .map((item) => ({
      id: item.id ? String(item.id) : createId('action'),
      label: String(item.label).trim().slice(0, 12),
      replies: normalizeTextList(item.replies).slice(0, 20)
    }))
    .filter((item) => item.replies.length);

  if (!safe.interactions.length) {
    safe.interactions = fallback.interactions;
  }

  safe.idleMessages = normalizeTextList(safe.idleMessages).slice(0, 30);
  if (!safe.idleMessages.length) {
    safe.idleMessages = fallback.idleMessages;
  }

  if (!safe.assets.some((asset) => asset.id === safe.currentAssetId)) {
    safe.currentAssetId = safe.assets[0]?.id || null;
  }

  return safe;
}

function saveConfig(config) {
  fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });
  fs.writeFileSync(getConfigPath(), JSON.stringify(config, null, 2), 'utf8');
}

function normalizeTextList(value) {
  if (Array.isArray(value)) {
    return value
      .flatMap((item) => String(item).split(/\r?\n/))
      .map((item) => item.trim())
      .filter(Boolean);
  }

  return String(value || '')
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function clampNumber(value, min, max, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, numeric));
}

function createId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function assetPath(asset) {
  return path.join(getAssetsDir(), path.basename(asset.fileName));
}

function publicState() {
  const config = loadConfig();
  return {
    ...config,
    assets: config.assets.map((asset) => {
      const absolutePath = assetPath(asset);
      return {
        ...asset,
        exists: fs.existsSync(absolutePath),
        url: fs.existsSync(absolutePath) ? pathToFileURL(absolutePath).href : null
      };
    }),
    storagePath: app.getPath('userData')
  };
}

function updateConfig(mutator) {
  const config = loadConfig();
  const next = normalizeConfig(mutator(config) || config);
  saveConfig(next);
  resizePetWindow(next.petSize);
  broadcastState();
  return publicState();
}

function broadcastState() {
  const state = publicState();
  for (const win of [petWindow, panelWindow]) {
    if (win && !win.isDestroyed()) {
      win.webContents.send('state:updated', state);
    }
  }
}

function resizePetWindow(size) {
  if (!petWindow || petWindow.isDestroyed()) {
    return;
  }

  const width = Math.round(size + 126);
  const height = Math.round(size + 164);
  const bounds = petWindow.getBounds();
  petWindow.setBounds({
    x: bounds.x,
    y: bounds.y,
    width,
    height
  });
}

function createPetWindow() {
  const config = loadConfig();
  const display = screen.getPrimaryDisplay().workArea;
  const width = Math.round(config.petSize + 126);
  const height = Math.round(config.petSize + 164);

  petWindow = new BrowserWindow({
    width,
    height,
    x: display.x + display.width - width - 46,
    y: display.y + display.height - height - 46,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    hasShadow: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  petWindow.setAlwaysOnTop(true, 'screen-saver');
  petWindow.loadFile(path.join(__dirname, 'pet.html'));
  petWindow.on('closed', () => {
    petWindow = null;
  });
}

function createPanelWindow() {
  if (panelWindow && !panelWindow.isDestroyed()) {
    panelWindow.show();
    panelWindow.focus();
    return;
  }

  panelWindow = new BrowserWindow({
    width: 980,
    height: 720,
    minWidth: 760,
    minHeight: 560,
    title: '嘟嘟土豆控制面板',
    backgroundColor: '#f8fafc',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  panelWindow.loadFile(path.join(__dirname, 'panel.html'));
  panelWindow.on('closed', () => {
    panelWindow = null;
  });
}

function showPetContextMenu() {
  const menu = Menu.buildFromTemplate([
    {
      label: '打开控制面板',
      click: () => createPanelWindow()
    },
    {
      label: '重置到屏幕右下角',
      click: () => resetPetPosition()
    },
    { type: 'separator' },
    {
      label: '退出嘟嘟土豆',
      click: () => app.quit()
    }
  ]);
  menu.popup({ window: petWindow });
}

function resetPetPosition() {
  if (!petWindow || petWindow.isDestroyed()) {
    return;
  }

  const display = screen.getDisplayMatching(petWindow.getBounds()).workArea;
  const bounds = petWindow.getBounds();
  petWindow.setPosition(
    display.x + display.width - bounds.width - 46,
    display.y + display.height - bounds.height - 46
  );
}

async function addAssetFromDialog() {
  const result = await dialog.showOpenDialog(panelWindow || petWindow, {
    title: '选择狗狗视频/GIF 素材',
    properties: ['openFile'],
    filters: [
      { name: '桌宠素材', extensions: ['webp', 'webm', 'mp4', 'mov', 'gif'] }
    ]
  });

  if (result.canceled || !result.filePaths.length) {
    return publicState();
  }

  const sourcePath = result.filePaths[0];
  const extension = path.extname(sourcePath).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(extension)) {
    throw new Error('仅支持 webp、webm、mp4、mov、gif 素材');
  }

  const id = createId('asset');
  const originalName = path.basename(sourcePath);
  const safeName = originalName
    .replace(extension, '')
    .replace(/[^\w\u4e00-\u9fa5.-]+/g, '-')
    .slice(0, 60) || 'dog';
  const fileName = `${id}-${safeName}${extension}`;
  const destinationPath = path.join(getAssetsDir(), fileName);
  fs.mkdirSync(getAssetsDir(), { recursive: true });
  fs.copyFileSync(sourcePath, destinationPath);

  return updateConfig((config) => {
    config.assets.unshift({
      id,
      name: originalName,
      fileName,
      type: IMAGE_EXTENSIONS.has(extension) ? 'image' : 'video',
      addedAt: new Date().toISOString()
    });
    config.currentAssetId = id;
    return config;
  });
}

function deleteAsset(assetId) {
  return updateConfig((config) => {
    const target = config.assets.find((asset) => asset.id === assetId);
    config.assets = config.assets.filter((asset) => asset.id !== assetId);
    if (target) {
      const targetPath = assetPath(target);
      if (fs.existsSync(targetPath)) {
        fs.rmSync(targetPath, { force: true });
      }
    }
    if (config.currentAssetId === assetId) {
      config.currentAssetId = config.assets[0]?.id || null;
    }
    return config;
  });
}

function updateSettings(patch) {
  return updateConfig((config) => {
    if (Object.prototype.hasOwnProperty.call(patch, 'currentAssetId')) {
      config.currentAssetId = patch.currentAssetId || null;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'petSize')) {
      config.petSize = patch.petSize;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'idleIntervalMs')) {
      config.idleIntervalMs = patch.idleIntervalMs;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'idleMessages')) {
      config.idleMessages = patch.idleMessages;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'interactions')) {
      config.interactions = patch.interactions;
    }
    return config;
  });
}

function startDrag() {
  if (!petWindow || petWindow.isDestroyed()) {
    return;
  }

  const cursor = screen.getCursorScreenPoint();
  const bounds = petWindow.getBounds();
  dragSession = {
    cursor,
    bounds
  };

  if (dragTimer) {
    clearInterval(dragTimer);
  }

  dragTimer = setInterval(() => {
    if (!dragSession || !petWindow || petWindow.isDestroyed()) {
      stopDrag();
      return;
    }

    const next = screen.getCursorScreenPoint();
    const x = dragSession.bounds.x + next.x - dragSession.cursor.x;
    const y = dragSession.bounds.y + next.y - dragSession.cursor.y;
    petWindow.setPosition(Math.round(x), Math.round(y));
  }, 16);
}

function stopDrag() {
  dragSession = null;
  if (dragTimer) {
    clearInterval(dragTimer);
    dragTimer = null;
  }
}

function registerIpc() {
  ipcMain.handle('state:get', () => publicState());
  ipcMain.handle('assets:add', () => addAssetFromDialog());
  ipcMain.handle('assets:delete', (_event, assetId) => deleteAsset(String(assetId)));
  ipcMain.handle('settings:update', (_event, patch) => updateSettings(patch || {}));
  ipcMain.handle('panel:open', () => {
    createPanelWindow();
    return publicState();
  });
  ipcMain.handle('pet:reset-position', () => {
    resetPetPosition();
    return publicState();
  });

  ipcMain.on('pet:drag-start', startDrag);
  ipcMain.on('pet:drag-end', stopDrag);
  ipcMain.on('pet:context-menu', showPetContextMenu);
}

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (petWindow && !petWindow.isDestroyed()) {
      petWindow.show();
    }
    createPanelWindow();
  });

  app.whenReady().then(() => {
    ensureStorage();
    registerIpc();
    createPetWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createPetWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    // Keep the tray-like pet process alive unless the user chooses Exit.
  });
}
