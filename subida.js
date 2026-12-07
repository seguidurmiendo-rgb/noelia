'use strict';

const API_URL = 'https://script.google.com/macros/s/AKfycbznkWrgiymjidOLTSMAcb67D9WWhJ28nStM_R_3gzWYbZxCe0G2YUPyFovIlt_HgjRf/exec';
const SESSION_TOKEN_KEY = 'vittoria_admin_token';
const SESSION_MODE_KEY = 'vittoria_admin_auth_mode';
const PERSISTENT_TOKEN_KEY = 'vittoria_subida_persistent_token';

const CHUNK_SIZE = 3 * 1024 * 1024; // 3 MiB exacto (múltiplo de 256 KiB para Drive Resumable Upload)
const MAX_PDF_BYTES = 150 * 1024 * 1024; // 150 MB
const AUTO_REFRESH_MS = 30000;

const uploadState = {
    mode: 'LINK',
    selectedFile: null,
    isSubmitting: false,
    refreshTimerId: null
};

function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
        window.lucide.createIcons();
    }
}

function createIcon(name) {
    const i = document.createElement('i');
    i.setAttribute('data-lucide', name);
    i.setAttribute('aria-hidden', 'true');
    return i;
}

function formatFileSize(bytes) {
    const num = Number(bytes) || 0;
    if (num >= 1024 * 1024) {
        return (num / (1024 * 1024)).toFixed(2) + ' MB';
    }
    if (num >= 1024) {
        return Math.round(num / 1024) + ' KB';
    }
    return num + ' B';
}

function formatFechaHoraAR(valor) {
    if (!valor) return '-';
    const d = new Date(valor);
    if (isNaN(d.getTime())) return String(valor);
    return d.toLocaleString('es-AR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    });
}

function isSafeHttpUrl(url) {
    if (!url || typeof url !== 'string') return false;
    try {
        const parsed = new URL(url.trim());
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
        return false;
    }
}

function extractSafeUrlFromText(text) {
    if (!text || typeof text !== 'string') return null;
    const match = text.match(/https:\/\/[^\s<>"']+/i);
    if (!match) return null;
    return isSafeHttpUrl(match[0]) ? match[0] : null;
}

function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    const chunkBlock = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkBlock) {
        const slice = bytes.subarray(i, i + chunkBlock);
        binary += String.fromCharCode.apply(null, slice);
    }
    return btoa(binary);
}

// ── Inicialización ────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
    refreshIcons();

    if (window.Swal) {
        window.Swal = window.Swal.mixin({
            background: '#FFFFFF',
            color: '#2B211E',
            confirmButtonColor: '#9A5647',
            cancelButtonColor: '#635550'
        });
    }

    bindEvents();
    restoreSessionIfPresent();
});

function bindEvents() {
    document.getElementById('login-form').addEventListener('submit', handleLoginSubmit);
    document.getElementById('btn-logout').addEventListener('click', () => logout(false));

    document.getElementById('btn-dismiss-setup-banner').addEventListener('click', () => {
        document.getElementById('backend-setup-banner').classList.add('hidden');
    });

    // Selector de marca (mostrar campo extra si elige NUEVA)
    document.getElementById('catalogo-marca').addEventListener('change', (e) => {
        const grupoNueva = document.getElementById('grupo-marca-nueva');
        const inputNueva = document.getElementById('catalogo-marca-nueva');
        if (e.target.value === 'NUEVA') {
            grupoNueva.classList.remove('hidden');
            inputNueva.focus();
        } else {
            grupoNueva.classList.add('hidden');
            inputNueva.value = '';
        }
    });

    // Pestañas Link vs PDF
    document.getElementById('tab-mode-link').addEventListener('click', () => setUploadMode('LINK'));
    document.getElementById('tab-mode-pdf').addEventListener('click', () => setUploadMode('PDF'));

    // Selector y Dropzone de PDF
    const fileInput = document.getElementById('catalogo-pdf');
    const dropzone = document.getElementById('pdf-dropzone');

    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            fileInput.click();
        }
    });

    dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('is-dragover');
    });

    dropzone.addEventListener('dragleave', () => {
        dropzone.classList.remove('is-dragover');
    });

    dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('is-dragover');
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
            selectPdfFile(e.dataTransfer.files[0]);
        }
    });

    fileInput.addEventListener('change', (e) => {
        if (e.target.files && e.target.files[0]) {
            selectPdfFile(e.target.files[0]);
        }
    });

    document.getElementById('btn-clear-pdf').addEventListener('click', clearSelectedPdf);

    // Envío del formulario principal
    document.getElementById('form-subida-catalogo').addEventListener('submit', handleSubmitCatalogo);

    // Actualizar cola manualmente
    document.getElementById('btn-refresh-queue').addEventListener('click', () => loadColaCatalogos(false));

    // Delegación para cancelar ítems pendientes
    document.getElementById('queue-list').addEventListener('click', (e) => {
        const btnCancel = e.target.closest('button[data-action="cancel-item"]');
        if (btnCancel && btnCancel.dataset.id) {
            cancelarItemCola(btnCancel.dataset.id);
        }
    });

    // Refresco automático al volver a la pestaña
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && isAuthenticated() && !uploadState.isSubmitting) {
            loadColaCatalogos(true);
        }
    });
}

// ── Autenticación y Sesión ────────────────────────────
function getActiveToken() {
    return sessionStorage.getItem(SESSION_TOKEN_KEY) || localStorage.getItem(PERSISTENT_TOKEN_KEY) || '';
}

function isAuthenticated() {
    return Boolean(getActiveToken());
}

function restoreSessionIfPresent() {
    let token = sessionStorage.getItem(SESSION_TOKEN_KEY);
    if (!token) {
        const savedToken = localStorage.getItem(PERSISTENT_TOKEN_KEY);
        if (savedToken) {
            token = savedToken;
            sessionStorage.setItem(SESSION_TOKEN_KEY, savedToken);
            sessionStorage.setItem(SESSION_MODE_KEY, 'token');
        }
    }

    if (token) {
        enterAppShell();
    }
}

async function handleLoginSubmit(e) {
    e.preventDefault();
    const userInput = document.getElementById('login-user');
    const passInput = document.getElementById('login-pass');
    const rememberInput = document.getElementById('login-remember');
    const submitBtn = document.getElementById('btn-login-submit');

    const user = userInput.value.trim();
    const pass = passInput.value;
    const remember = Boolean(rememberInput && rememberInput.checked);

    if (!user || !pass) {
        Swal.fire({
            icon: 'warning',
            title: 'Datos incompletos',
            text: 'Ingresá tu usuario y contraseña.'
        });
        return;
    }

    submitBtn.disabled = true;
    const spanEl = submitBtn.querySelector('span');
    if (spanEl) spanEl.textContent = 'Verificando...';

    try {
        const res = await apiCall('login', { user, pass, remember }, {
            silentError: true,
            returnRaw: true,
            skipAuthCheck: true,
            timeoutMs: 15000
        });

        if (res && res.success === true && res.token) {
            sessionStorage.setItem(SESSION_TOKEN_KEY, res.token);
            sessionStorage.setItem(SESSION_MODE_KEY, 'token');
            if (remember) {
                localStorage.setItem(PERSISTENT_TOKEN_KEY, res.token);
            } else {
                localStorage.removeItem(PERSISTENT_TOKEN_KEY);
            }
            passInput.value = '';
            enterAppShell();
            return;
        }

        Swal.fire({
            icon: 'error',
            title: 'Acceso Denegado',
            text: (res && res.error) || 'Usuario o contraseña incorrectos.'
        });
    } catch (err) {
        Swal.fire({
            icon: 'error',
            title: 'Error de conexión',
            text: (err && err.message) || 'No se pudo conectar con el servidor.'
        });
    } finally {
        submitBtn.disabled = false;
        if (spanEl) spanEl.textContent = 'Ingresar';
    }
}

function enterAppShell() {
    document.getElementById('login-overlay').classList.add('hidden');
    document.getElementById('app-shell').classList.remove('hidden');
    refreshIcons();
    loadColaCatalogos(false);
    startAutoRefresh();
}

function logout(sessionExpired = false) {
    stopAutoRefresh();
    sessionStorage.removeItem(SESSION_TOKEN_KEY);
    sessionStorage.removeItem(SESSION_MODE_KEY);
    localStorage.removeItem(PERSISTENT_TOKEN_KEY);

    clearSelectedPdf();
    const formSubida = document.getElementById('form-subida-catalogo');
    if (formSubida) formSubida.reset();
    document.getElementById('grupo-marca-nueva').classList.add('hidden');
    setUploadMode('LINK');
    hideProgress();

    const queueList = document.getElementById('queue-list');
    if (queueList) queueList.replaceChildren();
    document.getElementById('backend-setup-banner').classList.add('hidden');

    document.getElementById('app-shell').classList.add('hidden');
    document.getElementById('login-overlay').classList.remove('hidden');

    if (sessionExpired) {
        Swal.fire({
            icon: 'info',
            title: 'Sesión expirada',
            text: 'Tu sesión venció. Volvé a iniciar sesión para continuar.'
        });
    }
}

function startAutoRefresh() {
    stopAutoRefresh();
    uploadState.refreshTimerId = window.setInterval(() => {
        if (document.visibilityState === 'visible' && isAuthenticated() && !uploadState.isSubmitting) {
            loadColaCatalogos(true);
        }
    }, AUTO_REFRESH_MS);
}

function stopAutoRefresh() {
    if (uploadState.refreshTimerId !== null) {
        window.clearInterval(uploadState.refreshTimerId);
        uploadState.refreshTimerId = null;
    }
}

// ── Peticiones a Apps Script con AbortController ──────
async function apiCall(action, payload = null, options = {}) {
    const {
        silentError = false,
        returnRaw = false,
        skipAuthCheck = false,
        timeoutMs = 20000
    } = options;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const token = getActiveToken();
        const bodyObj = { action, payload };
        if (token) {
            bodyObj.token = token;
        }

        const res = await fetch(API_URL, {
            method: 'POST',
            body: JSON.stringify(bodyObj),
            signal: controller.signal
        });

        const text = await res.text();
        let data = null;
        try {
            data = JSON.parse(text);
        } catch {
            throw new Error('La respuesta del servidor no tiene formato JSON válido.');
        }

        if (!skipAuthCheck && data && (data.unauthorized === true || data.error === 'UNAUTHORIZED')) {
            logout(true);
            return null;
        }

        if (returnRaw) {
            return data;
        }

        if (!res.ok) {
            throw new Error((data && data.error) || `Error HTTP ${res.status}`);
        }

        if (data && data.error) {
            throw new Error(data.error);
        }

        return data;
    } catch (err) {
        const isAbort = err && err.name === 'AbortError';
        const message = isAbort
            ? 'El servidor tardó demasiado en responder. Verificá tu conexión e intentá nuevamente.'
            : (err && err.message ? err.message : 'Error inesperado de conexión.');
        console.error(`[apiCall:${action}]`, err);
        if (!silentError) {
            Swal.fire('Error', message, 'error');
        }
        return null;
    } finally {
        clearTimeout(timer);
    }
}

// ── UI del Formulario (Modos, Archivo y Progreso) ─────
function setUploadMode(mode) {
    uploadState.mode = mode === 'PDF' ? 'PDF' : 'LINK';

    const tabLink = document.getElementById('tab-mode-link');
    const tabPdf = document.getElementById('tab-mode-pdf');
    const panelLink = document.getElementById('panel-mode-link');
    const panelPdf = document.getElementById('panel-mode-pdf');

    const isPdf = uploadState.mode === 'PDF';
    tabLink.classList.toggle('active', !isPdf);
    tabLink.setAttribute('aria-selected', String(!isPdf));
    tabPdf.classList.toggle('active', isPdf);
    tabPdf.setAttribute('aria-selected', String(isPdf));

    panelLink.classList.toggle('hidden', isPdf);
    panelPdf.classList.toggle('hidden', !isPdf);
}

function selectPdfFile(file) {
    const isPdfMime = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (!isPdfMime) {
        Swal.fire('Formato inválido', 'Por favor seleccioná un archivo PDF válido (.pdf).', 'warning');
        return;
    }
    if (file.size <= 0) {
        Swal.fire('Archivo vacío', 'El PDF seleccionado está vacío.', 'warning');
        return;
    }
    if (file.size > MAX_PDF_BYTES) {
        Swal.fire('Archivo demasiado grande', 'El límite máximo permitido es 150 MB.', 'warning');
        return;
    }

    uploadState.selectedFile = file;
    document.getElementById('pdf-selected-name').textContent = file.name;
    document.getElementById('pdf-selected-size').textContent = formatFileSize(file.size);
    document.getElementById('pdf-selected-box').classList.remove('hidden');
}

function clearSelectedPdf() {
    uploadState.selectedFile = null;
    const input = document.getElementById('catalogo-pdf');
    if (input) input.value = '';
    const box = document.getElementById('pdf-selected-box');
    if (box) box.classList.add('hidden');
}

function updateProgress(pct, label) {
    const box = document.getElementById('upload-progress-box');
    const bar = document.getElementById('upload-progress-bar');
    const pctEl = document.getElementById('upload-progress-pct');
    const labelEl = document.getElementById('upload-progress-label');

    const safePct = Math.max(0, Math.min(100, Math.round(pct)));
    box.classList.remove('hidden');
    bar.style.width = safePct + '%';
    pctEl.textContent = safePct + '%';
    if (label) labelEl.textContent = label;
}

function hideProgress() {
    const box = document.getElementById('upload-progress-box');
    const bar = document.getElementById('upload-progress-bar');
    const pctEl = document.getElementById('upload-progress-pct');
    if (box) box.classList.add('hidden');
    if (bar) bar.style.width = '0%';
    if (pctEl) pctEl.textContent = '0%';
}

// ── Subida Resumable / Chunks de PDF ──────────────────
async function uploadChunkWithRetry(payload, maxRetries = 2) {
    let lastError = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const res = await apiCall('uploadCatalogChunk', payload, {
            silentError: true,
            returnRaw: true,
            timeoutMs: 65000
        });

        if (res === null) {
            // Sesión expirada o error de red
            lastError = new Error('Falló la transferencia del bloque. Verificá tu conexión.');
        } else if (res.error) {
            lastError = new Error(res.error);
        } else if (res.success === true) {
            return res;
        } else {
            lastError = new Error('Respuesta inesperada al subir el bloque.');
        }

        if (attempt < maxRetries) {
            await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
        }
    }
    throw lastError || new Error('No se pudo subir el archivo PDF.');
}

async function subirPdfPorBloques(file, marca, onProgress) {
    onProgress(4, 'Iniciando subida a Drive...');

    const initRes = await apiCall('initCatalogUpload', {
        fileName: file.name,
        mimeType: 'application/pdf',
        size: file.size,
        marca
    }, {
        silentError: true,
        returnRaw: true,
        timeoutMs: 25000
    });

    if (!initRes || initRes.error || !initRes.uploadId) {
        const errMsg = (initRes && initRes.error) || 'No se pudo iniciar la subida. Verificá que Apps Script esté actualizado.';
        throw new Error(errMsg);
    }

    const uploadId = initRes.uploadId;
    const totalChunks = Math.ceil(file.size / CHUNK_SIZE);
    let offset = 0;
    let chunkIndex = 0;
    let finalRes = null;

    while (offset < file.size) {
        chunkIndex += 1;
        const end = Math.min(offset + CHUNK_SIZE, file.size);
        const pctStart = Math.round(((offset / file.size) * 85) + 5);
        onProgress(pctStart, `Subiendo bloque ${chunkIndex} de ${totalChunks}...`);

        const buffer = await file.slice(offset, end).arrayBuffer();
        const chunkBase64 = arrayBufferToBase64(buffer);

        const chunkRes = await uploadChunkWithRetry({
            uploadId,
            offset,
            totalSize: file.size,
            chunkBase64
        });

        offset = end;
        const pctDone = Math.round(((offset / file.size) * 85) + 5);
        onProgress(pctDone, `Bloque ${chunkIndex} de ${totalChunks} completado`);

        if (chunkRes.done) {
            finalRes = chunkRes;
        }
    }

    if (!finalRes || !finalRes.fileId || !finalRes.fileUrl) {
        throw new Error('La subida finalizó pero Drive no devolvió la confirmación del archivo.');
    }

    return finalRes;
}

// ── Envío de Formulario a la Cola ─────────────────────
async function handleSubmitCatalogo(e) {
    e.preventDefault();
    if (uploadState.isSubmitting) return;

    const marcaSelect = document.getElementById('catalogo-marca');
    const marcaNuevaInput = document.getElementById('catalogo-marca-nueva');
    const urlInput = document.getElementById('catalogo-url');
    const notasInput = document.getElementById('catalogo-notas');
    const submitBtn = document.getElementById('btn-enviar-catalogo');

    let marca = marcaSelect.value;
    if (marca === 'NUEVA') {
        const customMarca = marcaNuevaInput.value.trim();
        if (!customMarca) {
            Swal.fire('Falta el nombre', 'Escribí el nombre de la marca nueva.', 'warning');
            marcaNuevaInput.focus();
            return;
        }
        marca = customMarca.toUpperCase();
    }

    const notas = notasInput.value.trim();
    let queuePayload = null;

    if (uploadState.mode === 'LINK') {
        const rawUrl = urlInput.value.trim();
        if (!rawUrl) {
            Swal.fire('Falta el link', 'Pegá el enlace del catálogo online para enviarlo.', 'warning');
            urlInput.focus();
            return;
        }
        let parsedUrl;
        try {
            parsedUrl = new URL(rawUrl);
        } catch {
            Swal.fire('Link inválido', 'Ingresá una dirección web válida que empiece con https:// o http://.', 'warning');
            urlInput.focus();
            return;
        }
        if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
            Swal.fire('Protocolo no permitido', 'El enlace debe comenzar con https:// o http://.', 'warning');
            urlInput.focus();
            return;
        }

        queuePayload = {
            marca,
            tipo: 'LINK',
            origen: parsedUrl.href,
            notas
        };
    } else {
        if (!uploadState.selectedFile) {
            Swal.fire('Falta el PDF', 'Seleccioná un archivo PDF antes de enviar.', 'warning');
            return;
        }
    }

    uploadState.isSubmitting = true;
    submitBtn.disabled = true;
    const btnSpan = submitBtn.querySelector('span');
    if (btnSpan) btnSpan.textContent = 'Enviando...';

    try {
        if (uploadState.mode === 'PDF') {
            const file = uploadState.selectedFile;
            const uploaded = await subirPdfPorBloques(file, marca, updateProgress);
            updateProgress(95, 'Registrando en la cola de procesamiento...');
            queuePayload = {
                marca,
                tipo: 'PDF',
                origen: uploaded.fileUrl,
                fileId: uploaded.fileId,
                nombreArchivo: file.name,
                tamanoMb: (file.size / (1024 * 1024)).toFixed(2),
                notas
            };
        } else {
            updateProgress(50, 'Registrando link en la cola...');
        }

        const enqRes = await apiCall('enqueueCatalogo', queuePayload, {
            silentError: true,
            returnRaw: true,
            timeoutMs: 25000
        });

        if (!enqRes || enqRes.error || enqRes.success === false) {
            throw new Error((enqRes && enqRes.error) || 'No se pudo registrar el envío en la cola.');
        }

        updateProgress(100, '¡Enviado a la cola!');

        // Limpiar formulario tras éxito
        urlInput.value = '';
        notasInput.value = '';
        clearSelectedPdf();
        marcaSelect.value = 'AUTO';
        document.getElementById('grupo-marca-nueva').classList.add('hidden');
        marcaNuevaInput.value = '';

        await loadColaCatalogos(true);

        Swal.fire({
            icon: 'success',
            title: '¡En cola para procesar!',
            text: `Envío ${enqRes.id || ''} registrado. La máquina 24h lo tomará automáticamente.`
        });
    } catch (err) {
        Swal.fire({
            icon: 'error',
            title: 'No se pudo completar el envío',
            text: (err && err.message) || 'Ocurrió un error al enviar el catálogo.'
        });
    } finally {
        uploadState.isSubmitting = false;
        submitBtn.disabled = false;
        if (btnSpan) btnSpan.textContent = 'Enviar a la cola';
        window.setTimeout(hideProgress, 900);
    }
}

// ── Cola en Vivo ──────────────────────────────────────
async function loadColaCatalogos(silent = false) {
    const loadingEl = document.getElementById('queue-loading');
    const refreshBtn = document.getElementById('btn-refresh-queue');
    const bannerEl = document.getElementById('backend-setup-banner');

    if (!silent) {
        loadingEl.classList.remove('hidden');
    }
    if (refreshBtn) refreshBtn.disabled = true;

    try {
        const res = await apiCall('getColaCatalogos', null, {
            silentError: true,
            returnRaw: true,
            timeoutMs: 20000
        });

        if (!res) {
            if (!silent) {
                renderQueueError('No se pudo consultar la cola en este momento.');
            }
            return;
        }

        if (res.error && /no reconocida/i.test(String(res.error))) {
            bannerEl.classList.remove('hidden');
            renderQueueError('El servidor Apps Script todavía no tiene activada la cola de catálogos.');
            return;
        }

        if (res.error) {
            if (!silent) {
                renderQueueError(String(res.error));
            }
            return;
        }

        bannerEl.classList.add('hidden');
        const items = Array.isArray(res) ? res : (Array.isArray(res.items) ? res.items : []);
        renderColaCatalogos(items);

        const syncNote = document.getElementById('queue-last-sync');
        if (syncNote) {
            const hora = new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            syncNote.textContent = `Última actualización: ${hora} · Auto-refresco cada 30s`;
        }
    } finally {
        loadingEl.classList.add('hidden');
        if (refreshBtn) refreshBtn.disabled = false;
    }
}

function renderQueueError(message) {
    const listEl = document.getElementById('queue-list');
    listEl.replaceChildren();
    const emptyDiv = document.createElement('div');
    emptyDiv.className = 'queue-empty';
    emptyDiv.textContent = message;
    listEl.appendChild(emptyDiv);
}

function getStatusClass(estado) {
    const norm = String(estado || 'PENDIENTE').trim().toUpperCase();
    switch (norm) {
        case 'PROCESANDO': return 'status-procesando';
        case 'COMPLETADO': return 'status-completado';
        case 'ERROR': return 'status-error';
        case 'CANCELADO': return 'status-cancelado';
        default: return 'status-pendiente';
    }
}

function renderColaCatalogos(items) {
    const listEl = document.getElementById('queue-list');
    listEl.replaceChildren();

    if (!items.length) {
        const empty = document.createElement('div');
        empty.className = 'queue-empty';
        empty.textContent = 'Todavía no hay envíos en la cola. Enviá un link o un PDF desde el formulario.';
        listEl.appendChild(empty);
        return;
    }

    const fragment = document.createDocumentFragment();
    items.slice(0, 20).forEach((item) => {
        const card = document.createElement('article');
        card.className = 'queue-item';

        // Cabecera: Marca + Badge Estado
        const top = document.createElement('div');
        top.className = 'queue-item-top';

        const brand = document.createElement('div');
        brand.className = 'queue-item-brand';
        const marcaLabel = item.Marca === 'AUTO' ? 'Detección automática' : (item.Marca || 'Sin marca');
        brand.textContent = item.ID ? `${marcaLabel} · ${item.ID}` : marcaLabel;

        const estadoText = String(item.Estado || 'PENDIENTE').toUpperCase();
        const badge = document.createElement('span');
        badge.className = `status-badge ${getStatusClass(estadoText)}`;
        badge.textContent = estadoText;

        top.appendChild(brand);
        top.appendChild(badge);
        card.appendChild(top);

        // Metadatos: Tipo + Fecha
        const meta = document.createElement('div');
        meta.className = 'queue-item-meta';

        const chip = document.createElement('span');
        chip.className = 'type-chip';
        const tipoNorm = String(item.Tipo || 'LINK').toUpperCase();
        if (tipoNorm === 'PDF' && item.Tamano_MB) {
            chip.textContent = `PDF · ${item.Tamano_MB} MB`;
        } else {
            chip.textContent = tipoNorm;
        }

        const dateSpan = document.createElement('span');
        dateSpan.textContent = formatFechaHoraAR(item.Fecha);

        meta.appendChild(chip);
        meta.appendChild(dateSpan);
        card.appendChild(meta);

        // Origen (Link o Nombre de archivo)
        const origin = document.createElement('div');
        origin.className = 'queue-item-origin';

        if (tipoNorm === 'PDF') {
            const labelName = item.Nombre_Archivo || 'Archivo PDF en Bandeja';
            if (isSafeHttpUrl(item.Origen)) {
                const a = document.createElement('a');
                a.className = 'queue-item-link';
                a.href = item.Origen;
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
                a.textContent = labelName;
                origin.appendChild(a);
            } else {
                origin.textContent = labelName;
            }
        } else if (isSafeHttpUrl(item.Origen)) {
            const a = document.createElement('a');
            a.className = 'queue-item-link';
            a.href = item.Origen;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.textContent = item.Origen;
            origin.appendChild(a);
        } else {
            origin.textContent = item.Origen || '-';
        }
        card.appendChild(origin);

        // Notas
        if (item.Notas) {
            const notes = document.createElement('div');
            notes.className = 'queue-item-notes';
            notes.textContent = `Notas: ${item.Notas}`;
            card.appendChild(notes);
        }

        // Resultado (+ link Drive si corresponde)
        if (item.Resultado) {
            const resBox = document.createElement('div');
            resBox.className = 'queue-item-result';

            const resText = document.createElement('span');
            resText.textContent = String(item.Resultado);
            resBox.appendChild(resText);

            const driveUrl = extractSafeUrlFromText(item.Resultado);
            if (driveUrl) {
                const driveLink = document.createElement('a');
                driveLink.className = 'queue-item-link';
                driveLink.href = driveUrl;
                driveLink.target = '_blank';
                driveLink.rel = 'noopener noreferrer';
                driveLink.textContent = 'Ver catálogo en Drive';
                resBox.appendChild(driveLink);
            }

            card.appendChild(resBox);
        }

        // Acción Cancelar solo en PENDIENTE
        if (estadoText === 'PENDIENTE' && item.ID) {
            const actions = document.createElement('div');
            actions.className = 'queue-item-actions';

            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'btn-cancel-item';
            cancelBtn.dataset.action = 'cancel-item';
            cancelBtn.dataset.id = String(item.ID);
            cancelBtn.appendChild(createIcon('x-circle'));

            const btnText = document.createElement('span');
            btnText.textContent = 'Cancelar envío';
            cancelBtn.appendChild(btnText);

            actions.appendChild(cancelBtn);
            card.appendChild(actions);
        }

        fragment.appendChild(card);
    });

    listEl.appendChild(fragment);
    refreshIcons();
}

async function cancelarItemCola(itemId) {
    const confirm = await Swal.fire({
        icon: 'question',
        title: '¿Cancelar este envío?',
        text: `El envío ${itemId} pasará a estado CANCELADO y la máquina 24h lo ignorará.`,
        showCancelButton: true,
        confirmButtonText: 'Sí, cancelar',
        cancelButtonText: 'Volver'
    });

    if (!confirm.isConfirmed) return;

    const res = await apiCall('cancelColaCatalogo', { id: itemId }, {
        timeoutMs: 15000
    });

    if (res && res.success) {
        await loadColaCatalogos(true);
        Swal.fire('Cancelado', `El envío ${itemId} fue cancelado.`, 'success');
    }
}
