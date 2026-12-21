import { renderMarkdown, escapeHtml } from './markdown.js?v=pdf-download-2';
import { renderServerSwitch } from './servers.js?v=2';
import { PROJECT_ICONS, PROJECT_COLORS, projectIconSvg } from './projectIcons.js?v=2';
import { createGeminiAuthUI } from './geminiAuth.js?v=1';

// ==========================================================================
// BlueChat - Cliente web propio con Auth .env e Historial
// ==========================================================================

let authToken = localStorage.getItem('bluechat_token') || null;
let currentUsername = localStorage.getItem('bluechat_user') || 'admin';
// Rol, modos y carpetas permitidas del usuario (los envía el servidor)
let currentUser = null;
let identityProfile = null;
let providerUsageData = null;
let ws = null;
let currentWorkspace = '';
let activeSessionId = null;
let isRunning = false;

let currentAssistantElement = null;
let currentTextElement = null;
let currentTrace = null;
let currentTraceStart = 0;
let currentAccumulatedText = '';
let currentAccumulatedThinking = '';
// Texto del bloque visible actual (se reinicia tras cada herramienta para intercalar texto y acciones)
let currentSegmentText = '';
const currentToolCards = new Map();
// Respuesta en curso recuperada del servidor: lastTaskSeq descarta eventos ya incluidos en la
// instantánea y resyncBuffer guarda los que llegan mientras se descarga
let lastTaskSeq = 0;
let resyncBuffer = null;

let recognition = null;
let isListening = false;
let browsingDirectory = '';

// Preferencias del usuario (solo en este navegador)
function readPref(key, fallback = '') {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writePref(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // almacenamiento no disponible: la preferencia dura solo esta sesión
  }
}

let selectedEffort = readPref('bluechat_effort', 'auto');
let selectedOutputStyle = readPref('bluechat_output_style', 'default');
const PROMPT_PLACEHOLDER = 'Cuéntale a Blue qué hay que hacer…';
let incognitoMode = false;
let incognitoSessionId = null;
let sessionFilter = '';
let lastSessionsList = [];

// DOM Elements: Auth
const loginScreen = document.getElementById('login-screen');
const mainApp = document.getElementById('main-app');
const loginForm = document.getElementById('login-form');
const loginUsername = document.getElementById('login-username');
const loginPassword = document.getElementById('login-password');
const loginError = document.getElementById('login-error');
const btnLogout = document.getElementById('btn-logout');
const userDisplayName = document.getElementById('user-display-name');
const userAvatarLetter = document.getElementById('user-avatar-letter');

// DOM Elements: Sidebar & History
const sidebar = document.getElementById('sidebar');
const sidebarBackdrop = document.getElementById('sidebar-backdrop');
const btnHamburger = document.getElementById('btn-hamburger');
const btnNewChat = document.getElementById('btn-new-chat');
const sessionsList = document.getElementById('sessions-list');
const sidebarWsName = document.getElementById('sidebar-ws-name');
const btnChangeWs = document.getElementById('btn-change-ws');

// DOM Elements: Main Chat
const topChatTitle = document.getElementById('top-chat-title');
const statusIndicator = document.getElementById('status-indicator');
const statusText = document.getElementById('status-text');
const chatViewport = document.getElementById('chat-viewport');
const emptyState = document.getElementById('empty-state');
const messagesContainer = document.getElementById('messages-container');
const promptInput = document.getElementById('prompt-input');
const btnSend = document.getElementById('btn-send');
const btnStop = document.getElementById('btn-stop');
const btnVoice = document.getElementById('btn-voice');
const btnAttach = document.getElementById('btn-attach');
const attachInput = document.getElementById('attach-input');
const attachPreview = document.getElementById('attach-preview');
const inputWsPill = document.getElementById('input-ws-pill');
const inputWsName = document.getElementById('input-ws-name');
const permissionMode = document.getElementById('permission-mode');

// DOM Elements: Model & Mode Custom Dropdowns
const dropdownModel = document.getElementById('dropdown-model');
const btnModelTrigger = document.getElementById('btn-model-trigger');
const currentModelName = document.getElementById('current-model-name');
const currentModelTag = document.getElementById('current-model-tag');

const currentModeIcon = document.getElementById('current-mode-icon');
const currentModeLabel = document.getElementById('current-mode-label');

// DOM Elements: Custom Model Modal
const customModelModal = document.getElementById('custom-model-modal');
const btnCloseCustomModelModal = document.getElementById('btn-close-custom-model-modal');
const btnCancelCustomModelModal = document.getElementById('btn-cancel-custom-model-modal');
const btnSaveCustomModel = document.getElementById('btn-save-custom-model');
const customModelIdInput = document.getElementById('custom-model-id');
const customModelNameInput = document.getElementById('custom-model-name-input');
const customModelTagInput = document.getElementById('custom-model-tag-input');
const customModelDescInput = document.getElementById('custom-model-desc-input');
const customModelStatus = document.getElementById('custom-model-status');

// DOM Elements: Slash Commands Popover
const slashPopup = document.getElementById('slash-popup');
const slashPopupList = document.getElementById('slash-popup-list');
let highlightedSlashIndex = -1;
let currentSlashMatches = [];

// Dynamic Models Catalog
let availableModelsList = [
  { id: 'claude-fable-5-1', name: 'Claude Fable 5.1', tag: 'Máximo', desc: 'Para tus desafíos más difíciles' },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', tag: 'Profundo', desc: 'El más capaz para trabajos ambiciosos', default: true },
  { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', tag: 'Equilibrado', desc: 'Lo más eficiente para las tareas diarias' },
  { id: 'claude-haiku-4-5-20251001', name: 'Claude Haiku 4.5', tag: 'Ultrarrápido', desc: 'La más rápida para respuestas inmediatas' }
];
const DEFAULT_MODEL_ID = 'claude-opus-5-5';
let availableModelsMap = {};
// Cuentas de ChatGPT (Codex) y Gemini conectadas en el servidor
let providersStatus = {};
const PROVIDER_LABELS = { codex: 'ChatGPT', gemini: 'Gemini' };

function rebuildModelsMap() {
  availableModelsMap = {};
  availableModelsList.forEach(m => {
    availableModelsMap[m.id] = m;
    const lower = m.id.toLowerCase();
    // Los alias genéricos apuntan al primer (más reciente) modelo de cada familia
    if (lower.includes('sonnet') && !availableModelsMap['sonnet']) availableModelsMap['sonnet'] = m;
    if (lower.includes('haiku') && !availableModelsMap['haiku']) availableModelsMap['haiku'] = m;
    if (lower.includes('opus') && !availableModelsMap['opus']) availableModelsMap['opus'] = m;
    if (lower.includes('fable') && !availableModelsMap['fable']) availableModelsMap['fable'] = m;
  });
}
rebuildModelsMap();

function getModelInfo(id) {
  if (!id) return availableModelsList[0];
  if (availableModelsMap[id]) return availableModelsMap[id];
  const lower = String(id).toLowerCase();
  for (const m of availableModelsList) {
    if (m.id.toLowerCase() === lower || m.id.toLowerCase().includes(lower)) {
      return m;
    }
  }
  return { id, name: id, tag: 'Custom', desc: 'Modelo personalizado' };
}

const EXECUTION_MODES = {
  'acceptEdits': {
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"></path><path d="m15 5 4 4"></path></svg>`,
    label: 'Aceptar ediciones'
  },
  'auto': {
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>`,
    label: 'Autónomo'
  },
  'manual': {
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>`,
    label: 'Manual'
  },
  'plan': {
    icon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path><rect x="8" y="2" width="8" height="4" rx="1" ry="1"></rect><line x1="9" y1="11" x2="15" y2="11"></line><line x1="9" y1="16" x2="13" y2="16"></line></svg>`,
    label: 'Modo Plan'
  }
};

// Descartar selecciones guardadas de modelos retirados (Claude 3.x)
function sanitizeStoredModel(id) {
  if (!id || /^claude-3/i.test(id)) return DEFAULT_MODEL_ID;
  // Alias genéricos antiguos ('sonnet', 'opus'...) -> ID concreto del modelo actual
  if (availableModelsMap[id] && availableModelsMap[id].id !== id) return availableModelsMap[id].id;
  return id;
}

let selectedModel = sanitizeStoredModel(localStorage.getItem('bluechat_model'));

// DOM Elements: Workspace Modal
const workspaceModal = document.getElementById('workspace-modal');
const btnOpenWorkspace = document.getElementById('btn-open-workspace');
const btnCloseModal = document.getElementById('btn-close-modal');
const btnCancelWorkspace = document.getElementById('btn-cancel-workspace');
const btnSelectWorkspace = document.getElementById('btn-select-workspace');
const customDirInput = document.getElementById('custom-dir-input');
const btnDirGo = document.getElementById('btn-dir-go');
const btnDirUp = document.getElementById('btn-dir-up');
const quickLocationsList = document.getElementById('quick-locations-list');
const foldersList = document.getElementById('folders-list');
const newFolderName = document.getElementById('new-folder-name');
const btnCreateFolder = document.getElementById('btn-create-folder');

// DOM Elements: Modo Hoster/Client & Key Modal
let appMode = 'Hoster';
let clientApiKey = localStorage.getItem('bluechat_client_key') || '';
let serverAuthInfo = null;

const btnModeIndicator = document.getElementById('btn-mode-indicator');
const modePillDot = document.getElementById('mode-pill-dot');
const modePillText = document.getElementById('mode-pill-text');
const btnSidebarKey = document.getElementById('btn-sidebar-key');
const btnSidebarUserPill = document.getElementById('btn-sidebar-user-pill');

const keyModal = document.getElementById('key-modal');
const btnCloseKeyModal = document.getElementById('btn-close-key-modal');
const btnCancelKeyModal = document.getElementById('btn-cancel-key-modal');
const btnSaveKeyModal = document.getElementById('btn-save-key-modal');
const keyModalModeBadge = document.getElementById('key-modal-mode-badge');
const keyModalModeStatus = document.getElementById('key-modal-mode-status');
const keyModalModeDesc = document.getElementById('key-modal-mode-desc');
const clientApiKeyInput = document.getElementById('client-api-key-input');
const btnToggleKeyVis = document.getElementById('btn-toggle-key-vis');
const keyValidationStatus = document.getElementById('key-validation-status');
const btnTestKey = document.getElementById('btn-test-key');
const btnDeleteKey = document.getElementById('btn-delete-key');
const emptySubtext = document.querySelector('.empty-subtext');

// ==========================================================================
// 1. Autenticación (.env)
// ==========================================================================
async function checkAuth() {
  if (!authToken) {
    showLogin();
    return;
  }

  try {
    const res = await fetch('/api/auth/verify', {
      headers: { 'Authorization': `Bearer ${authToken}` }
    });
    const data = res.ok ? await res.json() : null;
    if (data && data.success && !data.mustChangePassword) {
      if (data.username) setCurrentUsername(data.username);
      if (data.user) currentUser = data.user;
      showApp();
    } else {
      // Sin sesión, o hay que cambiar la contraseña por defecto (para eso se pide volver a entrar)
      clearAuthToken();
      showLogin();
    }
  } catch (err) {
    console.warn('Error verificando auth:', err);
    showLogin();
  }
}

// Contraseña recién introducida, solo mientras se obliga a cambiar la de por defecto
let pendingLoginPassword = null;

function setCurrentUsername(name) {
  if (name !== currentUsername) identityProfile = null;
  currentUsername = name;
  localStorage.setItem('bluechat_user', name);
}

function clearAuthToken() {
  localStorage.removeItem('bluechat_token');
  authToken = null;
  identityProfile = null;
  providerUsageData = null;
}

function showLogin() {
  pendingPermissions.clear();
  activeSecretRequest = null;
  renderSecretCard();
  document.documentElement.classList.remove('auth-pending');
  pendingLoginPassword = null;
  document.getElementById('login-card').hidden = false;
  document.getElementById('force-password-card').hidden = true;
  loginScreen.style.display = 'grid';
  mainApp.style.display = 'none';
}

function showForcePasswordChange() {
  document.getElementById('login-card').hidden = true;
  document.getElementById('force-password-card').hidden = false;
  document.getElementById('force-password-user').value = currentUsername;
  document.getElementById('force-password-error').style.display = 'none';
  loginScreen.style.display = 'grid';
  mainApp.style.display = 'none';
  document.getElementById('force-password-new').focus();
}

async function requestPasswordChange(currentPassword, newPassword) {
  const res = await fetch('/api/auth/change-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${authToken}` },
    body: JSON.stringify({ currentPassword, newPassword })
  });
  return res.json();
}

document.getElementById('force-password-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errorBox = document.getElementById('force-password-error');
  const next = document.getElementById('force-password-new').value;
  const confirm = document.getElementById('force-password-confirm').value;
  errorBox.style.display = 'none';

  if (next !== confirm) {
    errorBox.textContent = 'Las contraseñas no coinciden';
    errorBox.style.display = 'block';
    return;
  }
  if (!pendingLoginPassword) {
    showLogin();
    return;
  }

  try {
    const data = await requestPasswordChange(pendingLoginPassword, next);
    if (data.success) {
      pendingLoginPassword = null;
      e.target.reset();
      showApp();
      showToast('Contraseña actualizada');
    } else {
      errorBox.textContent = data.message || 'No se pudo cambiar la contraseña';
      errorBox.style.display = 'block';
    }
  } catch (err) {
    errorBox.textContent = 'Error al conectar con el servidor';
    errorBox.style.display = 'block';
  }
});

function showApp() {
  document.documentElement.classList.remove('auth-pending');
  loginScreen.style.display = 'none';
  mainApp.style.display = 'flex';
  userDisplayName.textContent = currentUsername;
  userAvatarLetter.textContent = currentUsername.charAt(0).toUpperCase();

  initApp();
}

const connectGoogle = document.getElementById('connect-google');
const connectStatus = document.getElementById('connect-status');
const connectLaunch = document.getElementById('connect-launch');
const connectInstructions = document.getElementById('connect-instructions');
const connectPhone = document.getElementById('btn-connect-phone');
const connectDialog = document.getElementById('connect-dialog');
const connectQr = document.getElementById('connect-qr');
let connectAttempt;
let connectOrigin;

fetch('/api/connect/status', { cache: 'no-store' })
  .then(res => res.json())
  .then(({ google, origin }) => {
    connectOrigin = origin;
    connectPhone.hidden = !origin;
    document.getElementById('connect-login').hidden = !google || origin !== location.origin;
  })
  .catch(() => {});

function postConnect(action, payload = {}) {
  return fetch('/api/connect/' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

connectGoogle.addEventListener('click', async () => {
  connectAttempt = null;
  connectGoogle.disabled = true;
  connectInstructions.hidden = true;
  connectStatus.textContent = '';
  try {
    const response = await postConnect('start');
    if (!response.ok) throw new Error();
    const attempt = await response.json();
    connectAttempt = attempt;
    document.getElementById('connect-code').value = attempt.code;
    connectLaunch.href = '/api/connect/google?id=' + encodeURIComponent(attempt.id);
    if (window.BlueChatAndroid) connectLaunch.target = '_self';
    connectInstructions.hidden = false;
    connectGoogle.textContent = 'Generar otro código';
    connectLaunch.focus();
  } catch {
    connectStatus.textContent = 'No se pudo iniciar la verificación. Inténtalo otra vez.';
  } finally {
    connectGoogle.disabled = false;
  }
});

connectLaunch.addEventListener('click', async event => {
  const attempt = connectAttempt;
  if (!attempt || attempt.waiting) {
    event.preventDefault();
    return;
  }
  attempt.waiting = true;
  connectStatus.textContent = 'Esperando la verificación de Google…';
  try {
    while (connectAttempt === attempt) {
      await new Promise(resolve => setTimeout(resolve, 2000));
      if (connectAttempt !== attempt) return;
      const response = await postConnect('complete', { id: attempt.id, secret: attempt.secret });
      if (response.status === 202) continue;
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (connectAttempt !== attempt || authToken) return;
      authToken = data.token;
      setCurrentUsername(data.username);
      localStorage.setItem('bluechat_token', authToken);
      connectInstructions.hidden = true;
      connectStatus.textContent = '';
      connectGoogle.textContent = 'Continuar con Google';
      showApp();
      return;
    }
  } catch {
    if (connectAttempt !== attempt) return;
    connectInstructions.hidden = true;
    connectStatus.textContent = 'La verificación terminó sin una sesión. Genera otro código para volver a intentarlo.';
  }
});

connectPhone.addEventListener('click', async () => {
  const status = document.getElementById('connect-qr-status');
  status.textContent = 'Cargando QR…';
  document.getElementById('connect-server-url').textContent = connectOrigin;
  connectDialog.showModal();
  try {
    const response = await fetch('/api/connect/qr', { headers: { Authorization: 'Bearer ' + authToken } });
    if (!response.ok) throw new Error();
    const blob = await response.blob();
    if (!connectDialog.open) return;
    connectQr.src = URL.createObjectURL(blob);
    connectQr.hidden = false;
    status.textContent = '';
  } catch {
    status.textContent = 'No se pudo cargar el QR. Puedes introducir la dirección manualmente.';
  }
});

connectDialog.addEventListener('close', () => {
  if (connectQr.hasAttribute('src')) URL.revokeObjectURL(connectQr.src);
  connectQr.removeAttribute('src');
  connectQr.hidden = true;
});

// Detalles del login: saludo según la hora, ver la contraseña y aviso de Bloq Mayús
const loginGreeting = document.getElementById('login-greeting');
if (loginGreeting) {
  const hour = new Date().getHours();
  loginGreeting.textContent = hour < 6 ? 'Buenas noches' : hour < 14 ? 'Buenos días' : hour < 21 ? 'Buenas tardes' : 'Buenas noches';
}
const loginTogglePassword = document.getElementById('login-toggle-password');
loginTogglePassword?.addEventListener('click', () => {
  const show = loginPassword.type === 'password';
  loginPassword.type = show ? 'text' : 'password';
  loginTogglePassword.setAttribute('aria-pressed', String(show));
  loginTogglePassword.setAttribute('aria-label', show ? 'Ocultar contraseña' : 'Mostrar contraseña');
  loginPassword.focus();
});
const loginCaps = document.getElementById('login-caps');
const updateLoginCaps = (e) => { if (loginCaps && e.getModifierState) loginCaps.hidden = !e.getModifierState('CapsLock'); };
loginPassword.addEventListener('keydown', updateLoginCaps);
loginPassword.addEventListener('keyup', updateLoginCaps);

loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  loginError.style.display = 'none';

  const username = loginUsername.value.trim();
  const password = loginPassword.value;
  const submitButton = document.getElementById('btn-login-submit');
  const submitLabel = submitButton.querySelector('span');
  submitButton.disabled = true;
  if (submitLabel) submitLabel.textContent = 'Comprobando…';

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();

    if (data.success) {
      authToken = data.token;
      setCurrentUsername(data.username);
      localStorage.setItem('bluechat_token', authToken);
      loginPassword.value = '';
      if (data.mustChangePassword) {
        pendingLoginPassword = password;
        showForcePasswordChange();
      } else {
        showApp();
      }
    } else {
      loginError.textContent = data.message || 'Usuario o contraseña incorrectos';
      loginError.style.display = 'block';
    }
  } catch (err) {
    loginError.textContent = 'Error al conectar con el servidor';
    loginError.style.display = 'block';
  } finally {
    submitButton.disabled = false;
    if (submitLabel) submitLabel.textContent = 'Entrar';
  }
});

btnLogout.addEventListener('click', async () => {
  // Este dispositivo deja de recibir avisos de la cuenta que cierra sesión
  await disablePush().catch(() => {});
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${authToken}` }
    });
  } catch (e) {}

  clearAuthToken();
  showLogin();
});

// Helper for authenticated fetch
// --- Imágenes dentro del chat ------------------------------------------------
// Claude las enseña con ![texto](ruta). Una ruta local no se puede pedir con <img> (hace falta el
// token), así que se descarga con sesión y se sustituye por un blob.
const chatImageCache = new Map();

function localImagePath(img) {
  const src = img.getAttribute('src') || '';
  if (!src || /^(https?:|data:|blob:|\/\/)/i.test(src) || img.dataset.localImage) return null;
  if (!/\.(png|jpe?g|gif|webp|svg)$/i.test(src.split(/[?#]/)[0])) return null;
  try { return decodeURIComponent(src.replace(/^file:\/\//, '')); } catch { return src; }
}

async function loadChatImage(path) {
  const key = `${currentWorkspace}\n${path}`;
  if (!chatImageCache.has(key)) {
    chatImageCache.set(key, authFetch(`/api/files/image?path=${encodeURIComponent(path)}&workspace=${encodeURIComponent(currentWorkspace || '')}`)
      .then(res => res.ok ? res.blob() : Promise.reject(new Error('no disponible')))
      .then(blob => URL.createObjectURL(blob)));
  }
  return chatImageCache.get(key);
}

async function hydrateChatImage(img) {
  const path = localImagePath(img);
  if (!path) return;
  img.dataset.localImage = path;
  img.removeAttribute('src');
  img.classList.add('chat-image', 'is-loading');
  try {
    const url = await loadChatImage(path);
    img.src = url;
    img.classList.remove('is-loading');
    img.addEventListener('click', () => window.open(url, '_blank', 'noopener'));
  } catch {
    chatImageCache.delete(`${currentWorkspace}\n${path}`);
    img.classList.remove('is-loading');
    img.classList.add('is-missing');
    img.alt = `${img.alt || 'Imagen'} (no disponible)`;
  }
}

// Los enlaces a archivos locales necesitan el token de sesión, igual que las imágenes.
messagesContainer.addEventListener('click', async event => {
  const link = event.target.closest('a');
  if (!link) return;
  const href = link.getAttribute('href') || '';
  if (/^(https?:|\/\/)/i.test(href)) {
    event.preventDefault();
    window.open(link.href, '_blank', 'noopener,noreferrer');
    return;
  }
  if (!href || /^(mailto:|tel:|data:|blob:|javascript:|#)/i.test(href)) return;
  let filePath;
  try { filePath = decodeURIComponent(href.replace(/^(file:\/\/|sandbox:)/i, '')); }
  catch { return; }
  event.preventDefault();
  const viewer = window.open('about:blank', '_blank');
  if (!viewer) {
    showToast('Permite las ventanas emergentes para abrir el archivo.');
    return;
  }
  viewer.opener = null;
  try {
    const response = await authFetch(`/api/files/download?path=${encodeURIComponent(filePath)}&workspace=${encodeURIComponent(currentWorkspace || '')}`);
    if (!response.ok) throw new Error('No se puede descargar el archivo. Puede que ya no exista o no tengas acceso.');
    const url = URL.createObjectURL(await response.blob());
    viewer.location.replace(url);
    // Mantener el recurso mientras el visor lo usa (también al imprimir).
    const viewerCleanup = setInterval(() => {
      if (viewer.closed) {
        URL.revokeObjectURL(url);
        clearInterval(viewerCleanup);
      }
    }, 1000);
  } catch (err) {
    viewer.close();
    showToast(err.message || 'No se ha podido descargar el archivo.');
  }
});

new MutationObserver(mutations => {
  for (const mutation of mutations) {
    mutation.addedNodes.forEach(node => {
      if (node.nodeType !== 1) return;
      if (node.tagName === 'IMG') hydrateChatImage(node);
      else node.querySelectorAll?.('img').forEach(hydrateChatImage);
    });
  }
}).observe(messagesContainer, { childList: true, subtree: true });

async function authFetch(url, options = {}) {
  options.headers = options.headers || {};
  options.headers['Authorization'] = `Bearer ${authToken}`;
  if (clientApiKey) {
    options.headers['x-claude-api-key'] = clientApiKey;
  }
  const res = await fetch(url, options);
  // 403 también llega cuando un usuario sin permisos de admin intenta algo: solo se sale si hay que cambiar la contraseña
  const mustRelogin = res.status === 401
    || (res.status === 403 && (await res.clone().json().catch(() => ({}))).mustChangePassword);
  if (mustRelogin) {
    clearAuthToken();
    showLogin();
    throw new Error('No autorizado');
  }
  return res;
}

// ==========================================================================
// 2. Inicialización de la Aplicación
// ==========================================================================
function initApp() {
  loadGlobalProfile();
  loadProviderUsage();
  initModelAndMode();
  loadModels().then(syncModelsSilently);
  connectWebSocket();
  loadInitialStatus();
  loadPlanLimits();
  loadSessions();
  setupVoice();
  setupEventListeners();
  setupShell();
  setupAppInstall();
  // Abierta desde una notificación: ir a esa conversación
  const fromNotification = new URLSearchParams(location.search).get('session');
  if (fromNotification) {
    history.replaceState(null, '', '/');
    openSession(fromNotification);
  }
}

let reconnectTimer = null;

// Al volver a la app (el móvil corta el WebSocket en segundo plano) reconectar sin esperar
document.addEventListener('visibilitychange', () => {
  const visible = document.visibilityState === 'visible';
  // El servidor solo envía notificaciones push mientras la app no está a la vista
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'visibility', visible }));
  if (visible) clearShownNotifications();
  if (!visible || !authToken || !ws) return;
  if (ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
    clearTimeout(reconnectTimer);
    connectWebSocket();
  }
});

function connectWebSocket() {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  // El token se envía en el primer mensaje (onopen), no en la URL
  const wsUrl = `${protocol}//${window.location.host}`;

  if (statusIndicator) statusIndicator.className = 'status-indicator';
  if (statusText) statusText.textContent = 'Conectando...';

  ws = new WebSocket(wsUrl);

  ws.onopen = () => {
    if (statusIndicator) statusIndicator.className = 'status-indicator';
    if (statusText) statusText.textContent = 'Conectado';
    ws.send(JSON.stringify({ type: 'auth', token: authToken, visible: document.visibilityState === 'visible' }));
  };

  ws.onclose = (event) => {
    if (statusIndicator) statusIndicator.className = 'status-indicator';
    if (statusText) statusText.textContent = 'Desconectado';
    if (btnModelTrigger) btnModelTrigger.classList.remove('working');
    // 4001: el servidor ha cerrado esta sesión (cambio de contraseña o «cerrar en todos»)
    if (event.code === 4001) {
      clearAuthToken();
      showLogin();
      return;
    }
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      if (authToken) connectWebSocket();
    }, 3000);
  };

  ws.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      handleWsMessage(data);
    } catch (e) {
      console.error('Error parseando mensaje WS:', e);
    }
  };
}

async function loadInitialStatus() {
  try {
    const res = await authFetch('/api/status');
    const data = await res.json();
    if (data.user) applyCurrentUser(data.user);
    if (data.auth) {
      serverAuthInfo = data.auth;
    }
    if (data.providers) {
      providersStatus = data.providers;
      renderCodexAuthNotice();
      geminiAuthUI.syncFromStatus();
    }
    if (data.appMode) {
      appMode = data.appMode;
      updateModeUI();
    }
    if (data.auth) applyClaudeAuthNotice(data.auth.renewal || null);
    if (data.currentWorkspace) {
      updateWorkspaceUI(data.currentWorkspace);
    }
    if (data.availableModels && Array.isArray(data.availableModels)) {
      applyModelsList(data.availableModels, data.defaultModel);
    }
  } catch (e) {}
}

async function loadModels() {
  try {
    const res = await authFetch('/api/models');
    const data = await res.json();
    if (data.success && Array.isArray(data.models)) {
      applyModelsList(data.models, data.defaultModel);
    }
  } catch (err) {
    console.warn('Error cargando modelos:', err);
  }
}

// Aplicar un catálogo nuevo; si el modelo seleccionado ya no existe, pasar al por defecto
function applyModelsList(models, defaultModel) {
  if (!Array.isArray(models) || models.length === 0) return;
  availableModelsList = models;
  rebuildModelsMap();
  if (!availableModelsList.some(m => m.id === selectedModel)) {
    const fallback = availableModelsList.find(m => m.id === defaultModel)
      || availableModelsList.find(m => m.isDefault)
      || availableModelsList[0];
    setModel(fallback.id, fallback.name, fallback.tag);
  }
  updateModelTrigger();
}

// Consultar a Anthropic los modelos actuales al abrir la app (sin avisos si falla)
async function syncModelsSilently() {
  try {
    const res = await authFetch('/api/models/sync', { method: 'POST' });
    const data = await res.json();
    if (data.success) applyModelsList(data.models, data.defaultModel);
  } catch (err) {
    console.warn('No se pudo sincronizar modelos con Anthropic:', err);
  }
}

function updateModeUI() {
  if (appMode === 'Client') {
    if (btnModeIndicator && modePillText && modePillDot) {
      if (clientApiKey) {
        btnModeIndicator.className = 'mode-pill-btn client-ready';
        modePillText.textContent = 'Mi Key lista';
        btnModeIndicator.title = 'Modo Cliente: Tu clave personal de Claude está configurada (Clic para ver/cambiar)';
      } else {
        btnModeIndicator.className = 'mode-pill-btn client-missing';
        modePillText.textContent = 'Configurar Key';
        btnModeIndicator.title = 'Modo Cliente: Falta tu clave de Claude (Clic para configurar)';
      }
    }
    if (emptySubtext) {
      emptySubtext.textContent = clientApiKey
        ? 'Modo Cliente: Tu agente está ejecutándose con tu propia clave personal de Claude.'
        : 'Modo Cliente: Configura tu API Key de Claude para comenzar a interactuar.';
    }
  } else {
    // Hoster mode
    const isHostLoggedIn = serverAuthInfo && serverAuthInfo.loggedIn;
    if (btnModeIndicator && modePillText && modePillDot) {
      if (isHostLoggedIn || clientApiKey) {
        btnModeIndicator.className = 'mode-pill-btn hoster';
        modePillText.textContent = clientApiKey ? 'Key Propia' : 'Modo Hoster';
        btnModeIndicator.title = isHostLoggedIn
          ? `Modo Hoster: Cuenta activa (${serverAuthInfo.email || 'Compartida'})`
          : 'Modo Hoster: Usando clave personal';
      } else {
        btnModeIndicator.className = 'mode-pill-btn client-missing';
        modePillText.textContent = 'Vincular Claude';
        btnModeIndicator.title = 'Modo Hoster: El anfitrión aún no ha iniciado sesión. Clic para ver instrucciones.';
      }
    }
    if (emptySubtext) {
      emptySubtext.textContent = isHostLoggedIn
        ? `Modo Hoster: Conectado a la cuenta compartida de Claude (${serverAuthInfo.email || 'Plan Pro'}).`
        : 'Modo Hoster: El anfitrión debe vincular su cuenta con "pnpm auth:login" o definir ANTHROPIC_API_KEY en .env.';
    }
  }
  if (shellReady) updateUserIdentity();
}

function updateWorkspaceUI(wsPath) {
  currentWorkspace = wsPath;
  sidebarWsName.textContent = wsPath;
  const parts = wsPath.split(/[\\/]/).filter(Boolean);
  const shortName = parts.length > 0 ? parts[parts.length - 1] : wsPath;
  inputWsName.textContent = shortName;
  if (inputWsPill) inputWsPill.title = `Carpeta activa: ${wsPath} (clic para cambiar)`;
}

// ==========================================================================
// 3. Historial de Sesiones & Conversaciones
// ==========================================================================
// Ventana propia de BlueChat para pedir un texto o confirmar (en lugar de prompt/confirm del navegador)
function bcDialog({ title, message = '', input = null, confirmText = 'Aceptar', cancelText = 'Cancelar', danger = false, icon = null } = {}) {
  return new Promise((resolve) => {
    const layer = document.createElement('div');
    layer.className = 'bc-dialog-layer';
    layer.innerHTML = `
      <form class="bc-dialog${danger ? ' danger' : ''}" role="dialog" aria-modal="true">
        ${icon ? `<span class="bc-dialog-icon"><svg><use href="#i-${icon}"/></svg></span>` : ''}
        <h3 class="bc-dialog-title"></h3>
        ${message ? '<p class="bc-dialog-text"></p>' : ''}
        ${input ? '<input class="bc-dialog-input" autocomplete="off" spellcheck="false">' : ''}
        <div class="bc-dialog-actions">
          ${cancelText ? '<button type="button" class="bc-dialog-btn" data-act="cancel"></button>' : ''}
          <button type="submit" class="bc-dialog-btn primary"></button>
        </div>
      </form>`;
    const form = layer.querySelector('form');
    form.querySelector('.bc-dialog-title').textContent = title || '';
    if (message) form.querySelector('.bc-dialog-text').textContent = message;
    const field = form.querySelector('.bc-dialog-input');
    if (field) { field.value = input.value || ''; field.placeholder = input.placeholder || ''; }
    form.querySelector('.primary').textContent = confirmText;
    const cancelBtn = form.querySelector('[data-act="cancel"]');
    if (cancelBtn) cancelBtn.textContent = cancelText;
    const close = (value) => {
      document.removeEventListener('keydown', onKey, true);
      layer.classList.add('closing');
      setTimeout(() => layer.remove(), 120);
      resolve(value);
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(input ? null : false); } };
    document.addEventListener('keydown', onKey, true);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (field) {
        const value = field.value.trim();
        if (!value && input.required !== false) { field.focus(); field.classList.add('shake'); setTimeout(() => field.classList.remove('shake'), 300); return; }
        close(value);
      } else close(true);
    });
    cancelBtn?.addEventListener('click', () => close(input ? null : false));
    layer.addEventListener('mousedown', (e) => { if (e.target === layer) close(input ? null : false); });
    document.body.appendChild(layer);
    setTimeout(() => { if (field) { field.focus(); field.select(); } else form.querySelector('.primary').focus(); }, 30);
  });
}

// Proyectos del usuario (nombre + carpeta)
let userProjects = [];
let activeProjectName = null;
let projectsCollapsed = readPref('bluechat_projects_collapsed', '') === '1';
const expandedProjects = new Set();
const normPath = (p) => String(p || '').replace(/[\\/]+$/, '');
const projectOfSession = (sess) => userProjects.find(p => normPath(p.path) === normPath(sess.workspace));

async function loadProjects() {
  try {
    const res = await authFetch('/api/projects');
    const data = await res.json();
    if (data.success) userProjects = data.projects || [];
  } catch {}
}

async function loadSessions() {
  try {
    const [res] = await Promise.all([authFetch('/api/sessions'), loadProjects()]);
    const data = await res.json();
    renderSessionsList(data.sessions || []);
  } catch (e) {
    sessionsList.innerHTML = '<div class="sessions-loading">Error al cargar chats</div>';
  }
}

// --- Lista de chats (estilo ChatGPT): fijados arriba, «Recientes» plegable y archivados al final ---
let recentsCollapsed = readPref('bluechat_recents_collapsed', '') === '1';
let archivedOpen = false;
let sessionMenuEl = null;

function closeSessionMenu() {
  sessionMenuEl?.remove();
  sessionMenuEl = null;
  document.querySelectorAll('.session-item.menu-open').forEach(el => el.classList.remove('menu-open'));
}

async function patchSession(id, patch) {
  try {
    const res = await authFetch(`/api/sessions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch)
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'No se pudo guardar');
    await loadSessions();
    return true;
  } catch (err) {
    showToast(err.message);
    return false;
  }
}

// Título largo: al pasar el ratón se desliza hasta el final
function setupTitleMarquee(item) {
  const wrap = item.querySelector('.session-title-wrap');
  const text = item.querySelector('.session-title-text');
  item.addEventListener('mouseenter', () => {
    const overflow = text.scrollWidth - wrap.clientWidth;
    if (overflow > 4) {
      text.style.setProperty('--marquee-x', `-${overflow + 6}px`);
      text.style.setProperty('--marquee-t', `${Math.max(2, overflow / 28)}s`);
      item.classList.add('marquee');
    }
  });
  item.addEventListener('mouseleave', () => item.classList.remove('marquee'));
}

function startRename(item, sess) {
  closeSessionMenu();
  const wrap = item.querySelector('.session-title-wrap');
  const input = document.createElement('input');
  input.className = 'session-rename';
  input.value = sess.title;
  input.maxLength = 120;
  wrap.replaceChildren(input);
  item.classList.add('renaming');
  input.focus();
  input.select();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const title = input.value.trim();
    if (save && title && title !== sess.title) {
      await patchSession(sess.id, { title });
      if (sess.id === activeSessionId) topChatTitle.textContent = title;
    } else {
      renderSessionsList(lastSessionsList);
    }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', (e) => e.stopPropagation());
}

function sessionProjectFolders() {
  const seen = new Set();
  return [currentWorkspace, ...lastSessionsList.map(s => s.workspace)]
    .filter(p => p && !seen.has(p.toLowerCase()) && seen.add(p.toLowerCase()))
    .slice(0, 10);
}

function openSessionMenu(item, sess, anchor) {
  const wasOpen = item.classList.contains('menu-open');
  closeSessionMenu();
  if (wasOpen) return;
  item.classList.add('menu-open');
  const menu = document.createElement('div');
  menu.className = 'session-menu';
  menu.setAttribute('role', 'menu');
  const row = (icon, label, action, cls = '') => `<button type="button" class="session-menu-row ${cls}" role="menuitem" data-act="${action}"><svg><use href="#i-${icon}"/></svg><span>${label}</span></button>`;
  const folders = sessionProjectFolders().filter(f => f !== sess.workspace);
  menu.innerHTML = [
    row('pencil', 'Renombrar', 'rename'),
    sess.archived ? '' : row('pin', sess.pinned ? 'Desfijar' : 'Fijar', 'pin'),
    '<div class="session-menu-sep"></div>',
    row('share', 'Compartir', 'share'),
    '<div class="session-menu-sep"></div>',
    row('archive', sess.archived ? 'Desarchivar' : 'Archivar', 'archive'),
    row('trash', 'Eliminar', 'delete', 'danger'),
    '<div class="session-menu-sep"></div>',
    `<div class="session-menu-sub"><button type="button" class="session-menu-row" data-act="move" aria-haspopup="menu"><svg><use href="#i-folder"/></svg><span>Mover a un proyecto</span><svg class="session-menu-chev"><use href="#i-chevron-right"/></svg></button>
      <div class="session-menu session-menu-flyout" role="menu">${folders.length
        ? folders.map(f => `<button type="button" class="session-menu-row" data-folder="${escapeHtml(f)}" title="${escapeHtml(f)}"><svg><use href="#i-folder"/></svg><span>${escapeHtml(shortPathName(f))}</span></button>`).join('')
        : '<div class="session-menu-empty">No hay otros proyectos</div>'}
        <button type="button" class="session-menu-row" data-act="browse"><svg><use href="#i-plus"/></svg><span>Otra carpeta…</span></button>
      </div></div>`
  ].join('');
  document.body.appendChild(menu);
  sessionMenuEl = menu;

  // A la derecha de la fila (sin tapar sus botones); si no cabe, alineado con el «⋯»
  const a = anchor.getBoundingClientRect();
  const rowRect = item.getBoundingClientRect();
  const r = menu.getBoundingClientRect();
  let left = rowRect.right + 8;
  if (left + r.width > innerWidth - 8) left = Math.max(8, a.right - r.width);
  let top = a.top;
  if (top + r.height > innerHeight - 8) top = Math.max(8, innerHeight - r.height - 8);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  if (left + r.width * 2 > innerWidth - 8) menu.classList.add('flyout-left');

  menu.addEventListener('click', async (e) => {
    e.stopPropagation();
    const btn = e.target.closest('[data-act],[data-folder]');
    if (!btn) return;
    if (btn.dataset.act === 'move') { btn.parentElement.classList.toggle('open'); return; }
    closeSessionMenu();
    if (btn.dataset.folder) { if (await patchSession(sess.id, { workspace: btn.dataset.folder })) showToast(`Movida a ${shortPathName(btn.dataset.folder)}`); return; }
    switch (btn.dataset.act) {
      case 'rename': startRename(item, sess); break;
      case 'pin': patchSession(sess.id, { pinned: !sess.pinned }); break;
      case 'archive':
        if (await patchSession(sess.id, { archived: !sess.archived })) {
          showToast(sess.archived ? 'Conversación desarchivada' : 'Conversación archivada');
          if (!sess.archived && sess.id === activeSessionId) newChat();
        }
        break;
      case 'delete':
        if (await bcDialog({ title: 'Eliminar conversación', message: `Se borrará «${sess.title}» para siempre.`, confirmText: 'Eliminar', danger: true, icon: 'trash' })) await deleteSession(sess.id);
        break;
      case 'share': {
        const url = `${location.origin}/?session=${encodeURIComponent(sess.id)}`;
        try { await navigator.clipboard.writeText(url); showToast('Enlace copiado: solo se abre con tu cuenta'); }
        catch { await bcDialog({ title: 'Enlace de la conversación', message: 'Cópialo; solo se abre con tu cuenta.', input: { value: url }, confirmText: 'Cerrar', cancelText: '', icon: 'share' }); }
        break;
      }
      case 'browse': {
        const dir = await bcDialog({ title: 'Mover a otra carpeta', message: 'Escribe la ruta de la carpeta en el servidor.', input: { value: sess.workspace || currentWorkspace || '', placeholder: '/home/usuario/mi-proyecto' }, confirmText: 'Mover', icon: 'folder' });
        if (dir && dir.trim()) patchSession(sess.id, { workspace: dir.trim() });
        break;
      }
    }
  });
}

function buildSessionItem(sess) {
  const item = document.createElement('div');
  item.className = 'session-item' + (sess.id === activeSessionId ? ' active' : '') + (sess.pinned ? ' pinned' : '');
  item.innerHTML = `
    <span class="session-title-wrap"><span class="session-title-text" title="${escapeHtml(sess.title)}">${escapeHtml(sess.title)}</span></span>
    <span class="session-actions">
      <button type="button" class="session-act session-more" title="Más opciones" aria-label="Más opciones" aria-haspopup="menu"><svg><use href="#i-dots"/></svg></button>
      ${sess.archived ? '' : `<button type="button" class="session-act session-pin${sess.pinned ? ' on' : ''}" title="${sess.pinned ? 'Desfijar' : 'Fijar'}" aria-label="${sess.pinned ? 'Desfijar' : 'Fijar'}"><svg><use href="#i-pin"/></svg></button>`}
    </span>`;
  item.addEventListener('click', (e) => {
    if (e.target.closest('.session-actions') || item.classList.contains('renaming')) return;
    openSession(sess.id);
  });
  item.querySelector('.session-more').addEventListener('click', (e) => {
    e.stopPropagation();
    openSessionMenu(item, sess, e.currentTarget);
  });
  item.querySelector('.session-pin')?.addEventListener('click', (e) => {
    e.stopPropagation();
    patchSession(sess.id, { pinned: !sess.pinned });
  });
  setupTitleMarquee(item);
  return item;
}

// Abrir un proyecto: su carpeta pasa a ser la de trabajo y empieza un chat nuevo dentro
async function openProject(project) {
  expandedProjects.add(project.id);
  if (normPath(project.path) !== normPath(currentWorkspace)) await switchWorkspaceQuiet(project.path);
  newChat();
  activeProjectName = project.name;
  topChatTitle.textContent = project.name;
  promptInput.placeholder = `Nuevo chat en ${project.name}`;
}

// --- Biblioteca: PDFs, documentos, hojas, presentaciones e imágenes de tus proyectos y chats ---
const LIBRARY_KINDS = {
  pdf: { label: 'PDF', color: '#ef4444' },
  doc: { label: 'Documento', color: '#1e63f0' },
  sheet: { label: 'Hoja', color: '#16a34a' },
  slides: { label: 'Presentación', color: '#f97316' },
  image: { label: 'Imagen', color: '#9b5cf6' }
};
const LIBRARY_FILTERS = [['all', 'Todos'], ['pdf', 'PDF'], ['doc', 'Documentos'], ['sheet', 'Hojas'], ['slides', 'Presentaciones'], ['image', 'Imágenes']];

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function formatWhen(ms) {
  const diff = Date.now() - ms;
  const day = 86400000;
  if (diff < 60000) return 'ahora';
  if (diff < 3600000) return `hace ${Math.floor(diff / 60000)} min`;
  if (diff < day) return `hace ${Math.floor(diff / 3600000)} h`;
  if (diff < 7 * day) return `hace ${Math.floor(diff / day)} d`;
  return new Date(ms).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: new Date(ms).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

async function fetchLibraryFile(file) {
  const res = await authFetch(`/api/files/download?path=${encodeURIComponent(file.relative)}&workspace=${encodeURIComponent(file.root)}`);
  if (!res.ok) throw new Error('No se puede abrir el archivo. Puede que ya no exista.');
  return res.blob();
}

async function openLibraryFile(file, { download = false } = {}) {
  if (!download) return openFilePanel(file);
  const viewer = download ? null : window.open('about:blank', '_blank');
  if (!download && !viewer) return showToast('Permite las ventanas emergentes para abrir el archivo.');
  if (viewer) viewer.opener = null;
  try {
    const blob = await fetchLibraryFile(file);
    const typed = file.kind === 'pdf' ? new Blob([blob], { type: 'application/pdf' }) : blob;
    const url = URL.createObjectURL(typed);
    if (download) {
      const a = document.createElement('a');
      a.href = url; a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } else {
      viewer.location.replace(url);
      const cleanup = setInterval(() => { if (viewer.closed) { URL.revokeObjectURL(url); clearInterval(cleanup); } }, 1000);
    }
  } catch (err) {
    viewer?.close();
    showToast(err.message);
  }
}

// La biblioteca ocupa toda la zona principal (en lugar del chat) mientras está abierta
let libraryFiles = null;
let libraryFilter = 'all';
const libraryThumbs = new Map();
let libraryThumbObserver = null;

function libraryView() {
  let view = document.getElementById('library-view');
  if (view) return view;
  view = document.createElement('section');
  view.id = 'library-view';
  view.className = 'library-page';
  view.setAttribute('aria-label', 'Archivos');
  view.innerHTML = `
    <header class="library-page-head">
      <div>
        <h1 class="library-page-title">Archivos</h1>
        <p class="library-sub">Todo lo que hay en tus proyectos y chats: PDFs, documentos, hojas, presentaciones e imágenes.</p>
      </div>
      <button type="button" class="library-close" title="Volver al chat" aria-label="Volver al chat"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
    </header>
    <div class="library-tools">
      <label class="library-search"><svg><use href="#i-search"/></svg><input type="search" placeholder="Buscar archivos…" autocomplete="off" spellcheck="false"></label>
      <div class="library-filters">${LIBRARY_FILTERS.map(([id, label]) => `<button type="button" class="library-filter${id === 'all' ? ' on' : ''}" data-filter="${id}">${label}<span class="library-count" data-count="${id}"></span></button>`).join('')}</div>
    </div>
    <div class="library-grid"><div class="library-empty">Buscando archivos…</div></div>`;
  document.getElementById('main-content').appendChild(view);

  const grid = view.querySelector('.library-grid');
  const search = view.querySelector('input');
  view.querySelector('.library-close').addEventListener('click', closeLibrary);
  view.querySelector('.library-filters').addEventListener('click', (e) => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    libraryFilter = b.dataset.filter;
    view.querySelectorAll('.library-filter').forEach(x => x.classList.toggle('on', x === b));
    drawLibrary();
  });
  search.addEventListener('input', drawLibrary);
  grid.addEventListener('click', (e) => {
    const dl = e.target.closest('[data-dl]');
    if (dl) return openLibraryFile(libraryFiles[dl.dataset.dl], { download: true });
    const card = e.target.closest('.library-card');
    if (card) openLibraryFile(libraryFiles[card.dataset.i]);
  });
  grid.addEventListener('keydown', (e) => {
    const card = e.target.closest('.library-card');
    if (card && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openLibraryFile(libraryFiles[card.dataset.i]); }
  });
  return view;
}

// Miniaturas de las imágenes: se piden al verse en pantalla
function hydrateLibraryThumb(el) {
  const file = libraryFiles?.[el.dataset.thumb];
  if (!file) return;
  const key = file.path + ':' + file.modifiedAt;
  const show = (url) => { el.style.backgroundImage = `url("${url}")`; el.classList.add('has-thumb'); };
  if (libraryThumbs.has(key)) return libraryThumbs.get(key).then(url => url && show(url));
  // PDF: miniatura de la primera página hecha en el servidor; imágenes: el propio archivo
  const fetchThumb = file.kind === 'pdf'
    ? authFetch(`/api/files/thumb?path=${encodeURIComponent(file.relative)}&workspace=${encodeURIComponent(file.root)}`)
        .then(r => { if (!r.ok) throw new Error(); return r.blob(); })
    : fetchLibraryFile(file);
  const job = fetchThumb.then(blob => URL.createObjectURL(blob)).catch(() => null);
  libraryThumbs.set(key, job);
  job.then(url => url && show(url));
}

function drawLibrary() {
  const view = document.getElementById('library-view');
  if (!view || !libraryFiles) return;
  const grid = view.querySelector('.library-grid');
  const q = view.querySelector('input').value.trim().toLowerCase();
  for (const [id] of LIBRARY_FILTERS) {
    const n = id === 'all' ? libraryFiles.length : libraryFiles.filter(f => f.kind === id).length;
    const badge = view.querySelector(`[data-count="${id}"]`);
    if (badge) badge.textContent = n ? n : '';
  }
  const shown = libraryFiles.filter(f => (libraryFilter === 'all' || f.kind === libraryFilter) && (!q || `${f.name} ${f.folder}`.toLowerCase().includes(q)));
  if (!shown.length) {
    grid.innerHTML = `<div class="library-empty"><svg><use href="#i-files"/></svg><p>${libraryFiles.length ? 'Ningún archivo coincide' : 'Aún no hay archivos. Cuando Blue cree un PDF, un documento o una imagen en un proyecto, aparecerá aquí.'}</p></div>`;
    return;
  }
  grid.innerHTML = shown.map(f => {
    const i = libraryFiles.indexOf(f);
    const kind = LIBRARY_KINDS[f.kind];
    const ext = f.name.split('.').pop().toUpperCase().slice(0, 4);
    const preview = f.kind === 'image'
      ? `<span class="library-thumb" data-thumb="${i}"></span>`
      : `<span class="library-doc" style="--kc:${kind.color}"><span class="library-doc-page"><span class="library-doc-lines"></span><span class="library-doc-ext">${escapeHtml(ext)}</span></span></span>${f.kind === 'pdf' ? `<span class="library-thumb library-pdf-thumb" data-thumb="${i}"></span>` : ''}`;
    return `<div class="library-card" data-i="${i}" role="button" tabindex="0" title="${escapeHtml(f.path)}">
      <div class="library-preview" style="--kc:${kind.color}">${preview}
        <button type="button" class="library-dl" data-dl="${i}" title="Descargar" aria-label="Descargar ${escapeHtml(f.name)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14"/></svg></button>
      </div>
      <div class="library-card-body">
        <span class="library-name">${escapeHtml(f.name)}</span>
        <span class="library-meta"><span class="library-kind-dot" style="--kc:${kind.color}"></span>${escapeHtml(f.folder)} · ${formatWhen(f.modifiedAt)} · ${formatBytes(f.size)}</span>
      </div>
    </div>`;
  }).join('');
  libraryThumbObserver?.disconnect();
  libraryThumbObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      libraryThumbObserver.unobserve(entry.target);
      hydrateLibraryThumb(entry.target);
    });
  }, { root: grid, rootMargin: '200px' });
  grid.querySelectorAll('[data-thumb]').forEach(el => libraryThumbObserver.observe(el));
}

async function openLibrary() {
  closeAllDropdowns();
  closeMobileSidebar();
  const view = libraryView();
  mainApp.classList.add('library-open');
  document.querySelector('[data-rail="library"]')?.classList.add('on');
  topChatTitle.textContent = 'Archivos';
  if (!mobileQuery.matches) view.querySelector('input').focus();
  try {
    const res = await authFetch('/api/library');
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'No se pudo cargar');
    libraryFiles = data.files || [];
    drawLibrary();
  } catch (err) {
    libraryFiles = libraryFiles || [];
    view.querySelector('.library-grid').innerHTML = `<div class="library-empty"><p>No se pudieron cargar los archivos: ${escapeHtml(err.message)}</p></div>`;
  }
}

function closeLibrary() {
  if (!mainApp.classList.contains('library-open')) return;
  mainApp.classList.remove('library-open');
  document.querySelector('[data-rail="library"]')?.classList.remove('on');
  if (shellReady) updateTopTitle();
}

// Ventana para crear un proyecto o cambiar su nombre, icono y color
function projectDialog({ title, confirmText, name = '', icon = 'folder', color = PROJECT_COLORS[0], askName = true } = {}) {
  return new Promise((resolve) => {
    let pickedIcon = PROJECT_ICONS[icon] ? icon : 'folder';
    let pickedColor = color;
    const layer = document.createElement('div');
    layer.className = 'bc-dialog-layer';
    layer.innerHTML = `
      <form class="bc-dialog project-dialog" role="dialog" aria-modal="true">
        <div class="project-dialog-head">
          <span class="project-dialog-preview"></span>
          <h3 class="bc-dialog-title"></h3>
        </div>
        ${askName ? '<input class="bc-dialog-input" autocomplete="off" spellcheck="false" placeholder="Nombre del proyecto, p. ej. Mi web">' : ''}
        <div class="project-dialog-label">Color</div>
        <div class="project-colors">${PROJECT_COLORS.map(c => `<button type="button" class="project-color" data-color="${c}" style="--c:${c}" aria-label="Color ${c}"></button>`).join('')}</div>
        <div class="project-dialog-label">Icono</div>
        <div class="project-icons">${Object.keys(PROJECT_ICONS).map(id => `<button type="button" class="project-icon-opt" data-icon="${id}" title="${id}">${projectIconSvg(id)}</button>`).join('')}</div>
        <div class="bc-dialog-actions">
          <button type="button" class="bc-dialog-btn" data-act="cancel">Cancelar</button>
          <button type="submit" class="bc-dialog-btn primary"></button>
        </div>
      </form>`;
    const form = layer.querySelector('form');
    form.querySelector('.bc-dialog-title').textContent = title;
    form.querySelector('.primary').textContent = confirmText;
    const field = form.querySelector('.bc-dialog-input');
    if (field) field.value = name;
    const preview = form.querySelector('.project-dialog-preview');
    const paint = () => {
      preview.innerHTML = projectIconSvg(pickedIcon);
      form.style.setProperty('--pc', pickedColor);
      form.querySelectorAll('.project-color').forEach(b => b.classList.toggle('on', b.dataset.color === pickedColor));
      form.querySelectorAll('.project-icon-opt').forEach(b => b.classList.toggle('on', b.dataset.icon === pickedIcon));
    };
    paint();
    const close = (value) => {
      document.removeEventListener('keydown', onKey, true);
      layer.classList.add('closing');
      setTimeout(() => layer.remove(), 120);
      resolve(value);
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(null); } };
    document.addEventListener('keydown', onKey, true);
    form.addEventListener('click', (e) => {
      const c = e.target.closest('[data-color]');
      const i = e.target.closest('[data-icon]');
      if (c) { pickedColor = c.dataset.color; paint(); }
      else if (i) { pickedIcon = i.dataset.icon; paint(); }
      else if (e.target.closest('[data-act="cancel"]')) close(null);
    });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const value = field ? field.value.trim() : name;
      if (field && !value) { field.focus(); field.classList.add('shake'); setTimeout(() => field.classList.remove('shake'), 300); return; }
      close({ name: value, icon: pickedIcon, color: pickedColor });
    });
    layer.addEventListener('mousedown', (e) => { if (e.target === layer) close(null); });
    document.body.appendChild(layer);
    setTimeout(() => field?.focus(), 30);
  });
}

async function createProjectFromSidebar() {
  const picked = await projectDialog({ title: 'Nuevo proyecto', confirmText: 'Crear proyecto', color: PROJECT_COLORS[userProjects.length % PROJECT_COLORS.length] });
  if (!picked) return;
  try {
    const res = await authFetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(picked)
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'No se pudo crear el proyecto');
    await loadProjects();
    showToast(`Proyecto creado: ${data.project.name}`);
    await openProject(data.project);
  } catch (err) {
    showToast(err.message);
  }
}

function openProjectMenu(row, project, anchor) {
  const wasOpen = row.classList.contains('menu-open');
  closeSessionMenu();
  if (wasOpen) return;
  row.classList.add('menu-open');
  const menu = document.createElement('div');
  menu.className = 'session-menu';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `
    <button type="button" class="session-menu-row" role="menuitem" data-act="new"><svg><use href="#i-compose"/></svg><span>Nuevo chat en el proyecto</span></button>
    <button type="button" class="session-menu-row" role="menuitem" data-act="rename"><svg><use href="#i-pencil"/></svg><span>Renombrar</span></button>
    <button type="button" class="session-menu-row" role="menuitem" data-act="style"><svg><use href="#i-spark"/></svg><span>Icono y color</span></button>
    <div class="session-menu-sep"></div>
    <button type="button" class="session-menu-row danger" role="menuitem" data-act="remove"><svg><use href="#i-trash"/></svg><span>Quitar de la lista</span></button>`;
  document.body.appendChild(menu);
  sessionMenuEl = menu;
  const a = anchor.getBoundingClientRect();
  const r = menu.getBoundingClientRect();
  let left = row.getBoundingClientRect().right + 8;
  if (left + r.width > innerWidth - 8) left = Math.max(8, a.right - r.width);
  menu.style.left = `${left}px`;
  menu.style.top = `${Math.min(a.top, innerHeight - r.height - 8)}px`;
  menu.addEventListener('click', async (e) => {
    e.stopPropagation();
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    closeSessionMenu();
    if (act === 'new') return openProject(project);
    if (act === 'style') {
      const picked = await projectDialog({ title: project.name, confirmText: 'Guardar', icon: project.icon, color: project.color, askName: false });
      if (!picked) return;
      await authFetch(`/api/projects/${encodeURIComponent(project.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ icon: picked.icon, color: picked.color }) });
      return loadSessions();
    }
    if (act === 'rename') {
      const name = await bcDialog({ title: 'Renombrar proyecto', input: { value: project.name }, confirmText: 'Guardar', icon: 'pencil' });
      if (!name || !name.trim() || name.trim() === project.name) return;
      await authFetch(`/api/projects/${encodeURIComponent(project.id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name.trim() }) });
      return loadSessions();
    }
    if (act === 'remove' && await bcDialog({ title: 'Quitar proyecto', message: `«${project.name}» sale de tu lista y sus chats pasan a Recientes. La carpeta y sus archivos no se borran.`, confirmText: 'Quitar', danger: true, icon: 'trash' })) {
      await authFetch(`/api/projects/${encodeURIComponent(project.id)}`, { method: 'DELETE' });
      loadSessions();
    }
  });
}

function buildProjectRow(project, open, count) {
  const row = document.createElement('div');
  row.className = 'session-item project-item' + (open ? ' open' : '');
  row.title = project.path;
  row.innerHTML = `
    <span class="project-icon" style="--pc:${escapeHtml(project.color || '#1e63f0')}">${projectIconSvg(project.icon, 'project-folder')}<svg class="project-chev"><use href="#i-chevron-right"/></svg></span>
    <span class="session-title-wrap"><span class="session-title-text">${escapeHtml(project.name)}</span></span>
    ${count ? `<span class="project-count">${count}</span>` : ''}
    <span class="session-actions">
      <button type="button" class="session-act session-more" title="Opciones del proyecto" aria-label="Opciones del proyecto" aria-haspopup="menu"><svg><use href="#i-dots"/></svg></button>
    </span>`;
  row.querySelector('.project-icon').addEventListener('click', (e) => {
    e.stopPropagation();
    if (expandedProjects.has(project.id)) expandedProjects.delete(project.id); else expandedProjects.add(project.id);
    renderSessionsList(lastSessionsList);
  });
  row.addEventListener('click', (e) => {
    if (e.target.closest('.session-actions')) return;
    openProject(project);
  });
  row.querySelector('.session-more').addEventListener('click', (e) => {
    e.stopPropagation();
    openProjectMenu(row, project, e.currentTarget);
  });
  return row;
}

function renderProjectsSection(live, query) {
  const header = document.createElement('button');
  header.type = 'button';
  header.className = `sidebar-section-toggle${projectsCollapsed && !query ? ' collapsed' : ''}`;
  header.setAttribute('aria-expanded', String(!projectsCollapsed || !!query));
  header.innerHTML = '<span>Proyectos</span><svg><use href="#i-chevron-down"/></svg>';
  header.addEventListener('click', () => {
    projectsCollapsed = !projectsCollapsed;
    writePref('bluechat_projects_collapsed', projectsCollapsed ? '1' : '');
    renderSessionsList(lastSessionsList);
  });
  sessionsList.appendChild(header);
  if (projectsCollapsed && !query) return;

  if (!query) {
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'session-item project-new';
    add.innerHTML = '<span class="project-icon"><svg><use href="#i-plus"/></svg></span><span>Nuevo proyecto</span>';
    add.addEventListener('click', createProjectFromSidebar);
    sessionsList.appendChild(add);
  }

  for (const project of userProjects) {
    const chats = live.filter(s => normPath(s.workspace) === normPath(project.path));
    if (query && !chats.length && !project.name.toLowerCase().includes(query)) continue;
    const hasActive = chats.some(s => s.id === activeSessionId);
    const open = !!query || expandedProjects.has(project.id) || hasActive;
    sessionsList.appendChild(buildProjectRow(project, open, chats.length));
    if (open) {
      chats.forEach(sess => {
        const item = buildSessionItem(sess);
        item.classList.add('in-project');
        sessionsList.appendChild(item);
      });
    }
  }
}

function renderSessionsList(sessions) {
  lastSessionsList = sessions;
  closeSessionMenu();
  sessionsList.innerHTML = '';
  const query = sessionFilter.trim().toLowerCase();
  const matches = query ? sessions.filter(s => (s.title || '').toLowerCase().includes(query)) : sessions;
  renderProjectsSection(matches.filter(s => !s.archived), query);
  if (sessions.length === 0) {
    sessionsList.insertAdjacentHTML('beforeend', '<div class="sessions-loading">Sin conversaciones previas</div>');
    return;
  }
  if (matches.length === 0) {
    sessionsList.insertAdjacentHTML('beforeend', '<div class="sessions-loading">Ninguna conversación coincide</div>');
    return;
  }
  // Los chats de un proyecto salen dentro del proyecto, no en Recientes
  const live = matches.filter(s => !s.archived && !projectOfSession(s));
  const ordered = [...live.filter(s => s.pinned), ...live.filter(s => !s.pinned)];
  const archived = matches.filter(s => s.archived);

  const header = document.createElement('button');
  header.type = 'button';
  header.className = `sidebar-section-toggle${recentsCollapsed && !query ? ' collapsed' : ''}`;
  header.setAttribute('aria-expanded', String(!recentsCollapsed || !!query));
  header.innerHTML = '<span>Recientes</span><svg><use href="#i-chevron-down"/></svg>';
  header.addEventListener('click', () => {
    recentsCollapsed = !recentsCollapsed;
    writePref('bluechat_recents_collapsed', recentsCollapsed ? '1' : '');
    renderSessionsList(lastSessionsList);
  });
  sessionsList.appendChild(header);

  if (!recentsCollapsed || query) {
    ordered.forEach(sess => sessionsList.appendChild(buildSessionItem(sess)));
  }

  if (archived.length) {
    const arch = document.createElement('button');
    arch.type = 'button';
    arch.className = `sidebar-section-toggle archived-toggle${archivedOpen || query ? '' : ' collapsed'}`;
    arch.innerHTML = `<span>Archivados · ${archived.length}</span><svg><use href="#i-chevron-down"/></svg>`;
    arch.addEventListener('click', () => { archivedOpen = !archivedOpen; renderSessionsList(lastSessionsList); });
    sessionsList.appendChild(arch);
    if (archivedOpen || query) archived.forEach(sess => sessionsList.appendChild(buildSessionItem(sess)));
  }
  if (shellReady) updateTopTitle();
}

document.addEventListener('click', (e) => { if (sessionMenuEl && !e.target.closest('.session-menu')) closeSessionMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSessionMenu(); });

async function openSession(id) {
  closeLibrary();
  if (incognitoMode) setIncognito(false);
  resyncBuffer = [];
  try {
    const res = await authFetch(`/api/sessions/${id}`);
    const data = await res.json();
    if (data.session) {
      activeSessionId = data.session.id;
      renderSecretCard();
      renderMessageQueue();
      topChatTitle.textContent = data.session.title;
      currentAssistantElement = null;
      renderMessages(data.session.messages || []);
      if (data.liveTask) resumeLiveTask(data.liveTask);
      loadSessions();
      closeMobileSidebar();
    }
  } catch (err) {
    console.error('Error cargando sesión:', err);
  } finally {
    // Aplicar los eventos que llegaron durante la descarga (los ya incluidos se descartan por seq)
    const buffered = resyncBuffer || [];
    resyncBuffer = null;
    buffered.forEach(handleWsMessage);
  }
}

// Seguir pintando una respuesta que el servidor continuó generando mientras la web estaba cerrada
function resumeLiveTask(live) {
  const msg = live.message || {};
  startStreamingAssistant();
  lastTaskSeq = live.seq || 0;
  if (msg.time) {
    // El temporizador cuenta desde que empezó la tarea en el servidor, no desde que se reabrió la web
    currentTraceStart = msg.time;
    traceStartTimer(currentTrace, msg.time);
  }
  for (const t of msg.tools || []) {
    if (t.subagent) continue;
    const step = traceAddStep(currentTrace, { ...t, status: t.status === 'error' ? 'running' : t.status });
    if (t.status === 'error') setStepStatus(step, 'error', t.error || '');
    if (t.status === 'running' && t.id) currentToolCards.set(t.id, step);
  }
  if (msg.thinking) {
    currentAccumulatedThinking = msg.thinking;
    traceSetThinking(currentTrace, msg.thinking);
  }
  currentAccumulatedText = msg.text || '';
  currentSegmentText = currentAccumulatedText;
  if (currentSegmentText.trim()) {
    currentTextElement.style.display = '';
    currentTextElement.innerHTML = renderMarkdown(currentSegmentText);
  }
  setRunning(true);
  scrollToBottom();
}

async function deleteSession(id) {
  try {
    await authFetch(`/api/sessions/${id}`, { method: 'DELETE' });
    if (activeSessionId === id) {
      newChat();
    } else {
      loadSessions();
    }
  } catch (e) {}
}

function newChat() {
  closeLibrary();
  activeProjectName = null;
  promptInput.placeholder = PROMPT_PLACEHOLDER;
  discardIncognitoSession();
  activeSessionId = null;
  renderSecretCard();
  renderMessageQueue();
  topChatTitle.textContent = 'Nueva conversación';
  messagesContainer.innerHTML = '';
  emptyState.style.display = 'block';
  loadSessions();
  closeMobileSidebar();
}

// ==========================================================================
// 4. Renderizado de Mensajes
// ==========================================================================
function renderMessages(messages) {
  messagesContainer.innerHTML = '';
  if (!messages || messages.length === 0) {
    emptyState.style.display = 'block';
    return;
  }

  emptyState.style.display = 'none';

  messages.forEach(msg => {
    if (msg.role === 'user') {
      appendUserMsg(msg.text, (msg.attachments || []).map(name => ({ name })));
    } else if (msg.role === 'assistant') {
      appendAssistantMsgStatic(msg);
    }
  });

  scrollToBottom();
}

function appendUserMsg(text, attachments = []) {
  emptyState.style.display = 'none';
  const row = document.createElement('div');
  row.className = 'msg-row user';
  // Las miniaturas solo existen en memoria (object URLs); al recargar solo queda el nombre
  const attachHtml = attachments.length
    ? `<div class="msg-attachments">${attachments.map(renderAttachChip).join('')}</div>`
    : '';
  const bubbleHtml = text ? `<div class="msg-bubble">${escapeHtml(text)}</div>` : '';
  row.innerHTML = attachHtml + bubbleHtml;
  messagesContainer.appendChild(row);
  scrollToBottom();
}

// ==========================================================================
// Archivos adjuntos (solo en memoria; el servidor los borra al terminar)
// ==========================================================================
const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
let pendingAttachments = [];

function renderAttachChip(att, index, removable) {
  const removeBtn = removable === true
    ? `<button type="button" class="attach-remove" data-index="${index}" title="Quitar">×</button>`
    : '';
  if (att.url) {
    return `<div class="attach-chip is-image" title="${escapeHtml(att.name)}"><img src="${att.url}" alt="${escapeHtml(att.name)}">${removeBtn}</div>`;
  }
  return `<div class="attach-chip" title="${escapeHtml(att.name)}">📄 <span class="attach-name">${escapeHtml(att.name)}</span>${removeBtn}</div>`;
}

function renderAttachPreview() {
  attachPreview.innerHTML = pendingAttachments.map((att, i) => renderAttachChip(att, i, true)).join('');
  attachPreview.hidden = pendingAttachments.length === 0;
}

function addAttachments(fileList) {
  for (const file of fileList) {
    if (pendingAttachments.length >= MAX_ATTACHMENTS) {
      showToast(`Máximo ${MAX_ATTACHMENTS} archivos por mensaje`);
      break;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      showToast(`"${file.name}" supera los 15 MB`);
      continue;
    }
    pendingAttachments.push({
      file,
      name: file.name || `pegado-${Date.now()}.png`,
      url: file.type.startsWith('image/') ? URL.createObjectURL(file) : null
    });
  }
  renderAttachPreview();
}

function removeAttachment(index) {
  const [removed] = pendingAttachments.splice(index, 1);
  if (removed && removed.url) URL.revokeObjectURL(removed.url);
  renderAttachPreview();
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function setupAttachments() {
  btnAttach.addEventListener('click', () => attachInput.click());

  attachInput.addEventListener('change', () => {
    addAttachments(attachInput.files);
    attachInput.value = '';
  });

  attachPreview.addEventListener('click', (e) => {
    const btn = e.target.closest('.attach-remove');
    if (btn) removeAttachment(Number(btn.dataset.index));
  });

  // Pegar imágenes con Ctrl+V
  promptInput.addEventListener('paste', (e) => {
    const files = Array.from(e.clipboardData?.files || []);
    if (files.length) {
      e.preventDefault();
      addAttachments(files);
    }
  });

  // Arrastrar y soltar sobre la caja de texto
  const inputCard = promptInput.closest('.input-card');
  inputCard.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault();
      inputCard.classList.add('drag-over');
    }
  });
  inputCard.addEventListener('dragleave', () => inputCard.classList.remove('drag-over'));
  inputCard.addEventListener('drop', (e) => {
    inputCard.classList.remove('drag-over');
    if (e.dataTransfer?.files?.length) {
      e.preventDefault();
      addAttachments(e.dataTransfer.files);
    }
  });
}

function shortPath(p) {
  const parts = String(p || '').split(/[\\/]/).filter(Boolean);
  return parts.slice(-2).join('/') || String(p || '');
}

/**
 * Describir en lenguaje natural qué está haciendo una herramienta (verbo + objetivo)
 */
function describeTool(tool, input) {
  const i = input || {};
  const trunc = (s, n = 80) => {
    const str = String(s || '').replace(/\s+/g, ' ').trim();
    return str.length > n ? str.slice(0, n) + '…' : str;
  };
  switch (tool) {
    case 'bluechat.request_secret':
    case 'mcp__bluechat__request_secret': return { verb: 'Solicitando un dato sensible', target: trunc(i.label) };
    case 'Read': return { verb: 'Leyendo', target: shortPath(i.file_path) };
    case 'Write': return { verb: 'Creando', target: shortPath(i.file_path) };
    case 'Edit':
    case 'MultiEdit': return { verb: 'Editando', target: shortPath(i.file_path) };
    case 'NotebookEdit': return { verb: 'Editando notebook', target: shortPath(i.notebook_path) };
    case 'Bash': return { verb: 'Ejecutando', target: trunc(i.description || i.command) };
    case 'Glob': return { verb: 'Buscando archivos', target: trunc(i.pattern) };
    case 'Grep': return { verb: 'Buscando', target: trunc(i.pattern) };
    case 'WebFetch': return { verb: 'Consultando', target: trunc(i.url) };
    case 'WebSearch': return { verb: 'Buscando en la web', target: trunc(i.query) };
    case 'Task':
    case 'Agent': return { verb: 'Lanzando subagente', target: trunc(i.description) };
    case 'TodoWrite': return { verb: 'Actualizando lista de tareas', target: '' };
    default: return { verb: tool || 'Herramienta', target: '' };
  }
}

/**
 * Detalle desplegable de la herramienta: diff para ediciones, comando para Bash, JSON para el resto
 */
function toolDetailHtml(tool, input) {
  const i = input || {};
  if ((tool === 'Edit') && (i.old_string != null || i.new_string != null)) {
    const del = String(i.old_string || '').split('\n').map(l => `<span class="diff-del">- ${escapeHtml(l)}</span>`).join('\n');
    const add = String(i.new_string || '').split('\n').map(l => `<span class="diff-add">+ ${escapeHtml(l)}</span>`).join('\n');
    return `<pre class="claude-tool-body">${del}\n${add}</pre>`;
  }
  if (tool === 'Write' && i.content != null) {
    return `<pre class="claude-tool-body">${escapeHtml(String(i.content).slice(0, 1500))}</pre>`;
  }
  if (tool === 'Bash' && i.command) {
    return `<pre class="claude-tool-body">$ ${escapeHtml(i.command)}</pre>`;
  }
  if (tool === 'TodoWrite' && Array.isArray(i.todos)) {
    const mark = { completed: '✓', in_progress: '▸', pending: '○' };
    return `<pre class="claude-tool-body">${i.todos.map(t => `${mark[t.status] || '○'} ${escapeHtml(t.content || '')}`).join('\n')}</pre>`;
  }
  const str = typeof input === 'object' ? JSON.stringify(input, null, 2) : String(input || '');
  return str ? `<pre class="claude-tool-body">${escapeHtml(str.slice(0, 1500))}</pre>` : '';
}

/**
 * Paso en palabras sencillas (sin comandos ni rutas): lo que se enseña mientras trabaja
 */
function friendlyStep(tool, input) {
  const i = input || {};
  const file = i.file_path ? String(i.file_path).split(/[\\/]/).pop() : '';
  switch (tool) {
    case 'Read': return file ? `Leyendo ${file}` : 'Leyendo un archivo';
    case 'Write': return file ? `Creando ${file}` : 'Creando un archivo';
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit': return file ? `Editando ${file}` : 'Editando un archivo';
    case 'Glob':
    case 'Grep': return 'Buscando en los archivos';
    case 'WebFetch': return 'Consultando una página';
    case 'WebSearch': return 'Buscando en internet';
    case 'Task':
    case 'Agent': return 'Repartiendo el trabajo';
    case 'TodoWrite': return 'Organizando los pasos';
    case 'ToolSearch': return 'Preparando herramientas';
    case 'Skill': return 'Usando una habilidad';
    case 'ExitPlanMode': return 'Proponiendo un plan';
    case 'AskUserQuestion': return 'Preguntándote algo';
    case 'bluechat.request_secret':
    case 'mcp__bluechat__request_secret': return 'Esperando un dato sensible';
    case 'Bash': {
      const c = String(i.command || '').toLowerCase();
      if (/\b(pip|npm|apt|venv|install)\b/.test(c)) return 'Preparando herramientas';
      if (/\.(pdf|docx?|xlsx?|pptx?|png|jpe?g|svg)\b|reportlab|fpdf|pandoc|matplotlib|libreoffice/.test(c)) return 'Generando el documento';
      if (/^\s*(ls|cat|head|tail|find|stat|file|wc|echo)\b/.test(c)) return 'Revisando archivos';
      if (/\b(python3?|node)\b/.test(c)) return 'Ejecutando un script';
      return 'Trabajando';
    }
    default: {
      const t = String(tool || '');
      // Herramientas MCP (mcp__servidor__accion), delegación y web: verbo propio según la acción
      if (/^mcp__/i.test(t)) {
        const parts = t.split('__');
        const server = (parts[1] || '').replace(/^plugin_[^_]+_/, '').replace(/[_-]+/g, ' ').trim();
        // La acción se compara por palabras (no por subcadena): «delete_asset» no es un «set»
        const words = (parts.slice(2).join('_') || '').toLowerCase().split(/[_\W]+/).filter(Boolean);
        const has = (...keys) => words.some(w => keys.some(k => w.startsWith(k)));
        const where = server ? ` en ${server}` : '';
        if (has('delete', 'remove')) return `Borrando${where}`;
        if (has('search', 'query', 'find', 'list', 'lookup')) return `Buscando${where}`;
        if (has('fetch', 'read', 'get', 'open', 'navigate', 'snapshot', 'screenshot')) return `Consultando${where}`;
        if (has('create', 'write', 'send', 'post', 'publish', 'update', 'edit', 'set', 'upload')) return `Enviando datos${where}`;
        if (has('delegate', 'task', 'agent', 'thread')) return 'Delegando una tarea';
        return server ? `Usando ${server}` : 'Usando una herramienta';
      }
      if (/delegat|subagent|spawn|agent/i.test(t)) return 'Delegando una tarea';
      if (/web|browser|fetch|http|url/i.test(t)) return 'Consultando la web';
      if (/search|grep|find/i.test(t)) return 'Buscando';
      return 'Trabajando';
    }
  }
}

// --- Rastro de trabajo: una sola línea por respuesta, desplegable con todos los pasos ---
function stepDetailText(tool, input) {
  const i = input || {};
  if (tool === 'Bash' && i.command) return String(i.command).replace(/\s+/g, ' ').trim();
  return describeTool(tool, i).target || '';
}

function formatTraceSecs(secs) {
  if (secs < 60) return `${secs}s`;
  const m = Math.floor(secs / 60);
  const r = secs % 60;
  return r ? `${m} min ${r}s` : `${m} min`;
}

function buildWorkTrace() {
  const el = document.createElement('details');
  el.className = 'work-trace';
  el.innerHTML = `
    <summary class="wt-summary">
      <span class="wt-ind" aria-hidden="true"></span>
      <span class="wt-label">Pensando…</span>
      <span class="wt-count"></span>
      <span class="wt-timer" hidden aria-hidden="true"></span>
      <svg class="wt-chevron" aria-hidden="true"><use href="#i-chevron-down"/></svg>
    </summary>
    <div class="wt-body">
      <div class="wt-thinking" hidden>
        <div class="wt-thinking-title">Razonamiento</div>
        <div class="thinking-content"></div>
      </div>
      <ol class="wt-steps"></ol>
    </div>`;
  return el;
}

// Solo los cambios de fase se anuncian (no cada paso ni cada segundo). La región vive en el HTML
// (#trace-live) para existir antes del primer aviso y sobrevivir cuando el rastro vacío se elimina.
function traceAnnounce(text) {
  const live = document.getElementById('trace-live');
  if (live && text && live.textContent !== text) live.textContent = text;
}

// Temporizador en vivo a la derecha del resumen mientras trabaja
function traceStartTimer(trace, start) {
  const el = trace.querySelector('.wt-timer');
  clearInterval(trace._timer);
  el.hidden = false;
  trace._start = start;
  const tick = () => { el.textContent = formatTraceSecs(Math.max(0, Math.floor((Date.now() - trace._start) / 1000))); };
  tick();
  trace._timer = setInterval(() => { if (!trace.isConnected) clearInterval(trace._timer); else tick(); }, 1000);
}

function pluralSteps(n) {
  return `${n} ${n === 1 ? 'paso' : 'pasos'}`;
}

function traceAddStep(trace, t) {
  const li = document.createElement('li');
  const label = friendlyStep(t.tool, t.input);
  const detail = stepDetailText(t.tool, t.input);
  li.className = `wt-step is-${t.status || 'running'}`;
  li.dataset.label = label;
  li.innerHTML = `<span class="wt-dot" aria-hidden="true"></span><div class="wt-step-main"><span class="wt-step-text">${escapeHtml(label)}</span>${detail ? `<code class="wt-cmd" title="${escapeHtml(detail)}">${escapeHtml(detail)}</code>` : ''}</div>`;
  trace.querySelector('.wt-steps').appendChild(li);
  traceRefresh(trace);
  return li;
}

function setStepStatus(li, status, errorText = '') {
  li.classList.remove('is-running', 'is-done', 'is-error', 'is-waiting');
  li.classList.add(`is-${status}`);
  if (status === 'error' && errorText && !li.querySelector('.wt-err')) {
    li.querySelector('.wt-step-main').insertAdjacentHTML('beforeend',
      `<details class="wt-err"><summary>Ver detalle</summary><pre>${escapeHtml(String(errorText).slice(0, 600))}</pre></details>`);
  }
}

function traceRefresh(trace) {
  if (!trace || trace.classList.contains('is-finished')) return;
  const steps = trace.querySelectorAll('.wt-step');
  const last = steps[steps.length - 1];
  trace.querySelector('.wt-label').textContent = last ? last.dataset.label : 'Pensando…';
  trace.querySelector('.wt-count').textContent = steps.length ? `· ${pluralSteps(steps.length)}` : '';
  const waiting = !!trace.querySelector('.wt-step.is-waiting');
  trace.classList.toggle('has-waiting', waiting);
  // 'Esperando permiso' ya lo anuncia el panel de permisos (aria-live): aquí no se repite
  if (trace.classList.contains('is-running') && !waiting) traceAnnounce('Trabajando');
}

function traceSetThinking(trace, text) {
  if (!trace) return;
  const box = trace.querySelector('.wt-thinking');
  box.hidden = !text;
  box.querySelector('.thinking-content').textContent = text || '';
}

// Cerrar el rastro: se pliega y resume "Hecho · N pasos · Xs". Sin pasos ni razonamiento, desaparece.
// announce: solo al terminar una respuesta en vivo (no al pintar el historial). 'Error' no se anuncia
// si ya sale el aviso role=alert de la tarea.
function traceFinish(trace, status = 'done', durationMs = 0, announce = false) {
  if (!trace) return;
  clearInterval(trace._timer);
  trace.querySelector('.wt-timer').hidden = true;
  const head = { done: 'Hecho', error: 'Error', canceled: 'Detenido' }[status] || 'Hecho';
  if (announce) traceAnnounce(head);
  trace.querySelectorAll('.wt-step.is-running, .wt-step.is-waiting').forEach(li => setStepStatus(li, 'done'));
  const n = trace.querySelectorAll('.wt-step').length;
  const hasThinking = !trace.querySelector('.wt-thinking').hidden;
  if (!n && !hasThinking) { trace.remove(); return; }
  trace.classList.remove('is-running', 'has-waiting');
  trace.classList.add('is-finished', `is-${status}`);
  trace.open = false;
  const secs = durationMs > 0 ? Math.max(1, Math.round(durationMs / 1000)) : 0;
  // Acabó bien pero algún paso falló: se cuenta como aviso en ámbar
  const errs = status === 'done' ? trace.querySelectorAll('.wt-step.is-error').length : 0;
  trace.classList.toggle('has-error', errs > 0);
  const parts = [n ? pluralSteps(n) : 'Razonamiento', secs ? formatTraceSecs(secs) : ''].filter(Boolean);
  trace.querySelector('.wt-label').textContent = head;
  trace.querySelector('.wt-count').innerHTML = `· ${escapeHtml(parts.join(' · '))}` +
    (errs ? ` · <span class="wt-warn">${errs} ${errs === 1 ? 'aviso' : 'avisos'}</span>` : '');
}

function assistantRowHtml(bodyHtml = '') {
  return `
    <div class="assistant-head">
      <div class="claude-avatar-mini brand-logo"><span class="raptor-mark dino-mini" aria-hidden="true"></span></div>
      <span class="assistant-name">Blue</span>
    </div>
    <div class="msg-bubble">${bodyHtml}</div>`;
}

function startStreamingAssistant() {
  emptyState.style.display = 'none';
  currentAccumulatedText = '';
  currentAccumulatedThinking = '';
  currentSegmentText = '';
  currentToolCards.clear();

  const row = document.createElement('div');
  row.className = 'msg-row assistant';
  row.innerHTML = assistantRowHtml('<div class="text-body" style="display:none"></div>');
  currentTrace = buildWorkTrace();
  currentTrace.classList.add('is-running');
  currentTraceStart = Date.now();
  traceStartTimer(currentTrace, currentTraceStart);
  traceAnnounce('Trabajando');
  row.querySelector('.msg-bubble').prepend(currentTrace);

  messagesContainer.appendChild(row);

  currentAssistantElement = row;
  currentTextElement = row.querySelector('.text-body');

  scrollToBottom();
}

function appendAssistantMsgStatic(msg) {
  const row = document.createElement('div');
  row.className = 'msg-row assistant';
  row.innerHTML = assistantRowHtml(`<div class="text-body">${renderMarkdown(msg.text || '')}</div>`);

  const tools = Array.isArray(msg.tools) ? msg.tools.filter(t => !t.subagent) : [];
  if (tools.length || msg.thinking) {
    const trace = buildWorkTrace();
    // Una herramienta que quedó en 'running' en el historial ya no se está ejecutando
    tools.forEach(t => {
      const step = traceAddStep(trace, { ...t, status: 'done' });
      if (t.status === 'error') setStepStatus(step, 'error', t.error || '');
    });
    if (msg.thinking) traceSetThinking(trace, msg.thinking);
    row.querySelector('.msg-bubble').prepend(trace);
    traceFinish(trace, msg.status === 'error' ? 'error' : 'done', msg.duration || 0);
  }

  appendFileCards(row, msg.files);
  messagesContainer.appendChild(row);
  appendCostFooter(row, msg.cost);
}

// Archivos que ha creado la respuesta: tarjeta para abrir o descargar; las imágenes, con miniatura
const FILE_KIND_LABEL = { pdf: 'PDF', doc: 'Documento', sheet: 'Hoja de cálculo', slides: 'Presentación', image: 'Imagen' };
function appendFileCards(row, files) {
  if (!row || !Array.isArray(files) || !files.length) return;
  row.querySelector('.chat-files')?.remove();
  const box = document.createElement('div');
  box.className = 'chat-files';
  for (const file of files) {
    const card = document.createElement('div');
    card.className = `chat-file kind-${file.kind}`;
    card.innerHTML = `
      <button type="button" class="chat-file-main" title="Abrir ${escapeHtml(file.name)}">
        <span class="chat-file-icon">${file.kind === 'image' ? '<img alt="">' : escapeHtml((file.name.split('.').pop() || '').toUpperCase().slice(0, 4))}</span>
        <span class="chat-file-text"><span class="chat-file-name">${escapeHtml(file.name)}</span><span class="chat-file-meta">${escapeHtml(FILE_KIND_LABEL[file.kind] || 'Archivo')} · ${escapeHtml(formatBytes(file.size || 0))}</span></span>
      </button>
      <button type="button" class="chat-file-dl" title="Descargar" aria-label="Descargar ${escapeHtml(file.name)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14"/></svg></button>`;
    card.querySelector('.chat-file-main').addEventListener('click', () => openLibraryFile(file));
    card.querySelector('.chat-file-dl').addEventListener('click', () => openLibraryFile(file, { download: true }));
    if (file.kind === 'image') {
      fetchLibraryFile(file).then(blob => { card.querySelector('.chat-file-icon img').src = URL.createObjectURL(blob); }).catch(() => {});
    }
    box.appendChild(card);
  }
  const bubble = row.querySelector('.msg-bubble') || row;
  bubble.appendChild(box);
}

// --- Panel de vista previa (a la derecha del chat) ------------------------------
let filePanelFile = null;
let filePanelUrls = [];
let filePanelHadSidebar = false;

function filePanelQuery(file) {
  return `path=${encodeURIComponent(file.relative)}&workspace=${encodeURIComponent(file.root)}`;
}

function closeFilePanel() {
  const panel = document.getElementById('file-panel');
  if (!panel || panel.hidden) return;
  panel.hidden = true;
  document.documentElement.classList.remove('file-panel-open');
  filePanelUrls.forEach(u => URL.revokeObjectURL(u));
  filePanelUrls = [];
  filePanelFile = null;
  // La barra lateral vuelve como estaba
  if (!filePanelHadSidebar) setSidebarCollapsed(false);
}

async function openFilePanel(file) {
  const panel = document.getElementById('file-panel');
  const body = document.getElementById('file-panel-body');
  if (!panel || !body) return;
  if (mainApp.classList.contains('library-open')) closeLibrary();
  closeMobileSidebar();
  if (panel.hidden) filePanelHadSidebar = document.documentElement.classList.contains('sidebar-collapsed');
  filePanelUrls.forEach(u => URL.revokeObjectURL(u));
  filePanelUrls = [];
  filePanelFile = file;
  panel.hidden = false;
  document.documentElement.classList.add('file-panel-open');
  setSidebarCollapsed(true);
  const ext = (file.name.split('.').pop() || '').toUpperCase().slice(0, 4);
  const icon = document.getElementById('file-panel-icon');
  icon.textContent = ext;
  icon.className = `file-panel-icon kind-${file.kind}`;
  document.getElementById('file-panel-name').textContent = file.name;
  document.getElementById('file-panel-meta').textContent = `${FILE_KIND_LABEL[file.kind] || 'Archivo'} · ${formatBytes(file.size || 0)}`;
  body.className = 'file-panel-body';
  body.innerHTML = '<div class="file-panel-loading"><span></span>Cargando vista previa…</div>';
  const still = () => filePanelFile === file;
  try {
    const res = await authFetch(`/api/files/preview?${filePanelQuery(file)}`);
    const data = await res.json();
    if (!still()) return;
    if (!data.success) throw new Error(data.error || 'No se puede abrir');
    if (data.type === 'pdf') {
      body.classList.add('is-pages');
      body.innerHTML = Array.from({ length: data.pages }, (_, i) => `<div class="file-page" data-n="${i + 1}"><img alt="Página ${i + 1}"></div>`).join('');
      // Páginas en orden, de una en una, para que la primera salga enseguida
      for (const el of body.querySelectorAll('.file-page')) {
        const r = await authFetch(`/api/files/page?${filePanelQuery(file)}&n=${el.dataset.n}`);
        if (!still()) return;
        if (!r.ok) { el.classList.add('failed'); continue; }
        const url = URL.createObjectURL(await r.blob());
        filePanelUrls.push(url);
        el.querySelector('img').src = url;
        el.classList.add('ready');
      }
    } else if (data.type === 'image') {
      const url = URL.createObjectURL(await fetchLibraryFile(file));
      if (!still()) return URL.revokeObjectURL(url);
      filePanelUrls.push(url);
      body.classList.add('is-image');
      body.innerHTML = `<img src="${url}" alt="${escapeHtml(file.name)}">`;
    } else if (data.type === 'markdown') {
      body.classList.add('is-doc');
      body.innerHTML = `<article class="file-doc">${renderMarkdown(data.text)}</article>`;
    } else if (data.type === 'text') {
      body.classList.add('is-doc');
      body.innerHTML = `<pre class="file-text">${escapeHtml(data.text)}</pre>`;
    } else if (data.type === 'html') {
      body.classList.add('is-doc');
      const clean = window.DOMPurify ? window.DOMPurify.sanitize(data.html, { FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe'], FORBID_ATTR: ['style'] }) : escapeHtml(data.html);
      body.innerHTML = `<article class="file-doc">${clean}</article>`;
    } else {
      body.innerHTML = `<div class="file-panel-empty"><p>No hay vista previa para este tipo de archivo.</p><button type="button" class="btn-primary-terracotta" id="file-panel-dl2">Descargar</button></div>`;
      body.querySelector('#file-panel-dl2').addEventListener('click', () => openLibraryFile(file, { download: true }));
    }
  } catch (err) {
    if (!still()) return;
    body.innerHTML = `<div class="file-panel-empty"><p>${escapeHtml(err.message || 'No se pudo cargar la vista previa.')}</p></div>`;
  }
}

document.getElementById('file-panel-close')?.addEventListener('click', closeFilePanel);
document.getElementById('file-panel-download')?.addEventListener('click', () => { if (filePanelFile) openLibraryFile(filePanelFile, { download: true }); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeFilePanel(); });

function scrollToBottom() {
  chatViewport.scrollTop = chatViewport.scrollHeight;
}

// ==========================================================================
// 5. Envío de Mensajes, Slash Commands y WebSockets
// ==========================================================================
function renderAssistantCard(htmlContent) {
  emptyState.style.display = 'none';
  const row = document.createElement('div');
  row.className = 'msg-row assistant';
  row.innerHTML = assistantRowHtml(`<div class="text-body">${htmlContent}</div>`);
  messagesContainer.appendChild(row);
  scrollToBottom();
  return row;
}

function showToast(message) {
  let toast = document.getElementById('claude-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'claude-toast';
    toast.style.cssText = `
      position: fixed;
      bottom: 84px;
      left: 50%;
      transform: translateX(-50%) translateY(20px);
      background: #252422;
      border: 1px solid rgba(204, 120, 92, 0.4);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
      color: #f5f4f0;
      padding: 9px 18px;
      border-radius: 20px;
      font-size: 0.82rem;
      font-weight: 500;
      z-index: 10000;
      opacity: 0;
      transition: all 0.25s cubic-bezier(0.16, 1, 0.3, 1);
      pointer-events: none;
      display: flex;
      align-items: center;
      gap: 8px;
    `;
    document.body.appendChild(toast);
  }
  toast.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.5" style="color:var(--claude-terracotta); flex-shrink:0;"><polyline points="20 6 9 17 4 12"></polyline></svg> <span>${escapeHtml(message)}</span>`;
  toast.style.opacity = '1';
  toast.style.transform = 'translateX(-50%) translateY(0)';
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(-50%) translateY(20px)';
  }, 3000);
}

// Slash Commands Definition
const SLASH_COMMANDS = [
  {
    name: '/model',
    badge: 'Modelo',
    desc: 'Cambiar o seleccionar modelo de Claude',
    hint: '[alias|id]',
    action: (arg) => handleSlashModel(arg)
  },
  {
    name: '/mode',
    badge: 'Permisos',
    desc: 'Cambiar modo de ejecución (auto, acceptEdits, plan, manual)',
    hint: '[auto|acceptEdits|plan|manual]',
    action: (arg) => handleSlashMode(arg)
  },
  {
    name: '/clear',
    badge: 'Chat',
    desc: 'Reiniciar y limpiar la conversación actual',
    hint: '',
    action: () => newChat()
  },
  {
    name: '/new',
    badge: 'Chat',
    desc: 'Iniciar una nueva conversación',
    hint: '',
    action: () => newChat()
  },
  {
    name: '/key',
    badge: 'Config',
    desc: 'Configurar tu API Key personal de Claude',
    hint: '',
    action: () => openKeyModal()
  },
  {
    name: '/status',
    badge: 'Sistema',
    desc: 'Ver estado del servidor, workspace, modelo y modo',
    hint: '',
    action: () => handleSlashStatus()
  },
  {
    name: '/folder',
    badge: 'Carpeta',
    desc: 'Explorar y cambiar la carpeta de trabajo activa',
    hint: '[ruta]',
    action: (arg) => handleSlashFolder(arg)
  },
  {
    name: '/sync',
    badge: 'Modelos',
    desc: 'Sincronizar modelos disponibles con Anthropic',
    hint: '',
    action: () => handleSlashSync()
  },
  {
    name: '/help',
    badge: 'Ayuda',
    desc: 'Mostrar la lista completa de comandos slash',
    hint: '',
    action: () => handleSlashHelp()
  }
];

function handleSlashModel(arg) {
  if (arg) {
    const lower = arg.toLowerCase();
    const found = availableModelsList.find(m => m.id.toLowerCase() === lower || m.id.toLowerCase().includes(lower) || m.name.toLowerCase().includes(lower)) || availableModelsMap[lower];
    if (found) {
      setModel(found.id, found.name, found.tag);
      renderAssistantCard(`
        <div class="interactive-card">
          <div class="interactive-card-title">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M12 2L13.7 8.3L20 7L15.8 12L20 17L13.7 15.7L12 22L10.3 15.7L4 17L8.2 12L4 7L10.3 8.3L12 2Z"/></svg>
            <span>Modelo activo actualizado</span>
          </div>
          <div style="font-size:0.86rem; margin-top:4px;">
            Ahora estás usando <strong>${escapeHtml(found.name)}</strong> (${escapeHtml(found.tag || 'IA')}).
          </div>
          <div style="font-size:0.78rem; color:var(--text-subtle); margin-top:4px;">
            ${escapeHtml(found.desc || found.id)}
          </div>
        </div>
      `);
      return;
    }
  }

  // Interactive Card
  const cardId = 'model-card-' + Date.now();
  let buttonsHtml = '';
  availableModelsList.forEach(m => {
    const isAct = selectedModel === m.id || (m.id.includes('sonnet') && selectedModel === 'sonnet') || (m.id.includes('haiku') && selectedModel === 'haiku') || (m.id.includes('opus') && selectedModel === 'opus');
    buttonsHtml += `
      <button type="button" class="interactive-btn ${isAct ? 'active' : ''}" data-model-id="${escapeHtml(m.id)}" data-name="${escapeHtml(m.name)}" data-tag="${escapeHtml(m.tag || '')}">
        <div style="display:flex; flex-direction:column; gap:2px; text-align:left;">
          <span style="font-weight:600;">${escapeHtml(m.name)}</span>
          <span style="font-size:0.72rem; color:var(--text-subtle);">${escapeHtml(m.desc || m.id)}</span>
        </div>
        <span class="model-badge-tag" style="display:inline-block; font-size:0.68rem; padding:2px 6px;">${escapeHtml(m.tag || 'IA')}</span>
      </button>
    `;
  });

  const cardHtml = `
    <div class="interactive-card" id="${cardId}">
      <div class="interactive-card-title">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M12 2L13.7 8.3L20 7L15.8 12L20 17L13.7 15.7L12 22L10.3 15.7L4 17L8.2 12L4 7L10.3 8.3L12 2Z"/></svg>
        <span>Modelos de Claude Disponibles</span>
      </div>
      <div class="interactive-card-sub">Selecciona el modelo que deseas activar para las próximas respuestas del agente:</div>
      <div class="interactive-grid">
        ${buttonsHtml}
      </div>
      <div class="interactive-actions">
        <button type="button" class="interactive-action-btn card-btn-add">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
          <span>Añadir modelo personalizado...</span>
        </button>
        <button type="button" class="interactive-action-btn card-btn-sync">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"></path></svg>
          <span>Sincronizar con Anthropic</span>
        </button>
      </div>
    </div>
  `;

  const row = renderAssistantCard(cardHtml);
  const cardElem = row.querySelector(`#${cardId}`);
  if (cardElem) {
    cardElem.querySelectorAll('.interactive-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-model-id');
        const name = btn.getAttribute('data-name');
        const tag = btn.getAttribute('data-tag');
        setModel(id, name, tag);
        cardElem.querySelectorAll('.interactive-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        showToast(`Modelo cambiado a ${name}`);
      });
    });

    const addBtn = cardElem.querySelector('.card-btn-add');
    if (addBtn) addBtn.addEventListener('click', openCustomModelModal);

    const syncBtn = cardElem.querySelector('.card-btn-sync');
    if (syncBtn) syncBtn.addEventListener('click', handleSyncModels);
  }
}

function handleSlashMode(arg) {
  const modeKeys = Object.keys(EXECUTION_MODES);
  if (arg) {
    const lower = arg.toLowerCase().replace(/[-_]/g, '');
    let matchedKey = null;
    if (lower.includes('auto')) matchedKey = 'auto';
    else if (lower.includes('accept') || lower.includes('edit')) matchedKey = 'acceptEdits';
    else if (lower.includes('plan')) matchedKey = 'plan';
    else if (lower.includes('manual')) matchedKey = 'manual';

    if (matchedKey) {
      const info = EXECUTION_MODES[matchedKey];
      setPermissionMode(matchedKey, info.icon, info.label);
      renderAssistantCard(`
        <div class="interactive-card">
          <div class="interactive-card-title">
            <span class="mode-icon-current">${info.icon}</span>
            <span>Modo de ejecución cambiado a: ${escapeHtml(info.label)}</span>
          </div>
        </div>
      `);
      return;
    }
  }

  // Interactive card
  const cardId = 'mode-card-' + Date.now();
  const currentMode = permissionMode ? permissionMode.value : (localStorage.getItem('bluechat_mode') || 'auto');
  let buttonsHtml = '';
  const modeDescriptions = {
    'acceptEdits': 'Recomendado: Blue edita y crea archivos automáticamente.',
    'auto': 'Autónomo total: Blue ejecuta herramientas y comandos sin confirmación.',
    'plan': 'Solo planificación: Blue analiza y diseña soluciones sin modificar código.',
    'manual': 'Control manual: Blue solicita confirmación antes de cada herramienta.'
  };

  modeKeys.forEach(k => {
    const info = EXECUTION_MODES[k];
    const isAct = currentMode === k;
    buttonsHtml += `
      <button type="button" class="interactive-btn ${isAct ? 'active' : ''}" data-mode-key="${k}">
        <div style="display:flex; align-items:center; gap:8px;">
          <span style="display:inline-flex; width:16px; height:16px; color:var(--claude-terracotta);">${info.icon}</span>
          <div style="display:flex; flex-direction:column; gap:2px; text-align:left;">
            <span style="font-weight:600;">${escapeHtml(info.label)}</span>
            <span style="font-size:0.72rem; color:var(--text-subtle);">${escapeHtml(modeDescriptions[k] || '')}</span>
          </div>
        </div>
      </button>
    `;
  });

  const cardHtml = `
    <div class="interactive-card" id="${cardId}">
      <div class="interactive-card-title">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
        <span>Modo de Ejecución de Claude Code</span>
      </div>
      <div class="interactive-card-sub">Selecciona el nivel de autonomía y permisos del agente:</div>
      <div class="interactive-grid" style="grid-template-columns: 1fr;">
        ${buttonsHtml}
      </div>
    </div>
  `;

  const row = renderAssistantCard(cardHtml);
  const cardElem = row.querySelector(`#${cardId}`);
  if (cardElem) {
    cardElem.querySelectorAll('.interactive-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const k = btn.getAttribute('data-mode-key');
        const info = EXECUTION_MODES[k];
        setPermissionMode(k, info.icon, info.label);
        cardElem.querySelectorAll('.interactive-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        showToast(`Modo cambiado a ${info.label}`);
      });
    });
  }
}

function handleSlashStatus() {
  const currentInfo = getModelInfo(selectedModel);
  const curMode = permissionMode ? permissionMode.value : (localStorage.getItem('bluechat_mode') || 'auto');
  const modeInfo = EXECUTION_MODES[curMode] || { label: curMode };

  const keyStatusText = clientApiKey
    ? 'Clave personal configurada'
    : (appMode === 'Hoster' ? 'Cuenta compartida del anfitrión' : 'Clave requerida (no configurada)');

  renderAssistantCard(`
    <div class="interactive-card">
      <div class="interactive-card-title">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>
        <span>Estado del Sistema BlueChat</span>
      </div>
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:10px; margin-top:10px; font-size:0.82rem;">
        <div style="background:var(--bg-input); padding:10px; border-radius:8px; border:1px solid var(--border-subtle);">
          <div style="color:var(--text-subtle); font-size:0.72rem; text-transform:uppercase;">Carpeta de trabajo</div>
          <div style="font-weight:600; margin-top:3px; word-break:break-all;">${escapeHtml(currentWorkspace || 'No definida')}</div>
        </div>
        <div style="background:var(--bg-input); padding:10px; border-radius:8px; border:1px solid var(--border-subtle);">
          <div style="color:var(--text-subtle); font-size:0.72rem; text-transform:uppercase;">Modelo Activo</div>
          <div style="font-weight:600; margin-top:3px; color:var(--claude-terracotta);">${escapeHtml(currentInfo.name)} <span class="model-badge-tag">${escapeHtml(currentInfo.tag || 'IA')}</span></div>
        </div>
        <div style="background:var(--bg-input); padding:10px; border-radius:8px; border:1px solid var(--border-subtle);">
          <div style="color:var(--text-subtle); font-size:0.72rem; text-transform:uppercase;">Modo de Permisos</div>
          <div style="font-weight:600; margin-top:3px;">${escapeHtml(modeInfo.label)}</div>
        </div>
        <div style="background:var(--bg-input); padding:10px; border-radius:8px; border:1px solid var(--border-subtle);">
          <div style="color:var(--text-subtle); font-size:0.72rem; text-transform:uppercase;">Modo Servidor & Clave</div>
          <div style="font-weight:600; margin-top:3px;">Modo ${escapeHtml(appMode)} &bull; ${escapeHtml(keyStatusText)}</div>
        </div>
      </div>
    </div>
  `);
}

function handleSlashHelp() {
  let commandsListHtml = '';
  SLASH_COMMANDS.forEach(c => {
    commandsListHtml += `
      <div style="display:flex; justify-content:space-between; align-items:flex-start; padding:8px 0; border-bottom:1px solid var(--border-subtle); gap:12px;">
        <div>
          <div style="display:flex; align-items:center; gap:6px;">
            <code style="color:var(--claude-terracotta); font-weight:600; font-size:0.86rem;">${escapeHtml(c.name)}</code>
            ${c.hint ? `<span style="font-size:0.75rem; color:var(--text-subtle);">${escapeHtml(c.hint)}</span>` : ''}
          </div>
          <div style="font-size:0.8rem; color:var(--text-muted); margin-top:2px;">${escapeHtml(c.desc)}</div>
        </div>
        <span class="slash-cmd-badge" style="font-size:0.7rem; padding:3px 8px;">${escapeHtml(c.badge)}</span>
      </div>
    `;
  });

  renderAssistantCard(`
    <div class="interactive-card">
      <div class="interactive-card-title">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"></path><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>
        <span>Comandos Slash Disponibles</span>
      </div>
      <div class="interactive-card-sub">Escribe <code>/</code> en el campo de texto para autocompletar rápidamente cualquiera de estos comandos:</div>
      <div style="margin-top:8px;">
        ${commandsListHtml}
      </div>
    </div>
  `);
}

function handleSlashFolder(arg) {
  if (arg) {
    saveSelectedWorkspaceDirect(arg);
  } else {
    openWorkspaceModal();
  }
}

async function saveSelectedWorkspaceDirect(path) {
  try {
    const res = await authFetch('/api/workspace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path })
    });
    const data = await res.json();
    if (data.success) {
      updateWorkspaceUI(data.workspace);
      renderAssistantCard(`
        <div class="interactive-card">
          <div class="interactive-card-title">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
            <span>Carpeta activa actualizada</span>
          </div>
          <div style="font-size:0.86rem; margin-top:4px;">
            Nueva carpeta de trabajo: <code>${escapeHtml(data.workspace)}</code>
          </div>
        </div>
      `);
    } else {
      renderAssistantCard(`<div style="color:var(--danger-red);">Error cambiando carpeta: ${escapeHtml(data.error || 'Ruta inválida')}</div>`);
    }
  } catch (err) {
    renderAssistantCard(`<div style="color:var(--danger-red);">Error cambiando carpeta: ${escapeHtml(err.message)}</div>`);
  }
}

async function handleSlashSync() {
  const row = renderAssistantCard(`
    <div style="display:flex; align-items:center; gap:8px; color:var(--text-muted);">
      <svg class="spin-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 1 1-6.219-8.56"></path></svg>
      <span>Consultando catálogo de modelos con Anthropic...</span>
    </div>
  `);

  try {
    // ?catalogs=1: también vuelve a leer los catálogos de Codex, Gemini y Antigravity (solo admin)
    const res = await authFetch('/api/models/sync?catalogs=1', { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      await loadModels();
      row.querySelector('.text-body').innerHTML = `
        <div class="interactive-card">
          <div class="interactive-card-title">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"></polyline></svg>
            <span>Modelos sincronizados con éxito</span>
          </div>
          <div style="font-size:0.84rem; margin-top:4px;">
            Modelos actuales: ${data.models.map(m => escapeHtml(m.name)).join(', ')}.${data.removedCount ? ` Se han eliminado ${data.removedCount} modelos antiguos.` : ''} Disponibles con <code>/model</code> o en el selector superior.
          </div>
        </div>
      `;
    } else {
      row.querySelector('.text-body').innerHTML = `<div style="color:var(--danger-red);">${escapeHtml(data.message || 'Error en sincronización')}</div>`;
    }
  } catch (err) {
    row.querySelector('.text-body').innerHTML = `<div style="color:var(--danger-red);">Error: ${escapeHtml(err.message)}</div>`;
  }
}

async function sendPrompt(customPrompt, { skipPlanCheck = false, queued = null } = {}) {
  const typed = queued ? queued.text : (customPrompt || promptInput.value).trim();
  // Al reenviar tras el aviso del plan los adjuntos siguen pendientes
  const hasAttachments = queued ? queued.attachments.length > 0 : (!customPrompt || skipPlanCheck) && pendingAttachments.length > 0;
  if (!typed && !hasAttachments) return;
  // Blue está trabajando: el mensaje espera en la cola (se envía al terminar o con «Enviar ya»)
  if (isRunning) {
    if (queued || typed.startsWith('/')) return;
    enqueueMessage(typed, hasAttachments ? pendingAttachments : []);
    promptInput.value = '';
    adjustTextareaHeight();
    pendingAttachments = [];
    renderAttachPreview();
    return;
  }
  hidePlanAlert();

  hideSlashPopup();

  // Interceptar Slash Commands
  if (typed.startsWith('/')) {
    const prompt = typed;
    const parts = prompt.split(/\s+/);
    const cmdName = parts[0].toLowerCase();
    const arg = parts.slice(1).join(' ').trim();

    const cmd = SLASH_COMMANDS.find(c => c.name.toLowerCase() === cmdName);
    if (cmd) {
      promptInput.value = '';
      adjustTextareaHeight();
      appendUserMsg(prompt);
      cmd.action(arg);
      return;
    } else {
      promptInput.value = '';
      adjustTextareaHeight();
      appendUserMsg(prompt);
      renderAssistantCard(`
        <div style="color:var(--text-muted); font-size:0.86rem;">
          Comando desconocido <code>${escapeHtml(cmdName)}</code>. Escribe <code>/help</code> para ver los comandos disponibles.
        </div>
      `);
      return;
    }
  }

  // En Modo Cliente, verificar si hay clave configurada
  if (appMode === 'Client' && (!clientApiKey || !clientApiKey.trim())) {
    openKeyModal();
    if (keyValidationStatus) {
      keyValidationStatus.style.display = 'flex';
      keyValidationStatus.className = 'key-status-box error';
      keyValidationStatus.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg> <span>Modo Cliente activo: Ingresa tu propia API Key de Claude antes de enviar mensajes.</span>`;
    }
    return;
  }

  const attachments = queued ? queued.attachments : hasAttachments ? pendingAttachments : [];
  const prompt = typed || 'Revisa los archivos adjuntos.';

  // Poco margen en el plan y un modelo caro seleccionado: preguntar antes de enviar
  const planWarning = skipPlanCheck || queued ? null : planWarningFor(selectedModel);
  if (planWarning) {
    showPlanAlert(prompt, planWarning);
    return;
  }

  if (!queued) {
    promptInput.value = '';
    adjustTextareaHeight();
    pendingAttachments = [];
    renderAttachPreview();
  }

  appendUserMsg(typed, attachments);
  startStreamingAssistant();
  setRunning(true);

  let encoded = [];
  try {
    encoded = await Promise.all(attachments.map(async att => ({
      name: att.name,
      data: await readFileAsBase64(att.file)
    })));
  } catch (err) {
    showToast('No se pudieron leer los archivos adjuntos');
    finishToolCards('canceled');
    setRunning(false);
    return;
  }

  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({
      type: 'run_task',
      prompt,
      attachments: encoded,
      workspace: currentWorkspace,
      sessionId: activeSessionId,
      permissionMode: permissionMode ? permissionMode.value : 'auto',
      model: selectedModel,
      apiKey: clientApiKey || null,
      effort: effectiveEffort(),
      outputStyle: selectedOutputStyle !== 'default' ? selectedOutputStyle : null,
      customInstructions: readPref('bluechat_custom_instructions', '') || null,
      incognito: incognitoMode
    }));
  }
}

// --------------------------------------------------------------------------
// Cola de mensajes: lo que escribes mientras Blue trabaja espera aquí.
// Al terminar la tarea se envía el siguiente; «Enviar ya» detiene la tarea y lo manda al momento.
// --------------------------------------------------------------------------
let messageQueue = [];
let steerPending = null;
let queueSeq = 0;

function enqueueMessage(text, attachments) {
  messageQueue.push({ id: ++queueSeq, sessionId: activeSessionId, text, attachments: [...attachments] });
  renderMessageQueue();
}

function queueForActiveSession() {
  return messageQueue.filter(item => item.sessionId === activeSessionId);
}

function takeQueued(id) {
  const item = messageQueue.find(entry => entry.id === id);
  messageQueue = messageQueue.filter(entry => entry.id !== id);
  renderMessageQueue();
  return item;
}

function steerQueued(id) {
  const item = takeQueued(id);
  if (!item) return;
  if (!isRunning) return sendPrompt(null, { queued: item });
  steerPending = item;
  cancelActiveTask();
}

function editQueued(id) {
  const item = takeQueued(id);
  if (!item) return;
  promptInput.value = item.text;
  pendingAttachments = item.attachments;
  renderAttachPreview();
  adjustTextareaHeight();
  promptInput.focus();
}

// Fin de la tarea: primero lo que se pidió con «Enviar ya»; si no, el siguiente de la cola (salvo al detenerla a mano)
function flushMessageQueue({ canceled = false } = {}) {
  let next = steerPending;
  steerPending = null;
  if (!next && !canceled) {
    const [first] = queueForActiveSession();
    if (first) next = takeQueued(first.id);
  }
  if (next) setTimeout(() => sendPrompt(null, { queued: next }), 0);
}

function renderMessageQueue() {
  let box = document.getElementById('message-queue');
  const items = queueForActiveSession();
  if (!box) {
    const card = promptInput.closest('.input-card');
    if (!card) return;
    box = document.createElement('div');
    box.id = 'message-queue';
    box.className = 'message-queue';
    box.setAttribute('aria-live', 'polite');
    card.parentNode.insertBefore(box, card);
  }
  box.hidden = items.length === 0;
  box.replaceChildren(...items.map((item, index) => {
    const row = document.createElement('div');
    row.className = 'message-queue-item';
    const label = document.createElement('span');
    label.className = 'message-queue-index';
    label.textContent = index === 0 ? 'Siguiente' : `En cola ${index + 1}`;
    const text = document.createElement('span');
    text.className = 'message-queue-text';
    const files = item.attachments.length ? ` · ${item.attachments.length} adjunto${item.attachments.length > 1 ? 's' : ''}` : '';
    text.textContent = (item.text || 'Revisa los archivos adjuntos.') + files;
    text.title = item.text;
    const steer = document.createElement('button');
    steer.type = 'button';
    steer.className = 'message-queue-steer';
    steer.textContent = 'Enviar ya';
    steer.title = 'Detiene lo que está haciendo Blue y le envía este mensaje ahora';
    steer.addEventListener('click', () => steerQueued(item.id));
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'message-queue-icon';
    edit.textContent = '✎';
    edit.title = 'Editar';
    edit.setAttribute('aria-label', 'Editar mensaje en cola');
    edit.addEventListener('click', () => editQueued(item.id));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'message-queue-icon';
    remove.textContent = '×';
    remove.title = 'Quitar de la cola';
    remove.setAttribute('aria-label', 'Quitar mensaje de la cola');
    remove.addEventListener('click', () => takeQueued(item.id));
    row.append(label, text, steer, edit, remove);
    return row;
  }));
}

// Marcar como terminadas las herramientas que no recibieron resultado (fin de tarea, error o cancelación)
function finishToolCards(status = 'done', { announce = true } = {}) {
  currentToolCards.clear();
  traceFinish(currentTrace, status, currentTraceStart ? Date.now() - currentTraceStart : 0, announce && !!currentTrace);
  currentTrace = null;
}

const TASK_STREAM_EVENTS = new Set(['stream_delta', 'stream_raw', 'stream_thinking', 'tool_use', 'tool_result']);

function handleWsMessage(data) {
  if (TASK_STREAM_EVENTS.has(data.type)) {
    if (resyncBuffer) {
      resyncBuffer.push(data);
      return;
    }
    // Eventos de otra conversación (la tarea sigue en segundo plano) o ya pintados
    if (data.sessionId && activeSessionId && data.sessionId !== activeSessionId) return;
    if (data.seq) {
      if (data.seq <= lastTaskSeq) return;
      lastTaskSeq = data.seq;
    }
  }

  switch (data.type) {
    case 'auth_success':
      if (data.user) applyCurrentUser(data.user);
      if (typeof data.codexReconnectRequired === 'boolean') updateCodexReconnect(data.codexReconnectRequired);
      if (data.workspace) updateWorkspaceUI(data.workspace);
      // La tarea siguió en el servidor mientras no había conexión: recuperar lo generado
      if (data.liveTask) {
        if (!activeSessionId || activeSessionId === data.liveTask.sessionId) {
          openSession(data.liveTask.sessionId);
        } else {
          setRunning(true);
        }
      } else if (isRunning) {
        // Terminó mientras estábamos desconectados: mostrar el resultado guardado
        setRunning(false);
        finishToolCards();
        currentAssistantElement = null;
        if (activeSessionId) openSession(activeSessionId);
        else loadSessions();
      }
      // Al reconectar, recuperar las peticiones de permiso que siguen esperando
      activeSecretRequest = null;
      pendingPermissions.clear();
      (data.pendingPermissions || []).forEach(req => pendingPermissions.set(req.id, req));
      renderPermissionDock();
      break;

    case 'user_updated':
      if (data.user) applyCurrentUser(data.user);
      break;

    // Otro dispositivo de la misma cuenta ha enviado un mensaje en la conversación que tengo abierta
    case 'user_message':
      if (data.sessionId && data.sessionId === activeSessionId && !isRunning && data.message) {
        appendUserMsg(data.message.text, (data.message.attachments || []).map(name => ({ name })));
        startStreamingAssistant();
        setRunning(true);
      }
      break;

    // Otro dispositivo creó, borró o actualizó una conversación: refrescar la lista
    case 'sessions_changed':
    case 'projects_changed':
      scheduleSessionsRefresh();
      break;

    case 'permission_request':
      if (data.request) {
        pendingPermissions.set(data.request.id, data.request);
        renderPermissionDock();
      }
      break;

    case 'permission_resolved':
      settlePermissionCard(data.id, data.allowed);
      break;

    case 'assistant_start':
      lastTaskSeq = 0;
      if (data.sessionId && !activeSessionId) {
        activeSessionId = data.sessionId;
        renderSecretCard();
        if (incognitoMode) incognitoSessionId = data.sessionId;
        // Mensajes encolados en un chat nuevo: pasan a la conversación recién creada
        for (const item of messageQueue) if (item.sessionId === null) item.sessionId = data.sessionId;
        renderMessageQueue();
      }
      break;

    case 'stream_delta':
    case 'stream_raw':
      if (currentTextElement) {
        currentAccumulatedText += data.text;
        currentSegmentText += data.text;
        // Evitar párrafos vacíos al inicio de un bloque nuevo tras una herramienta
        if (!currentSegmentText.trim()) break;
        currentTextElement.style.display = '';
        if (window.marked) {
          currentTextElement.innerHTML = renderMarkdown(currentSegmentText);
        } else {
          currentTextElement.textContent = currentSegmentText;
        }
        scrollToBottom();
      }
      break;

    case 'stream_thinking':
      if (currentTrace) {
        currentAccumulatedThinking += data.thinking;
        traceSetThinking(currentTrace, currentAccumulatedThinking);
      }
      break;

    case 'tool_use':
      if (currentTrace && !data.subagent) {
        const step = traceAddStep(currentTrace, { tool: data.tool, input: data.input, status: 'running' });
        if (data.id) currentToolCards.set(data.id, step);
        // El texto sigue en un único bloque bajo el rastro: separar lo dicho antes y después de la herramienta
        if (currentSegmentText.trim() && !/\n\s*$/.test(currentSegmentText)) currentSegmentText += '\n\n';
      }
      break;

    case 'tool_result': {
      const step = currentToolCards.get(data.id);
      if (step) {
        setStepStatus(step, data.isError ? 'error' : 'done', data.isError ? data.content : '');
        currentToolCards.delete(data.id);
        traceRefresh(currentTrace);
      }
      break;
    }

    case 'claude_auth':
      applyClaudeAuthNotice(data.notice || null);
      break;

    case 'plan_limits':
      if (!clientApiKey && data.limits) {
        planLimitsData = data.limits;
        onPlanLimitsUpdated();
      }
      break;

    case 'task_completed':
      finishToolCards();
      if (currentTextElement && data.message && data.message.text && !currentAccumulatedText.trim()) {
        currentAccumulatedText = data.message.text;
        currentTextElement.style.display = '';
        if (window.marked) {
          currentTextElement.innerHTML = renderMarkdown(currentAccumulatedText);
        } else {
          currentTextElement.textContent = currentAccumulatedText;
        }
      }
      if (currentAssistantElement && data.message) appendFileCards(currentAssistantElement, data.message.files);
      if (currentAssistantElement && data.message) appendCostFooter(currentAssistantElement, data.message.cost);
      setRunning(false);
      currentAssistantElement = null;
      loadSessions();
      loadProviderUsage();
      flushMessageQueue();
      break;

    case 'task_error':
      // Con aviso role=alert ('Error: …') el rastro no repite 'Error'
      finishToolCards('error', { announce: !currentTextElement });
      if (currentTextElement) {
        currentTextElement.style.display = '';
        currentTextElement.innerHTML += `<div class="task-error" role="alert">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10"></circle>
            <line x1="15" y1="9" x2="9" y2="15"></line>
            <line x1="9" y1="9" x2="15" y2="15"></line>
          </svg>
          <span>Error: ${escapeHtml(data.message.error || 'Error en ejecución')}</span>
        </div>`;
      }
      setRunning(false);
      currentAssistantElement = null;
      loadSessions();
      flushMessageQueue();
      break;

    case 'task_canceled':
      finishToolCards('canceled');
      if (currentTextElement) {
        currentTextElement.style.display = '';
        currentTextElement.innerHTML += `<div style="color:var(--text-subtle); margin-top:8px; display:flex; align-items:center; gap:6px;">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;">
            <circle cx="12" cy="12" r="10"></circle>
            <line x1="12" y1="8" x2="12" y2="12"></line>
            <line x1="12" y1="16" x2="12.01" y2="16"></line>
          </svg>
          <span>${steerPending ? 'Interrumpida para enviar tu mensaje' : 'Tarea cancelada'}</span>
        </div>`;
      }
      setRunning(false);
      currentAssistantElement = null;
      flushMessageQueue({ canceled: true });
      break;

    case 'workspace_changed':
      updateWorkspaceUI(data.workspace);
      break;

    case 'session_moved':
      showToast(`${data.created ? 'Proyecto creado' : 'Conversación movida'}: ${data.name || data.workspace}`);
      break;

    case 'tool_install':
      if (keyModal?.style.display === 'flex' && currentUser?.role === 'admin') {
        if (data.status === 'installing' && data.progress > 0) break;
        loadServerTools();
        if (data.status === 'done') loadInitialStatus();
      }
      break;

    case 'models_updated':
      applyModelsList(data.models, data.defaultModel);
      break;

    case 'codex_auth_changed':
      updateCodexReconnect(data.reconnectRequired);
      if (!data.reconnectRequired) loadInitialStatus();
      break;

    case 'gemini_auth_updated':
      geminiAuthUI.handleWsUpdate(data);
      break;
  }
}

function setRunning(running) {
  isRunning = running;
  mainApp.classList.toggle('is-running', running);
  if (running) {
    if (statusIndicator) statusIndicator.className = 'status-indicator busy';
    if (statusText) statusText.textContent = 'Blue trabajando';
    if (btnModelTrigger) btnModelTrigger.classList.add('working');
    btnSend.style.display = 'flex';
    btnSend.title = 'Añadir a la cola';
    btnStop.style.display = 'flex';
  } else {
    if (statusIndicator) statusIndicator.className = 'status-indicator';
    if (statusText) statusText.textContent = 'Conectado';
    if (btnModelTrigger) btnModelTrigger.classList.remove('working');
    btnSend.style.display = 'flex';
    btnSend.title = 'Enviar mensaje';
    btnStop.style.display = 'none';
  }
}

function cancelActiveTask() {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'cancel_task' }));
  }
}

// Auto-grow textarea
function adjustTextareaHeight() {
  promptInput.style.height = 'auto';
  promptInput.style.height = Math.min(promptInput.scrollHeight, 240) + 'px';
  const inputCard = promptInput.closest('.input-card');
  if (inputCard) inputCard.classList.toggle('has-text', promptInput.value.trim().length > 0);
}

// ==========================================================================
// 6. Dictado por Voz (Web Speech API)
// ==========================================================================
function setupVoice() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  // El WebView de la app de Android expone la API pero no dicta: mejor no ofrecer el botón
  if (!SpeechRecognition || inAndroidApp()) {
    btnVoice.style.display = 'none';
    return;
  }

  recognition = new SpeechRecognition();
  recognition.lang = 'es-ES';
  recognition.continuous = true;
  recognition.interimResults = true;

  // Lo dictado se añade a lo que ya hubiera escrito, sin borrarlo
  let baseText = '';

  recognition.onstart = () => {
    isListening = true;
    btnVoice.classList.add('listening');
  };

  recognition.onresult = (e) => {
    let transcript = '';
    for (let i = 0; i < e.results.length; ++i) {
      transcript += e.results[i][0].transcript;
    }
    promptInput.value = (baseText ? baseText + ' ' : '') + transcript.trim();
    adjustTextareaHeight();
  };

  recognition.onerror = (e) => {
    const reasons = {
      'not-allowed': 'Permiso de micrófono denegado: actívalo en el candado de la barra de direcciones',
      'service-not-allowed': 'Este navegador no permite el dictado (prueba con Chrome o Edge)',
      'audio-capture': 'No se ha encontrado ningún micrófono',
      network: 'El dictado no funciona en este navegador (Brave y Opera lo bloquean): prueba con Chrome o Edge',
      'language-not-supported': 'El dictado en español no está disponible en este navegador',
    };
    if (reasons[e.error]) showToast(reasons[e.error]);
    stopVoice();
  };
  recognition.onend = () => stopVoice();

  btnVoice.addEventListener('click', async () => {
    if (isListening) {
      recognition.stop();
      return;
    }
    // Pedir el micrófono antes: así el navegador muestra el aviso de permiso y los fallos se ven
    if (navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach(t => t.stop());
      } catch (err) {
        showToast(err.name === 'NotFoundError' ? 'No se ha encontrado ningún micrófono' : 'Permiso de micrófono denegado: actívalo en el candado de la barra de direcciones');
        return;
      }
    }
    baseText = promptInput.value.trim();
    try {
      recognition.start();
    } catch (err) {
      showToast('No se pudo iniciar el dictado');
    }
  });
}

function stopVoice() {
  isListening = false;
  btnVoice.classList.remove('listening');
}

// ==========================================================================
// 7. Modal de Selección de Carpeta (Workspace)
// ==========================================================================
async function openWorkspaceModal() {
  workspaceModal.style.display = 'flex';
  browsingDirectory = currentWorkspace;
  customDirInput.value = currentWorkspace;
  await loadQuickLocations();
  await loadDirectory(browsingDirectory);
}

function closeWorkspaceModal() {
  workspaceModal.style.display = 'none';
}

async function loadQuickLocations() {
  try {
    const res = await authFetch('/api/quick-locations');
    const data = await res.json();
    quickLocationsList.innerHTML = '';
    if (data.locations) {
      data.locations.forEach(loc => {
        const btn = document.createElement('button');
        btn.className = 'loc-chip';
        btn.textContent = loc.name;
        btn.addEventListener('click', () => loadDirectory(loc.path));
        quickLocationsList.appendChild(btn);
      });
    }
  } catch (e) {}
}

async function loadDirectory(targetPath) {
  foldersList.innerHTML = '<div class="dir-loading">Cargando...</div>';
  try {
    const res = await authFetch(`/api/workspace?dir=${encodeURIComponent(targetPath)}`);
    const data = await res.json();
    if (data.success) {
      browsingDirectory = data.current;
      customDirInput.value = data.current;
      foldersList.innerHTML = '';

      if (data.folders.length === 0) {
        foldersList.innerHTML = '<div style="padding:8px; color:var(--text-subtle); font-size:0.8rem;">Sin subcarpetas</div>';
      }

      data.folders.forEach(f => {
        const row = document.createElement('div');
        row.className = 'folder-row';
        row.innerHTML = `<span class="folder-svg-icon" style="display:flex;align-items:center;color:var(--claude-terracotta);"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg></span> <span>${escapeHtml(f.name)}</span>`;
        row.addEventListener('click', () => loadDirectory(f.path));
        foldersList.appendChild(row);
      });

      btnDirUp.disabled = !data.parent;
      btnDirUp.onclick = () => {
        if (data.parent) loadDirectory(data.parent);
      };
    } else {
      foldersList.innerHTML = `<div style="padding:8px; color:var(--danger-red); font-size:0.8rem;">${escapeHtml(data.error)}</div>`;
    }
  } catch (err) {
    foldersList.innerHTML = '<div style="padding:8px; color:var(--danger-red); font-size:0.8rem;">Error al leer carpeta</div>';
  }
}

async function saveSelectedWorkspace() {
  const selected = customDirInput.value.trim() || browsingDirectory;
  try {
    const res = await authFetch('/api/workspace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: selected })
    });
    const data = await res.json();
    if (data.success) {
      updateWorkspaceUI(data.workspace);
      closeWorkspaceModal();
    }
  } catch (err) {
    showToast('Error cambiando carpeta: ' + err.message);
  }
}

async function createNewFolder() {
  const name = newFolderName.value.trim();
  if (!name) return;
  try {
    const res = await authFetch('/api/workspace/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentPath: browsingDirectory, name })
    });
    const data = await res.json();
    if (data.success) {
      newFolderName.value = '';
      loadDirectory(browsingDirectory);
    }
  } catch (e) {}
}

// ==========================================================================
// 8. Key Configuration Modal (Hoster / Client)
// ==========================================================================
const SVG_EYE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>`;
const SVG_EYE_OFF = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>`;

async function loadServerTools({ refresh = false } = {}) {
  const section = document.getElementById('server-tools');
  section.hidden = currentUser?.role !== 'admin';
  if (section.hidden) return;
  const status = document.getElementById('server-tools-status');
  const list = document.getElementById('server-tools-list');
  const refreshButton = document.getElementById('btn-refresh-server-tools');
  try {
    if (refresh) {
      refreshButton.disabled = true;
      status.textContent = 'Comprobando conexiones…';
      const response = await authFetch('/api/tools/status', { method: 'POST' });
      if (!response.ok) throw new Error();
      const data = await response.json();
      providersStatus = data.providers;
      renderCodexAuthNotice();
      applyModelsList(data.models, data.defaultModel);
    }

    const response = await authFetch('/api/tools');
    if (!response.ok) throw new Error();
    const { tools, autoUpdate } = await response.json();
    list.replaceChildren(...tools.map(tool => {
      const item = document.createElement('li');
      const label = document.createElement('strong');
      label.textContent = tool.version ? `${tool.label} ${tool.version}` : tool.label;
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'btn-text';
      action.textContent = tool.installing ? 'Instalando…'
        : tool.latestVersion ? `Actualizar a ${tool.latestVersion}`
        : tool.installed ? 'Actualizar' : 'Instalar';
      if (tool.source === 'app' && autoUpdate) action.title = 'Se actualiza sola cuando sale una versión nueva';
      action.disabled = tool.installing;
      item.append(label, ' ', action);
      if (tool.loginCommand) {
        const login = document.createElement('code');
        login.textContent = tool.loginCommand;
        item.append(document.createElement('br'), login);
      }
      if (tool.installed && tool.id === 'agy' && providersStatus.gemini?.backend === 'antigravity') {
        const connected = providersStatus.gemini.loggedIn;
        item.append(connected === true ? ' · conectado' : connected === false ? ' · sin conectar' : ' · conexión sin verificar');
      }
      if (tool.installed && tool.id === 'gemini') {
        const g = providersStatus.gemini;
        if (g?.needsReauth) item.append(' · sesión caducada');
        else if (g?.account) item.append(` · ${g.account}`);
        else if (g?.backend === 'gemini') item.append(g.loggedIn ? ' · conectado' : ' · sin conectar');
      }
      if (tool.error) item.append(document.createElement('br'), tool.error);
      action.addEventListener('click', async () => {
        action.disabled = true;
        try {
          const request = await authFetch(`/api/tools/${encodeURIComponent(tool.id)}/install`, { method: 'POST' });
          if (!request.ok) throw new Error();
          await loadServerTools();
        } catch {
          status.textContent = 'No se pudo iniciar la instalación.';
          action.disabled = false;
        }
      });
      return item;
    }));
    status.textContent = '';
    geminiAuthUI.load({ silent: !refresh });
  } catch {
    status.textContent = 'No se pudo obtener el estado de las herramientas.';
  } finally {
    if (refresh) refreshButton.disabled = false;
  }
}

document.getElementById('btn-refresh-server-tools').addEventListener('click', () => loadServerTools({ refresh: true }));
document.getElementById('btn-codex-auth-settings').addEventListener('click', openKeyModal);

function updateCodexReconnect(reconnectRequired) {
  providersStatus.codex = { ...providersStatus.codex, reconnectRequired };
  renderCodexAuthNotice();
}

function renderCodexAuthNotice() {
  const show = currentUser?.role === 'admin' && providersStatus.codex?.reconnectRequired;
  document.getElementById('codex-auth-notice').hidden = !show;
  document.getElementById('codex-auth-settings-notice').hidden = !show;
}

const geminiAuthUI = createGeminiAuthUI({
  authFetch,
  isAdmin: () => isAdminUser(),
  getGeminiProviderStatus: () => providersStatus?.gemini || null,
  applyProvidersStatus: (next) => {
    if (!next) return;
    providersStatus = next;
    if (keyModal?.style.display === 'flex' && isAdminUser()) {
      // Reflejar el nuevo estado de Gemini sin recargar todo el modal en bucle
      const list = document.getElementById('server-tools-list');
      if (list && !list.children.length) loadServerTools();
    }
  },
  openKeyModal: () => openKeyModal(),
  showToast
});

function openKeyModal() {
  if (!keyModal) return;
  keyModal.style.display = 'flex';
  loadServerTools();

  if (clientApiKeyInput) {
    clientApiKeyInput.value = clientApiKey;
    clientApiKeyInput.type = 'password';
  }
  if (btnToggleKeyVis) {
    btnToggleKeyVis.innerHTML = SVG_EYE;
  }
  if (keyValidationStatus) {
    keyValidationStatus.style.display = 'none';
    keyValidationStatus.className = 'key-status-box';
    keyValidationStatus.textContent = '';
  }
  if (btnDeleteKey) {
    btnDeleteKey.style.display = clientApiKey ? 'inline-flex' : 'none';
  }

  if (keyModalModeBadge && keyModalModeStatus && keyModalModeDesc) {
    if (appMode === 'Client') {
      keyModalModeBadge.textContent = 'Modo Cliente';
      keyModalModeBadge.className = 'mode-badge-pill client';
      keyModalModeStatus.textContent = clientApiKey ? 'Clave configurada en este dispositivo' : 'Clave requerida para operar';
      keyModalModeDesc.textContent = 'El anfitrión ha configurado este servidor en Modo Cliente. Tu clave se almacena únicamente en tu navegador/móvil y no se comparte con otros usuarios ni con el anfitrión.';
    } else {
      const isHostLoggedIn = serverAuthInfo && serverAuthInfo.loggedIn;
      keyModalModeBadge.textContent = 'Modo Hoster';
      keyModalModeBadge.className = isHostLoggedIn ? 'mode-badge-pill hoster' : 'mode-badge-pill client';
      if (isHostLoggedIn) {
        const plan = serverAuthInfo.subscriptionType ? serverAuthInfo.subscriptionType.toUpperCase() : 'PRO';
        keyModalModeStatus.textContent = `Cuenta activa (${serverAuthInfo.email || 'Conectada'} - Plan ${plan})`;
        keyModalModeDesc.textContent = `El servidor está en Modo Hoster: el anfitrión comparte su suscripción o cuenta (${serverAuthInfo.email || 'Claude'}). Puedes enviar prompts sin necesidad de ingresar ninguna clave. Si deseas usar tu propia clave para no consumir la cuota del anfitrión, puedes ingresarla aquí.`;
      } else {
        keyModalModeStatus.textContent = '⚠️ Cuenta del anfitrión no vinculada';
        keyModalModeDesc.textContent = 'El anfitrión aún no ha iniciado sesión en Claude Code. Para vincularla: 1) En la consola del servidor ejecuta "pnpm auth:login", o 2) Añade ANTHROPIC_API_KEY en el archivo .env. También puedes ingresar una clave personal aquí abajo.';
      }
    }
  }
}

function closeKeyModal() {
  if (keyModal) keyModal.style.display = 'none';
}

function toggleKeyVisibility() {
  if (!clientApiKeyInput || !btnToggleKeyVis) return;
  if (clientApiKeyInput.type === 'password') {
    clientApiKeyInput.type = 'text';
    btnToggleKeyVis.innerHTML = SVG_EYE_OFF;
  } else {
    clientApiKeyInput.type = 'password';
    btnToggleKeyVis.innerHTML = SVG_EYE;
  }
}

async function handleValidateKey() {
  const inputKey = clientApiKeyInput.value.trim();
  if (!inputKey) {
    keyValidationStatus.style.display = 'flex';
    keyValidationStatus.className = 'key-status-box error';
    keyValidationStatus.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg> <span>Por favor escribe una clave antes de comprobar.</span>`;
    return;
  }

  keyValidationStatus.style.display = 'flex';
  keyValidationStatus.className = 'key-status-box checking';
  keyValidationStatus.innerHTML = `<svg class="spin-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><path d="M21 12a9 9 0 1 1-6.219-8.56"></path></svg> <span>Comprobando clave con Anthropic...</span>`;

  try {
    const res = await authFetch('/api/auth/validate-key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: inputKey })
    });
    const result = await res.json();
    if (result.valid) {
      keyValidationStatus.className = 'key-status-box success';
      keyValidationStatus.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><polyline points="20 6 9 17 4 12"></polyline></svg> <span>Clave válida y confirmada por Anthropic.</span>`;
    } else {
      keyValidationStatus.className = 'key-status-box error';
      keyValidationStatus.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg> <span>${escapeHtml(result.message || 'Clave no reconocida por Anthropic')}</span>`;
    }
  } catch (err) {
    keyValidationStatus.className = 'key-status-box error';
    keyValidationStatus.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg> <span>Error al comunicarse con el servidor.</span>`;
  }
}

function handleSaveKey() {
  const inputKey = clientApiKeyInput.value.trim();
  if (!inputKey && appMode === 'Client') {
    keyValidationStatus.style.display = 'flex';
    keyValidationStatus.className = 'key-status-box error';
    keyValidationStatus.textContent = 'En Modo Cliente es obligatorio ingresar una clave de Claude.';
    return;
  }

  clientApiKey = inputKey;
  if (clientApiKey) {
    localStorage.setItem('bluechat_client_key', clientApiKey);
  } else {
    localStorage.removeItem('bluechat_client_key');
  }

  updateModeUI();
  closeKeyModal();
}

function handleDeleteKey() {
  clientApiKey = '';
  localStorage.removeItem('bluechat_client_key');
  if (clientApiKeyInput) clientApiKeyInput.value = '';
  if (btnDeleteKey) btnDeleteKey.style.display = 'none';
  if (keyValidationStatus) {
    keyValidationStatus.style.display = 'flex';
    keyValidationStatus.className = 'key-status-box error';
    keyValidationStatus.textContent = 'Clave eliminada de este navegador.';
  }
  updateModeUI();
}

// ==========================================================================
// 9. Mobile Sidebar Controls & Event Listeners
// ==========================================================================
function openMobileSidebar() {
  sidebar.classList.add('open');
  sidebarBackdrop.classList.add('active');
}

function closeMobileSidebar() {
  sidebar.classList.remove('open');
  sidebarBackdrop.classList.remove('active');
}

// ==========================================================================
// 9. Slash Commands Popover UI & Autocomplete
// ==========================================================================
function renderSlashPopup(matches) {
  currentSlashMatches = matches;
  if (!matches || matches.length === 0) {
    hideSlashPopup();
    return;
  }

  slashPopupList.innerHTML = '';
  matches.forEach((cmd, idx) => {
    const item = document.createElement('div');
    item.className = 'slash-item' + (idx === highlightedSlashIndex ? ' selected' : '');
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', idx === highlightedSlashIndex ? 'true' : 'false');
    item.setAttribute('data-index', idx);

    item.innerHTML = `
      <div class="slash-item-left">
        <span class="slash-cmd-name">${escapeHtml(cmd.name)}</span>
        ${cmd.hint ? `<span class="slash-cmd-hint" style="color:var(--text-subtle);font-size:0.75rem;margin-left:4px;">${escapeHtml(cmd.hint)}</span>` : ''}
        <span class="slash-cmd-desc" style="margin-left:8px;color:var(--text-muted);font-size:0.8rem;">${escapeHtml(cmd.desc)}</span>
      </div>
      <span class="slash-cmd-badge">${escapeHtml(cmd.badge)}</span>
    `;

    item.addEventListener('mouseenter', () => {
      highlightedSlashIndex = idx;
      updateSlashHighlight();
    });

    item.addEventListener('click', (e) => {
      e.stopPropagation();
      executeSlashCommand(cmd);
    });

    slashPopupList.appendChild(item);
  });

  slashPopup.style.display = 'block';
}

function updateSlashHighlight() {
  const items = slashPopupList.querySelectorAll('.slash-item');
  items.forEach((it, idx) => {
    const isSel = idx === highlightedSlashIndex;
    it.classList.toggle('selected', isSel);
    it.setAttribute('aria-selected', isSel ? 'true' : 'false');
    if (isSel) {
      it.scrollIntoView({ block: 'nearest' });
    }
  });
}

function hideSlashPopup() {
  if (slashPopup) slashPopup.style.display = 'none';
  highlightedSlashIndex = -1;
  currentSlashMatches = [];
}

function executeSlashCommand(cmd, customArg) {
  hideSlashPopup();
  promptInput.value = '';
  adjustTextareaHeight();
  appendUserMsg(cmd.name + (customArg ? ' ' + customArg : ''));
  cmd.action(customArg || '');
}

function handlePromptInputSlash() {
  const val = promptInput.value;
  if (!val.startsWith('/')) {
    hideSlashPopup();
    return;
  }

  if (val.includes(' ')) {
    hideSlashPopup();
    return;
  }

  const query = val.slice(1).toLowerCase();
  const matches = SLASH_COMMANDS.filter(cmd => {
    const nameWithoutSlash = cmd.name.slice(1).toLowerCase();
    return nameWithoutSlash.startsWith(query) || cmd.desc.toLowerCase().includes(query) || cmd.badge.toLowerCase().includes(query);
  });

  if (matches.length > 0) {
    highlightedSlashIndex = 0;
    renderSlashPopup(matches);
  } else {
    hideSlashPopup();
  }
}

// ==========================================================================
// 10. Gestión Dinámica de Modelos
// ==========================================================================

// Elegir con qué CLI se usa Gemini (solo si el servidor tiene los dos)
const GEMINI_BACKEND_LABELS = { antigravity: 'Antigravity', gemini: 'Gemini CLI' };


async function setGeminiBackend(backend) {
  try {
    const res = await authFetch('/api/providers/gemini-backend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ backend })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'No se pudo cambiar');
    providersStatus = data.providers;
    geminiAuthUI.syncFromStatus();
    applyModelsList(data.models, data.defaultModel);
    showToast(`Gemini ahora usa ${GEMINI_BACKEND_LABELS[backend] || backend}`);
  } catch (err) {
    showToast(`Gemini: ${err.message}`);
  }
}


function shortModelName(name) {
  return String(name || '').replace(/^Claude\s+/i, '');
}

// Niveles de esfuerzo que admite un modelo, según las capacidades que publica la API
function effortLevelsFor(modelId) {
  const info = availableModelsList.find(m => m.id === modelId);
  if (info && Array.isArray(info.effortLevels)) return info.effortLevels;
  // Modelos añadidos a mano (sin datos de la API): Haiku no admite esfuerzo
  return /haiku/i.test(String(modelId || '')) ? [] : ['low', 'medium', 'high', 'xhigh', 'max'];
}

function modelSupportsEffort(modelId) {
  return effortLevelsFor(modelId).length > 0;
}

// Esfuerzo que se enviará realmente con el modelo actual (null = el predeterminado del modelo)
function effectiveEffort() {
  if (selectedEffort === 'auto') return null;
  return effortLevelsFor(selectedModel).includes(selectedEffort) ? selectedEffort : null;
}

// ¿Se está usando una suscripción (Pro/Max) en lugar de una clave de API?
// Con suscripción no se cobra por tokens: los importes en dólares serían solo una referencia.
function isSubscriptionBilling() {
  if (clientApiKey) return false;
  return !!(serverAuthInfo && serverAuthInfo.loggedIn && serverAuthInfo.authMethod === 'claude.ai');
}

function planLabel() {
  const plan = serverAuthInfo && serverAuthInfo.subscriptionType;
  return plan ? plan.charAt(0).toUpperCase() + plan.slice(1).toLowerCase() : 'tu plan';
}

// Multiplicador de gasto respecto al modelo más barato (por precio de salida)
function costMultiplier(model) {
  if (!model || !model.pricing) return null;
  const outputs = availableModelsList.map(m => m.pricing && m.pricing.output).filter(v => v > 0);
  if (outputs.length === 0) return null;
  const ratio = model.pricing.output / Math.min(...outputs);
  return Number.isInteger(ratio) ? `×${ratio}` : `×${ratio.toFixed(1).replace(/\.0$/, '')}`;
}

function formatPrice(value) {
  return `$${Number.isInteger(value) ? value : value.toFixed(2).replace(/0$/, '')}`;
}

function formatUsd(value) {
  if (!value) return '$0';
  if (value < 0.01) return `$${value.toFixed(4)}`;
  if (value < 1) return `$${value.toFixed(3)}`;
  return `$${value.toFixed(2)}`;
}

function formatTokens(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}k`;
  return String(n);
}

// Coste de una respuesta, debajo del mensaje
function appendCostFooter(row, cost) {
  if (!row || !cost || row.querySelector('.msg-cost')) return;
  const entries = Object.entries(cost.byModel || {});
  const tokens = entries.reduce((s, [, u]) => s + u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens, 0);
  const detail = entries
    .map(([id, u]) => `${shortModelName(getModelInfo(id).name || id)}: ${formatUsd(u.costUSD)} (${formatTokens(u.outputTokens)} de salida)`)
    .join('\n');
  const footer = document.createElement('div');
  footer.className = 'msg-cost';
  if (isSubscriptionBilling()) {
    footer.title = `Usa tu suscripción ${planLabel()}: no se cobra por tokens.\n${detail}\n(Importe solo orientativo: lo que costaría en la API)`;
    footer.textContent = `${formatTokens(tokens)} tokens`;
  } else {
    footer.title = `${detail}\nCalculado por Claude Code a precio de tarifa de la API`;
    footer.textContent = `${formatUsd(cost.totalCostUSD)} · ${formatTokens(tokens)} tokens`;
  }
  row.appendChild(footer);
}

function updateModelTrigger() {
  const info = getModelInfo(selectedModel);
  if (currentModelName) currentModelName.textContent = shortModelName(info.name || selectedModel);
  // Icono del proveedor del modelo elegido (Claude, ChatGPT, Gemini…)
  const modelIcon = document.getElementById('current-model-icon');
  if (modelIcon) {
    const provider = info?.provider || 'claude';
    const icon = { claude: 'claude', codex: 'openai', gemini: 'gemini', ollama: 'dino' }[provider] || 'dino';
    modelIcon.querySelector('use')?.setAttribute('href', `#i-${icon}`);
    btnModelTrigger?.setAttribute('data-provider', provider);
  }
  if (currentModelTag) {
    currentModelTag.textContent = modelSupportsEffort(selectedModel) ? effortLabel(effectiveEffort() || 'auto') : '';
  }
}


function setModel(modelId) {
  selectedModel = modelId;
  writePref('bluechat_model', modelId);
  updateModelTrigger();
}

function openCustomModelModal() {
  closeAllDropdowns();
  if (!customModelModal) return;
  customModelModal.style.display = 'flex';
  if (customModelIdInput) customModelIdInput.value = '';
  if (customModelNameInput) customModelNameInput.value = '';
  if (customModelTagInput) customModelTagInput.value = '';
  if (customModelDescInput) customModelDescInput.value = '';
  if (customModelStatus) {
    customModelStatus.style.display = 'none';
    customModelStatus.className = 'key-status-box';
    customModelStatus.textContent = '';
  }
}

function closeCustomModelModal() {
  if (customModelModal) customModelModal.style.display = 'none';
}

async function handleSaveCustomModel() {
  const id = customModelIdInput.value.trim();
  const name = customModelNameInput.value.trim() || id;
  const tag = customModelTagInput.value.trim() || 'Custom';
  const desc = customModelDescInput.value.trim() || 'Modelo personalizado';

  if (!id) {
    customModelStatus.style.display = 'flex';
    customModelStatus.className = 'key-status-box error';
    customModelStatus.textContent = 'El ID del modelo es obligatorio (ej. claude-opus-5-5).';
    return;
  }

  try {
    customModelStatus.style.display = 'flex';
    customModelStatus.className = 'key-status-box checking';
    customModelStatus.textContent = 'Guardando modelo...';

    const res = await authFetch('/api/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, name, tag, desc })
    });
    const data = await res.json();
    if (data.success) {
      customModelStatus.className = 'key-status-box success';
      customModelStatus.textContent = 'Modelo guardado correctamente.';
      setModel(id, name, tag);
      await loadModels();
      showToast(`Modelo ${name} añadido`);
      setTimeout(closeCustomModelModal, 400);
    } else {
      customModelStatus.className = 'key-status-box error';
      customModelStatus.textContent = data.error || data.message || 'Error guardando modelo.';
    }
  } catch (err) {
    customModelStatus.className = 'key-status-box error';
    customModelStatus.textContent = 'Error de conexión: ' + err.message;
  }
}

async function deleteCustomModel(id) {
  if (!await bcDialog({ title: 'Eliminar modelo', message: `Se quitará ${id} de tu lista de modelos.`, confirmText: 'Eliminar', danger: true, icon: 'trash' })) return;
  try {
    const res = await authFetch(`/api/models/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    });
    const data = await res.json();
    if (data.success) {
      if (selectedModel === id) {
        selectedModel = DEFAULT_MODEL_ID;
        localStorage.setItem('bluechat_model', selectedModel);
      }
      await loadModels();
      showToast('Modelo eliminado');
    }
  } catch (err) {
    showToast('Error eliminando modelo: ' + err.message);
  }
}

async function handleSyncModels() {
  try {
    const res = await authFetch('/api/models/sync?catalogs=1', { method: 'POST' });
    const data = await res.json();
    if (data.success) {
      applyModelsList(data.models, data.defaultModel);
      const removedTxt = data.removedCount ? `, ${data.removedCount} antiguos eliminados` : '';
      showToast(`Modelos sincronizados (${data.models.length} disponibles${removedTxt})`);
    } else {
      showToast(data.message || 'Error sincronizando modelos');
    }
  } catch (err) {
    showToast('Error sincronizando con Anthropic: ' + err.message);
  } finally {
    closeAllDropdowns();
  }
}

// ==========================================================================
// 11. Listeners y Dropdown Handlers
// ==========================================================================
function setupEventListeners() {
  btnSend.addEventListener('click', () => sendPrompt());
  btnStop.addEventListener('click', cancelActiveTask);
  setupAttachments();

  promptInput.addEventListener('keydown', (e) => {
    if (slashPopup && slashPopup.style.display === 'block') {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (currentSlashMatches.length > 0) {
          highlightedSlashIndex = (highlightedSlashIndex + 1) % currentSlashMatches.length;
          updateSlashHighlight();
        }
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (currentSlashMatches.length > 0) {
          highlightedSlashIndex = (highlightedSlashIndex - 1 + currentSlashMatches.length) % currentSlashMatches.length;
          updateSlashHighlight();
        }
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        if (highlightedSlashIndex >= 0 && highlightedSlashIndex < currentSlashMatches.length) {
          const cmd = currentSlashMatches[highlightedSlashIndex];
          promptInput.value = cmd.name + (cmd.hint ? ' ' : '');
          hideSlashPopup();
          adjustTextareaHeight();
        }
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (highlightedSlashIndex >= 0 && highlightedSlashIndex < currentSlashMatches.length) {
          const cmd = currentSlashMatches[highlightedSlashIndex];
          executeSlashCommand(cmd);
          return;
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        hideSlashPopup();
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendPrompt();
    }
  });

  promptInput.addEventListener('input', () => {
    adjustTextareaHeight();
    handlePromptInputSlash();
  });

  // New Chat
  btnNewChat.addEventListener('click', newChat);

  // Mobile sidebar
  btnHamburger.addEventListener('click', () => {
    if (mobileQuery.matches) openMobileSidebar();
    else setSidebarCollapsed(false);
  });
  sidebarBackdrop.addEventListener('click', closeMobileSidebar);

  // Workspace modal
  btnOpenWorkspace.addEventListener('click', openWorkspaceModal);
  btnChangeWs.addEventListener('click', openWorkspaceModal);
  btnCloseModal.addEventListener('click', closeWorkspaceModal);
  btnCancelWorkspace.addEventListener('click', closeWorkspaceModal);
  btnSelectWorkspace.addEventListener('click', saveSelectedWorkspace);

  btnDirGo.addEventListener('click', () => {
    const target = customDirInput.value.trim();
    if (target) loadDirectory(target);
  });
  btnCreateFolder.addEventListener('click', createNewFolder);

  // Modo & Key modal listeners
  if (btnModeIndicator) btnModeIndicator.addEventListener('click', openKeyModal);
  if (btnSidebarKey) btnSidebarKey.addEventListener('click', openKeyModal);
  if (btnCloseKeyModal) btnCloseKeyModal.addEventListener('click', closeKeyModal);
  if (btnCancelKeyModal) btnCancelKeyModal.addEventListener('click', closeKeyModal);
  if (btnSaveKeyModal) btnSaveKeyModal.addEventListener('click', handleSaveKey);
  if (btnDeleteKey) btnDeleteKey.addEventListener('click', handleDeleteKey);
  if (btnTestKey) btnTestKey.addEventListener('click', handleValidateKey);
  if (btnToggleKeyVis) btnToggleKeyVis.addEventListener('click', toggleKeyVisibility);

  // Custom Model Modal listeners
  if (btnCloseCustomModelModal) btnCloseCustomModelModal.addEventListener('click', closeCustomModelModal);
  if (btnCancelCustomModelModal) btnCancelCustomModelModal.addEventListener('click', closeCustomModelModal);
  if (btnSaveCustomModel) btnSaveCustomModel.addEventListener('click', handleSaveCustomModel);

  // Custom Dropdowns (Model & Execution Mode)
  setupDropdowns();
}

function initModelAndMode() {
  const rawModel = sanitizeStoredModel(localStorage.getItem('bluechat_model'));
  const modelInfo = getModelInfo(rawModel);
  setModel(modelInfo.id, modelInfo.name, modelInfo.tag);
  updateModelTrigger();

  let savedMode = localStorage.getItem('bluechat_mode') || 'auto';
  if (savedMode === 'acceptEdits') {
    savedMode = 'auto';
    localStorage.setItem('bluechat_mode', savedMode);
  }
  const modeInfo = EXECUTION_MODES[savedMode] || EXECUTION_MODES['auto'];
  setPermissionMode(savedMode, modeInfo.icon, modeInfo.label);
  applyAllowedModes();
}

// Mostrar solo los modos que el admin ha concedido a este usuario
function applyAllowedModes() {
  const allowed = currentUser?.allowedModes;
  if (!Array.isArray(allowed) || allowed.length === 0) return;
  const current = permissionMode ? permissionMode.value : null;
  if (!allowed.includes(current)) {
    const fallback = allowed[0];
    setPermissionMode(fallback, null, EXECUTION_MODES[fallback]?.label);
  }
}

function setPermissionMode(modeValue, modeIcon, modeLabel) {
  localStorage.setItem('bluechat_mode', modeValue);
  if (permissionMode) permissionMode.value = modeValue;
  const info = EXECUTION_MODES[modeValue] || { icon: modeIcon || '', label: modeLabel || modeValue };
  if (currentModeIcon) currentModeIcon.innerHTML = info.icon;
  if (currentModeLabel) currentModeLabel.textContent = info.label;
}

function closeAllDropdowns() {
  document.querySelectorAll('.custom-dropdown.open').forEach(dd => {
    dd.classList.remove('open');
    dd.querySelector('[aria-expanded]')?.setAttribute('aria-expanded', 'false');
  });
}

function setupDropdowns() {
  if (btnModelTrigger) {
    btnModelTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      openModelPicker();
    });
  }

  document.addEventListener('click', (e) => {
    closeAllDropdowns();
    if (!e.target.closest('#slash-popup') && !e.target.closest('#prompt-input')) {
      hideSlashPopup();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeAllDropdowns();
      hideSlashPopup();
    }
  });
}

// ==========================================================================
// Selector de modelos (estilo T3 Code): proveedores a la izquierda, buscador y
// lista en el centro, razonamiento a la derecha. Favoritos con estrella y Ctrl 1…9.
// En móvil se abre como hoja inferior.
// ==========================================================================
const MP_FAV_KEY = 'bluechat_fav_models';
const MP_TAB_KEY = 'bluechat_model_tab';
const MP_PROVIDERS = [
  { id: 'codex', label: 'ChatGPT', icon: 'openai' },
  { id: 'claude', label: 'Claude', icon: 'claude' },
  { id: 'gemini', label: 'Gemini', icon: 'gemini' },
  { id: 'ollama', label: 'Local', icon: 'dino' },
  { id: 'other', label: 'Otros', icon: 'dino' }
];
const MP_STAR = '<svg viewBox="0 0 24 24" class="mp2-star-ic"><path d="M12 3.6l2.5 5.2 5.7.8-4.1 4 1 5.7L12 16.6l-5.1 2.7 1-5.7-4.1-4 5.7-.8z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>';
let mpOpen = null;

function mpProviderOf(m) {
  const p = m.provider || 'claude';
  return MP_PROVIDERS.some(x => x.id === p) ? p : 'other';
}
function mpConnected(provider) {
  if (provider === 'claude' || provider === 'ollama' || provider === 'other') return true;
  if (provider === 'codex' && providersStatus.codex?.reconnectRequired) return false;
  return !!providersStatus?.[provider]?.loggedIn;
}
function mpFavorites() {
  const list = readJsonPref(MP_FAV_KEY);
  return Array.isArray(list) ? list.filter(id => availableModelsList.some(m => m.id === id)) : [];
}
function mpToggleFavorite(id) {
  const list = mpFavorites();
  const i = list.indexOf(id);
  if (i >= 0) list.splice(i, 1); else list.push(id);
  writePref(MP_FAV_KEY, JSON.stringify(list.slice(0, 20)));
}
function mpIcon(id) {
  return `<svg class="mp2-pic"><use href="#i-${id}"/></svg>`;
}
function mpChoose(m) {
  const provider = mpProviderOf(m);
  if (!mpConnected(provider)) {
    showToast(`Conecta ${MP_PROVIDERS.find(p => p.id === provider)?.label || provider} para usar ${shortModelName(m.name)}`);
    return false;
  }
  setModel(m.id, m.name, m.tag);
  return true;
}

// Mientras el selector está abierto el resto de la app no es operable ni aparece en el árbol de accesibilidad
function mpSetBackgroundInert(on) {
  const app = document.getElementById('main-app');
  if (app) app.inert = on;
}

// restoreFocus: solo cuando el cierre viene de una acción del usuario dentro del selector (Esc, Listo,
// elegir con Intro, tocar fuera, arrastrar la hoja). Al cambiar el ancho de la ventana, con Ctrl+1…9
// mientras se escribe o al abrir 'Añadir modelo' no se toca el foco: lo gestiona quien lo provoca.
function closeModelPicker({ restoreFocus = false } = {}) {
  if (!mpOpen) return;
  const active = document.activeElement;
  const focusWasInside = !active || active === document.body || mpOpen.contains(active);
  mpOpen._cleanup?.();
  mpOpen.remove();
  mpOpen = null;
  mpSetBackgroundInert(false);
  btnModelTrigger?.setAttribute('aria-expanded', 'false');
  // En móvil sin abrir el teclado (el botón no es un campo de texto)
  if (restoreFocus && focusWasInside) btnModelTrigger?.focus({ preventScroll: true });
}

function openModelPicker() {
  closeAllDropdowns();
  if (mpOpen) { closeModelPicker({ restoreFocus: true }); return; }
  if (mobileQuery.matches) document.activeElement?.blur?.();
  mpLastWidth = innerWidth;
  const providers = MP_PROVIDERS.filter(p => availableModelsList.some(m => mpProviderOf(m) === p.id));
  const favs = mpFavorites();
  let tab = readPref(MP_TAB_KEY, '') || (favs.length ? 'fav' : mpProviderOf(getModelInfo(selectedModel) || {}));
  if (tab !== 'fav' && !providers.some(p => p.id === tab)) tab = 'fav';
  let active = -1;

  const root = document.createElement('div');
  root.className = 'mp2-layer';
  root.innerHTML = `
    <div class="mp2" role="dialog" aria-modal="true" aria-label="Elegir modelo" tabindex="-1">
      <div class="mp2-grip" aria-hidden="true" title="Arrastra hacia abajo para cerrar"></div>
      <nav class="mp2-rail" aria-label="Proveedores"></nav>
      <div class="mp2-main">
        <label class="mp2-search"><svg><use href="#i-search"/></svg><input type="text" role="combobox" aria-expanded="true" aria-controls="mp2-list" aria-autocomplete="list" aria-haspopup="listbox" aria-describedby="mp2-hint" placeholder="Buscar modelos…" aria-label="Buscar modelos" autocomplete="off"></label>
        <span class="sr-only" id="mp2-hint">Flechas arriba y abajo para moverte por la lista, Intro para elegir, Mayús más Intro para marcar o quitar favorito.</span>
        <div class="mp2-engine" hidden></div>
        <div class="mp2-list" id="mp2-list" role="listbox" aria-label="Modelos"></div>
      </div>
      <aside class="mp2-effort"></aside>
      <footer class="mp2-foot${isAdminUser() ? '' : ' no-admin'}">
        ${isAdminUser() ? `<button type="button" class="mp2-link" data-act="add"><svg><use href="#i-plus"/></svg>Añadir modelo</button>
        <button type="button" class="mp2-link" data-act="sync"><svg><use href="#i-refresh"/></svg>Sincronizar</button>` : ''}
        <button type="button" class="mp2-done" data-act="done">Listo</button>
      </footer>
    </div>`;
  const panel = root.querySelector('.mp2');
  const rail = root.querySelector('.mp2-rail');
  const search = root.querySelector('input');
  const list = root.querySelector('.mp2-list');
  const engine = root.querySelector('.mp2-engine');
  const effort = root.querySelector('.mp2-effort');

  const visible = () => {
    const q = search.value.trim().toLowerCase();
    if (q) return availableModelsList.filter(m => `${m.name} ${m.id} ${mpProviderOf(m)}`.toLowerCase().includes(q));
    if (tab === 'fav') return mpFavorites().map(id => availableModelsList.find(m => m.id === id)).filter(Boolean);
    return availableModelsList.filter(m => mpProviderOf(m) === tab && !(m.legacy && m.id !== selectedModel));
  };

  const drawRail = () => {
    const searching = !!search.value.trim();
    rail.innerHTML = [`<button type="button" class="mp2-tab${tab === 'fav' && !searching ? ' on' : ''}" data-tab="fav" title="Favoritos" aria-label="Favoritos" aria-pressed="${tab === 'fav' && !searching}">${MP_STAR}</button>`,
      ...providers.map(p => `<button type="button" class="mp2-tab${tab === p.id && !searching ? ' on' : ''}${mpConnected(p.id) ? '' : ' off'}" data-tab="${p.id}" title="${escapeHtml(p.label)}${mpConnected(p.id) ? '' : ' · sin conectar'}" aria-label="${escapeHtml(p.label)}${mpConnected(p.id) ? '' : ' (sin conectar)'}" aria-pressed="${tab === p.id && !searching}">${mpIcon(p.icon)}</button>`)].join('');
  };

  const drawEngine = () => {
    const status = providersStatus?.gemini;
    const hasBackends = Array.isArray(status?.backends) && status.backends.length > 1;
    const showAccount = status?.backend !== 'antigravity' && (status?.account || status?.needsReauth);
    const show = tab === 'gemini' && !search.value.trim() && (hasBackends || showAccount);
    engine.hidden = !show;
    if (!show) return;
    const parts = [];
    if (hasBackends) {
      parts.push(`<span>Motor</span>${status.backends.map(b => `<button type="button" class="mp2-seg${status.backend === b ? ' on' : ''}" data-backend="${b}" aria-pressed="${status.backend === b}">${escapeHtml(GEMINI_BACKEND_LABELS[b] || b)}</button>`).join('')}`);
    }
    if (showAccount) {
      const label = status.needsReauth ? 'Sesión caducada' : status.account;
      parts.push(`<span class="mp2-gemini-account${status.needsReauth ? ' is-warn' : ''}" title="${escapeHtml(status.notice || label)}">${escapeHtml(label)}</span>`);
    }
    engine.innerHTML = parts.join('');
  };

  const drawList = () => {
    const models = visible();
    const fav = mpFavorites();
    if (!models.length) {
      list.innerHTML = `<div class="mp2-empty" role="status">${search.value.trim() ? 'Ningún modelo coincide' : tab === 'fav' ? 'Marca modelos con la estrella para tenerlos aquí (y elegirlos con Ctrl+1…9)' : 'No hay modelos'}</div>`;
      search.removeAttribute('aria-activedescendant');
      return;
    }
    if (active >= models.length) active = models.length - 1;
    list.innerHTML = models.map((m, i) => {
      const provider = mpProviderOf(m);
      const prov = MP_PROVIDERS.find(p => p.id === provider);
      const fi = fav.indexOf(m.id);
      const on = mpConnected(provider);
      const sel = m.id === selectedModel;
      const sub = m.tag && provider === 'other' ? `<span class="mp2-tag">${escapeHtml(m.tag)}</span>` : '';
      return `<div class="mp2-row${sel ? ' selected' : ''}${i === active ? ' active' : ''}${on ? '' : ' off'}" id="mp2-opt-${i}" role="option" aria-selected="${sel}" data-id="${escapeHtml(m.id)}">
        ${mpIcon(prov.icon)}
        <span class="mp2-name">${escapeHtml(shortModelName(m.name))}</span>${sub}
        ${on ? '' : '<span class="mp2-warn">sin conectar</span>'}
        ${fi >= 0 ? '<span class="sr-only">, favorito</span>' : ''}
        ${sel ? '<svg class="mp2-check" aria-hidden="true"><use href="#i-check"/></svg>' : ''}
        <span class="mp2-grow"></span>
        ${fi >= 0 && fi < 9 ? `<kbd class="mp2-kbd" aria-hidden="true">Ctrl+${fi + 1}</kbd>` : ''}
        <span class="mp2-fav${fi >= 0 ? ' on' : ''}" data-fav="${escapeHtml(m.id)}" aria-hidden="true" title="${fi >= 0 ? 'Quitar de favoritos' : 'Añadir a favoritos'}">${MP_STAR}</span>
      </div>`;
    }).join('');
    if (active >= 0) search.setAttribute('aria-activedescendant', `mp2-opt-${active}`);
    else search.removeAttribute('aria-activedescendant');
  };

  const drawEffort = () => {
    const levels = effortLevelsFor(selectedModel);
    const info = getModelInfo(selectedModel) || {};
    if (!levels.length) {
      effort.innerHTML = `<div class="mp2-group" role="group" aria-labelledby="mp2-eff-label"><div class="mp2-eff-head"><span id="mp2-eff-label">Razonamiento</span><span class="mp2-eff-model">${escapeHtml(shortModelName(info.name || selectedModel))}</span></div><div class="mp2-opts"><div class="mp2-empty">No admite niveles</div></div></div>`;
      return;
    }
    const current = effectiveEffort() || 'auto';
    effort.innerHTML = `<div class="mp2-group" role="group" aria-labelledby="mp2-eff-label"><div class="mp2-eff-head"><span id="mp2-eff-label">Razonamiento</span><span class="mp2-eff-model">${escapeHtml(shortModelName(info.name || selectedModel))}</span></div><div class="mp2-opts">` +
      EFFORT_OPTIONS.filter(o => o.value === 'auto' || levels.includes(o.value)).map(o =>
        `<button type="button" class="mp2-eff${o.value === current ? ' on' : ''}" data-effort="${o.value}" title="${escapeHtml(o.desc)}" aria-pressed="${o.value === current}"><span>${o.label}</span>${o.value === current ? '<svg class="mp2-check" aria-hidden="true"><use href="#i-check"/></svg>' : ''}</button>`).join('') + '</div></div>';
  };

  // Modo de ejecución, junto al razonamiento: todo se elige desde el mismo selector
  const drawMode = () => {
    const allowed = currentUser?.allowedModes;
    const current = permissionMode ? permissionMode.value : 'auto';
    const modes = ['auto', 'acceptEdits', 'manual', 'plan'].filter(v => !Array.isArray(allowed) || !allowed.length || allowed.includes(v));
    const desc = { auto: 'De principio a fin, sin preguntar', acceptEdits: 'Edita solo; pide permiso para comandos', manual: 'Confirma cada acción', plan: 'Propone un plan antes de tocar nada' };
    effort.insertAdjacentHTML('beforeend', `<div class="mp2-group mp2-mode-group" role="group" aria-labelledby="mp2-mode-label"><div class="mp2-eff-head mp2-mode-head"><span id="mp2-mode-label">Modo</span></div><div class="mp2-opts">` + modes.map(v => {
      const info = EXECUTION_MODES[v];
      return `<button type="button" class="mp2-eff mp2-mode${v === current ? ' on' : ''}" data-mode="${v}" title="${escapeHtml(desc[v])}" aria-pressed="${v === current}"><span class="mp2-mode-ic" aria-hidden="true">${info.icon}</span><span>${escapeHtml(info.label)}</span>${v === current ? '<svg class="mp2-check" aria-hidden="true"><use href="#i-check"/></svg>' : ''}</button>`;
    }).join('') + '</div></div>');
  };

  // En móvil las filas Razonamiento/Modo se desplazan: el chip activo siempre a la vista
  const showActiveChips = () => effort.querySelectorAll('.mp2-opts').forEach(o => {
    const on = o.querySelector('.on');
    if (on) o.scrollLeft = Math.max(0, on.offsetLeft - o.offsetLeft - 8);
  });
  const draw = () => { drawRail(); drawEngine(); drawList(); drawEffort(); drawMode(); place(); showActiveChips(); };

  const place = () => {
    if (mobileQuery.matches) { panel.style.left = panel.style.top = ''; return; }
    const a = btnModelTrigger.getBoundingClientRect();
    const r = panel.getBoundingClientRect();
    const left = Math.max(8, Math.min(a.right - r.width, innerWidth - r.width - 8));
    let top = a.top - r.height - 8;
    if (top < 8) top = Math.min(a.bottom + 8, innerHeight - r.height - 8);
    panel.style.left = `${left}px`;
    panel.style.top = `${Math.max(8, top)}px`;
  };

  // Al repintar se destruye el control que tenía el foco: sin esto el foco caería en <body> y Tab/Esc
  // dejarían de actuar sobre el panel. Se devuelve al mismo control (o al panel/búsqueda si ya no existe).
  const keepFocusInside = (t) => {
    if (mpOpen !== root || panel.contains(document.activeElement)) return;
    const key = ['tab', 'fav', 'effort', 'mode', 'backend'].find(k => t.dataset[k] !== undefined);
    const sel = key ? `[data-${key}="${CSS.escape(t.dataset[key])}"]` : null;
    sel && panel.querySelector(sel)?.focus({ preventScroll: true });
    if (!panel.contains(document.activeElement)) (mobileQuery.matches ? panel : search).focus({ preventScroll: true });
  };

  root.addEventListener('click', async (e) => {
    if (e.target === root) { closeModelPicker({ restoreFocus: true }); return; }
    e.stopPropagation();
    const t = e.target.closest('[data-tab],[data-fav],[data-effort],[data-mode],[data-backend],[data-act],.mp2-row');
    if (!t) return;
    if (t.dataset.tab) { tab = t.dataset.tab; writePref(MP_TAB_KEY, tab); search.value = ''; active = -1; draw(); if (!mobileQuery.matches) search.focus(); }
    else if (t.dataset.fav) { mpToggleFavorite(t.dataset.fav); drawList(); }
    else if (t.dataset.effort) { selectedEffort = t.dataset.effort; writePref('bluechat_effort', selectedEffort); updateModelTrigger(); drawEffort(); drawMode(); showActiveChips(); }
    else if (t.dataset.mode) { setPermissionMode(t.dataset.mode, null, EXECUTION_MODES[t.dataset.mode]?.label); drawEffort(); drawMode(); showActiveChips(); }
    else if (t.dataset.backend) { if (providersStatus.gemini?.backend !== t.dataset.backend) { await setGeminiBackend(t.dataset.backend); draw(); } }
    else if (t.dataset.act === 'done') closeModelPicker({ restoreFocus: true });
    else if (t.dataset.act === 'add') { closeModelPicker(); openCustomModelModal(); }
    else if (t.dataset.act === 'sync') { closeModelPicker({ restoreFocus: true }); handleSyncModels(); }
    else if (t.classList.contains('mp2-row')) {
      const m = availableModelsList.find(x => x.id === t.dataset.id);
      // Se queda abierto para poder ajustar el razonamiento; se cierra fuera o con Esc
      if (m && mpChoose(m)) { drawList(); drawEffort(); drawMode(); }
    }
    keepFocusInside(t);
  });
  search.addEventListener('input', () => { active = search.value.trim() ? 0 : -1; drawRail(); drawEngine(); drawList(); });
  search.addEventListener('keydown', (e) => {
    const rows = visible();
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(rows.length - 1, active + 1); drawList(); list.querySelector('.mp2-row.active')?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); drawList(); list.querySelector('.mp2-row.active')?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault();
      const m = rows[active >= 0 ? active : 0];
      if (m) { mpToggleFavorite(m.id); drawList(); }
    }
    else if (e.key === 'Enter') { e.preventDefault(); const m = rows[active >= 0 ? active : 0]; if (m && mpChoose(m)) closeModelPicker({ restoreFocus: true }); }
    else if (e.key === 'Escape') { e.preventDefault(); closeModelPicker({ restoreFocus: true }); }
  });

  // Trampa de foco: Tab no sale del panel; Esc cierra desde cualquier control
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); closeModelPicker({ restoreFocus: true }); return; }
    if (e.key !== 'Tab') return;
    const f = [...panel.querySelectorAll('button, input, [tabindex]:not([tabindex="-1"])')].filter(el => !el.disabled && el.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === panel)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  // Móvil: con el teclado virtual abierto la hoja se queda dentro del área visible (arriba del teclado y
  // sin pasar de su alto), así Razonamiento, Modo y Listo siguen al alcance. En iOS el teclado no
  // redimensiona la página, por eso se calcula desde visualViewport.
  const vv = window.visualViewport;
  const fitSheet = () => {
    if (!vv || !mobileQuery.matches) {
      panel.style.removeProperty('--mp-kb');
      panel.style.removeProperty('--mp-vvh');
      panel.classList.remove('kb-open');
      return;
    }
    const kb = Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop));
    panel.style.setProperty('--mp-kb', `${kb}px`);
    panel.style.setProperty('--mp-vvh', `${Math.round(vv.height)}px`);
    panel.classList.toggle('kb-open', kb > 40);
  };
  vv?.addEventListener('resize', fitSheet);
  vv?.addEventListener('scroll', fitSheet);
  root._cleanup = () => {
    vv?.removeEventListener('resize', fitSheet);
    vv?.removeEventListener('scroll', fitSheet);
  };
  fitSheet();

  // Arrastrar el asa hacia abajo cierra la hoja; si no llega al umbral, vuelve a su sitio
  const grip = root.querySelector('.mp2-grip');
  let drag = null;
  grip.addEventListener('pointerdown', (e) => {
    if (!mobileQuery.matches || e.button > 0) return;
    drag = { id: e.pointerId, y0: e.clientY, dy: 0, t0: performance.now() };
    grip.setPointerCapture(e.pointerId);
    panel.style.transition = 'none';
  });
  grip.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag.dy = Math.max(0, e.clientY - drag.y0);
    panel.style.transform = `translateY(${drag.dy}px)`;
  });
  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { dy, t0 } = drag;
    drag = null;
    const fast = dy > 30 && dy / Math.max(1, performance.now() - t0) > 0.5;
    if (e.type === 'pointerup' && (dy > panel.offsetHeight * 0.3 || fast)) { closeModelPicker({ restoreFocus: true }); return; }
    panel.style.transition = 'transform .18s ease';
    panel.style.transform = '';
  };
  grip.addEventListener('pointerup', endDrag);
  grip.addEventListener('pointercancel', endDrag);

  document.body.appendChild(root);
  mpOpen = root;
  mpSetBackgroundInert(true);
  // Si el cuadro de texto se mueve (p. ej. al pasar del inicio a la conversación), el selector lo sigue
  let lastAnchor = '';
  const follow = () => {
    if (mpOpen !== root) return;
    const a = btnModelTrigger.getBoundingClientRect();
    const key = `${a.left},${a.top}`;
    if (key !== lastAnchor) { lastAnchor = key; place(); }
    requestAnimationFrame(follow);
  };
  requestAnimationFrame(follow);
  btnModelTrigger?.setAttribute('aria-expanded', 'true');
  draw();
  // Foco inicial en el panel; en escritorio directamente en la búsqueda (en móvil abriría el teclado)
  if (!mobileQuery.matches) search.focus(); else panel.focus({ preventScroll: true });
  list.querySelector('.mp2-row.selected')?.scrollIntoView({ block: 'nearest' });
}

// Ctrl 1…9 en cualquier parte: el favorito de esa posición
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || !/^[1-9]$/.test(e.key)) return;
  const id = mpFavorites()[Number(e.key) - 1];
  const m = id && availableModelsList.find(x => x.id === id);
  if (!m) return;
  e.preventDefault();
  if (mpChoose(m)) {
    if (mpOpen) closeModelPicker();
    showToast(`Modelo: ${shortModelName(m.name)}`);
  }
});
// Solo se cierra si cambia el ancho: en móvil el teclado virtual cambia el alto
let mpLastWidth = innerWidth;
addEventListener('resize', () => {
  if (innerWidth === mpLastWidth) return;
  mpLastWidth = innerWidth;
  if (mpOpen) closeModelPicker();
});

// ==========================================================================
// 10. Interfaz: inicio/conversación, incógnito, personalización y menús
// ==========================================================================
const EFFORT_OPTIONS = [
  { value: 'auto', label: 'Auto', desc: 'El modelo decide cuánto pensar' },
  { value: 'low', label: 'Bajo', desc: 'Más rápido, para tareas sencillas' },
  { value: 'medium', label: 'Medio', desc: 'Equilibrio entre rapidez y profundidad' },
  { value: 'high', label: 'Alto', desc: 'Razona más a fondo' },
  { value: 'xhigh', label: 'Muy alto', desc: 'Para problemas complejos' },
  { value: 'max', label: 'Máximo', desc: 'Todo el razonamiento posible' }
];

const OUTPUT_STYLE_LABELS = {
  default: 'Estilo',
  Explanatory: 'Explicativo',
  Learning: 'Aprendizaje'
};

const mobileQuery = window.matchMedia('(max-width: 768px)');
const darkSchemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
let shellReady = false;

function effortLabel(value) {
  return (EFFORT_OPTIONS.find(o => o.value === value) || EFFORT_OPTIONS[0]).label;
}

function shortPathName(p) {
  const parts = String(p || '').split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(p || '');
}

// --- Inicio vs. conversación ------------------------------------------------

function syncEmptyState() {
  const empty = emptyState.style.display !== 'none';
  mainApp.classList.toggle('main-app-empty', empty);
  mainApp.classList.toggle('is-chat', !empty);
  promptInput.placeholder = empty ? (activeProjectName ? `Nuevo chat en ${activeProjectName}` : PROMPT_PLACEHOLDER) : 'Responde a Blue…';
  updateTopTitle();
}

function updateTopTitle() {
  if (!topChatTitle) return;
  if (incognitoMode) {
    topChatTitle.innerHTML = '<span class="incognito-chip"><svg><use href="#i-ghost"/></svg>Chat incógnito</span>';
    return;
  }
  const empty = emptyState.style.display !== 'none';
  const session = lastSessionsList.find(s => s.id === activeSessionId);
  topChatTitle.textContent = empty ? '' : (session ? session.title : '');
}

function updateGreeting() {
  const greeting = document.getElementById('greeting-text');
  if (!greeting) return;
  const name = identityProfile?.displayName || readPref('bluechat_display_name', '').trim();
  if (incognitoMode) {
    greeting.textContent = 'Chat incógnito';
  } else {
    greeting.textContent = currentUser?.profile?.greeting || defaultGreeting(name || currentUsername);
  }
}

/** Saludo según el día y la hora, con el nombre si lo hay. */
function defaultGreeting(name) {
  const now = new Date();
  const hour = now.getHours();
  const day = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'][now.getDay()];
  const base = hour >= 5 && hour < 12 ? `Feliz ${day}` : hour >= 12 && hour < 20 ? 'Buenas tardes' : 'Buenas noches';
  return name ? `${base}, ${name}` : base;
}

function updateUserIdentity() {
  const name = identityProfile?.displayName || readPref('bluechat_display_name', '').trim() || currentUsername || 'Usuario';
  if (userDisplayName) userDisplayName.textContent = name;
  if (userAvatarLetter) {
    const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w.charAt(0)).join('');
    const avatarUrl = identityProfile?.avatarUrl || '';
    const avatarKey = `${currentUsername}:${avatarUrl}`;
    if (userAvatarLetter.dataset.avatarKey !== avatarKey) {
      userAvatarLetter.dataset.avatarKey = avatarKey;
      userAvatarLetter.textContent = (initials || 'U').toUpperCase();
      if (avatarUrl) {
        const avatar = new Image();
        avatar.alt = '';
        avatar.referrerPolicy = 'no-referrer';
        avatar.onload = () => { if (userAvatarLetter.dataset.avatarKey === avatarKey) userAvatarLetter.replaceChildren(avatar); };
        avatar.src = avatarUrl;
      }
    } else if (!userAvatarLetter.querySelector('img')) {
      userAvatarLetter.textContent = (initials || 'U').toUpperCase();
    }
  }
  const email = document.getElementById('user-menu-email');
  if (email) email.textContent = identityProfile?.email || '';
}

async function loadGlobalProfile() {
  const username = currentUsername;
  try {
    const response = await authFetch('/api/profile');
    const data = await response.json();
    if (data.success && currentUsername === username && authToken) {
      identityProfile = data.profile;
      updateUserIdentity();
      updateGreeting();
    }
  } catch {}
}

async function loadProviderUsage(force = false) {
  const username = currentUsername;
  try {
    const response = await authFetch(`/api/usage/providers${force ? '?refresh=1' : ''}`, {
      headers: clientApiKey ? { 'x-claude-api-key': 'present' } : {}
    });
    const data = await response.json();
    if (!data.success || currentUsername !== username || !authToken) return;
    providerUsageData = data;
    renderProviderUsage();
  } catch {
    const summary = document.getElementById('provider-usage-summary');
    if (summary) summary.textContent = 'No se pudo consultar el uso por IA.';
  }
}

function renderProviderUsage() {
  const providers = providerUsageData?.providers || [];
  const chips = document.getElementById('provider-usage-chips');
  chips?.querySelectorAll('[data-provider-usage]').forEach(button => button.remove());
  for (const provider of providers.filter(provider => provider.id !== 'claude')) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chip-btn';
    button.dataset.providerUsage = provider.id;
    const icon = `<svg class="chip-icon"><use href="#i-${PROVIDER_ICONS[provider.id] || 'spark'}"/></svg>`;
    const win = provider.quota.available ? tightestWindow(provider.quota) : null;
    if (win) {
      button.className = `chip-btn plan-chip ${win.percent >= PLAN_CRITICAL_PERCENT ? 'is-full' : win.percent >= PLAN_WARN_PERCENT ? 'is-warn' : ''}`;
      button.innerHTML = `${icon}${escapeHtml(provider.name)} <span class="chip-pct">${Math.round(100 - win.percent)}%</span>`;
      button.title = `${win.key === 'session' ? 'Sesión' : 'Semana'}: ${Math.round(100 - win.percent)}% restante · ${formatPlanReset(win.resetsAt)}`;
    } else {
      // Sin fuente de cuota (Gemini) no hay porcentaje: un guion; el motivo va en el title (quota.message)
      const connected = provider.connection.loggedIn;
      button.innerHTML = `${icon}${escapeHtml(provider.name)} <span class="chip-pct">${connected ? '—' : 'sin conectar'}</span>`;
    }
    if (!win) button.title = provider.quota.message || "";
    chips?.append(button);
  }
  const summary = document.getElementById('provider-usage-summary');
  if (!summary) return;
  summary.innerHTML = providers.map(provider => {
    const usage = provider.localUsage;
    const quota = provider.quota;
    const windows = [['Sesión', quota.session], ['Semana', quota.weekly]].filter(([, value]) => value);
    const limits = quota.available ? windows.map(([label, value]) => quotaBarHtml(label, value)).join('') : `<p>${escapeHtml(quota.message)}</p>`;
    const tokens = usage.tokensAvailable ? `${formatTokens(usage.totalTokens)} tokens` : 'tokens no disponibles';
    return `<article class="provider-usage-card"><h4>${escapeHtml(provider.name)} <small>${escapeHtml(provider.cli)}</small></h4>${limits}${quota.scopeLabel ? `<p>${escapeHtml(quota.scopeLabel)}</p>` : ''}<p>Tu uso en BlueChat: ${usage.responses} ejecuciones (incluye revisiones) · ${tokens}</p>${usage.note ? `<p>${escapeHtml(usage.note)}</p>` : ''}</article>`;
  }).join('');
}

// Fila de cuota: porcentaje restante grande y barra con lo que queda (el reinicio, a la derecha)
function quotaBarHtml(label, win) {
  const left = Math.max(0, Math.min(100, Math.round(100 - win.percent)));
  const level = win.percent >= PLAN_CRITICAL_PERCENT ? ' is-full' : win.percent >= PLAN_WARN_PERCENT ? ' is-warn' : '';
  return `<div class="quota-row${level}">
    <div class="quota-head"><span class="quota-label">${escapeHtml(label)}</span><span class="quota-value"><strong>${left}%</strong> restante</span></div>
    <div class="quota-bar" role="meter" aria-label="${escapeHtml(label)}: ${left}% restante" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${left}">
      <span class="quota-fill" style="width:${left}%"></span>
      <span class="quota-reset">${escapeHtml(formatPlanReset(win.resetsAt))}</span>
    </div>
  </div>`;
}

// --- Incógnito --------------------------------------------------------------
function discardIncognitoSession({ keepalive = false } = {}) {
  if (!incognitoSessionId) return;
  const id = incognitoSessionId;
  incognitoSessionId = null;
  if (activeSessionId === id) activeSessionId = null;
  renderSecretCard();
  renderMessageQueue();
  fetch(`/api/sessions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    keepalive,
    headers: { 'Authorization': `Bearer ${authToken}` }
  }).catch(() => {});
}

function setIncognito(on) {
  if (on === incognitoMode) return;
  if (!on) discardIncognitoSession();
  incognitoMode = on;
  mainApp.classList.toggle('incognito', on);
  const btn = document.getElementById('btn-incognito');
  if (btn) {
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.title = on ? 'Salir del chat incógnito' : 'Chat incógnito';
  }
  const plusLabel = document.getElementById('plus-incognito-label');
  if (plusLabel) plusLabel.textContent = on ? 'Salir del chat incógnito' : 'Chat incógnito';
  newChat();
  updateGreeting();
  updateTopTitle();
  if (on) showToast('Chat incógnito: no se guardará en Recientes');
}

// --- Tema, acento y fuente --------------------------------------------------
function resolveTheme(choice) {
  if (choice === 'system') return darkSchemeQuery.matches ? 'dark' : 'light';
  return choice === 'dark' ? 'dark' : 'light';
}

function applyTheme(choice, { persist = true } = {}) {
  if (persist) writePref('bluechat_theme', choice);
  const resolved = resolveTheme(choice);
  document.documentElement.dataset.theme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', resolved === 'dark' ? '#0b0b0d' : '#fafafa');
  document.querySelectorAll('[data-theme-choice]').forEach(b => b.classList.toggle('active', b.dataset.themeChoice === choice));
  document.querySelectorAll('#pz-theme button').forEach(b => b.classList.toggle('active', b.dataset.value === choice));
}

function applyAccent(value, { persist = true } = {}) {
  // Acentos antiguos que ya no existen: vuelven al de Blue
  if (!value || value === 'terracotta' || value === 'ocean') value = 'zero';
  if (persist) writePref('bluechat_accent', value);
  document.documentElement.dataset.accent = value;
  document.querySelectorAll('#pz-accent button').forEach(b => b.classList.toggle('active', b.dataset.value === value));
}

function applyChatFont(value, { persist = true } = {}) {
  if (persist) writePref('bluechat_chat_font', value);
  document.documentElement.dataset.chatFont = value;
  document.querySelectorAll('#pz-font button').forEach(b => b.classList.toggle('active', b.dataset.value === value));
}

// --- Modal Personalizar -----------------------------------------------------
let personalizeSnapshot = null;

function openPersonalizeModal() {
  closeAllDropdowns();
  closeMobileSidebar();
  personalizeSnapshot = {
    theme: readPref('bluechat_theme', 'light'),
    accent: readPref('bluechat_accent', 'zero'),
    font: readPref('bluechat_chat_font', 'sans')
  };
  document.getElementById('pz-name').value = identityProfile?.displayName || readPref('bluechat_display_name', '');
  document.getElementById('pz-instructions').value = readPref('bluechat_custom_instructions', '');
  applyTheme(personalizeSnapshot.theme, { persist: false });
  applyAccent(personalizeSnapshot.accent, { persist: false });
  applyChatFont(personalizeSnapshot.font, { persist: false });
  document.getElementById('personalize-modal').style.display = 'flex';
  document.getElementById('pz-name').focus();
}

function closePersonalizeModal({ revert = true } = {}) {
  const modal = document.getElementById('personalize-modal');
  if (!modal || modal.style.display === 'none') return;
  if (revert && personalizeSnapshot) {
    applyTheme(personalizeSnapshot.theme, { persist: false });
    applyAccent(personalizeSnapshot.accent, { persist: false });
    applyChatFont(personalizeSnapshot.font, { persist: false });
  }
  personalizeSnapshot = null;
  modal.style.display = 'none';
}

async function savePersonalization() {
  const pick = (groupId, fallback) => {
    const active = document.querySelector(`#${groupId} button.active`);
    return active ? active.dataset.value : fallback;
  };
  const saveButton = document.getElementById('btn-save-personalize');
  const username = currentUsername;
  saveButton.disabled = true;
  try {
    const response = await authFetch('/api/profile', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: document.getElementById('pz-name').value.trim() })
    });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.error || 'No se pudo guardar el nombre visible.');
    if (currentUsername !== username || !authToken) return;
    identityProfile = result.profile;
    writePref('bluechat_display_name', '');
  } catch (error) {
    showToast(error.message || 'No se pudo guardar el nombre visible.');
    return;
  } finally {
    saveButton.disabled = false;
  }
  writePref('bluechat_custom_instructions', document.getElementById('pz-instructions').value.trim());
  applyTheme(pick('pz-theme', 'light'));
  applyAccent(pick('pz-accent', 'zero'));
  applyChatFont(pick('pz-font', 'sans'));
  closePersonalizeModal({ revert: false });
  updateGreeting();
  updateUserIdentity();
  showToast('Preferencias guardadas');
}

// --- Submenús y desplegables ------------------------------------------------

function bindDropdown(dropdownId, triggerId, onOpen) {
  const dropdown = document.getElementById(dropdownId);
  const trigger = document.getElementById(triggerId);
  if (!dropdown || !trigger) return;
  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = !dropdown.classList.contains('open');
    closeAllDropdowns();
    if (willOpen) {
      if (onOpen) onOpen();
      dropdown.classList.add('open');
      trigger.setAttribute('aria-expanded', 'true');
      placeDropdownMenu(dropdown);
    }
  });
}

// Abrir el menú hacia arriba o hacia abajo según el espacio disponible en pantalla
function placeDropdownMenu(dropdown) {
  const menu = dropdown.querySelector(':scope > .dropdown-menu');
  if (!menu) return;
  menu.classList.remove('flip-up', 'flip-down', 'menu-scroll');
  menu.style.maxHeight = '';
  menu.style.left = '';
  menu.style.right = '';
  // Que no se salga por los lados (en móvil el botón no está pegado al borde)
  let rect = menu.getBoundingClientRect();
  const css = getComputedStyle(menu);
  if (rect.left < 8 && css.right !== 'auto') {
    menu.style.right = `${parseFloat(css.right) - (8 - rect.left)}px`;
  } else if (rect.right > window.innerWidth - 8 && css.left !== 'auto') {
    menu.style.left = `${parseFloat(css.left) - (rect.right - window.innerWidth + 8)}px`;
  }
  const anchor = dropdown.getBoundingClientRect();
  const needed = menu.scrollHeight + 12;
  const spaceBelow = window.innerHeight - anchor.bottom;
  const spaceAbove = anchor.top;
  rect = menu.getBoundingClientRect();
  let opensDown = rect.top >= anchor.top;
  if (opensDown && spaceBelow < needed && spaceAbove > spaceBelow) {
    menu.classList.add('flip-up');
    opensDown = false;
  } else if (!opensDown && spaceAbove < needed && spaceBelow > spaceAbove) {
    menu.classList.add('flip-down');
    opensDown = true;
  }
  // Si tampoco cabe en el lado elegido, se recorta a la pantalla y pasa a tener scroll
  const available = (opensDown ? spaceBelow : spaceAbove) - 16;
  if (needed > available) {
    menu.style.maxHeight = `${Math.max(available, 160)}px`;
    menu.classList.add('menu-scroll');
  }
}


// Recolocar el menú abierto si cambia el tamaño de la ventana (girar el móvil, teclado…)
window.addEventListener('resize', () => {
  document.querySelectorAll('.custom-dropdown.open').forEach(placeDropdownMenu);
});


function setOutputStyle(value) {
  selectedOutputStyle = OUTPUT_STYLE_LABELS[value] ? value : 'default';
  writePref('bluechat_output_style', selectedOutputStyle);
  const label = document.getElementById('current-output-label');
  if (label) label.textContent = OUTPUT_STYLE_LABELS[selectedOutputStyle];
  document.querySelectorAll('.output-option').forEach(opt => {
    opt.classList.toggle('selected', opt.dataset.value === selectedOutputStyle);
  });
}

// --- Proyecto (carpeta de trabajo) -------------------------------------------
function renderProjectMenu() {
  const list = document.getElementById('project-recent-list');
  if (!list) return;
  const seen = new Set();
  const folders = [currentWorkspace, ...lastSessionsList.map(s => s.workspace)]
    .filter(p => p && !seen.has(p.toLowerCase()) && seen.add(p.toLowerCase()))
    .slice(0, 6);

  list.innerHTML = '';
  if (folders.length === 0) {
    list.innerHTML = '<div class="project-recent-empty">Aún no hay carpetas recientes</div>';
    return;
  }
  folders.forEach(folder => {
    const row = document.createElement('div');
    row.className = `dropdown-item project-row${folder === currentWorkspace ? ' selected' : ''}`;
    row.innerHTML = `
      <div class="item-content">
        <div class="item-title">${escapeHtml(shortPathName(folder))}</div>
        <span class="project-path" title="${escapeHtml(folder)}">${escapeHtml(folder)}</span>
      </div>
      <svg class="item-check"><use href="#i-check"/></svg>
    `;
    row.addEventListener('click', (e) => {
      e.stopPropagation();
      closeAllDropdowns();
      if (folder !== currentWorkspace) switchWorkspaceQuiet(folder);
    });
    list.appendChild(row);
  });
}

async function switchWorkspaceQuiet(folder) {
  try {
    const res = await authFetch('/api/workspace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: folder })
    });
    const data = await res.json();
    if (data.success) {
      updateWorkspaceUI(data.workspace);
      showToast(`Proyecto: ${shortPathName(data.workspace)}`);
    } else {
      showToast(data.error || 'No se pudo cambiar de carpeta');
    }
  } catch (err) {
    showToast('No se pudo cambiar de carpeta');
  }
}

// --- Uso y gasto ---------------------------------------------------------------
async function openUsageModal() {
  closeAllDropdowns();
  closeMobileSidebar();
  const modal = document.getElementById('usage-modal');
  const resetBtn = document.getElementById('btn-reset-usage');
  if (resetBtn) {
    resetBtn.textContent = 'Reiniciar contadores locales';
    delete resetBtn.dataset.confirm;
  }
  modal.style.display = 'flex';
  loadPlanLimits();
  loadProviderUsage();
  try {
    const res = await authFetch('/api/usage');
    const data = await res.json();
    renderUsage(data.usage, data.pricing, data.monthlyLimit);
  } catch (err) {
    document.getElementById('usage-body').innerHTML = '<div class="usage-empty">No se pudo cargar el uso</div>';
  }
}

function closeUsageModal() {
  const modal = document.getElementById('usage-modal');
  if (modal) modal.style.display = 'none';
}

function renderUsage(usage, pricing, monthlyLimit = null) {
  const body = document.getElementById('usage-body');
  const rows = Object.entries(usage.models || {}).sort((a, b) => b[1].costUSD - a[1].costUSD);
  const maxCost = rows.length ? rows[0][1].costUSD || 1 : 1;
  const since = new Date(usage.since).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
  const pricingDate = pricing && pricing.fetchedAt
    ? new Date(pricing.fetchedAt).toLocaleDateString('es-ES', { day: 'numeric', month: 'long' })
    : null;

  const tableRows = rows.map(([id, u]) => {
    const info = getModelInfo(id);
    const knownCost = info.provider ? info.provider === 'claude' : !/^(gpt|codex|gemini|o\d)/i.test(id);
    const tokens = u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens;
    const multiplier = costMultiplier(info);
    return `
      <tr>
        <td>
          ${escapeHtml(shortModelName(info.name || id))}
          ${multiplier ? `<span class="cost-chip">${multiplier}</span>` : ''}
          <span class="usage-bar" style="width:${Math.max(4, Math.round((u.costUSD / maxCost) * 100))}%"></span>
        </td>
        <td>${u.responses}</td>
        <td title="Entrada ${formatTokens(u.inputTokens)} · Salida ${formatTokens(u.outputTokens)} · Caché ${formatTokens(u.cacheReadTokens + u.cacheWriteTokens)}">${formatTokens(tokens)}</td>
        <td class="${isSubscriptionBilling() ? 'usage-ref' : ''}">${knownCost ? formatUsd(u.costUSD) : '—'}</td>
      </tr>`;
  }).join('');

  const subscription = isSubscriptionBilling();
  const totalTokens = rows.reduce((s, [, u]) => s + u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens, 0);
  const pricingNote = pricingDate ? ` Tarifas oficiales actualizadas el ${escapeHtml(pricingDate)}.` : '';
  const note = subscription
    ? `<strong>Claude usa la suscripción ${escapeHtml(planLabel())}</strong>. La columna «Equiv. API» de Claude es una referencia de tarifa, no un cobro de la suscripción. ChatGPT y Gemini usan sus propias cuentas: «—» significa precio no disponible. Los tokens locales no son el porcentaje de una cuota.${pricingNote}`
    : `Los importes de Claude con clave de API son estimaciones a precio de tarifa. No incluyen los cargos de ChatGPT ni Gemini: «—» significa precio no disponible.${pricingNote}`;

  const limitHtml = monthlyLimit
    ? `<div class="usage-limit${monthlyLimit.reached ? ' is-reached' : ''}">
        <span>Tu límite este mes: <strong>${formatUsd(monthlyLimit.spentUSD)}</strong> de ${formatUsd(monthlyLimit.limitUSD)}</span>
        ${planMeterHtml(Math.min(100, (monthlyLimit.spentUSD / (monthlyLimit.limitUSD || 1)) * 100))}
        ${monthlyLimit.reached ? '<span>Has llegado al límite: pídele al administrador que lo amplíe o usa tu propia clave de API.</span>' : ''}
      </div>`
    : '';

  body.innerHTML = `
    ${limitHtml}
    <div class="usage-summary">
      <span class="usage-total">${subscription ? `${formatTokens(totalTokens)} tokens` : formatUsd(usage.totalCostUSD)}</span>
      <span class="usage-total-label">desde el ${escapeHtml(since)}</span>
    </div>
    <div class="usage-table-wrap">
      ${rows.length ? `
        <table class="usage-table">
          <thead><tr><th>Modelo</th><th title="Incluye desarrollo y rondas de revisión">Ejecuciones</th><th>Tokens</th><th>${subscription ? 'Equiv. API' : 'Coste'}</th></tr></thead>
          <tbody>${tableRows}</tbody>
        </table>` : '<div class="usage-empty">Todavía no hay respuestas registradas</div>'}
    </div>
    <p class="usage-note">${note}</p>
  `;
}

// --- Seguridad ---------------------------------------------------------------
function openSecurityModal() {
  closeAllDropdowns();
  closeMobileSidebar();
  const form = document.getElementById('security-password-form');
  form.reset();
  document.getElementById('security-user').value = currentUsername;
  document.getElementById('security-status').style.display = 'none';
  const btn = document.getElementById('btn-logout-all');
  btn.textContent = 'Cerrar sesión en todos los dispositivos';
  delete btn.dataset.confirm;
  document.getElementById('security-modal').style.display = 'flex';
}

function closeSecurityModal() {
  document.getElementById('security-modal').style.display = 'none';
}

function setSecurityStatus(ok, message) {
  const box = document.getElementById('security-status');
  box.className = `key-status-box ${ok ? 'success' : 'error'}`;
  box.textContent = message;
  box.style.display = 'flex';
}

async function handleSecurityPasswordSubmit(e) {
  e.preventDefault();
  const current = document.getElementById('security-current').value;
  const next = document.getElementById('security-new').value;
  if (next !== document.getElementById('security-confirm').value) {
    setSecurityStatus(false, 'Las contraseñas nuevas no coinciden');
    return;
  }
  try {
    const data = await requestPasswordChange(current, next);
    if (data.success) {
      e.target.reset();
      setSecurityStatus(true, 'Contraseña cambiada. Se ha cerrado la sesión en el resto de dispositivos.');
    } else {
      setSecurityStatus(false, data.message || 'No se pudo cambiar la contraseña');
    }
  } catch (err) {
    setSecurityStatus(false, 'Error al conectar con el servidor');
  }
}

async function handleLogoutAll() {
  const btn = document.getElementById('btn-logout-all');
  if (!btn.dataset.confirm) {
    btn.dataset.confirm = '1';
    btn.textContent = '¿Seguro? Pulsa otra vez';
    return;
  }
  try {
    await authFetch('/api/auth/logout-all', { method: 'POST' });
  } catch (err) {}
  closeSecurityModal();
  clearAuthToken();
  showLogin();
}

// --- Límites del plan (suscripción) ------------------------------------------
let planLimitsData = null;
let planLimitsLoading = false;

async function loadPlanLimits(force = false) {
  if (planLimitsLoading) return;
  planLimitsLoading = true;
  document.querySelector('#plan-limits .plan-refresh')?.classList.add('is-loading');
  try {
    const res = await authFetch(`/api/usage/plan${force ? '?refresh=1' : ''}`);
    planLimitsData = await res.json();
  } catch (err) {
    planLimitsData = { success: false, message: 'No se pudieron consultar los límites del plan' };
  } finally {
    planLimitsLoading = false;
  }
  onPlanLimitsUpdated();
}

function onPlanLimitsUpdated() {
  renderPlanLimits();
  renderPlanMini();
  renderPlanChip();
  notifyPlanThresholds();
}

const PLAN_WARN_PERCENT = 80;
const PLAN_CRITICAL_PERCENT = 90;
const PLAN_WINDOW_LABELS = { session: 'la sesión actual', weekly: 'el límite semanal' };

// Ventana que se muestra en el chip: la sesión, salvo que la semana esté agotada (es la que bloquea)
function tightestPlanWindow() {
  const data = planLimitsData;
  if (clientApiKey || !data || !data.success) return null;
  return ['session', 'weekly']
    .filter(key => data[key])
    .map(key => ({ key, ...data[key] }))
    .find(win => win.key === 'session' || win.percent >= 100) || (data.weekly ? { key: 'weekly', ...data.weekly } : null);
}

const PROVIDER_ICONS = { claude: 'claude', codex: 'openai', gemini: 'gemini', ollama: 'dino' };

// Ventana de cuota que se muestra en el chip de un proveedor (misma regla que la de Claude)
function tightestWindow(quota) {
  return ['session', 'weekly']
    .filter(key => quota[key])
    .map(key => ({ key, ...quota[key] }))
    .find(win => win.key === 'session' || win.percent >= 100) || (quota.weekly ? { key: 'weekly', ...quota.weekly } : null);
}

function renderPlanChip() {
  const chip = document.getElementById('plan-chip');
  if (!chip) return;
  const win = tightestPlanWindow();
  if (!win) {
    chip.hidden = false;
    chip.className = 'chip-btn plan-chip';
    chip.innerHTML = '<svg class="chip-icon"><use href="#i-claude"/></svg>Claude · cuota no disponible';
    return;
  }
  chip.className = `chip-btn plan-chip ${win.percent >= PLAN_CRITICAL_PERCENT ? 'is-full' : win.percent >= PLAN_WARN_PERCENT ? 'is-warn' : ''}`;
  chip.innerHTML = `<svg class="chip-icon"><use href="#i-claude"/></svg>Claude <span class="chip-pct">${Math.round(100 - win.percent)}%</span>`;
  chip.title = `${win.key === 'session' ? 'Sesión' : 'Semana'}: ${Math.round(100 - win.percent)}% restante · ${formatPlanReset(win.resetsAt)}`;
  chip.hidden = false;
}

// Aviso en pantalla al cruzar el 80 % y el 100 %, una sola vez por ventana de uso
function notifyPlanThresholds() {
  const data = planLimitsData;
  if (clientApiKey || !data || !data.success) return;
  const seen = readJsonPref('bluechat_plan_alerts');
  let changed = false;
  for (const key of ['session', 'weekly']) {
    const win = data[key];
    if (!win) continue;
    const level = win.percent >= 100 ? 100 : win.percent >= PLAN_WARN_PERCENT ? PLAN_WARN_PERCENT : 0;
    const prev = seen[key] && seen[key].resetsAt === win.resetsAt ? seen[key].level : 0;
    if (level > prev) {
      showToast(level >= 100
        ? `Has alcanzado ${PLAN_WINDOW_LABELS[key]}. ${formatPlanReset(win.resetsAt)}`
        : `Llevas el ${Math.round(win.percent)}% de ${PLAN_WINDOW_LABELS[key]}`);
    }
    if (level !== prev || !seen[key] || seen[key].resetsAt !== win.resetsAt) {
      seen[key] = { resetsAt: win.resetsAt, level: Math.max(level, prev) };
      changed = true;
    }
  }
  if (changed) writePref('bluechat_plan_alerts', JSON.stringify(seen));
}

function readJsonPref(key) {
  try {
    return JSON.parse(readPref(key, '{}')) || {};
  } catch {
    return {};
  }
}

// --- Aviso antes de enviar con un modelo caro cuando queda poco margen ---
let pendingPlanPrompt = null;

function sonnetAlternative() {
  return availableModelsList.find(m => m.id.includes('sonnet') && !m.legacy) || null;
}

function planWarningFor(modelId) {
  const win = tightestPlanWindow();
  if (!win || win.percent < PLAN_CRITICAL_PERCENT) return null;
  if (!/opus|fable/i.test(modelId || '')) return null;
  const sonnet = sonnetAlternative();
  if (!sonnet) return null;
  if (readPref('bluechat_plan_alert_dismissed', '') === `${win.key}:${win.resetsAt}`) return null;
  return { win, sonnet };
}

function showPlanAlert(prompt, warning) {
  pendingPlanPrompt = prompt;
  const alertBox = document.getElementById('plan-alert');
  const model = getModelInfo(selectedModel);
  const modelName = shortModelName(model.name || selectedModel);
  const sonnetName = shortModelName(warning.sonnet.name);
  const ratio = model.pricing && warning.sonnet.pricing && warning.sonnet.pricing.output
    ? model.pricing.output / warning.sonnet.pricing.output
    : null;
  const ratioText = ratio && ratio > 1.05
    ? ` ${escapeHtml(modelName)} gasta unas ${ratio.toFixed(1).replace(/\.0$/, '').replace('.', ',')} veces más que ${escapeHtml(sonnetName)}.`
    : '';

  alertBox.innerHTML = `
    <div class="plan-alert-text">
      <strong>Llevas el ${Math.round(warning.win.percent)}% de ${PLAN_WINDOW_LABELS[warning.win.key]}.</strong>${ratioText}
      <span class="plan-alert-reset">${escapeHtml(formatPlanReset(warning.win.resetsAt))}</span>
    </div>
    <div class="plan-alert-actions">
      <button type="button" class="btn-text" data-plan-action="send">Enviar igualmente</button>
      <button type="button" class="btn-primary-terracotta" data-plan-action="switch">Cambiar a ${escapeHtml(sonnetName)}</button>
    </div>`;
  alertBox.dataset.window = `${warning.win.key}:${warning.win.resetsAt}`;
  alertBox.dataset.sonnet = warning.sonnet.id;
  alertBox.hidden = false;
}

function hidePlanAlert() {
  const alertBox = document.getElementById('plan-alert');
  if (alertBox) alertBox.hidden = true;
  pendingPlanPrompt = null;
}

function handlePlanAlertClick(e) {
  const action = e.target.closest('[data-plan-action]')?.dataset.planAction;
  if (!action) return;
  const alertBox = document.getElementById('plan-alert');
  const prompt = pendingPlanPrompt;
  if (action === 'send') {
    // No volver a preguntar hasta el siguiente restablecimiento
    writePref('bluechat_plan_alert_dismissed', alertBox.dataset.window);
  } else {
    setModel(alertBox.dataset.sonnet);
    showToast(`Modelo: ${shortModelName(getModelInfo(alertBox.dataset.sonnet).name || alertBox.dataset.sonnet)}`);
  }
  hidePlanAlert();
  if (prompt) sendPrompt(prompt, { skipPlanCheck: true });
}

function formatPlanReset(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  const diffMin = Math.round((date - Date.now()) / 60000);
  if (diffMin <= 0) return 'Se restablece en breve';
  if (diffMin < 24 * 60) {
    const h = Math.floor(diffMin / 60);
    const m = diffMin % 60;
    return `Se restablece en ${h ? `${h} h ` : ''}${m} min`;
  }
  const day = date.toLocaleDateString('es-ES', { weekday: 'short' }).replace('.', '');
  const time = date.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  return `Se restablece el ${day}, ${time}`;
}

function planMeterHtml(percent) {
  const level = percent >= 90 ? ' is-full' : percent >= 70 ? ' is-warn' : '';
  return `<span class="plan-meter${level}"><span style="width:${Math.round(percent)}%"></span></span>`;
}

function planRowHtml(label, win) {
  return `
    <div class="plan-row">
      <div class="plan-row-label">${escapeHtml(label)}<span class="plan-row-reset">${escapeHtml(formatPlanReset(win.resetsAt))}</span></div>
      ${planMeterHtml(win.percent)}
      <span class="plan-row-value">${Math.round(100 - win.percent)}% restante</span>
    </div>`;
}

function renderPlanLimits() {
  const box = document.getElementById('plan-limits');
  if (!box) return;
  const data = planLimitsData;
  if (!data || data.notApplicable) {
    box.hidden = true;
    return;
  }
  box.hidden = false;

  const head = `
    <div class="plan-limits-head">
      <span class="plan-limits-title">Límites del plan de Claude</span>
      <span class="plan-limits-plan">${escapeHtml(planLabel())}</span>
    </div>`;

  if (!data.success) {
    box.innerHTML = `${head}<p class="plan-limits-error">${escapeHtml(data.message || 'No disponible')}</p>${planFootHtml(null)}`;
    return;
  }

  const rows = [];
  if (data.session) rows.push(planRowHtml('Sesión actual', data.session));
  if (data.weekly || data.weeklyByModel.length) {
    rows.push('<div class="plan-limits-sub">Límites semanales</div>');
    if (data.weekly) rows.push(planRowHtml('Todos los modelos', data.weekly));
    data.weeklyByModel.forEach(w => rows.push(planRowHtml(`Solo ${w.name}`, w)));
  }

  const breakdown = (data.breakdown || []).filter(b => b.percent > 0);
  if (breakdown.length) {
    rows.push(`<p class="plan-limits-error">Esta semana: ${breakdown.map(b => `${escapeHtml(b.name)} ${b.percent}%`).join(' · ')}</p>`);
  }

  const extra = data.extraUsage;
  if (extra && typeof extra.used === 'number') {
    const fmt = v => new Intl.NumberFormat('es-ES', { style: 'currency', currency: extra.currency }).format(v);
    rows.push('<div class="plan-limits-sub">Créditos de uso</div>');
    rows.push(`
      <div class="plan-row">
        <div class="plan-row-label">${fmt(extra.used)} gastados<span class="plan-row-reset">${extra.enabled ? 'Activados' : 'Desactivados'}${extra.limit ? ` · límite mensual ${fmt(extra.limit)}` : ''}</span></div>
      </div>`);
  }

  box.innerHTML = head + rows.join('') + planFootHtml(data.fetchedAt);
}

function planFootHtml(fetchedAt) {
  const when = fetchedAt
    ? (Date.now() - fetchedAt < 60000 ? 'ahora mismo' : new Date(fetchedAt).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }))
    : '—';
  return `
    <div class="plan-limits-foot">
      <span>Última actualización: ${when}</span>
      <button type="button" class="plan-refresh" title="Actualizar" aria-label="Actualizar"><svg><use href="#i-refresh"/></svg></button>
    </div>`;
}

function renderPlanMini() {
  const mini = document.getElementById('user-plan-limits');
  if (!mini) return;
  const data = planLimitsData;
  if (!data || !data.success || (!data.session && !data.weekly)) {
    mini.hidden = true;
    return;
  }
  const row = (label, win) => `
    <span class="plan-mini-row">
      <span>${label}</span>
      <span class="plan-row-value">${Math.round(100 - win.percent)}% restante</span>
      ${planMeterHtml(win.percent)}
    </span>`;
  mini.innerHTML = (data.session ? row('Claude · sesión', data.session) : '') + (data.weekly ? row('Claude · semana', data.weekly) : '');
  mini.hidden = false;
}

async function handleResetUsage() {
  const btn = document.getElementById('btn-reset-usage');
  if (!btn.dataset.confirm) {
    btn.dataset.confirm = '1';
    btn.textContent = '¿Seguro? Pulsa otra vez';
    return;
  }
  delete btn.dataset.confirm;
  btn.textContent = 'Reiniciar contadores locales';
  try {
    const res = await authFetch('/api/usage/reset', { method: 'POST' });
    const data = await res.json();
    renderUsage(data.usage, null);
    loadProviderUsage();
    showToast('Contador de gasto reiniciado');
  } catch (err) {
    showToast('No se pudo reiniciar el contador');
  }
}

// --- Barra lateral -----------------------------------------------------------
function setSidebarCollapsed(collapsed) {
  document.documentElement.classList.toggle('sidebar-collapsed', collapsed);
  writePref('bluechat_sidebar_collapsed', collapsed ? '1' : '0');
}

function focusSidebarSearch() {
  if (mobileQuery.matches) {
    openMobileSidebar();
  } else {
    setSidebarCollapsed(false);
  }
  document.getElementById('sidebar')?.classList.add('searching');
  const input = document.getElementById('sidebar-search-input');
  if (input) setTimeout(() => input.focus(), 50);
}

// --- Montaje -----------------------------------------------------------------
function setupShell() {
  if (shellReady) return;
  shellReady = true;

  // Estado inicial
  new MutationObserver(syncEmptyState).observe(emptyState, { attributes: true, attributeFilter: ['style'] });
  syncEmptyState();
  updateGreeting();
  updateUserIdentity();
  setOutputStyle(selectedOutputStyle);
  applyTheme(readPref('bluechat_theme', 'light'), { persist: false });
  darkSchemeQuery.addEventListener('change', () => {
    if (readPref('bluechat_theme', 'light') === 'system') applyTheme('system', { persist: false });
  });
  adjustTextareaHeight();

  // Barra lateral
  document.getElementById('btn-collapse-sidebar')?.addEventListener('click', () => {
    if (mobileQuery.matches) closeMobileSidebar();
    else setSidebarCollapsed(true);
  });
  // Buscar: el icono de la cabecera muestra el buscador
  document.getElementById('btn-sidebar-search')?.addEventListener('click', () => {
    const sidebarEl = document.getElementById('sidebar');
    const open = !sidebarEl.classList.contains('searching');
    sidebarEl.classList.toggle('searching', open);
    const input = document.getElementById('sidebar-search-input');
    if (open) input?.focus();
    else if (input) { input.value = ''; input.dispatchEvent(new Event('input')); }
  });
  document.getElementById('sidebar-search-input')?.addEventListener('focus', () => document.getElementById('sidebar')?.classList.add('searching'));

  // Columna de iconos: atajos a lo de la barra lateral, también con la barra cerrada
  document.getElementById('side-rail')?.addEventListener('click', (e) => {
    const action = e.target.closest('[data-rail]')?.dataset.rail;
    if (!action) return;
    e.stopPropagation();
    const collapsed = document.documentElement.classList.contains('sidebar-collapsed');
    if (action === 'toggle') setSidebarCollapsed(!collapsed);
    else if (action === 'new') btnNewChat.click();
    else if (action === 'search') focusSidebarSearch();
    else if (action === 'library') { if (mainApp.classList.contains('library-open')) closeLibrary(); else openLibrary(); }
    else if (action === 'projects') {
      if (collapsed) setSidebarCollapsed(false);
      projectsCollapsed = false;
      writePref('bluechat_projects_collapsed', '');
      renderSessionsList(lastSessionsList);
      sessionsList.scrollTop = 0;
    }
    else if (action === 'personalize') openPersonalizeModal();
    else if (action === 'account') document.getElementById('btn-sidebar-user-pill')?.click();
  });
  // La inicial o la foto del usuario también en la columna de iconos
  const railAvatar = document.getElementById('rail-avatar');
  if (railAvatar && userAvatarLetter) {
    const copyAvatar = () => { railAvatar.innerHTML = userAvatarLetter.innerHTML; };
    new MutationObserver(copyAvatar).observe(userAvatarLetter, { childList: true, characterData: true, subtree: true });
    copyAvatar();
  }

  document.getElementById('btn-nav-library')?.addEventListener('click', openLibrary);
  document.getElementById('btn-nav-personalize')?.addEventListener('click', openPersonalizeModal);
  document.getElementById('btn-nav-sync')?.addEventListener('click', () => { closeMobileSidebar(); handleSyncModels(); });
  document.getElementById('btn-nav-add-model')?.addEventListener('click', () => { closeMobileSidebar(); openCustomModelModal(); });
  const moreBtn = document.getElementById('btn-nav-more');
  const moreList = document.getElementById('nav-more-list');
  moreBtn?.addEventListener('click', () => {
    const open = moreList.hidden;
    moreList.hidden = !open;
    moreBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  const searchInput = document.getElementById('sidebar-search-input');
  searchInput?.addEventListener('input', () => {
    sessionFilter = searchInput.value;
    renderSessionsList(lastSessionsList);
  });
  searchInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      searchInput.value = '';
      sessionFilter = '';
      renderSessionsList(lastSessionsList);
      searchInput.blur();
    }
  });

  // Incógnito
  document.getElementById('btn-incognito')?.addEventListener('click', () => setIncognito(!incognitoMode));
  window.addEventListener('pagehide', () => discardIncognitoSession({ keepalive: true }));

  // Menú "+"
  bindDropdown('dropdown-plus', 'btn-composer-plus', () => {
    const name = document.getElementById('plus-folder-name');
    if (name) name.textContent = document.getElementById('input-ws-name')?.textContent || '';
  });
  document.getElementById('btn-plus-commands')?.addEventListener('click', () => {
    promptInput.value = '/';
    promptInput.focus();
    adjustTextareaHeight();
    handlePromptInputSlash();
  });
  document.getElementById('btn-plus-folder')?.addEventListener('click', openWorkspaceModal);
  document.getElementById('btn-plus-attach')?.addEventListener('click', () => attachInput.click());
  document.getElementById('btn-plus-incognito')?.addEventListener('click', () => setIncognito(!incognitoMode));

  // Proyecto, estilo y usuario
  bindDropdown('dropdown-project', 'input-ws-pill', renderProjectMenu);
  document.getElementById('btn-project-browse')?.addEventListener('click', openWorkspaceModal);
  // Actualiza el placeholder del inicio cuando cambia la carpeta del cuadro de texto
  if (inputWsName) new MutationObserver(syncEmptyState).observe(inputWsName, { childList: true, characterData: true, subtree: true });
  // Acciones rápidas del inicio
  document.getElementById('empty-actions')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-empty]');
    if (!b) return;
    if (b.dataset.empty === 'continue') { if (incognitoMode) setIncognito(false); promptInput.focus(); }
    else if (b.dataset.empty === 'incognito') { setIncognito(true); promptInput.focus(); }
    else if (b.dataset.empty === 'folder') openWorkspaceModal();
  });

  bindDropdown('dropdown-output', 'btn-output-trigger');
  document.querySelectorAll('.output-option').forEach(opt => {
    opt.addEventListener('click', (e) => {
      e.stopPropagation();
      setOutputStyle(opt.dataset.value);
      closeAllDropdowns();
    });
  });

  bindDropdown('dropdown-user', 'btn-sidebar-user-pill', () => { loadPlanLimits(); renderServerSwitch(document.getElementById('user-server-switch')); });
  renderServerSwitch(document.getElementById('login-server-switch'));
  document.getElementById('btn-edit-display-name')?.addEventListener('click', openPersonalizeModal);
  document.getElementById('user-plan-limits')?.addEventListener('click', openUsageModal);
  document.getElementById('plan-chip')?.addEventListener('click', openUsageModal);
  document.getElementById('provider-usage-chips')?.addEventListener('click', event => {
    if (event.target.closest('[data-provider-usage]')) openUsageModal();
  });
  document.getElementById('plan-alert')?.addEventListener('click', handlePlanAlertClick);
  document.getElementById('btn-user-security')?.addEventListener('click', openSecurityModal);
  document.getElementById('btn-user-admin')?.addEventListener('click', openUsersModal);
  document.getElementById('btn-close-users')?.addEventListener('click', closeUsersModal);
  document.getElementById('users-list')?.addEventListener('click', handleUsersListClick);
  document.getElementById('btn-users-secondary')?.addEventListener('click', () => {
    if (editingUser === null) closeUsersModal();
    else showUsersList();
  });
  document.getElementById('btn-users-primary')?.addEventListener('click', () => {
    if (editingUser === null) showUserForm();
    else submitUserForm();
  });
  document.getElementById('user-form')?.addEventListener('submit', (e) => {
    e.preventDefault();
    submitUserForm();
  });
  document.getElementById('btn-close-security')?.addEventListener('click', closeSecurityModal);
  document.getElementById('security-password-form')?.addEventListener('submit', handleSecurityPasswordSubmit);
  document.getElementById('btn-logout-all')?.addEventListener('click', handleLogoutAll);
  document.getElementById('plan-limits')?.addEventListener('click', (e) => {
    if (e.target.closest('.plan-refresh')) { loadPlanLimits(true); loadProviderUsage(true); }
  });
  document.getElementById('btn-user-personalize')?.addEventListener('click', openPersonalizeModal);
  document.getElementById('btn-user-key')?.addEventListener('click', openKeyModal);
  document.getElementById('btn-user-usage')?.addEventListener('click', openUsageModal);
  document.getElementById('btn-nav-usage')?.addEventListener('click', openUsageModal);
  document.getElementById('btn-close-usage')?.addEventListener('click', closeUsageModal);
  document.getElementById('btn-done-usage')?.addEventListener('click', closeUsageModal);
  document.getElementById('btn-reset-usage')?.addEventListener('click', handleResetUsage);
  document.querySelectorAll('[data-theme-choice]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      applyTheme(btn.dataset.themeChoice);
    });
  });


  // Modal Personalizar
  document.getElementById('btn-close-personalize')?.addEventListener('click', () => closePersonalizeModal());
  document.getElementById('btn-cancel-personalize')?.addEventListener('click', () => closePersonalizeModal());
  document.getElementById('btn-save-personalize')?.addEventListener('click', savePersonalization);
  document.querySelectorAll('#pz-theme button').forEach(b => b.addEventListener('click', () => applyTheme(b.dataset.value, { persist: false })));
  document.querySelectorAll('#pz-accent button').forEach(b => b.addEventListener('click', () => applyAccent(b.dataset.value, { persist: false })));
  document.querySelectorAll('#pz-font button').forEach(b => b.addEventListener('click', () => applyChatFont(b.dataset.value, { persist: false })));

  // Atajos de teclado
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      focusSidebarSearch();
    }
    if (e.key === 'Escape') {
      closePersonalizeModal();
      closeUsageModal();
      closeSecurityModal();
      closeUsersModal();
    }
  });
}

// --- Sesión de la cuenta de Claude del servidor -------------------------------
// El servidor la renueva solo; este aviso sale únicamente si no ha podido (hay que volver a iniciar sesión)
let claudeAuthNoticeHiddenAt = 0;

function applyClaudeAuthNotice(notice) {
  const banner = document.getElementById('claude-auth-banner');
  const text = document.getElementById('claude-auth-banner-text');
  if (!banner || !text) return;
  if (!notice || appMode === 'Client' || (notice.at && notice.at === claudeAuthNoticeHiddenAt)) {
    banner.hidden = true;
    return;
  }
  text.textContent = isAdminUser()
    ? notice.message
    : 'La cuenta de Claude del servidor necesita que un administrador vuelva a iniciar sesión. Mientras tanto, los modelos de Claude no responderán.';
  banner.hidden = false;
  const close = document.getElementById('btn-claude-auth-banner-close');
  if (close) close.onclick = () => {
    claudeAuthNoticeHiddenAt = notice.at || 0;
    banner.hidden = true;
  };
}

// --- Usuario actual (rol y permisos) -------------------------------------------
function isAdminUser() {
  return !currentUser || currentUser.role === 'admin';
}

function applyCurrentUser(user) {
  currentUser = user;
  renderCodexAuthNotice();
  updateGreeting();
  if (user.username && user.username !== currentUsername) {
    setCurrentUsername(user.username);
    if (shellReady) updateUserIdentity();
  }
  const admin = isAdminUser();
  document.getElementById('project-access-note').hidden = admin || Boolean(user.roots?.length);
  // Lo que solo puede tocar el admin: usuarios, catálogo de modelos y reinicio del gasto
  const usersBtn = document.getElementById('btn-user-admin');
  if (usersBtn) usersBtn.hidden = !admin;
  for (const id of ['btn-nav-add-model', 'btn-reset-usage']) {
    const el = document.getElementById(id);
    if (el) el.style.display = admin ? '' : 'none';
  }
  const recovery = document.getElementById('security-recovery-hint');
  if (recovery && !admin) recovery.textContent = 'Si la olvidas, pídele al administrador que te ponga una nueva.';
  applyAllowedModes();
  geminiAuthUI.syncFromStatus();
}

// --- Permisos de herramientas ---------------------------------------------------
const pendingPermissions = new Map();
const secretCard = document.getElementById('secret-card');
const secretValue = document.getElementById('secret-value');
const secretReveal = document.getElementById('secret-reveal');
const secretSubmit = document.getElementById('secret-submit');
const secretDecline = document.getElementById('secret-decline');
let activeSecretRequest = null;

function clearSecretField() {
  secretValue.value = '';
  secretValue.type = 'password';
  secretReveal.setAttribute('aria-pressed', 'false');
  secretReveal.setAttribute('aria-label', 'Mostrar valor');
}

function renderSecretCard() {
  const req = [...pendingPermissions.values()].find(item => item.tool === 'request_secret' && item.sessionId === activeSessionId);
  if (req && activeSecretRequest === req.id) return;
  secretCard.hidden = true;
  clearSecretField();
  activeSecretRequest = null;
  if (!req) return;
  activeSecretRequest = req.id;
  document.getElementById('secret-label').textContent = req.input.label;
  document.getElementById('secret-reason').textContent = req.input.reason;
  secretValue.disabled = secretReveal.disabled = secretSubmit.disabled = secretDecline.disabled = false;
  secretCard.hidden = false;
}

function answerSecret(allow) {
  if (!activeSecretRequest || !ws || ws.readyState !== WebSocket.OPEN) {
    showToast('Sin conexión con el servidor: vuelve a intentarlo en un momento');
    return;
  }
  ws.send(JSON.stringify({ type: 'permission_response', id: activeSecretRequest, allow, ...(allow ? { value: secretValue.value } : {}) }));
  clearSecretField();
  secretValue.disabled = secretReveal.disabled = secretSubmit.disabled = secretDecline.disabled = true;
}

document.getElementById('secret-form').addEventListener('submit', event => {
  event.preventDefault();
  answerSecret(true);
});
secretDecline.addEventListener('click', () => answerSecret(false));
secretReveal.addEventListener('click', () => {
  const reveal = secretValue.type === 'password';
  secretValue.type = reveal ? 'text' : 'password';
  secretReveal.setAttribute('aria-pressed', String(reveal));
  secretReveal.setAttribute('aria-label', reveal ? 'Ocultar valor' : 'Mostrar valor');
});

function permissionTitle(req) {
  const { verb, target } = describeTool(req.tool, req.input);
  return { verb, target };
}

function renderPermissionDock() {
  const dock = document.getElementById('permission-dock');
  if (!dock) return;

  // Conservar las tarjetas ya pintadas (y lo que se esté escribiendo en ellas)
  for (const card of dock.querySelectorAll('.permission-card')) {
    if (!pendingPermissions.has(card.dataset.id) && !card.classList.contains('is-settled')) card.remove();
  }
  renderSecretCard();
  for (const req of pendingPermissions.values()) {
    if (req.tool === 'request_secret') continue;
    if (dock.querySelector(`.permission-card[data-id="${CSS.escape(req.id)}"]`)) continue;
    dock.appendChild(buildPermissionCard(req));
    markToolCardWaiting(req.toolUseId, true);
  }
  dock.hidden = dock.children.length === 0;
  if (!dock.hidden || !secretCard.hidden) scrollToBottom();
}

function buildPermissionCard(req) {
  const { verb, target } = permissionTitle(req);
  const otherChat = req.sessionId && activeSessionId && req.sessionId !== activeSessionId;
  const card = document.createElement('div');
  card.className = 'permission-card';
  card.dataset.id = req.id;
  card.innerHTML = `
    <div class="permission-head">
      <svg class="permission-icon"><use href="#i-shield"/></svg>
      <div class="permission-title">
        <strong>Blue pide permiso</strong>
        <span>${escapeHtml(verb)}${target ? ` <code>${escapeHtml(target)}</code>` : ''}</span>
        ${otherChat ? '<span class="permission-note">En otra conversación</span>' : ''}
      </div>
    </div>
    <details class="permission-detail">
      <summary>Ver detalles</summary>
      ${toolDetailHtml(req.tool, req.input)}
    </details>
    <div class="permission-actions">
      <button type="button" class="btn-text" data-action="deny">Denegar</button>
      <button type="button" class="btn-text" data-action="always" title="No volverá a preguntar por ${escapeHtml(req.tool)} en esta conversación">Permitir siempre ${escapeHtml(req.tool)}</button>
      <button type="button" class="btn-primary-terracotta" data-action="allow">Permitir</button>
    </div>
  `;
  card.querySelector('.permission-actions').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    respondPermission(req.id, action !== 'deny', action === 'always');
  });
  return card;
}

function respondPermission(id, allow, always = false) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    showToast('Sin conexión con el servidor: vuelve a intentarlo en un momento');
    return;
  }
  ws.send(JSON.stringify({ type: 'permission_response', id, allow, always }));
  const card = document.querySelector(`.permission-card[data-id="${CSS.escape(id)}"]`);
  card?.querySelectorAll('button').forEach(b => { b.disabled = true; });
}

// El servidor confirma la respuesta (desde este u otro dispositivo, o porque la tarea terminó)
function settlePermissionCard(id, allowed) {
  const req = pendingPermissions.get(id);
  pendingPermissions.delete(id);
  renderSecretCard();
  if (req) markToolCardWaiting(req.toolUseId, false);
  const dock = document.getElementById('permission-dock');
  const card = dock?.querySelector(`.permission-card[data-id="${CSS.escape(id)}"]`);
  if (!card) return;
  card.classList.add('is-settled', allowed ? 'is-allowed' : 'is-denied');
  card.querySelector('.permission-actions').innerHTML = `<span class="permission-result">${allowed ? 'Permitido' : 'Denegado'}</span>`;
  setTimeout(() => {
    card.remove();
    dock.hidden = dock.children.length === 0;
  }, 1200);
}

function markToolCardWaiting(toolUseId, waiting) {
  const step = toolUseId ? currentToolCards.get(toolUseId) : null;
  if (!step) return;
  step.classList.toggle('is-waiting', waiting);
  traceRefresh(step.closest('.work-trace'));
}

// --- Gestión de usuarios (admin) ----------------------------------------------
let usersCache = [];
let editingUser = null; // null = lista; '' = nuevo; nombre = editando

async function openUsersModal() {
  closeAllDropdowns();
  closeMobileSidebar();
  document.getElementById('users-modal').style.display = 'flex';
  showUsersList();
  try {
    const res = await authFetch('/api/users');
    const data = await res.json();
    if (data.success) {
      usersCache = data.users;
      renderUsersList();
    } else {
      document.getElementById('users-list').innerHTML = `<div class="usage-empty">${escapeHtml(data.error || 'No se pudieron cargar los usuarios')}</div>`;
    }
  } catch (err) {
    document.getElementById('users-list').innerHTML = '<div class="usage-empty">No se pudieron cargar los usuarios</div>';
  }
}

function closeUsersModal() {
  const modal = document.getElementById('users-modal');
  if (modal) modal.style.display = 'none';
}

function showUsersList() {
  editingUser = null;
  document.getElementById('users-modal-title').textContent = 'Usuarios';
  document.getElementById('users-list-view').hidden = false;
  document.getElementById('user-form').hidden = true;
  document.getElementById('btn-users-secondary').textContent = 'Cerrar';
  document.getElementById('btn-users-primary').textContent = 'Nuevo usuario';
}

const MODE_SHORT_LABELS = { manual: 'Manual', acceptEdits: 'Aceptar ediciones', plan: 'Plan', auto: 'Autónomo' };

function renderUsersList() {
  const list = document.getElementById('users-list');
  if (!usersCache.length) {
    list.innerHTML = '<div class="usage-empty">Todavía no hay usuarios</div>';
    return;
  }
  list.innerHTML = usersCache.map(u => {
    const admin = u.role === 'admin';
    const limit = u.monthlyLimitUSD === null || u.monthlyLimitUSD === undefined
      ? 'Sin límite'
      : `${formatUsd(u.monthSpentUSD || 0)} de ${formatUsd(u.monthlyLimitUSD)} este mes`;
    return `
      <div class="user-row" data-username="${escapeHtml(u.username)}">
        <div class="user-row-main">
          <div class="user-row-name">
            ${escapeHtml(u.googleEmail || u.username)}
            <span class="user-role-chip${admin ? ' is-admin' : ''}">${admin ? 'Admin' : 'Usuario'}</span>
            ${u.mustChangePassword && !admin ? '<span class="user-role-chip">Contraseña temporal</span>' : ''}
          </div>
          <div class="user-row-meta">
            ${admin
              ? 'Acceso completo · se configura desde el .env'
              : u.sandboxed ? `Espacio aislado · ${escapeHtml(formatUsd(u.monthSpentUSD || 0))} este mes` : `${u.roots.map(r => `<code>${escapeHtml(r)}</code>`).join(' ')}<br>${u.allowedModes.map(m => escapeHtml(MODE_SHORT_LABELS[m] || m)).join(' · ')} · ${escapeHtml(limit)}`}
          </div>
        </div>
        ${admin ? '' : `
          <div class="user-row-actions">
            <button type="button" class="btn-text" data-action="edit">Editar</button>
            <button type="button" class="btn-text security-danger" data-action="delete">Eliminar</button>
          </div>`}
      </div>`;
  }).join('');
}

async function handleUsersListClick(e) {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const username = btn.closest('.user-row')?.dataset.username;
  if (!username) return;

  if (btn.dataset.action === 'edit') {
    showUserForm(usersCache.find(u => u.username === username));
    return;
  }

  // Eliminar: confirmación en el propio botón
  if (!btn.dataset.confirm) {
    btn.dataset.confirm = '1';
    btn.textContent = '¿Seguro? Borra también sus chats';
    return;
  }
  try {
    const res = await authFetch(`/api/users/${encodeURIComponent(username)}`, { method: 'DELETE' });
    const data = await res.json();
    if (data.success) {
      usersCache = data.users;
      renderUsersList();
      showToast(`Usuario ${username} eliminado`);
    } else {
      showToast(data.error || 'No se pudo eliminar el usuario');
    }
  } catch (err) {
    showToast('No se pudo eliminar el usuario');
  }
}

function showUserForm(user = null) {
  editingUser = user ? user.username : '';
  const isNew = !user;
  document.getElementById('users-modal-title').textContent = isNew ? 'Nuevo usuario' : `Editar ${user.googleEmail || user.username}`;
  document.getElementById('users-list-view').hidden = true;
  const form = document.getElementById('user-form');
  form.hidden = false;
  form.reset();

  const nameInput = document.getElementById('user-form-name');
  nameInput.value = user ? user.username : '';
  nameInput.disabled = !isNew;
  document.getElementById('user-form-password-label').textContent = isNew ? 'Contraseña temporal' : 'Nueva contraseña';
  document.getElementById('user-form-password').placeholder = isNew ? 'Mínimo 8 caracteres' : 'Déjalo vacío para no cambiarla';
  document.getElementById('user-form-password-hint').textContent = isNew
    ? 'Tendrá que cambiarla la primera vez que entre.'
    : 'Si pones una, se cerrarán sus sesiones y tendrá que cambiarla al entrar.';
  document.getElementById('user-form-roots').value = user ? user.roots.join('\n') : (currentWorkspace || '');
  const modes = user ? user.allowedModes : ['manual', 'acceptEdits', 'plan'];
  document.querySelectorAll('#user-form-modes input').forEach(cb => { cb.checked = modes.includes(cb.value); });
  document.getElementById('user-form-limit').value = user && user.monthlyLimitUSD !== null ? user.monthlyLimitUSD : '';
  document.getElementById('user-form-status').style.display = 'none';

  document.getElementById('btn-users-secondary').textContent = 'Volver';
  document.getElementById('btn-users-primary').textContent = isNew ? 'Crear usuario' : 'Guardar cambios';
  (isNew ? nameInput : document.getElementById('user-form-password')).focus();
}

function setUserFormStatus(message) {
  const box = document.getElementById('user-form-status');
  box.className = 'key-status-box error';
  box.textContent = message;
  box.style.display = 'flex';
}

async function submitUserForm() {
  const isNew = editingUser === '';
  const password = document.getElementById('user-form-password').value;
  // Usuarios aislados: carpeta, modos y límite los pone el servidor
  const body = {};
  if (isNew) {
    body.username = document.getElementById('user-form-name').value.trim();
    body.password = password;
  } else if (password) {
    body.password = password;
  }

  try {
    const res = await authFetch(isNew ? '/api/users' : `/api/users/${encodeURIComponent(editingUser)}`, {
      method: isNew ? 'POST' : 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!data.success) {
      setUserFormStatus(data.error || 'No se pudo guardar el usuario');
      return;
    }
    usersCache = data.users;
    showToast(isNew ? `Usuario ${data.user.username} creado` : 'Cambios guardados');
    showUsersList();
    renderUsersList();
  } catch (err) {
    setUserFormStatus('Error al conectar con el servidor');
  }
}

// Boot check
window.addEventListener('DOMContentLoaded', checkAuth);

// ==========================================================================
// App instalable (PWA) y notificaciones push
// ==========================================================================
let deferredInstallPrompt = null;
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
// En la app de Android el contenedor nativo ya deja el hueco de las barras: no duplicar el safe-area
if (typeof window.BlueChatAndroid?.changeServer === 'function') document.documentElement.classList.add('in-android-app');

// App de Android (WebView): expone window.BlueChatAndroid para volver a la pantalla de elegir servidor
function inAndroidApp() {
  return typeof window.BlueChatAndroid?.changeServer === 'function';
}

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/sw.js').catch(err => console.warn('Service worker no registrado:', err));
  // Tocar una notificación con la app ya abierta
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type === 'open_session' && event.data.sessionId && authToken) openSession(event.data.sessionId);
  });
}

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  if (document.getElementById('app-modal')?.style.display === 'flex') renderAppModal();
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  showToast('App instalada');
  renderAppModal();
});

// Quitar las notificaciones ya mostradas al volver a la app
function clearShownNotifications() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.getRegistration()
    .then(reg => reg ? reg.getNotifications() : [])
    .then(list => list.forEach(n => n.close()))
    .catch(() => {});
}

async function currentPushSubscription() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

function base64UrlToUint8Array(value) {
  const base64 = (value + '='.repeat((4 - value.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64), c => c.charCodeAt(0));
}

async function enablePush() {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Has bloqueado las notificaciones para esta web');
  const reg = await navigator.serviceWorker.ready;
  const keyRes = await authFetch('/api/push/key');
  const { publicKey } = await keyRes.json();
  let sub = await reg.pushManager.getSubscription();
  // Si el servidor cambió de claves, la suscripción antigua ya no sirve
  if (sub && sub.options?.applicationServerKey) {
    const current = new Uint8Array(sub.options.applicationServerKey);
    const expected = base64UrlToUint8Array(publicKey);
    if (current.length !== expected.length || current.some((b, i) => b !== expected[i])) {
      await sub.unsubscribe();
      sub = null;
    }
  }
  if (!sub) {
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToUint8Array(publicKey) });
  }
  const res = await authFetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subscription: sub.toJSON() })
  });
  if (!res.ok) throw new Error('El servidor no ha aceptado la suscripción');
}

async function disablePush() {
  const sub = await currentPushSubscription();
  if (!sub) return;
  if (authToken) {
    await authFetch('/api/push/unsubscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: sub.endpoint })
    }).catch(() => {});
  }
  await sub.unsubscribe();
}

async function renderAppModal() {
  const installHint = document.getElementById('app-install-hint');
  const installBtn = document.getElementById('btn-app-install');
  const pushHint = document.getElementById('app-push-hint');
  const pushBtn = document.getElementById('btn-app-push');
  if (!installHint || !pushHint) return;

  installBtn.hidden = true;
  installBtn.textContent = 'Instalar app';
  delete installBtn.dataset.action;
  const versionSection = document.getElementById('app-version-section');
  const appVersion = inAndroidApp() && typeof window.BlueChatAndroid.appVersion === 'function' ? window.BlueChatAndroid.appVersion() : '';
  if (versionSection) versionSection.hidden = !appVersion;
  if (appVersion) document.getElementById('app-version-hint').textContent = `Tienes BlueChat ${appVersion} para Android. Mira qué hay de nuevo y actualiza la app desde aquí.`;
  if (inAndroidApp()) {
    installHint.textContent = 'Estás usando la app de Android, conectada a este servidor.';
    installBtn.textContent = 'Cambiar de servidor';
    installBtn.dataset.action = 'change-server';
    installBtn.hidden = false;
    pushHint.innerHTML = 'La app de Android no recibe notificaciones push. Si quieres los avisos, instala BlueChat desde <strong>Chrome</strong> (menú ⋮ → <em>Instalar aplicación</em>).';
    pushBtn.hidden = true;
    return;
  }
  if (!window.isSecureContext) {
    installHint.innerHTML = 'Para instalarla hace falta abrir BlueChat por <strong>HTTPS</strong>. Instálala en el servidor con <code>bash deploy/install-linux.sh --tailscale</code> y entra por la dirección <code>https://…ts.net</code>.';
  } else if (isStandalone()) {
    installHint.textContent = 'Ya la estás usando como app instalada.';
  } else if (deferredInstallPrompt) {
    installHint.textContent = 'Añade BlueChat a tu pantalla de inicio: se abre a pantalla completa, como una app más.';
    installBtn.hidden = false;
  } else if (isIos()) {
    installHint.innerHTML = 'En Safari, toca <strong>Compartir</strong> y después <strong>Añadir a pantalla de inicio</strong>. En iPhone las notificaciones solo funcionan desde la app instalada.';
  } else {
    installHint.innerHTML = 'Abre el menú del navegador y elige <strong>Instalar aplicación</strong> (o <strong>Añadir a pantalla de inicio</strong>).';
  }

  pushBtn.hidden = true;
  if (!window.isSecureContext) {
    pushHint.textContent = 'Las notificaciones también necesitan HTTPS.';
  } else if (!pushSupported()) {
    pushHint.textContent = isIos() && !isStandalone()
      ? 'Instala la app primero (paso anterior) y actívalas desde ella.'
      : 'Este navegador no admite notificaciones push.';
  } else if (Notification.permission === 'denied') {
    pushHint.textContent = 'Las has bloqueado para esta web. Actívalas en los ajustes del navegador o del móvil y vuelve aquí.';
  } else {
    const sub = await currentPushSubscription().catch(() => null);
    const on = !!sub && Notification.permission === 'granted';
    pushHint.textContent = on
      ? 'Activadas en este dispositivo: te avisa cuando Blue termina o necesita permiso y no tienes la app a la vista.'
      : 'Recibe un aviso cuando Blue termine una tarea o necesite tu permiso, aunque tengas la app cerrada.';
    pushBtn.textContent = on ? 'Desactivar en este dispositivo' : 'Activar notificaciones';
    pushBtn.dataset.on = on ? '1' : '';
    pushBtn.hidden = false;
  }
}

function openAppModal() {
  closeAllDropdowns();
  closeMobileSidebar();
  document.getElementById('app-modal').style.display = 'flex';
  renderAppModal();
}

function closeAppModal() {
  document.getElementById('app-modal').style.display = 'none';
}

function setupAppInstall() {
  // En la app de Android el menú enseña la versión instalada
  const androidVersion = inAndroidApp() && typeof window.BlueChatAndroid.appVersion === 'function' ? window.BlueChatAndroid.appVersion() : '';
  const appRowLabel = document.querySelector('#btn-user-app span');
  if (androidVersion && appRowLabel) appRowLabel.textContent = `App y novedades · v${androidVersion}`;
  document.getElementById('btn-user-app')?.addEventListener('click', openAppModal);
  document.getElementById('btn-close-app')?.addEventListener('click', closeAppModal);
  document.getElementById('app-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'app-modal') closeAppModal();
  });

  document.getElementById('btn-app-install')?.addEventListener('click', async (e) => {
    if (e.currentTarget.dataset.action === 'change-server') {
      window.BlueChatAndroid.changeServer();
      return;
    }
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice.catch(() => null);
    deferredInstallPrompt = null;
    renderAppModal();
  });

  document.getElementById('btn-app-whatsnew')?.addEventListener('click', () => {
    // Apps anteriores sin la hoja de novedades: al menos buscan actualizaciones
    if (typeof window.BlueChatAndroid?.showWhatsNew === 'function') window.BlueChatAndroid.showWhatsNew();
    else window.BlueChatAndroid?.checkUpdates?.();
    closeAppModal();
  });

  document.getElementById('btn-app-push')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      if (btn.dataset.on) {
        await disablePush();
        showToast('Notificaciones desactivadas');
      } else {
        await enablePush();
        showToast('Notificaciones activadas');
      }
    } catch (err) {
      showToast(err.message || 'No se pudieron activar las notificaciones');
    } finally {
      btn.disabled = false;
      renderAppModal();
    }
  });
}


// Sincronización entre dispositivos: varios avisos seguidos se juntan en una sola descarga de la lista
let sessionsRefreshTimer = null;
function scheduleSessionsRefresh() {
  clearTimeout(sessionsRefreshTimer);
  sessionsRefreshTimer = setTimeout(async () => {
    try {
      const res = await authFetch('/api/sessions');
      const data = await res.json();
      const sessions = data.sessions || [];
      renderSessionsList(sessions);
      // La conversación abierta se borró en otro dispositivo
      if (activeSessionId && !incognitoMode && !isRunning && !sessions.some(s => s.id === activeSessionId)) {
        newChat();
        showToast('Esta conversación se eliminó en otro dispositivo');
      }
    } catch (e) {
      // se reintenta con el siguiente aviso
    }
  }, 250);
}
