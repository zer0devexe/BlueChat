/**
 * Interfaz de administrador para la sesión OAuth de Gemini CLI:
 * - Aviso en pantalla si la renovación automática falla y requiere iniciar sesión.
 * - Panel «Cuenta de Gemini» con correo conectado, renovación manual, cierre de sesión
 *   y flujo «Cambiar cuenta de Gemini» (URL de Google + código de autorización).
 */
export function createGeminiAuthUI({
  authFetch,
  isAdmin,
  getGeminiProviderStatus,
  applyProvidersStatus,
  openKeyModal,
  showToast
}) {
  let authDetail = null;
  let busy = false;

  const el = (id) => document.getElementById(id);

  function currentSnapshot() {
    const prov = getGeminiProviderStatus() || {};
    return {
      loggedIn: authDetail ? authDetail.loggedIn : prov.loggedIn,
      hasCredentials: authDetail ? authDetail.hasCredentials : !!prov.loggedIn,
      account: authDetail ? authDetail.account : (prov.account || null),
      expiresAt: authDetail ? authDetail.expiresAt : (prov.expiresAt || null),
      expired: authDetail ? authDetail.expired : !!prov.expired,
      hasRefreshToken: authDetail ? authDetail.hasRefreshToken : !!prov.hasRefreshToken,
      refreshing: authDetail ? authDetail.refreshing : !!prov.refreshing,
      needsReauth: prov.backend === 'antigravity' ? false : (authDetail ? authDetail.needsReauth : !!prov.needsReauth),
      notice: prov.backend === 'antigravity' ? null : (authDetail ? authDetail.notice : (prov.notice || null)),
      lastRefreshAt: authDetail ? authDetail.lastRefreshAt : (prov.lastRefreshAt || null),
      loginFlow: authDetail?.loginFlow || { status: 'idle', authUrl: null, expiresAt: null, error: null },
      backend: prov.backend || 'gemini'
    };
  }

  function formatDateTime(ts) {
    if (!ts) return '';
    try {
      return new Intl.DateTimeFormat('es-ES', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(ts));
    } catch {
      return '';
    }
  }

  function setStatusMessage(text, { isError = false } = {}) {
    const statusEl = el('gemini-account-status');
    if (!statusEl) return;
    statusEl.textContent = text || '';
    statusEl.classList.toggle('is-error', !!isError && !!text);
  }

  function renderNotice() {
    const banner = el('gemini-auth-notice');
    if (!banner) return;
    const snap = currentSnapshot();
    const show = isAdmin() && snap.needsReauth && snap.backend !== 'antigravity';
    banner.hidden = !show;
    if (!show) return;
    const textEl = el('gemini-auth-notice-text');
    if (textEl) {
      textEl.textContent = snap.notice
        || 'La sesión de Gemini ha caducado y no se pudo renovar automáticamente. Usa «Cambiar cuenta de Gemini» para volver a conectarla.';
    }
  }

  function renderPanel() {
    const panel = el('gemini-account-panel');
    if (!panel) return;
    const admin = isAdmin();
    panel.hidden = !admin;
    if (!admin) return;

    const snap = currentSnapshot();
    const emailEl = el('gemini-account-email');
    const badgeEl = el('gemini-account-badge');
    const metaEl = el('gemini-account-meta');
    const alertEl = el('gemini-account-alert');
    const btnSwitch = el('btn-gemini-switch-account');
    const btnRefresh = el('btn-gemini-refresh-token');
    const btnLogout = el('btn-gemini-logout-account');
    const flowEl = el('gemini-login-flow');
    const openLink = el('gemini-login-open-link');
    const urlPreview = el('gemini-login-url-preview');
    const btnComplete = el('btn-gemini-complete-login');
    const btnCancel = el('btn-gemini-cancel-login');

    if (emailEl) {
      if (snap.account) {
        emailEl.textContent = snap.account;
      } else if (snap.hasCredentials) {
        emailEl.textContent = 'Cuenta de Google conectada (correo pendiente de verificar)';
      } else {
        emailEl.textContent = 'Sin cuenta de Google conectada';
      }
    }

    if (badgeEl) {
      badgeEl.className = 'gemini-account-badge';
      if (snap.refreshing) {
        badgeEl.textContent = 'Renovando…';
        badgeEl.classList.add('is-warn');
      } else if (snap.needsReauth) {
        badgeEl.textContent = 'Requiere acceso';
        badgeEl.classList.add('is-error');
      } else if (snap.loggedIn && snap.hasCredentials) {
        badgeEl.textContent = 'Conectada';
        badgeEl.classList.add('is-ok');
      } else if (snap.loginFlow.status === 'pending' || snap.loginFlow.status === 'completing') {
        badgeEl.textContent = 'Esperando código';
        badgeEl.classList.add('is-warn');
      } else {
        badgeEl.textContent = 'Sin conectar';
      }
    }

    if (metaEl) {
      const parts = [];
      if (snap.backend === 'antigravity') {
        parts.push('Motor activo: Antigravity (esta sección gestiona la cuenta OAuth de Gemini CLI)');
      } else {
        parts.push('Motor activo: Gemini CLI (OAuth de Google)');
      }
      if (snap.hasCredentials && snap.expiresAt) {
        const formatted = formatDateTime(snap.expiresAt);
        if (formatted) {
          parts.push(snap.expired ? `Token caducado (${formatted})` : `Renovación automática activa · token hasta ${formatted}`);
        }
      }
      if (snap.hasCredentials && !snap.hasRefreshToken) {
        parts.push('Sin refresh_token: usa «Cambiar cuenta de Gemini» para activar la renovación automática');
      }
      metaEl.textContent = parts.join(' · ');
    }

    if (alertEl) {
      const alertMsg = snap.loginFlow.error || (snap.needsReauth ? snap.notice : null);
      if (alertMsg) {
        alertEl.textContent = alertMsg;
        alertEl.style.display = 'block';
      } else {
        alertEl.textContent = '';
        alertEl.style.display = 'none';
      }
    }

    if (btnSwitch) btnSwitch.disabled = busy;
    if (btnRefresh) {
      btnRefresh.hidden = !snap.hasCredentials;
      btnRefresh.disabled = busy || snap.refreshing;
    }
    if (btnLogout) {
      btnLogout.hidden = !snap.hasCredentials;
      btnLogout.disabled = busy;
    }

    const flowActive = !!(snap.loginFlow && snap.loginFlow.authUrl && (snap.loginFlow.status === 'pending' || snap.loginFlow.status === 'completing'));
    if (flowEl) flowEl.hidden = !flowActive;
    if (flowActive) {
      if (openLink) openLink.href = snap.loginFlow.authUrl;
      if (urlPreview) urlPreview.value = snap.loginFlow.authUrl;
      if (btnComplete) btnComplete.disabled = busy || snap.loginFlow.status === 'completing';
      if (btnCancel) btnCancel.disabled = busy;
    }
  }

  async function load({ silent = false } = {}) {
    if (!isAdmin()) {
      authDetail = null;
      renderNotice();
      renderPanel();
      return;
    }
    try {
      const res = await authFetch('/api/providers/gemini/auth');
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (data.auth) authDetail = data.auth;
      if (data.providers) applyProvidersStatus(data.providers);
      renderNotice();
      renderPanel();
    } catch {
      if (!silent) setStatusMessage('No se pudo consultar el estado de la cuenta de Gemini.', { isError: true });
    }
  }

  async function refreshToken() {
    if (busy || !isAdmin()) return;
    busy = true;
    setStatusMessage('Renovando sesión de Gemini…');
    renderPanel();
    try {
      const res = await authFetch('/api/providers/gemini/auth/refresh', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (data.auth) authDetail = data.auth;
      if (data.providers) applyProvidersStatus(data.providers);
      if (data.success) {
        setStatusMessage(data.message || 'Sesión de Gemini renovada.');
        showToast('Sesión de Gemini renovada');
      } else {
        setStatusMessage(data.message || data.error || 'No se pudo renovar la sesión de Gemini.', { isError: true });
      }
    } catch {
      setStatusMessage('Error de conexión al renovar la sesión de Gemini.', { isError: true });
    } finally {
      busy = false;
      renderNotice();
      renderPanel();
    }
  }

  async function startSwitch() {
    if (busy || !isAdmin()) return;
    busy = true;
    setStatusMessage('Cerrando la cuenta anterior y preparando el enlace de Google…');
    renderPanel();
    try {
      const res = await authFetch('/api/providers/gemini/auth/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clearCurrent: true })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'No se pudo iniciar el cambio de cuenta de Gemini.');
      }
      if (data.auth) authDetail = data.auth;
      if (data.providers) applyProvidersStatus(data.providers);
      const codeInput = el('gemini-login-code-input');
      if (codeInput) codeInput.value = '';
      setStatusMessage('Abre el enlace de Google con tu nueva cuenta y pega aquí el código de autorización.');
      showToast('Sesión anterior cerrada. Abre el enlace de Google para conectar la nueva cuenta.');
    } catch (err) {
      setStatusMessage(err.message || 'No se pudo iniciar el cambio de cuenta.', { isError: true });
    } finally {
      busy = false;
      renderNotice();
      renderPanel();
      el('gemini-login-code-input')?.focus();
    }
  }

  async function completeSwitch() {
    if (busy || !isAdmin()) return;
    const codeInput = el('gemini-login-code-input');
    const code = codeInput?.value.trim() || '';
    if (!code) {
      setStatusMessage('Pega el código de autorización que te mostró Google.', { isError: true });
      codeInput?.focus();
      return;
    }
    busy = true;
    setStatusMessage('Verificando código con Google y guardando sesión…');
    renderPanel();
    try {
      const res = await authFetch('/api/providers/gemini/auth/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code })
      });
      const data = await res.json().catch(() => ({}));
      if (data.auth) authDetail = data.auth;
      if (data.providers) applyProvidersStatus(data.providers);
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'No se pudo completar el inicio de sesión.');
      }
      if (codeInput) codeInput.value = '';
      const label = data.account ? `Cuenta conectada: ${data.account}` : 'Cuenta de Gemini conectada correctamente.';
      setStatusMessage(label);
      showToast(label);
    } catch (err) {
      setStatusMessage(err.message || 'No se pudo completar la conexión.', { isError: true });
    } finally {
      busy = false;
      renderNotice();
      renderPanel();
    }
  }

  async function cancelSwitch() {
    if (busy || !isAdmin()) return;
    busy = true;
    try {
      const res = await authFetch('/api/providers/gemini/auth/cancel', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (data.auth) authDetail = data.auth;
      if (data.providers) applyProvidersStatus(data.providers);
      setStatusMessage('Cambio de cuenta cancelado.');
    } catch {
      setStatusMessage('No se pudo cancelar el flujo.', { isError: true });
    } finally {
      busy = false;
      renderNotice();
      renderPanel();
    }
  }

  async function logout() {
    if (busy || !isAdmin()) return;
    busy = true;
    setStatusMessage('Cerrando sesión de Gemini…');
    renderPanel();
    try {
      const res = await authFetch('/api/providers/gemini/auth/logout', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) throw new Error(data.error || 'No se pudo cerrar sesión.');
      if (data.auth) authDetail = data.auth;
      if (data.providers) applyProvidersStatus(data.providers);
      setStatusMessage('Sesión de Gemini cerrada. Pulsa «Cambiar cuenta de Gemini» para conectar otra cuenta.');
      showToast('Sesión de Gemini cerrada');
    } catch (err) {
      setStatusMessage(err.message || 'No se pudo cerrar sesión.', { isError: true });
    } finally {
      busy = false;
      renderNotice();
      renderPanel();
    }
  }

  function bindEvents() {
    el('btn-gemini-switch-account')?.addEventListener('click', startSwitch);
    el('btn-gemini-refresh-token')?.addEventListener('click', refreshToken);
    el('btn-gemini-logout-account')?.addEventListener('click', logout);
    el('btn-gemini-complete-login')?.addEventListener('click', completeSwitch);
    el('btn-gemini-cancel-login')?.addEventListener('click', cancelSwitch);
    el('gemini-login-code-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        completeSwitch();
      }
    });
    el('btn-gemini-copy-url')?.addEventListener('click', async () => {
      const url = el('gemini-login-url-preview')?.value;
      if (!url) return;
      try {
        await navigator.clipboard.writeText(url);
        showToast('Enlace de Google copiado');
      } catch {
        el('gemini-login-url-preview')?.select();
        showToast('Selecciona y copia el enlace del cuadro');
      }
    });
    el('btn-gemini-notice-refresh')?.addEventListener('click', refreshToken);
    el('btn-gemini-notice-switch')?.addEventListener('click', () => {
      openKeyModal();
      setTimeout(() => {
        el('gemini-account-panel')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    });
  }

  function handleWsUpdate(data) {
    if (data?.auth) authDetail = data.auth;
    if (data?.providers) applyProvidersStatus(data.providers);
    renderNotice();
    renderPanel();
  }

  function syncFromStatus() {
    renderNotice();
    renderPanel();
  }

  bindEvents();

  return {
    load,
    handleWsUpdate,
    syncFromStatus
  };
}
