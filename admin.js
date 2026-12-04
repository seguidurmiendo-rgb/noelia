'use strict';

const API_URL = 'https://script.google.com/macros/s/AKfycbznkWrgiymjidOLTSMAcb67D9WWhJ28nStM_R_3gzWYbZxCe0G2YUPyFovIlt_HgjRf/exec';
const SESSION_TOKEN_KEY = 'vittoria_admin_token';
const SESSION_MODE_KEY = 'vittoria_admin_auth_mode';
const TRANSITION_SALT = 'vittoria-admin-v1';
const TRANSITION_DIGEST = '039fe5989d184df48ea7a5e41b52a51fdd2991ba4f0f7c3c19f92bff8ba05d14';

// Estado global unificado de la aplicación
const state = {
    clientes: [],
    articulos: [],
    pedidos: [],
    pagos: [],
    currentOrderItems: [],
    isEditingCliente: false,
    isEditingArticulo: false,
    modalStack: []
};

let entregaPicker = null;

// ── Utilidades de Seguridad, Formato y Fechas ─────────
function sanitizeForSheet(val) {
    if (typeof val !== 'string') return val;
    const trimmed = val.trim();
    if (/^[=+\-@\t\r]/.test(trimmed)) {
        return "'" + trimmed;
    }
    return trimmed;
}

function formatMoney(value) {
    const num = Number(value) || 0;
    return '$' + num.toLocaleString('es-AR', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}

function parseFechaLocal(valor) {
    if (!valor) return null;
    if (valor instanceof Date && !isNaN(valor.getTime())) {
        return valor;
    }

    const str = String(valor).trim();
    if (!str) return null;

    // YYYY-MM-DD o ISO a medianoche UTC (evita desplazamiento -1 día en Argentina UTC-3)
    const isoDateOnly = str.match(/^(\d{4})-(\d{2})-(\d{2})(?:T00:00:00(?:\.000)?Z)?$/);
    if (isoDateOnly) {
        return new Date(Number(isoDateOnly[1]), Number(isoDateOnly[2]) - 1, Number(isoDateOnly[3]));
    }

    // DD/MM/YYYY o DD-MM-YYYY
    const arDate = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (arDate) {
        return new Date(Number(arDate[3]), Number(arDate[2]) - 1, Number(arDate[1]));
    }

    // ISO completo con hora real
    const parsed = new Date(str);
    return isNaN(parsed.getTime()) ? null : parsed;
}

function formatFechaAR(valor) {
    const d = parseFechaLocal(valor);
    if (!d) return valor ? String(valor) : '-';
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
}

function formatHoyISO() {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

function normalizePhoneAR(phone) {
    if (!phone) return '';
    let digits = String(phone).replace(/\D/g, '');
    if (!digits) return '';
    if (digits.startsWith('00')) digits = digits.slice(2);
    if (digits.startsWith('0')) digits = digits.slice(1);
    if (digits.startsWith('549')) return digits;
    if (digits.startsWith('54')) {
        const rest = digits.slice(2);
        return rest.startsWith('9') ? '54' + rest : '549' + rest;
    }
    if (digits.length === 10) {
        return '549' + digits;
    }
    return digits;
}

async function sha256Hex(message) {
    const bytes = new TextEncoder().encode(message);
    if (window.crypto && window.crypto.subtle) {
        const hashBuffer = await window.crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(hashBuffer))
            .map(b => b.toString(16).padStart(2, '0'))
            .join('');
    }
    return sha256Fallback(bytes);
}

// Fallback SHA-256 estándar únicamente para contextos HTTP no-localhost sin crypto.subtle
function sha256Fallback(data) {
    const K = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    let H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const l = data.length;
    const bitLen = l * 8;
    const paddedLen = Math.ceil((l + 9) / 64) * 64;
    const buf = new Uint8Array(paddedLen);
    buf.set(data);
    buf[l] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);

    const w = new Uint32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));

    for (let i = 0; i < paddedLen; i += 64) {
        for (let t = 0; t < 16; t++) w[t] = view.getUint32(i + t * 4, false);
        for (let t = 16; t < 64; t++) {
            const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
            const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
            w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
        }
        let [a, b, c, d, e, f, g, h] = H;
        for (let t = 0; t < 64; t++) {
            const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
            const ch = (e & f) ^ (~e & g);
            const t1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
            const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const t2 = (S0 + maj) >>> 0;
            h = g; g = f; f = e; e = (d + t1) >>> 0;
            d = c; c = b; b = a; a = (t1 + t2) >>> 0;
        }
        H = [
            (H[0] + a) >>> 0, (H[1] + b) >>> 0, (H[2] + c) >>> 0, (H[3] + d) >>> 0,
            (H[4] + e) >>> 0, (H[5] + f) >>> 0, (H[6] + g) >>> 0, (H[7] + h) >>> 0
        ];
    }
    return H.map(v => v.toString(16).padStart(8, '0')).join('');
}

// Helpers seguros de DOM (construcción por nodos con textContent)
function createIcon(name, className = '') {
    const i = document.createElement('i');
    i.setAttribute('data-lucide', name);
    i.setAttribute('aria-hidden', 'true');
    if (className) i.className = className;
    return i;
}

function createCell(label, content, className = '') {
    const td = document.createElement('td');
    td.dataset.label = label;
    if (className) td.className = className;
    if (content instanceof Node) {
        td.appendChild(content);
    } else {
        td.textContent = content !== undefined && content !== null ? String(content) : '';
    }
    return td;
}

function createEmptyRow(colspan, message) {
    const tr = document.createElement('tr');
    tr.className = 'empty-row';
    const td = document.createElement('td');
    td.colSpan = colspan;
    td.className = 'empty-cell';
    td.textContent = message;
    tr.appendChild(td);
    return tr;
}

function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
        window.lucide.createIcons();
    }
}

function getPedidoTotales(p) {
    let venta = 0;
    let costo = 0;
    if (Array.isArray(p.detalle) && p.detalle.length > 0) {
        p.detalle.forEach(d => {
            const qty = parseInt(d.Cantidad, 10) || 0;
            venta += (parseFloat(d.P_Venta) || 0) * qty;
            costo += (parseFloat(d.P_Compra) || 0) * qty;
        });
    } else {
        venta = parseFloat(p.Total_Venta) || 0;
        costo = parseFloat(p.Total_Costo) || 0;
    }
    const ganancia = (p.Ganancia !== undefined && p.Ganancia !== null && p.Ganancia !== '' && !isNaN(parseFloat(p.Ganancia)))
        ? parseFloat(p.Ganancia)
        : (venta - costo);
    return { venta, costo, ganancia };
}

function getClienteById(clienteId) {
    return state.clientes.find(c => String(c.ID) === String(clienteId)) || null;
}

function formatClienteDisplay(clienteId) {
    const cli = getClienteById(clienteId);
    if (cli && cli.Nombre) {
        return `${cli.Nombre} (${cli.ID})`;
    }
    return String(clienteId || '-');
}

// ── Inicialización Única (DOMContentLoaded) ───────────
document.addEventListener('DOMContentLoaded', () => {
    refreshIcons();

    // Configurar tema editorial luminoso global para SweetAlert2
    if (window.Swal) {
        window.Swal = window.Swal.mixin({
            background: '#FFFFFF',
            color: '#2B211E',
            confirmButtonColor: '#9A5647',
            cancelButtonColor: '#635550'
        });
    }

    // Inicializar Flatpickr
    if (window.flatpickr) {
        entregaPicker = window.flatpickr('#pedido-fecha-entrega', {
            locale: 'es',
            dateFormat: 'Y-m-d',
            minDate: 'today',
            disableMobile: 'true'
        });
    }

    bindGlobalEvents();
    restoreSessionIfPresent();
});

function bindGlobalEvents() {
    // Login
    document.getElementById('login-form').addEventListener('submit', handleLoginSubmit);

    // Logout (escritorio y móvil)
    document.getElementById('btn-logout').addEventListener('click', () => logout(false));
    document.getElementById('btn-logout-mobile').addEventListener('click', () => logout(false));

    // Toggle KPIs en móvil
    const btnToggleKpis = document.getElementById('btn-toggle-mobile-kpis');
    if (btnToggleKpis) {
        btnToggleKpis.addEventListener('click', () => {
            const strip = document.getElementById('mobile-kpis-strip');
            const isHidden = strip.classList.toggle('hidden');
            btnToggleKpis.setAttribute('aria-expanded', String(!isHidden));
        });
    }

    // Cerrar aviso de migración
    document.getElementById('btn-dismiss-migration').addEventListener('click', () => {
        document.getElementById('auth-migration-banner').classList.add('hidden');
    });

    // Navegación desktop + móvil
    document.querySelectorAll('.nav-item, .mobile-nav-item').forEach(item => {
        item.addEventListener('click', (e) => {
            e.preventDefault();
            showView(item.dataset.target);
        });
    });

    // Acciones principales de vistas
    document.getElementById('btn-nuevo-pedido').addEventListener('click', mostrarCrearPedido);
    document.getElementById('btn-volver-pedidos').addEventListener('click', () => showView('view-pedidos'));
    document.getElementById('btn-nuevo-cliente').addEventListener('click', () => {
        state.isEditingCliente = false;
        openModal('modal-cliente');
    });
    document.getElementById('btn-nuevo-articulo').addEventListener('click', () => {
        state.isEditingArticulo = false;
        openModal('modal-articulo');
    });

    // Nuevo pedido: selectores y alta
    document.getElementById('pedido-cliente').addEventListener('click', () => openModal('modal-buscar-cliente'));
    document.getElementById('btn-abrir-buscar-cliente').addEventListener('click', () => openModal('modal-buscar-cliente'));
    document.getElementById('item-search').addEventListener('click', () => openModal('modal-buscar-articulo'));
    document.getElementById('btn-abrir-buscar-articulo').addEventListener('click', () => openModal('modal-buscar-articulo'));
    document.getElementById('btn-agregar-item').addEventListener('click', addOrderItem);
    document.getElementById('btn-submit-pedido').addEventListener('click', submitPedido);

    // Input cantidad: seleccionar texto al enfocar y agregar con Enter
    const qtyInput = document.getElementById('item-qty');
    if (qtyInput) {
        qtyInput.addEventListener('focus', function () {
            this.select();
        });
        qtyInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                addOrderItem();
            }
        });
    }

    // Filtros en vistas
    document.getElementById('filtro-clientes').addEventListener('input', (e) => {
        renderTablaClientes(e.target.value);
    });
    document.getElementById('filtro-articulos').addEventListener('input', (e) => {
        renderTablaArticulos(e.target.value);
    });

    // Buscadores en modales
    document.getElementById('buscador-clientes-modal').addEventListener('input', (e) => {
        renderModalClientes(e.target.value);
    });
    document.getElementById('buscador-articulos-modal').addEventListener('input', (e) => {
        renderModalArticulos(e.target.value);
    });

    // Atajos "Crear nuevo" desde modales de búsqueda
    document.getElementById('btn-crear-cliente-desde-buscador').addEventListener('click', () => {
        closeModal('modal-buscar-cliente');
        state.isEditingCliente = false;
        openModal('modal-cliente');
    });
    document.getElementById('btn-crear-articulo-desde-buscador').addEventListener('click', () => {
        closeModal('modal-buscar-articulo');
        state.isEditingArticulo = false;
        openModal('modal-articulo');
    });

    // Submit de formularios en modales
    document.getElementById('btn-submit-cliente').addEventListener('click', submitCliente);
    document.getElementById('btn-submit-articulo').addEventListener('click', submitArticulo);
    document.getElementById('btn-submit-pago').addEventListener('click', submitPago);

    document.getElementById('form-cliente').addEventListener('submit', (e) => {
        e.preventDefault();
        submitCliente();
    });
    document.getElementById('form-articulo').addEventListener('submit', (e) => {
        e.preventDefault();
        submitArticulo();
    });
    document.getElementById('form-pago').addEventListener('submit', (e) => {
        e.preventDefault();
        submitPago();
    });

    // Botones cerrar modal + clic en backdrop
    document.querySelectorAll('[data-close-modal]').forEach(btn => {
        btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-overlay').forEach(overlay => {
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) {
                closeModal(overlay.id);
            }
        });
    });

    // Tecla Escape cierra el modal superior
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && state.modalStack.length > 0) {
            const topModal = state.modalStack[state.modalStack.length - 1];
            closeModal(topModal);
        }
    });

    // ── Delegación de eventos en tablas y listas dinámicas ──

    // Tabla Pedidos: cambio de estado y botón Ver detalle
    const tbodyPedidos = document.querySelector('#tabla-pedidos tbody');
    tbodyPedidos.addEventListener('change', (e) => {
        const select = e.target.closest('select[data-action="cambiar-estado"]');
        if (select) {
            cambiarEstadoPedido(select.dataset.pedido, select.value);
        }
    });
    tbodyPedidos.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-action="ver-detalle"]');
        if (btn) {
            verDetallePedido(btn.dataset.pedido);
        }
    });

    // Tabla Clientes: botón Editar directo
    document.querySelector('#tabla-clientes tbody').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-action="editar-cliente"]');
        if (btn) {
            editarCliente(btn.dataset.id);
        }
    });

    // Tabla Artículos: botón Editar directo
    document.querySelector('#tabla-articulos tbody').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-action="editar-articulo"]');
        if (btn) {
            editarArticulo(btn.dataset.codigo);
        }
    });

    // Tabla Cobranzas: Abonar y Ver Historial
    document.querySelector('#tabla-cobranzas tbody').addEventListener('click', (e) => {
        const btnAbonar = e.target.closest('button[data-action="abrir-pago"]');
        if (btnAbonar) {
            abrirModalPago(btnAbonar.dataset.pedido, parseFloat(btnAbonar.dataset.saldo) || 0);
            return;
        }
        const btnHistorial = e.target.closest('button[data-action="ver-historial"]');
        if (btnHistorial) {
            verHistorialPagos(btnHistorial.dataset.pedido);
        }
    });

    // Tabla Historial de Pagos: Eliminar pago
    document.querySelector('#tabla-historial-pagos tbody').addEventListener('click', (e) => {
        const btnDel = e.target.closest('button[data-action="eliminar-pago"]');
        if (btnDel) {
            eliminarPago(
                btnDel.dataset.pedido,
                btnDel.dataset.fecha,
                parseFloat(btnDel.dataset.monto) || 0
            );
        }
    });

    // Modal Buscar Cliente: Seleccionar
    document.querySelector('#tabla-modal-clientes tbody').addEventListener('click', (e) => {
        const btnSel = e.target.closest('button[data-action="select-cliente"]');
        if (btnSel) {
            const cli = getClienteById(btnSel.dataset.id);
            if (cli) {
                seleccionarClienteParaPedido(cli.ID, cli.Nombre);
            }
        }
    });

    // Modal Buscar Artículo: Seleccionar
    document.querySelector('#tabla-modal-articulos tbody').addEventListener('click', (e) => {
        const btnSel = e.target.closest('button[data-action="select-articulo"]');
        if (btnSel) {
            const art = state.articulos.find(a => String(a.Codigo) === String(btnSel.dataset.codigo));
            if (art) {
                seleccionarArticuloParaPedido(art.Codigo, art.Descripcion, art.Precio_Venta);
            }
        }
    });

    // Lista de ítems en Nuevo Pedido: Quitar ítem
    document.getElementById('order-items-list').addEventListener('click', (e) => {
        const btnRemove = e.target.closest('button[data-action="remove-item"]');
        if (btnRemove) {
            const idx = parseInt(btnRemove.dataset.index, 10);
            if (!isNaN(idx)) {
                removeOrderItem(idx);
            }
        }
    });
}

// ── Autenticación y Sesión ────────────────────────────
function restoreSessionIfPresent() {
    const mode = sessionStorage.getItem(SESSION_MODE_KEY);
    const token = sessionStorage.getItem(SESSION_TOKEN_KEY);
    if ((mode === 'token' && token) || mode === 'transition') {
        enterDashboard(mode === 'transition');
    }
}

async function handleLoginSubmit(e) {
    e.preventDefault();
    const userInput = document.getElementById('login-user');
    const passInput = document.getElementById('login-pass');
    const submitBtn = document.getElementById('btn-login-submit');

    const user = userInput.value.trim();
    const pass = passInput.value;

    if (!user || !pass) {
        Swal.fire({
            icon: 'warning',
            title: 'Datos incompletos',
            text: 'Ingresá tu usuario y contraseña.'
        });
        return;
    }

    submitBtn.disabled = true;
    const originalSpan = submitBtn.querySelector('span');
    if (originalSpan) originalSpan.textContent = 'Verificando...';

    try {
        // 1) Intento contra backend Apps Script (flujo con token)
        const serverRes = await apiCall('login', { user, pass }, {
            silentError: true,
            returnRaw: true,
            skipAuthCheck: true,
            timeoutMs: 12000
        });

        if (serverRes && serverRes.success === true && serverRes.token) {
            sessionStorage.setItem(SESSION_TOKEN_KEY, serverRes.token);
            sessionStorage.setItem(SESSION_MODE_KEY, 'token');
            enterDashboard(false);
            return;
        }

        // Si el backend ya implementa autenticación pero rechazó las credenciales
        if (serverRes && serverRes.authSupported === true) {
            Swal.fire({
                icon: 'error',
                title: 'Acceso Denegado',
                text: serverRes.error || 'Usuario o contraseña incorrectos.'
            });
            return;
        }

        // 2) Compatibilidad de transición mientras se pega el snippet en Apps Script
        // Comparación por digest SHA-256 (sin credenciales en texto plano en el código)
        const digest = await sha256Hex(`${TRANSITION_SALT}:${user.toLowerCase()}:${pass}`);
        if (digest === TRANSITION_DIGEST) {
            sessionStorage.removeItem(SESSION_TOKEN_KEY);
            sessionStorage.setItem(SESSION_MODE_KEY, 'transition');
            enterDashboard(true);
            return;
        }

        Swal.fire({
            icon: 'error',
            title: 'Acceso Denegado',
            text: 'Usuario o contraseña incorrectos.'
        });
    } finally {
        submitBtn.disabled = false;
        if (originalSpan) originalSpan.textContent = 'Ingresar';
    }
}

function enterDashboard(isTransitionMode) {
    document.getElementById('login-overlay').classList.add('hidden');
    document.getElementById('app-layout').classList.remove('hidden');

    const banner = document.getElementById('auth-migration-banner');
    if (isTransitionMode) {
        banner.classList.remove('hidden');
    } else {
        banner.classList.add('hidden');
    }

    showView('view-pedidos');
    initApp();
}

function logout(sessionExpired = false) {
    sessionStorage.removeItem(SESSION_TOKEN_KEY);
    sessionStorage.removeItem(SESSION_MODE_KEY);

    // Cerrar todos los modales abiertos
    [...state.modalStack].forEach(id => closeModal(id));

    // Limpiar completamente estado en memoria
    state.clientes = [];
    state.articulos = [];
    state.pedidos = [];
    state.pagos = [];
    state.currentOrderItems = [];
    state.isEditingCliente = false;
    state.isEditingArticulo = false;
    state.modalStack = [];

    // Vaciar todos los tbody del DOM
    document.querySelectorAll('tbody').forEach(tb => {
        tb.replaceChildren();
    });

    // Vaciar contenedores dinámicos y formularios
    const orderList = document.getElementById('order-items-list');
    if (orderList) {
        orderList.replaceChildren();
        const emptyMsg = document.createElement('div');
        emptyMsg.className = 'empty-items-msg';
        emptyMsg.textContent = 'Aún no has agregado artículos.';
        orderList.appendChild(emptyMsg);
    }

    ['detalle-pedido-meta', 'detalle-pedido-items', 'detalle-pedido-resumen'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.replaceChildren();
    });

    ['login-form', 'form-pedido', 'form-cliente', 'form-articulo', 'form-pago'].forEach(id => {
        const form = document.getElementById(id);
        if (form) form.reset();
    });

    ['filtro-clientes', 'filtro-articulos', 'buscador-clientes-modal', 'buscador-articulos-modal'].forEach(id => {
        const input = document.getElementById(id);
        if (input) input.value = '';
    });

    updateSidebarStats();

    document.getElementById('auth-migration-banner').classList.add('hidden');
    document.getElementById('app-layout').classList.add('hidden');
    document.getElementById('login-overlay').classList.remove('hidden');

    if (sessionExpired) {
        Swal.fire({
            icon: 'info',
            title: 'Sesión expirada',
            text: 'Tu sesión venció. Volvé a iniciar sesión para continuar.'
        });
    }
}

// ── Carga Inicial ─────────────────────────────────────
async function initApp() {
    await Promise.all([
        loadClientes(),
        loadArticulos(),
        loadPedidos()
    ]);
    // Re-renderizar pedidos y cobranzas tras tener clientes cargados para resolver "Nombre (ID)"
    renderTablaPedidos();
    renderTablePagos();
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
        const token = sessionStorage.getItem(SESSION_TOKEN_KEY);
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
            Swal.fire('Error de conexión', message, 'error');
        }
        return returnRaw ? { error: message } : null;
    } finally {
        clearTimeout(timer);
    }
}

// ── Carga de Datos desde el Backend ───────────────────
async function loadClientes() {
    const loader = document.getElementById('loading-clientes');
    loader.classList.remove('hidden');
    try {
        const data = await apiCall('getClientes');
        if (Array.isArray(data)) {
            state.clientes = data;
        }
        const filtro = document.getElementById('filtro-clientes').value;
        renderTablaClientes(filtro);
    } finally {
        loader.classList.add('hidden');
    }
}

async function loadArticulos() {
    const loader = document.getElementById('loading-articulos');
    loader.classList.remove('hidden');
    try {
        const data = await apiCall('getArticulos');
        if (Array.isArray(data)) {
            state.articulos = data;
        }
        const filtro = document.getElementById('filtro-articulos').value;
        renderTablaArticulos(filtro);
    } finally {
        loader.classList.add('hidden');
    }
}

async function loadPedidos() {
    const loaderPedidos = document.getElementById('loading-pedidos');
    const loaderPagos = document.getElementById('loading-pagos');
    loaderPedidos.classList.remove('hidden');
    loaderPagos.classList.remove('hidden');

    try {
        const [pedidosRes, pagosRes] = await Promise.all([
            apiCall('getPedidos'),
            apiCall('getPagos')
        ]);

        if (Array.isArray(pedidosRes)) {
            state.pedidos = pedidosRes;
        }
        if (Array.isArray(pagosRes)) {
            state.pagos = pagosRes;
        }
    } catch (err) {
        console.error('[loadPedidos]', err);
    } finally {
        loaderPedidos.classList.add('hidden');
        loaderPagos.classList.add('hidden');
        renderTablaPedidos();
        renderTablePagos();
    }
}

// ── Renderizado Seguro de Tablas ──────────────────────
function renderTablaClientes(filtro = '') {
    const tbody = document.querySelector('#tabla-clientes tbody');
    const frag = document.createDocumentFragment();
    const f = String(filtro || '').trim().toLowerCase();

    const lista = state.clientes.filter(c => {
        if (!f) return true;
        const text = `${c.ID || ''} ${c.Nombre || ''} ${c.Telefono || ''} ${c.Direccion || ''}`.toLowerCase();
        return text.includes(f);
    });

    if (lista.length === 0) {
        frag.appendChild(createEmptyRow(5, f ? 'No se encontraron clientes para esa búsqueda.' : 'No hay clientes registrados todavía.'));
    } else {
        lista.forEach(c => {
            const tr = document.createElement('tr');

            const strongId = document.createElement('strong');
            strongId.className = 'cell-strong';
            strongId.textContent = String(c.ID || '');

            const actionsWrap = document.createElement('div');
            actionsWrap.className = 'actions-cell-wrap';

            const btnEdit = document.createElement('button');
            btnEdit.type = 'button';
            btnEdit.className = 'btn-secondary btn-sm-action';
            btnEdit.dataset.action = 'editar-cliente';
            btnEdit.dataset.id = String(c.ID || '');
            btnEdit.appendChild(createIcon('edit-2'));
            const spanEdit = document.createElement('span');
            spanEdit.textContent = 'Editar';
            btnEdit.appendChild(spanEdit);
            actionsWrap.appendChild(btnEdit);

            tr.appendChild(createCell('ID', strongId));
            tr.appendChild(createCell('Nombre Completo', c.Nombre || '-'));
            tr.appendChild(createCell('Teléfono', c.Telefono || '-'));
            tr.appendChild(createCell('Dirección', c.Direccion || '-'));
            tr.appendChild(createCell('Acciones', actionsWrap, 'actions-cell'));

            frag.appendChild(tr);
        });
    }

    tbody.replaceChildren(frag);
    refreshIcons();
}

function renderTablaArticulos(filtro = '') {
    const tbody = document.querySelector('#tabla-articulos tbody');
    const frag = document.createDocumentFragment();
    const f = String(filtro || '').trim().toLowerCase();

    const lista = state.articulos.filter(a => {
        if (!f) return true;
        const text = `${a.Codigo || ''} ${a.Marca || ''} ${a.Descripcion || ''}`.toLowerCase();
        return text.includes(f);
    });

    if (lista.length === 0) {
        frag.appendChild(createEmptyRow(8, f ? 'No se encontraron artículos para esa búsqueda.' : 'No hay artículos cargados todavía.'));
    } else {
        lista.forEach(a => {
            const pCompra = parseFloat(a.Precio_Compra) || 0;
            const pVenta = parseFloat(a.Precio_Venta) || 0;
            const rentBruta = pVenta - pCompra;
            let rentPorcentaje = 0;
            if (pCompra > 0) {
                rentPorcentaje = (rentBruta / pCompra) * 100;
            } else if (pVenta > 0) {
                rentPorcentaje = 100;
            }

            const rentClass = rentBruta > 0 ? 'cell-success' : (rentBruta < 0 ? 'cell-danger' : 'cell-muted');

            const tr = document.createElement('tr');

            const strongCod = document.createElement('strong');
            strongCod.className = 'cell-strong';
            strongCod.textContent = String(a.Codigo || '');

            const marcaBadge = document.createElement('span');
            marcaBadge.className = 'badge';
            marcaBadge.textContent = String(a.Marca || 'OTRA');

            const actionsWrap = document.createElement('div');
            actionsWrap.className = 'actions-cell-wrap';

            const btnEdit = document.createElement('button');
            btnEdit.type = 'button';
            btnEdit.className = 'btn-secondary btn-sm-action';
            btnEdit.dataset.action = 'editar-articulo';
            btnEdit.dataset.codigo = String(a.Codigo || '');
            btnEdit.appendChild(createIcon('edit-2'));
            const spanEdit = document.createElement('span');
            spanEdit.textContent = 'Editar';
            btnEdit.appendChild(spanEdit);
            actionsWrap.appendChild(btnEdit);

            tr.appendChild(createCell('Código', strongCod));
            tr.appendChild(createCell('Marca', marcaBadge));
            tr.appendChild(createCell('Descripción', a.Descripcion || '-'));
            tr.appendChild(createCell('Compra', formatMoney(pCompra)));
            tr.appendChild(createCell('Venta', formatMoney(pVenta), 'cell-price'));
            tr.appendChild(createCell('Rent. ($)', formatMoney(rentBruta), rentClass));
            tr.appendChild(createCell('Rent. (%)', `${rentPorcentaje.toFixed(1)}%`, rentClass));
            tr.appendChild(createCell('Acciones', actionsWrap, 'actions-cell'));

            frag.appendChild(tr);
        });
    }

    tbody.replaceChildren(frag);
    refreshIcons();
}

function renderTablaPedidos() {
    const tbody = document.querySelector('#tabla-pedidos tbody');
    const frag = document.createDocumentFragment();
    const pedidosArr = [...state.pedidos].reverse();

    if (pedidosArr.length === 0) {
        frag.appendChild(createEmptyRow(7, 'No hay pedidos registrados todavía.'));
    } else {
        pedidosArr.forEach(p => {
            const estadoClase = p.Estado === 'Pendiente'
                ? 'status-pendiente'
                : (p.Estado === 'Entregado' ? 'status-entregado' : 'status-cancelado');

            const { venta: totalVenta } = getPedidoTotales(p);
            const tr = document.createElement('tr');

            const strongNum = document.createElement('strong');
            strongNum.className = 'cell-strong';
            strongNum.textContent = String(p.N_Pedido || '');

            // Select de estado
            const selectWrap = document.createElement('div');
            selectWrap.className = 'custom-select-wrapper';

            const select = document.createElement('select');
            select.className = `status-badge ${estadoClase} modern-select`;
            select.dataset.action = 'cambiar-estado';
            select.dataset.pedido = String(p.N_Pedido || '');
            select.setAttribute('aria-label', `Estado del pedido ${p.N_Pedido}`);

            ['Pendiente', 'Entregado', 'Cancelado'].forEach(est => {
                const opt = document.createElement('option');
                opt.value = est;
                opt.textContent = est;
                if (p.Estado === est) opt.selected = true;
                select.appendChild(opt);
            });

            selectWrap.appendChild(select);
            selectWrap.appendChild(createIcon('chevron-down', 'select-icon'));

            // Botón Ver Detalle
            const actionsWrap = document.createElement('div');
            actionsWrap.className = 'actions-cell-wrap';

            const btnDetalle = document.createElement('button');
            btnDetalle.type = 'button';
            btnDetalle.className = 'btn-secondary btn-sm-action';
            btnDetalle.dataset.action = 'ver-detalle';
            btnDetalle.dataset.pedido = String(p.N_Pedido || '');
            btnDetalle.appendChild(createIcon('eye'));
            const spanDet = document.createElement('span');
            spanDet.textContent = 'Ver detalle';
            btnDetalle.appendChild(spanDet);
            actionsWrap.appendChild(btnDetalle);

            tr.appendChild(createCell('N° Pedido', strongNum));
            tr.appendChild(createCell('Fecha', formatFechaAR(p.Fecha)));
            tr.appendChild(createCell('Cliente', formatClienteDisplay(p.Cliente_ID)));
            tr.appendChild(createCell('Entrega', formatFechaAR(p.Fecha_Entrega)));
            tr.appendChild(createCell('Estado', selectWrap));
            tr.appendChild(createCell('Total Venta', formatMoney(totalVenta), 'cell-price'));
            tr.appendChild(createCell('Acciones', actionsWrap, 'actions-cell'));

            frag.appendChild(tr);
        });
    }

    tbody.replaceChildren(frag);
    refreshIcons();
    updateSidebarStats();
}

function renderTablePagos() {
    const tbody = document.querySelector('#tabla-cobranzas tbody');
    const frag = document.createDocumentFragment();

    const pedidosActivos = [...state.pedidos]
        .filter(p => p.Estado !== 'Cancelado')
        .reverse();

    if (pedidosActivos.length === 0) {
        frag.appendChild(createEmptyRow(7, 'No hay cobranzas activas para mostrar.'));
    } else {
        pedidosActivos.forEach(p => {
            const { venta: totalVenta } = getPedidoTotales(p);
            const pagosPedido = state.pagos.filter(pago => String(pago.N_Pedido) === String(p.N_Pedido));
            const totalAbonado = pagosPedido.reduce((acc, pago) => acc + (parseFloat(pago.Monto) || 0), 0);
            const saldo = totalVenta - totalAbonado;

            const estadoBadge = document.createElement('span');
            if (saldo <= 0) {
                estadoBadge.className = 'status-badge status-entregado';
                estadoBadge.textContent = 'Pagado Total';
            } else if (totalAbonado > 0) {
                estadoBadge.className = 'status-badge status-pendiente';
                estadoBadge.textContent = 'Pago Parcial';
            } else {
                estadoBadge.className = 'status-badge status-cancelado';
                estadoBadge.textContent = 'Pendiente';
            }

            const tr = document.createElement('tr');

            const strongNum = document.createElement('strong');
            strongNum.className = 'cell-strong';
            strongNum.textContent = String(p.N_Pedido || '');

            const actionsWrap = document.createElement('div');
            actionsWrap.className = 'actions-cell-wrap';

            if (saldo > 0) {
                const btnAbonar = document.createElement('button');
                btnAbonar.type = 'button';
                btnAbonar.className = 'btn-secondary btn-sm-action';
                btnAbonar.dataset.action = 'abrir-pago';
                btnAbonar.dataset.pedido = String(p.N_Pedido || '');
                btnAbonar.dataset.saldo = String(Math.max(0, saldo));
                btnAbonar.appendChild(createIcon('plus-circle'));
                const sp = document.createElement('span');
                sp.textContent = 'Abonar';
                btnAbonar.appendChild(sp);
                actionsWrap.appendChild(btnAbonar);
            }

            if (totalAbonado > 0) {
                const btnHist = document.createElement('button');
                btnHist.type = 'button';
                btnHist.className = 'btn-icon';
                btnHist.dataset.action = 'ver-historial';
                btnHist.dataset.pedido = String(p.N_Pedido || '');
                btnHist.setAttribute('aria-label', `Ver historial de pagos del pedido ${p.N_Pedido}`);
                btnHist.title = 'Ver historial de pagos';
                btnHist.appendChild(createIcon('list'));
                actionsWrap.appendChild(btnHist);
            }

            if (actionsWrap.childNodes.length === 0) {
                const spanOk = document.createElement('span');
                spanOk.className = 'cell-muted';
                spanOk.textContent = 'Sin acciones';
                actionsWrap.appendChild(spanOk);
            }

            tr.appendChild(createCell('N° Pedido', strongNum));
            tr.appendChild(createCell('Cliente', formatClienteDisplay(p.Cliente_ID)));
            tr.appendChild(createCell('Total Venta', formatMoney(totalVenta), 'cell-strong'));
            tr.appendChild(createCell('Abonado', formatMoney(totalAbonado), 'cell-success'));
            tr.appendChild(createCell('Saldo', formatMoney(saldo < 0 ? 0 : saldo), saldo > 0 ? 'cell-danger' : 'cell-muted'));
            tr.appendChild(createCell('Estado Pago', estadoBadge));
            tr.appendChild(createCell('Acciones', actionsWrap, 'actions-cell'));

            frag.appendChild(tr);
        });
    }

    tbody.replaceChildren(frag);
    refreshIcons();
    updateSidebarStats();
}

// ── Detalle de Pedido + WhatsApp ──────────────────────
function verDetallePedido(nPedido) {
    const pedido = state.pedidos.find(p => String(p.N_Pedido) === String(nPedido));
    if (!pedido) return;

    const cliente = getClienteById(pedido.Cliente_ID);
    const { venta, costo, ganancia } = getPedidoTotales(pedido);
    const pagosPedido = state.pagos.filter(pg => String(pg.N_Pedido) === String(pedido.N_Pedido));
    const abonado = pagosPedido.reduce((acc, pg) => acc + (parseFloat(pg.Monto) || 0), 0);
    const saldo = Math.max(0, venta - abonado);

    document.getElementById('detalle-pedido-numero').textContent = `#${pedido.N_Pedido}`;

    // Metadatos
    const metaEl = document.getElementById('detalle-pedido-meta');
    const metaFrag = document.createDocumentFragment();
    const metaFields = [
        ['Clienta', formatClienteDisplay(pedido.Cliente_ID)],
        ['Estado', pedido.Estado || 'Pendiente'],
        ['Fecha de Pedido', formatFechaAR(pedido.Fecha)],
        ['Fecha de Entrega', formatFechaAR(pedido.Fecha_Entrega)],
        ['Teléfono', (cliente && cliente.Telefono) ? cliente.Telefono : 'No registrado'],
        ['Dirección', (cliente && cliente.Direccion) ? cliente.Direccion : 'No registrada']
    ];

    metaFields.forEach(([label, val]) => {
        const box = document.createElement('div');
        box.className = 'detail-meta-item';
        const l = document.createElement('span');
        l.className = 'detail-meta-label';
        l.textContent = label;
        const v = document.createElement('span');
        v.className = 'detail-meta-value';
        v.textContent = val;
        box.append(l, v);
        metaFrag.appendChild(box);
    });
    metaEl.replaceChildren(metaFrag);

    // Ítems del pedido
    const itemsEl = document.getElementById('detalle-pedido-items');
    const itemsFrag = document.createDocumentFragment();
    const detalleArr = Array.isArray(pedido.detalle) ? pedido.detalle : [];

    if (detalleArr.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-items-msg';
        empty.textContent = 'Este pedido no tiene desglose de artículos disponible.';
        itemsFrag.appendChild(empty);
    } else {
        detalleArr.forEach(item => {
            const qty = parseInt(item.Cantidad, 10) || 1;
            const unit = parseFloat(item.P_Venta) || 0;
            const sub = unit * qty;

            const row = document.createElement('div');
            row.className = 'detail-item-row';

            const left = document.createElement('div');
            left.className = 'item-desc';
            const title = document.createElement('div');
            const strongQty = document.createElement('strong');
            strongQty.textContent = `${qty}x `;
            title.append(strongQty, document.createTextNode(item.Descripcion || item.Codigo_Art || 'Artículo'));
            const subMeta = document.createElement('span');
            subMeta.className = 'item-code';
            subMeta.textContent = `Cód. ${item.Codigo_Art || '-'} · Unit. ${formatMoney(unit)}`;
            left.append(title, subMeta);

            const price = document.createElement('span');
            price.className = 'item-price';
            price.textContent = formatMoney(sub);

            row.append(left, price);
            itemsFrag.appendChild(row);
        });
    }
    itemsEl.replaceChildren(itemsFrag);

    // Resumen financiero
    const resumenEl = document.getElementById('detalle-pedido-resumen');
    const resFrag = document.createDocumentFragment();
    const resumenRows = [
        ['Total Venta', formatMoney(venta), ''],
        ['Total Costo', formatMoney(costo), ''],
        ['Ganancia Estimada', formatMoney(ganancia), 'gain'],
        ['Total Abonado', formatMoney(abonado), 'gain'],
        ['Saldo Restante', formatMoney(saldo), saldo > 0 ? 'balance-due' : '']
    ];

    resumenRows.forEach(([label, val, extraClass]) => {
        const r = document.createElement('div');
        r.className = `total-row ${extraClass}`.trim();
        const sp = document.createElement('span');
        sp.textContent = label;
        const st = document.createElement('strong');
        st.textContent = val;
        r.append(sp, st);
        resFrag.appendChild(r);
    });
    resumenEl.replaceChildren(resFrag);

    // Armar mensaje WhatsApp
    const nombreSaludo = (cliente && cliente.Nombre) ? cliente.Nombre : 'clienta';
    const lineas = [
        `Hola ${nombreSaludo}! Te comparto el resumen de tu pedido en Vittoria Cosméticos:`,
        '',
        `Pedido N°: ${pedido.N_Pedido}`,
        `Entrega estimada: ${formatFechaAR(pedido.Fecha_Entrega)}`,
        `Estado: ${pedido.Estado || 'Pendiente'}`
    ];

    if (detalleArr.length > 0) {
        lineas.push('', 'Artículos:');
        detalleArr.forEach(item => {
            const qty = parseInt(item.Cantidad, 10) || 1;
            const unit = parseFloat(item.P_Venta) || 0;
            lineas.push(`- ${qty}x ${item.Descripcion || item.Codigo_Art} (${formatMoney(unit * qty)})`);
        });
    }

    lineas.push(
        '',
        `Total: ${formatMoney(venta)}`,
        `Abonado: ${formatMoney(abonado)}`,
        `Saldo pendiente: ${formatMoney(saldo)}`,
        '',
        '¡Muchas gracias por tu compra!'
    );

    const encodedMsg = encodeURIComponent(lineas.join('\n'));
    const normalizedPhone = cliente ? normalizePhoneAR(cliente.Telefono) : '';
    const waUrl = normalizedPhone
        ? `https://wa.me/${normalizedPhone}?text=${encodedMsg}`
        : `https://wa.me/?text=${encodedMsg}`;

    const btnWa = document.getElementById('btn-enviar-whatsapp-pedido');
    btnWa.href = waUrl;
    btnWa.title = normalizedPhone
        ? `Enviar por WhatsApp a ${cliente.Telefono}`
        : 'Abrir WhatsApp para elegir contacto (sin teléfono cargado)';

    openModal('modal-detalle-pedido');
    refreshIcons();
}

// ── Historial de Pagos ────────────────────────────────
function verHistorialPagos(nPedido) {
    document.getElementById('historial-pago-titulo').textContent = `(${nPedido})`;
    const tbody = document.querySelector('#tabla-historial-pagos tbody');
    const frag = document.createDocumentFragment();

    const pagosPedido = state.pagos.filter(p => String(p.N_Pedido) === String(nPedido));

    if (pagosPedido.length === 0) {
        frag.appendChild(createEmptyRow(5, 'No hay pagos registrados para este pedido.'));
    } else {
        pagosPedido.forEach(p => {
            const tr = document.createElement('tr');

            const actionsWrap = document.createElement('div');
            actionsWrap.className = 'actions-cell-wrap';

            const btnDel = document.createElement('button');
            btnDel.type = 'button';
            btnDel.className = 'btn-icon btn-icon-danger';
            btnDel.dataset.action = 'eliminar-pago';
            btnDel.dataset.pedido = String(p.N_Pedido || '');
            btnDel.dataset.fecha = String(p.Fecha || '');
            btnDel.dataset.monto = String(p.Monto || 0);
            btnDel.setAttribute('aria-label', `Eliminar pago de ${formatMoney(p.Monto)}`);
            btnDel.title = 'Eliminar pago';
            btnDel.appendChild(createIcon('trash-2'));
            actionsWrap.appendChild(btnDel);

            tr.appendChild(createCell('Fecha', formatFechaAR(p.Fecha)));
            tr.appendChild(createCell('Monto', formatMoney(p.Monto), 'cell-success'));
            tr.appendChild(createCell('Método', p.Metodo || '-'));
            tr.appendChild(createCell('Notas', p.Notas || '-'));
            tr.appendChild(createCell('Acción', actionsWrap, 'actions-cell'));

            frag.appendChild(tr);
        });
    }

    tbody.replaceChildren(frag);
    refreshIcons();
    openModal('modal-ver-pagos');
}

// ── Cambio de Estado de Pedido ────────────────────────
async function cambiarEstadoPedido(nPedido, nuevoEstado) {
    const result = await Swal.fire({
        title: '¿Confirmar cambio?',
        text: `El pedido ${nPedido} pasará a estado: ${nuevoEstado}`,
        icon: 'warning',
        showCancelButton: true,
        confirmButtonText: 'Sí, cambiar',
        cancelButtonText: 'Cancelar'
    });

    if (!result.isConfirmed) {
        renderTablaPedidos();
        return;
    }

    Swal.fire({
        title: 'Actualizando...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    const res = await apiCall('updateEstado', { N_Pedido: nPedido, Estado: nuevoEstado });
    if (res && res.success) {
        const pedido = state.pedidos.find(x => String(x.N_Pedido) === String(nPedido));
        if (pedido) pedido.Estado = nuevoEstado;
        renderTablaPedidos();
        renderTablePagos();
        Swal.fire({
            title: 'Estado actualizado',
            icon: 'success',
            timer: 1400,
            showConfirmButton: false
        });
    } else {
        if (res) {
            Swal.fire('Error', res.error || 'No se pudo actualizar el estado.', 'error');
        }
        renderTablaPedidos();
    }
}

// ── Navegación entre Vistas y Modales ─────────────────
function setActiveNavTarget(targetId) {
    document.querySelectorAll('.nav-item, .mobile-nav-item').forEach(el => {
        el.classList.toggle('active', el.dataset.target === targetId);
    });
}

function showView(viewId) {
    document.querySelectorAll('.view-section').forEach(v => v.classList.add('hidden'));
    const targetEl = document.getElementById(viewId);
    if (targetEl) targetEl.classList.remove('hidden');

    if (viewId === 'view-clientes') {
        renderTablaClientes(document.getElementById('filtro-clientes').value);
    } else if (viewId === 'view-articulos') {
        renderTablaArticulos(document.getElementById('filtro-articulos').value);
    } else if (viewId === 'view-pagos') {
        renderTablePagos();
    } else if (viewId === 'view-pedidos') {
        renderTablaPedidos();
    }

    if (viewId === 'view-nuevo-pedido') {
        setActiveNavTarget('view-pedidos');
    } else if (['view-pedidos', 'view-clientes', 'view-articulos', 'view-pagos'].includes(viewId)) {
        setActiveNavTarget(viewId);
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function mostrarCrearPedido() {
    document.getElementById('form-pedido').reset();
    const cliInput = document.getElementById('pedido-cliente');
    cliInput.value = '';
    delete cliInput.dataset.id;

    const itemInput = document.getElementById('item-search');
    itemInput.value = '';
    delete itemInput.dataset.codigo;

    document.getElementById('item-qty').value = '1';
    if (entregaPicker) entregaPicker.clear();

    state.currentOrderItems = [];
    renderOrderItems();
    showView('view-nuevo-pedido');
}

function openModal(id) {
    const modal = document.getElementById(id);
    if (!modal) return;

    modal.classList.remove('hidden');
    state.modalStack = state.modalStack.filter(m => m !== id);
    state.modalStack.push(id);

    if (id === 'modal-cliente') {
        const titleEl = document.getElementById('modal-cliente-title');
        titleEl.textContent = state.isEditingCliente ? 'Editar Cliente' : 'Crear Nuevo Cliente';

        if (!state.isEditingCliente) {
            let nextIdNum = 1;
            if (state.clientes.length > 0) {
                const ids = state.clientes.map(c => parseInt(c.ID, 10)).filter(n => !isNaN(n));
                if (ids.length > 0) nextIdNum = Math.max(...ids) + 1;
            }
            document.getElementById('cli-id').value = String(nextIdNum).padStart(4, '0');
        }
    }

    if (id === 'modal-articulo') {
        const titleEl = document.getElementById('modal-articulo-title');
        titleEl.textContent = state.isEditingArticulo ? 'Editar Artículo' : 'Crear Nuevo Artículo';
        document.getElementById('art-codigo').readOnly = state.isEditingArticulo;
        document.getElementById('art-codigo').classList.toggle('input-readonly', state.isEditingArticulo);
    }

    if (id === 'modal-buscar-cliente') {
        const input = document.getElementById('buscador-clientes-modal');
        input.value = '';
        renderModalClientes('');
        setTimeout(() => input.focus(), 60);
    }

    if (id === 'modal-buscar-articulo') {
        const input = document.getElementById('buscador-articulos-modal');
        input.value = '';
        renderModalArticulos('');
        setTimeout(() => input.focus(), 60);
    }
}

function closeModal(id) {
    const modal = document.getElementById(id);
    if (modal) modal.classList.add('hidden');
    state.modalStack = state.modalStack.filter(m => m !== id);

    // Resetear siempre estados de edición para evitar contaminación
    if (id === 'modal-cliente') {
        state.isEditingCliente = false;
        const form = document.getElementById('form-cliente');
        if (form) form.reset();
        document.getElementById('modal-cliente-title').textContent = 'Crear Nuevo Cliente';
    } else if (id === 'modal-articulo') {
        state.isEditingArticulo = false;
        const form = document.getElementById('form-articulo');
        if (form) form.reset();
        const codInput = document.getElementById('art-codigo');
        codInput.readOnly = false;
        codInput.classList.remove('input-readonly');
        document.getElementById('modal-articulo-title').textContent = 'Crear Nuevo Artículo';
    } else if (id === 'modal-pago') {
        const form = document.getElementById('form-pago');
        if (form) form.reset();
    }
}

// ── Cobranzas: Alta y Baja de Pagos ───────────────────
function abrirModalPago(nPedido, saldoSugerido) {
    document.getElementById('pago-pedido').value = nPedido;
    document.getElementById('pago-monto').value = saldoSugerido > 0 ? saldoSugerido : '';
    document.getElementById('pago-notas').value = '';
    openModal('modal-pago');
}

async function submitPago() {
    const btn = document.getElementById('btn-submit-pago');
    const nPedido = document.getElementById('pago-pedido').value.trim();
    const monto = parseFloat(document.getElementById('pago-monto').value);
    const metodo = document.getElementById('pago-metodo').value;
    const notas = sanitizeForSheet(document.getElementById('pago-notas').value);

    if (!nPedido || isNaN(monto) || monto <= 0) {
        Swal.fire('Dato inválido', 'Ingresá un monto mayor a 0.', 'warning');
        return;
    }

    btn.disabled = true;
    btn.textContent = 'Guardando...';

    const payload = {
        N_Pedido: nPedido,
        Monto: monto,
        Metodo: metodo,
        Notas: notas,
        Fecha: formatHoyISO()
    };

    try {
        const res = await apiCall('addPago', payload, { silentError: true });
        if (!res || res.error || res.success === false) {
            Swal.fire(
                'No se pudo registrar el pago',
                (res && res.error) || 'El servidor no confirmó el registro del pago. Intentá nuevamente.',
                'error'
            );
            return;
        }

        closeModal('modal-pago');
        Swal.fire('¡Pago registrado!', `Se registraron ${formatMoney(payload.Monto)} para el pedido ${payload.N_Pedido}.`, 'success');

        const pagosRes = await apiCall('getPagos');
        if (Array.isArray(pagosRes)) {
            state.pagos = pagosRes;
        }
        renderTablePagos();
    } finally {
        btn.disabled = false;
        btn.textContent = 'Confirmar Pago';
    }
}

async function eliminarPago(nPedido, fecha, monto) {
    const result = await Swal.fire({
        title: '¿Eliminar este pago?',
        text: `Se borrará el pago de ${formatMoney(monto)} cargado el ${formatFechaAR(fecha)}. Esta acción no se puede deshacer.`,
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#B83B3B',
        confirmButtonText: 'Sí, eliminar',
        cancelButtonText: 'Cancelar'
    });

    if (!result.isConfirmed) return;

    Swal.fire({
        title: 'Eliminando...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    const res = await apiCall('deletePago', { N_Pedido: nPedido, Fecha: fecha, Monto: monto });
    if (res && res.success) {
        const resPagos = await apiCall('getPagos');
        if (Array.isArray(resPagos)) {
            state.pagos = resPagos;
        }

        const modalVer = document.getElementById('modal-ver-pagos');
        if (!modalVer.classList.contains('hidden')) {
            const quedanPagos = state.pagos.some(p => String(p.N_Pedido) === String(nPedido));
            if (quedanPagos) {
                verHistorialPagos(nPedido);
            } else {
                closeModal('modal-ver-pagos');
            }
        }

        renderTablePagos();
        Swal.fire('¡Eliminado!', 'El pago ha sido borrado.', 'success');
    } else if (res) {
        Swal.fire('Error', res.error || 'No se pudo eliminar el pago.', 'error');
    }
}

// ── Alta y Edición de Clientes ────────────────────────
function editarCliente(id) {
    const c = getClienteById(id);
    if (!c) return;

    state.isEditingCliente = true;
    document.getElementById('cli-id').value = c.ID || '';
    document.getElementById('cli-nombre').value = c.Nombre || '';
    document.getElementById('cli-telefono').value = c.Telefono || '';
    document.getElementById('cli-direccion').value = c.Direccion || '';
    document.getElementById('cli-notas').value = c.Notas || '';

    openModal('modal-cliente');
}

async function submitCliente() {
    const wasEditing = state.isEditingCliente;
    const p = {
        ID: sanitizeForSheet(document.getElementById('cli-id').value),
        Nombre: sanitizeForSheet(document.getElementById('cli-nombre').value),
        Telefono: sanitizeForSheet(document.getElementById('cli-telefono').value),
        Direccion: sanitizeForSheet(document.getElementById('cli-direccion').value),
        Notas: sanitizeForSheet(document.getElementById('cli-notas').value)
    };

    if (!p.ID || !p.Nombre || !p.Telefono) {
        Swal.fire('Campos requeridos', 'Completá ID, Nombre y Teléfono.', 'warning');
        return;
    }

    Swal.fire({
        title: 'Guardando...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    const action = wasEditing ? 'updateCliente' : 'addCliente';
    const res = await apiCall(action, p);

    if (res && res.success) {
        closeModal('modal-cliente');
        Swal.fire('¡Listo!', wasEditing ? 'Cliente actualizado correctamente.' : 'Cliente creado correctamente.', 'success');

        if (!wasEditing && !document.getElementById('view-nuevo-pedido').classList.contains('hidden')) {
            seleccionarClienteParaPedido(p.ID, p.Nombre);
        }

        await loadClientes();
        renderTablaPedidos();
        renderTablePagos();
    } else if (res) {
        Swal.fire('Error', res.error || 'No se pudo guardar el cliente.', 'error');
    }
}

// ── Alta y Edición de Artículos ───────────────────────
function editarArticulo(codigo) {
    const a = state.articulos.find(x => String(x.Codigo) === String(codigo));
    if (!a) return;

    state.isEditingArticulo = true;
    document.getElementById('art-codigo').value = a.Codigo || '';
    document.getElementById('art-marca').value = a.Marca || 'OTRA';
    document.getElementById('art-descripcion').value = a.Descripcion || '';
    document.getElementById('art-costo').value = a.Precio_Compra;
    document.getElementById('art-venta').value = a.Precio_Venta;

    openModal('modal-articulo');
}

async function submitArticulo() {
    const wasEditing = state.isEditingArticulo;
    const p = {
        Codigo: sanitizeForSheet(document.getElementById('art-codigo').value),
        Marca: sanitizeForSheet(document.getElementById('art-marca').value),
        Descripcion: sanitizeForSheet(document.getElementById('art-descripcion').value),
        Precio_Compra: parseFloat(document.getElementById('art-costo').value),
        Precio_Venta: parseFloat(document.getElementById('art-venta').value)
    };

    if (!p.Codigo || !p.Descripcion || isNaN(p.Precio_Compra) || isNaN(p.Precio_Venta) || p.Precio_Compra < 0 || p.Precio_Venta < 0) {
        Swal.fire('Datos incompletos', 'Completá código, descripción y precios válidos.', 'warning');
        return;
    }

    Swal.fire({
        title: 'Guardando...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    const action = wasEditing ? 'updateArticulo' : 'addArticulo';
    const res = await apiCall(action, p);

    if (res && res.success) {
        closeModal('modal-articulo');
        Swal.fire('¡Listo!', wasEditing ? 'Artículo actualizado correctamente.' : 'Artículo creado correctamente.', 'success');

        if (!wasEditing && !document.getElementById('view-nuevo-pedido').classList.contains('hidden')) {
            seleccionarArticuloParaPedido(p.Codigo, p.Descripcion, p.Precio_Venta);
        }

        await loadArticulos();
    } else if (res) {
        Swal.fire('Error', res.error || 'No se pudo guardar el artículo.', 'error');
    }
}

// ── Modales de Búsqueda: Cliente y Artículo ───────────
function renderModalClientes(filtro = '') {
    const tbody = document.querySelector('#tabla-modal-clientes tbody');
    const frag = document.createDocumentFragment();
    const f = String(filtro || '').trim().toLowerCase();

    const filtrados = state.clientes.filter(c =>
        String(c.ID || '').toLowerCase().includes(f) ||
        String(c.Nombre || '').toLowerCase().includes(f) ||
        String(c.Telefono || '').toLowerCase().includes(f)
    );

    if (filtrados.length === 0) {
        frag.appendChild(createEmptyRow(4, 'No se encontraron clientes.'));
    } else {
        filtrados.forEach(c => {
            const tr = document.createElement('tr');

            const strongId = document.createElement('strong');
            strongId.className = 'cell-strong';
            strongId.textContent = String(c.ID || '');

            const btnSel = document.createElement('button');
            btnSel.type = 'button';
            btnSel.className = 'btn-primary btn-sm-action btn-select-mobile-full';
            btnSel.dataset.action = 'select-cliente';
            btnSel.dataset.id = String(c.ID || '');
            btnSel.textContent = 'Seleccionar';

            tr.appendChild(createCell('ID', strongId));
            tr.appendChild(createCell('Nombre', c.Nombre || '-'));
            tr.appendChild(createCell('Teléfono', c.Telefono || '-'));
            tr.appendChild(createCell('Acción', btnSel, 'actions-cell'));

            frag.appendChild(tr);
        });
    }

    tbody.replaceChildren(frag);
}

function seleccionarClienteParaPedido(id, nombre) {
    const input = document.getElementById('pedido-cliente');
    input.value = `${nombre} (${id})`;
    input.dataset.id = String(id);
    closeModal('modal-buscar-cliente');
}

function renderModalArticulos(filtro = '') {
    const tbody = document.querySelector('#tabla-modal-articulos tbody');
    const frag = document.createDocumentFragment();
    const f = String(filtro || '').trim().toLowerCase();

    const filtrados = state.articulos.filter(a =>
        String(a.Codigo || '').toLowerCase().includes(f) ||
        String(a.Marca || '').toLowerCase().includes(f) ||
        String(a.Descripcion || '').toLowerCase().includes(f)
    );

    if (filtrados.length === 0) {
        frag.appendChild(createEmptyRow(5, 'No se encontraron artículos.'));
    } else {
        filtrados.forEach(a => {
            const tr = document.createElement('tr');

            const strongCod = document.createElement('strong');
            strongCod.className = 'cell-strong';
            strongCod.textContent = String(a.Codigo || '');

            const marcaBadge = document.createElement('span');
            marcaBadge.className = 'badge';
            marcaBadge.textContent = String(a.Marca || 'OTRA');

            const btnSel = document.createElement('button');
            btnSel.type = 'button';
            btnSel.className = 'btn-primary btn-sm-action btn-select-mobile-full';
            btnSel.dataset.action = 'select-articulo';
            btnSel.dataset.codigo = String(a.Codigo || '');
            btnSel.textContent = 'Seleccionar';

            tr.appendChild(createCell('Código', strongCod));
            tr.appendChild(createCell('Marca', marcaBadge));
            tr.appendChild(createCell('Descripción', a.Descripcion || '-'));
            tr.appendChild(createCell('Precio', formatMoney(a.Precio_Venta), 'cell-price'));
            tr.appendChild(createCell('Acción', btnSel, 'actions-cell'));

            frag.appendChild(tr);
        });
    }

    tbody.replaceChildren(frag);
}

function seleccionarArticuloParaPedido(codigo, descripcion) {
    const input = document.getElementById('item-search');
    input.value = `${descripcion} (${codigo})`;
    input.dataset.codigo = String(codigo);
    closeModal('modal-buscar-articulo');

    setTimeout(() => {
        const qtyInput = document.getElementById('item-qty');
        qtyInput.value = '1';
        qtyInput.focus();
        qtyInput.select();
    }, 120);
}

// ── Lógica de Ítems del Nuevo Pedido ──────────────────
function addOrderItem() {
    const inputBusqueda = document.getElementById('item-search');
    const inputCant = document.getElementById('item-qty');
    const codigo = inputBusqueda.dataset.codigo;
    const cant = parseInt(inputCant.value, 10);

    if (!codigo || isNaN(cant) || cant < 1) {
        Swal.fire('Atención', 'Seleccioná un artículo y una cantidad mayor a 0.', 'warning');
        return;
    }

    const art = state.articulos.find(a => String(a.Codigo) === String(codigo));
    if (!art) {
        Swal.fire('Atención', 'El artículo seleccionado no es válido.', 'warning');
        return;
    }

    state.currentOrderItems.push({
        Codigo_Art: art.Codigo,
        Descripcion: art.Descripcion,
        Cantidad: cant,
        P_Compra: parseFloat(art.Precio_Compra) || 0,
        P_Venta: parseFloat(art.Precio_Venta) || 0
    });

    inputBusqueda.value = '';
    delete inputBusqueda.dataset.codigo;
    inputCant.value = '1';
    renderOrderItems();
}

function removeOrderItem(index) {
    state.currentOrderItems.splice(index, 1);
    renderOrderItems();
}

function renderOrderItems() {
    const list = document.getElementById('order-items-list');
    const frag = document.createDocumentFragment();
    let totalC = 0;
    let totalV = 0;

    if (state.currentOrderItems.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-items-msg';
        empty.textContent = 'Aún no has agregado artículos.';
        frag.appendChild(empty);
    } else {
        state.currentOrderItems.forEach((item, idx) => {
            const subV = item.P_Venta * item.Cantidad;
            totalC += item.P_Compra * item.Cantidad;
            totalV += subV;

            const row = document.createElement('div');
            row.className = 'order-item-row';

            const desc = document.createElement('div');
            desc.className = 'item-desc';
            const title = document.createElement('div');
            const strongQty = document.createElement('strong');
            strongQty.textContent = `${item.Cantidad}x `;
            title.append(strongQty, document.createTextNode(String(item.Descripcion || '')));
            const code = document.createElement('span');
            code.className = 'item-code';
            code.textContent = String(item.Codigo_Art || '');
            desc.append(title, code);

            const meta = document.createElement('div');
            meta.className = 'item-meta';
            const price = document.createElement('span');
            price.className = 'item-price';
            price.textContent = formatMoney(subV);

            const btnRemove = document.createElement('button');
            btnRemove.type = 'button';
            btnRemove.className = 'btn-icon btn-icon-danger';
            btnRemove.dataset.action = 'remove-item';
            btnRemove.dataset.index = String(idx);
            btnRemove.setAttribute('aria-label', `Quitar ${item.Descripcion}`);
            btnRemove.title = 'Quitar artículo';
            btnRemove.appendChild(createIcon('trash-2'));

            meta.append(price, btnRemove);
            row.append(desc, meta);
            frag.appendChild(row);
        });
    }

    list.replaceChildren(frag);
    refreshIcons();

    document.getElementById('total-venta-calc').textContent = formatMoney(totalV);
    document.getElementById('total-costo-calc').textContent = formatMoney(totalC);
    document.getElementById('total-ganancia-calc').textContent = formatMoney(totalV - totalC);
}

// ── Enviar Pedido ─────────────────────────────────────
async function submitPedido() {
    const inputElem = document.getElementById('pedido-cliente');
    const clienteId = inputElem.dataset.id || inputElem.value.trim();
    const fechaEnt = document.getElementById('pedido-fecha-entrega').value.trim();

    if (!clienteId || !fechaEnt) {
        Swal.fire('Faltan datos', 'Indicá la clienta y la fecha de entrega estimada.', 'warning');
        return;
    }
    if (state.currentOrderItems.length === 0) {
        Swal.fire('Sin artículos', 'Agregá al menos un artículo al pedido.', 'warning');
        return;
    }
    if (!getClienteById(clienteId)) {
        Swal.fire('Atención', 'La clienta seleccionada no existe en el directorio. Creala primero.', 'warning');
        return;
    }

    const payload = {
        Cliente_ID: sanitizeForSheet(String(clienteId)),
        Fecha_Entrega: fechaEnt,
        detalle: state.currentOrderItems.map(it => ({
            Codigo_Art: sanitizeForSheet(String(it.Codigo_Art)),
            Descripcion: sanitizeForSheet(String(it.Descripcion)),
            Cantidad: it.Cantidad,
            P_Compra: it.P_Compra,
            P_Venta: it.P_Venta
        }))
    };

    Swal.fire({
        title: 'Procesando Pedido...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading()
    });

    const res = await apiCall('addPedido', payload);
    if (res && res.success) {
        Swal.fire({
            icon: 'success',
            title: '¡Pedido Generado!',
            text: `Se generó el pedido ${res.nPedido || ''} correctamente.`
        });
        showView('view-pedidos');
        await loadPedidos();
    } else if (res) {
        Swal.fire('Error', res.error || 'No se pudo generar el pedido.', 'error');
    }
}

// ── KPIs (Desktop + Móvil, excluyendo pagos de cancelados) ──
function updateSidebarStats() {
    const pendientes = state.pedidos.filter(p => p.Estado === 'Pendiente').length;
    const now = new Date();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();

    let ventasMes = 0;
    let gananciaMes = 0;
    let totalVendidoActivo = 0;
    const activeOrderIds = new Set();

    state.pedidos.forEach(p => {
        if (p.Estado !== 'Cancelado') {
            activeOrderIds.add(String(p.N_Pedido));
            const { venta, ganancia } = getPedidoTotales(p);
            totalVendidoActivo += venta;

            const parsedDate = parseFechaLocal(p.Fecha);
            if (parsedDate && parsedDate.getMonth() === currentMonth && parsedDate.getFullYear() === currentYear) {
                ventasMes += venta;
                gananciaMes += ganancia;
            }
        }
    });

    // Sumar ÚNICAMENTE pagos pertenecientes a pedidos activos (no Cancelados)
    let totalCobradoActivo = 0;
    state.pagos.forEach(pago => {
        if (activeOrderIds.has(String(pago.N_Pedido))) {
            totalCobradoActivo += parseFloat(pago.Monto) || 0;
        }
    });

    const aCobrar = Math.max(0, totalVendidoActivo - totalCobradoActivo);

    const kpiValues = {
        pendientes: String(pendientes),
        ventas: formatMoney(ventasMes),
        ganancia: formatMoney(gananciaMes),
        cobrar: formatMoney(aCobrar)
    };

    const mapping = [
        ['stat-pendientes', kpiValues.pendientes],
        ['stat-ventas', kpiValues.ventas],
        ['stat-ganancia', kpiValues.ganancia],
        ['stat-cobrar', kpiValues.cobrar],
        ['mobile-stat-pendientes', kpiValues.pendientes],
        ['mobile-stat-ventas', kpiValues.ventas],
        ['mobile-stat-ganancia', kpiValues.ganancia],
        ['mobile-stat-cobrar', kpiValues.cobrar]
    ];

    mapping.forEach(([id, val]) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
    });
}
