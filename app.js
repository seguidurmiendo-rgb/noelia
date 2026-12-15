(() => {
    'use strict';

    const APPS_SCRIPT_URL =
        'https://script.google.com/macros/s/AKfycbzExdds6b-GohChV2QznSANOvUf7G5XhKVUCkkZ2zaYc_clykdL4kGvrmdMgQ4Owzo/exec';
    const LOCAL_CATALOGS_URL = './catalogs.json';
    const CACHE_KEY = 'vittoria_catalogs_cache_v2';
    const CACHE_TTL_MS = 1000 * 60 * 60 * 24; // 24 horas
    const DRIVE_FILE_REGEX = /\/file\/d\/([a-zA-Z0-9_-]+)/;
    const SVG_NS = 'http://www.w3.org/2000/svg';

    const BRAND_NAME_MAP = {
        BAGUES: 'BAGUÉS',
        MONIQUE: 'MONIQUE ARNOLD'
    };

    const GENERIC_STATUSES = new Set([
        '',
        'vigente',
        'disponible',
        'actualizado',
        'ver catálogo',
        'ver catalogo'
    ]);

    let lastRenderedSignature = '';
    let lastFocusedElement = null;

    /* ======================================================================
       Utilidades seguras (URL, texto, SVG, fetch con timeout)
       ====================================================================== */

    function normalizeBrandName(rawName) {
        if (typeof rawName !== 'string') return '';
        const cleaned = rawName.trim().replace(/\s+/g, ' ');
        if (!cleaned) return '';
        const upper = cleaned.toUpperCase();
        return BRAND_NAME_MAP[upper] || upper;
    }

    function isValidCatalogUrl(rawUrl) {
        if (typeof rawUrl !== 'string') return false;
        const trimmed = rawUrl.trim();
        if (!trimmed || trimmed === '#') return false;
        if (trimmed === 'ofertas.html') return true;
        try {
            const parsed = new URL(trimmed);
            return parsed.protocol === 'https:';
        } catch {
            return false;
        }
    }

    function isGoogleDriveUrl(url) {
        return typeof url === 'string' && DRIVE_FILE_REGEX.test(url);
    }

    function formatDisplaySubtitle(rawStatus) {
        if (typeof rawStatus !== 'string') return 'Ver catálogo vigente';
        const cleaned = rawStatus.trim();
        if (GENERIC_STATUSES.has(cleaned.toLowerCase())) {
            return 'Ver catálogo vigente';
        }
        return cleaned;
    }

    function getMonogram(name) {
        const words = name.split(/\s+/).filter(Boolean);
        if (words.length >= 2) {
            return (words[0][0] + words[1][0]).toUpperCase();
        }
        return name.slice(0, 2).toUpperCase();
    }

    function sanitizeCatalogList(rawList) {
        if (!Array.isArray(rawList)) return [];
        const seenUrls = new Set();
        const seenNames = new Set();
        const result = [];

        for (const item of rawList) {
            if (!item || typeof item !== 'object') continue;
            const name = normalizeBrandName(item.name);
            const url = typeof item.url === 'string' ? item.url.trim() : '';

            if (!name || !isValidCatalogUrl(url)) continue;
            // Excluir ofertas si viniera mezclado; se renderiza siempre como banner destacado
            if (url === 'ofertas.html' || name.includes('OFERTA')) continue;
            if (seenUrls.has(url) || seenNames.has(name)) continue;

            seenUrls.add(url);
            seenNames.add(name);
            result.push({
                name,
                url,
                status: typeof item.status === 'string' ? item.status.trim() : 'Vigente'
            });
        }

        result.sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
        return result;
    }

    async function fetchJsonWithTimeout(url, timeoutMs, cacheMode = 'default') {
        const controller = new AbortController();
        const timerId = window.setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await fetch(url, {
                method: 'GET',
                cache: cacheMode,
                signal: controller.signal,
                headers: { Accept: 'application/json' }
            });
            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }
            return await response.json();
        } finally {
            window.clearTimeout(timerId);
        }
    }

    function readCache() {
        try {
            const raw = window.localStorage.getItem(CACHE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!parsed || !Array.isArray(parsed.data)) return null;
            if (typeof parsed.ts === 'number' && Date.now() - parsed.ts > CACHE_TTL_MS) {
                return null;
            }
            const clean = sanitizeCatalogList(parsed.data);
            return clean.length > 0 ? clean : null;
        } catch {
            return null;
        }
    }

    function writeCache(catalogs) {
        try {
            window.localStorage.setItem(
                CACHE_KEY,
                JSON.stringify({ ts: Date.now(), data: catalogs })
            );
        } catch {
            // Ignorar si localStorage está restringido (modo privado)
        }
    }

    function createSvgElement(viewBox, paths) {
        const svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('viewBox', viewBox);
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '2');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.setAttribute('aria-hidden', 'true');

        for (const def of paths) {
            const el = document.createElementNS(SVG_NS, def.tag);
            for (const [k, v] of Object.entries(def.attrs)) {
                el.setAttribute(k, v);
            }
            svg.appendChild(el);
        }
        return svg;
    }

    function createBookIcon() {
        return createSvgElement('0 0 24 24', [
            { tag: 'path', attrs: { d: 'M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z' } },
            { tag: 'path', attrs: { d: 'M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z' } }
        ]);
    }

    function createExternalIcon() {
        return createSvgElement('0 0 24 24', [
            { tag: 'path', attrs: { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' } },
            { tag: 'polyline', attrs: { points: '15 3 21 3 21 9' } },
            { tag: 'line', attrs: { x1: '10', y1: '14', x2: '21', y2: '3' } }
        ]);
    }

    function createSparkleIcon() {
        return createSvgElement('0 0 24 24', [
            {
                tag: 'path',
                attrs: {
                    d: 'M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2L12 3z',
                    fill: 'currentColor',
                    stroke: 'none'
                }
            }
        ]);
    }

    function createArrowRightIcon() {
        return createSvgElement('0 0 24 24', [
            { tag: 'line', attrs: { x1: '5', y1: '12', x2: '19', y2: '12' } },
            { tag: 'polyline', attrs: { points: '12 5 19 12 12 19' } }
        ]);
    }

    /* ======================================================================
       Renderizado DOM 100% seguro (createElement + textContent)
       ====================================================================== */

    function createFeaturedOffersCard() {
        const card = document.createElement('a');
        card.href = 'ofertas.html';
        card.className = 'catalog-card catalog-card--featured';
        card.setAttribute('aria-label', 'Ver Ofertas Especiales y promociones vigentes');

        const copy = document.createElement('div');
        copy.className = 'featured-copy';

        const badge = document.createElement('span');
        badge.className = 'featured-badge';
        badge.appendChild(createSparkleIcon());
        const badgeText = document.createElement('span');
        badgeText.textContent = 'Promos vigentes';
        badge.appendChild(badgeText);

        const title = document.createElement('span');
        title.className = 'featured-title';
        title.textContent = 'Ofertas Especiales';

        const desc = document.createElement('span');
        desc.className = 'featured-desc';
        desc.textContent = 'Descubrí descuentos y ediciones seleccionadas';

        copy.appendChild(badge);
        copy.appendChild(title);
        copy.appendChild(desc);

        const cta = document.createElement('span');
        cta.className = 'featured-cta';
        cta.setAttribute('aria-hidden', 'true');
        const ctaText = document.createElement('span');
        ctaText.textContent = 'Ver ofertas';
        cta.appendChild(ctaText);
        cta.appendChild(createArrowRightIcon());

        card.appendChild(copy);
        card.appendChild(cta);
        return card;
    }

    function createBrandCard(catalog, index) {
        const isDrive = isGoogleDriveUrl(catalog.url);
        const subtitle = formatDisplaySubtitle(catalog.status);

        const card = document.createElement('a');
        card.href = catalog.url;
        card.className = index % 2 === 1 ? 'catalog-card catalog-card--lavender' : 'catalog-card';
        card.setAttribute(
            'aria-label',
            isDrive
                ? `Abrir catálogo ${catalog.name} (${subtitle}) en el visor`
                : `Abrir catálogo ${catalog.name} (${subtitle}) en una nueva pestaña`
        );

        if (isDrive) {
            card.addEventListener('click', (event) => {
                // Permitir Ctrl/Cmd/clic medio para abrir en pestaña nueva si el usuario lo prefiere
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.button === 1) {
                    return;
                }
                event.preventDefault();
                openCatalogModal(catalog.name, catalog.url, card);
            });
        } else {
            card.target = '_blank';
            card.rel = 'noopener noreferrer';
        }

        const leading = document.createElement('div');
        leading.className = 'catalog-leading';

        const monogram = document.createElement('span');
        monogram.className = 'catalog-monogram';
        monogram.setAttribute('aria-hidden', 'true');
        monogram.textContent = getMonogram(catalog.name);

        const info = document.createElement('div');
        info.className = 'catalog-info';

        const nameEl = document.createElement('span');
        nameEl.className = 'catalog-name';
        nameEl.textContent = catalog.name;

        const statusEl = document.createElement('span');
        statusEl.className = 'catalog-status';
        statusEl.textContent = subtitle;

        info.appendChild(nameEl);
        info.appendChild(statusEl);

        leading.appendChild(monogram);
        leading.appendChild(info);

        const action = document.createElement('span');
        action.className = 'catalog-action';
        action.setAttribute('aria-hidden', 'true');
        action.appendChild(isDrive ? createBookIcon() : createExternalIcon());

        card.appendChild(leading);
        card.appendChild(action);
        return card;
    }

    function renderCatalogs(catalogs) {
        const list = document.getElementById('catalog-list');
        if (!list) return;

        const signature = JSON.stringify(catalogs);
        if (signature === lastRenderedSignature) return;
        lastRenderedSignature = signature;

        const fragment = document.createDocumentFragment();
        fragment.appendChild(createFeaturedOffersCard());

        catalogs.forEach((catalog, index) => {
            fragment.appendChild(createBrandCard(catalog, index));
        });

        list.replaceChildren(fragment);
    }

    function renderErrorState() {
        const list = document.getElementById('catalog-list');
        if (!list) return;

        const fragment = document.createDocumentFragment();
        fragment.appendChild(createFeaturedOffersCard());

        const box = document.createElement('div');
        box.className = 'catalog-empty-state';

        const msg = document.createElement('p');
        msg.textContent = 'No pudimos cargar los catálogos en este momento. Verificá tu conexión e intentá nuevamente.';

        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'btn-retry';
        retryBtn.textContent = 'Reintentar';
        retryBtn.addEventListener('click', () => {
            lastRenderedSignature = '';
            loadCatalogsStaleWhileRevalidate();
        });

        box.appendChild(msg);
        box.appendChild(retryBtn);
        fragment.appendChild(box);

        list.replaceChildren(fragment);
    }

    /* ======================================================================
       Carga instantánea (<50ms) + Stale-While-Revalidate
       ====================================================================== */

    async function loadCatalogsStaleWhileRevalidate() {
        let hasRendered = false;

        // 1. Pintado inmediato desde caché local si existe
        const cached = readCache();
        if (cached && cached.length > 0) {
            renderCatalogs(cached);
            hasRendered = true;
        }

        // 2. Carga rápida desde ./catalogs.json (local / CDN, <50ms) solo si no hay caché confirmado
        if (!hasRendered) {
            try {
                const localRaw = await fetchJsonWithTimeout(LOCAL_CATALOGS_URL, 5000, 'no-cache');
                const localCatalogs = sanitizeCatalogList(localRaw);
                if (localCatalogs.length > 0) {
                    renderCatalogs(localCatalogs);
                    hasRendered = true;
                }
            } catch (err) {
                console.warn('No se pudo leer catalogs.json local:', err);
            }
        }

        // 3. Revalidación en segundo plano contra Google Apps Script
        try {
            const liveRaw = await fetchJsonWithTimeout(APPS_SCRIPT_URL, 12000, 'no-store');
            if (liveRaw && !liveRaw.error) {
                const liveCatalogs = sanitizeCatalogList(liveRaw);
                if (liveCatalogs.length > 0) {
                    renderCatalogs(liveCatalogs);
                    writeCache(liveCatalogs);
                    hasRendered = true;
                }
            }
        } catch (err) {
            console.warn('Revalidación en segundo plano omitida:', err);
        }

        if (!hasRendered) {
            renderErrorState();
        }
    }

    /* ======================================================================
       Visor Modal Accesible (focus trap, Escape, restauración de foco)
       ====================================================================== */

    function getModalElements() {
        return {
            modal: document.getElementById('catalog-modal'),
            iframe: document.getElementById('catalog-iframe'),
            title: document.getElementById('modal-catalog-title'),
            loader: document.getElementById('modal-loader'),
            externalLink: document.getElementById('modal-external-link'),
            closeBtn: document.getElementById('close-modal-btn')
        };
    }

    function openCatalogModal(name, url, triggerEl) {
        const match = url.match(DRIVE_FILE_REGEX);
        if (!match) {
            window.open(url, '_blank', 'noopener,noreferrer');
            return;
        }

        const { modal, iframe, title, loader, externalLink, closeBtn } = getModalElements();
        if (!modal || !iframe || !title || !loader || !externalLink || !closeBtn) return;

        lastFocusedElement = triggerEl || document.activeElement;
        const fileId = match[1];
        const previewUrl = `https://drive.google.com/file/d/${fileId}/preview`;

        title.textContent = `Catálogo ${name}`;
        iframe.title = `Visor del catálogo ${name}`;
        externalLink.href = url;

        loader.style.display = 'flex';
        iframe.classList.remove('loaded');
        iframe.onload = () => {
            loader.style.display = 'none';
            iframe.classList.add('loaded');
        };
        iframe.src = previewUrl;

        modal.classList.add('active');
        modal.setAttribute('aria-hidden', 'false');
        document.body.classList.add('modal-open');

        window.requestAnimationFrame(() => {
            closeBtn.focus();
        });
    }

    function closeCatalogModal() {
        const { modal, iframe, loader } = getModalElements();
        if (!modal || !modal.classList.contains('active')) return;

        modal.classList.remove('active');
        modal.setAttribute('aria-hidden', 'true');
        document.body.classList.remove('modal-open');

        if (iframe) {
            iframe.onload = null;
            iframe.classList.remove('loaded');
            iframe.removeAttribute('src');
        }
        if (loader) {
            loader.style.display = 'flex';
        }

        if (lastFocusedElement && typeof lastFocusedElement.focus === 'function') {
            lastFocusedElement.focus();
            lastFocusedElement = null;
        }
    }

    function setupModalAccessibility() {
        const { modal, closeBtn } = getModalElements();
        if (!modal || !closeBtn) return;

        closeBtn.addEventListener('click', closeCatalogModal);

        window.addEventListener('keydown', (event) => {
            if (!modal.classList.contains('active')) return;

            if (event.key === 'Escape') {
                event.preventDefault();
                closeCatalogModal();
                return;
            }

            if (event.key === 'Tab') {
                const focusables = modal.querySelectorAll(
                    'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
                );
                if (focusables.length === 0) return;

                const first = focusables[0];
                const last = focusables[focusables.length - 1];

                if (event.shiftKey && document.activeElement === first) {
                    event.preventDefault();
                    last.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                    event.preventDefault();
                    first.focus();
                }
            }
        });
    }

    /* ======================================================================
       Botón Flotante WhatsApp: ocultar cuando .order-section o footer entran
       ====================================================================== */

    function setupFloatingWhatsAppObserver() {
        const floatBtn = document.getElementById('whatsapp-float-btn');
        const orderSection = document.getElementById('order-section');
        const footer = document.getElementById('site-footer');
        if (!floatBtn || !orderSection || !('IntersectionObserver' in window)) return;

        const visibleTargets = new Set();

        const observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    if (entry.isIntersecting) {
                        visibleTargets.add(entry.target);
                    } else {
                        visibleTargets.delete(entry.target);
                    }
                }
                const shouldHide = visibleTargets.size > 0;
                floatBtn.classList.toggle('is-hidden', shouldHide);
                floatBtn.setAttribute('aria-hidden', String(shouldHide));
                floatBtn.tabIndex = shouldHide ? -1 : 0;
            },
            { threshold: 0.1 }
        );

        observer.observe(orderSection);
        if (footer) observer.observe(footer);
    }

    /* ======================================================================
       Inicialización
       ====================================================================== */

    document.addEventListener('DOMContentLoaded', () => {
        setupModalAccessibility();
        setupFloatingWhatsAppObserver();
        loadCatalogsStaleWhileRevalidate();
    });
})();
