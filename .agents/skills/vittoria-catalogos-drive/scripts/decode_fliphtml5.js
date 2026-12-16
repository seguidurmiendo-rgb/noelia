#!/usr/bin/env node
'use strict';

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const vm = require('vm');

const DEFAULT_DESTRING_URL =
  'https://static.fliphtml5.com/resourceFiles/html5_templates/js/deString.js';

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      throw new Error(`Unexpected positional argument: ${token}`);
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      throw new Error(`Missing value for --${key}`);
    }
    args[key] = next;
    i += 1;
  }
  return args;
}

function fetchText(rawUrl, redirectsLeft = 4) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(rawUrl);
    const client = parsed.protocol === 'http:' ? http : https;
    const req = client.get(
      parsed,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        },
        timeout: 25000,
      },
      (res) => {
        if (
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location &&
          redirectsLeft > 0
        ) {
          const nextUrl = new URL(res.headers.location, parsed).toString();
          res.resume();
          resolve(fetchText(nextUrl, redirectsLeft - 1));
          return;
        }
        if (res.statusCode !== 200) {
          let errBody = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            if (errBody.length < 300) errBody += chunk;
          });
          res.on('end', () => {
            reject(new Error(`HTTP ${res.statusCode} fetching ${rawUrl}: ${errBody}`));
          });
          return;
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve(body));
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Timeout fetching ${rawUrl}`));
    });
    req.on('error', reject);
  });
}

function writeJsonAndExit(outPath, pages) {
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(pages, null, 2), 'utf8');
  console.log(`DECODED_OK count=${pages.length} out=${outPath}`);
  process.exit(0);
}

async function main() {
  const args = parseArgs(process.argv);
  const configPath = args.config;
  const outPath = args.output;
  if (!configPath || !outPath) {
    console.error(
      'Usage: node decode_fliphtml5.js --config <config.js> --output <pages.json> [--base-url <url>] [--destring-url <url>]'
    );
    process.exit(1);
  }

  const baseUrl = args['base-url'] || 'https://online.fliphtml5.com/';
  const destringUrl = args['destring-url'] || DEFAULT_DESTRING_URL;
  const cfgSrc = fs.readFileSync(configPath, 'utf8');

  // Deliberately omit `process` and `require` so Emscripten initializes in Web mode
  // instead of attempting fs.open() on its embedded data:application/octet-stream WASM URI.
  const ctx = {
    console,
    setTimeout,
    clearTimeout,
    atob,
    btoa,
    fetch,
    WebAssembly,
    TextDecoder,
    TextEncoder,
    URL,
    location: {
      href: baseUrl,
      hostname: new URL(baseUrl).hostname,
    },
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;

  vm.createContext(ctx);
  vm.runInContext(cfgSrc, ctx);

  if (!ctx.htmlConfig || typeof ctx.htmlConfig.fliphtml5_pages === 'undefined') {
    throw new Error('htmlConfig.fliphtml5_pages not found in config.js');
  }

  if (Array.isArray(ctx.htmlConfig.fliphtml5_pages)) {
    writeJsonAndExit(outPath, ctx.htmlConfig.fliphtml5_pages);
    return;
  }

  const deStringSrc = await fetchText(destringUrl);
  vm.runInContext(
    deStringSrc +
      '\n;globalThis._alloc = function(b){var c=lengthBytesUTF8(b)+1,d=_malloc(c);stringToUTF8Array(b,HEAP8,d,c);return d};' +
      'globalThis._utf8 = UTF8ToString;',
    ctx
  );

  const started = Date.now();
  const timer = setInterval(() => {
    if (Date.now() - started > 15000) {
      clearInterval(timer);
      console.error('TIMEOUT waiting for FlipHTML5 deString runtime');
      process.exit(1);
    }
    if (!ctx.Module || !ctx.Module.isReady) return;

    clearInterval(timer);
    try {
      const ptr = ctx._alloc(ctx.htmlConfig.fliphtml5_pages);
      const outPtr = ctx.Module._DeString(ptr);
      const decoded = ctx._utf8(outPtr);
      ctx.Module._free(ptr);
      if (typeof ctx.Module._FreeMemory === 'function') {
        ctx.Module._FreeMemory(outPtr);
      }

      const lastBracket = decoded.lastIndexOf(']');
      if (lastBracket <= 0) {
        throw new Error(`Invalid decoded payload preview: ${decoded.slice(0, 200)}`);
      }
      const pages = JSON.parse(decoded.slice(0, lastBracket + 1));
      if (!Array.isArray(pages) || pages.length === 0) {
        throw new Error('Decoded fliphtml5_pages is empty or not an array');
      }
      writeJsonAndExit(outPath, pages);
    } catch (err) {
      console.error(err.stack || err.message);
      process.exit(1);
    }
  }, 50);
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exit(1);
});
