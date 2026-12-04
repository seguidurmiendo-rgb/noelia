'use strict';

const fs = require('fs');
const path = require('path');

const APPS_SCRIPT_URL =
    process.env.CATALOGS_API_URL ||
    'https://script.google.com/macros/s/AKfycbzExdds6b-GohChV2QznSANOvUf7G5XhKVUCkkZ2zaYc_clykdL4kGvrmdMgQ4Owzo/exec';

const OUTPUT_FILE = path.join(__dirname, 'catalogs.json');
const FETCH_TIMEOUT_MS = 20000;

const BRAND_NAME_MAP = {
    BAGUES: 'BAGUÉS',
    MONIQUE: 'MONIQUE ARNOLD'
};

function normalizeBrandName(rawName) {
    if (typeof rawName !== 'string') return '';
    const cleaned = rawName.trim().replace(/\s+/g, ' ');
    if (!cleaned) return '';
    const upper = cleaned.toUpperCase();
    return BRAND_NAME_MAP[upper] || upper;
}

function isValidHttpsUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return false;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed === '#') return false;
    try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

function normalizeStatus(rawStatus) {
    if (typeof rawStatus !== 'string') return 'Vigente';
    const cleaned = rawStatus.trim();
    return cleaned || 'Vigente';
}

async function syncCatalogs() {
    console.log('Iniciando sincronización de catálogos desde Google Apps Script...');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    let response;
    try {
        response = await fetch(APPS_SCRIPT_URL, {
            method: 'GET',
            redirect: 'follow',
            signal: controller.signal,
            headers: {
                Accept: 'application/json'
            }
        });
    } catch (err) {
        clearTimeout(timer);
        const reason = err.name === 'AbortError' ? `timeout (${FETCH_TIMEOUT_MS}ms)` : err.message;
        console.error(`Error de red al consultar Apps Script: ${reason}`);
        process.exit(1);
    } finally {
        clearTimeout(timer);
    }

    if (!response.ok) {
        console.error(`Respuesta HTTP inválida del endpoint: ${response.status} ${response.statusText}`);
        process.exit(1);
    }

    let payload;
    try {
        payload = await response.json();
    } catch (err) {
        console.error('La respuesta del endpoint no es JSON válido:', err.message);
        process.exit(1);
    }

    if (!Array.isArray(payload)) {
        const detail = payload && payload.error ? payload.error : 'se esperaba un array de catálogos';
        console.error(`Formato de respuesta inválido: ${detail}`);
        process.exit(1);
    }

    const seenUrls = new Set();
    const seenNames = new Set();
    const normalized = [];

    for (const item of payload) {
        if (!item || typeof item !== 'object') continue;
        const name = normalizeBrandName(item.name);
        const url = typeof item.url === 'string' ? item.url.trim() : '';
        if (!name || !isValidHttpsUrl(url)) {
            console.warn(`Entrada omitida por datos inválidos: ${JSON.stringify(item)}`);
            continue;
        }
        if (seenUrls.has(url) || seenNames.has(name)) continue;
        seenUrls.add(url);
        seenNames.add(name);

        normalized.push({
            name,
            url,
            status: normalizeStatus(item.status)
        });
    }

    if (normalized.length === 0) {
        console.error('No se obtuvieron catálogos válidos desde Apps Script. Abortando para proteger catalogs.json.');
        process.exit(1);
    }

    normalized.sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));

    fs.writeFileSync(OUTPUT_FILE, JSON.stringify(normalized, null, 4) + '\n', 'utf8');
    console.log(`Sincronización completada: ${normalized.length} catálogos guardados en catalogs.json.`);
}

syncCatalogs();
