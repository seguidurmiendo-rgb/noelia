---
name: vittoria-catalogos-drive
description: >-
  Descarga, compila desde visores web sin botón PDF, optimiza debajo de 23.5 MB para
  vista previa web y reemplaza automáticamente catálogos por marca en la carpeta
  Catalogos de Google Drive del proyecto Noelia (vittoria.goto10.com.ar).
---

# Catálogos Vittoria en Google Drive

## Descripción general y alcance

Esta skill automatiza la actualización de catálogos digitales para **Vittoria (`vittoria.goto10.com.ar`)**, operando **exclusivamente dentro del proyecto `Noelia`**.

Cubre dos entradas posibles:
1. **Un link a un catálogo online** (tenga o no botón nativo de descarga en PDF).
2. **Un archivo PDF adjunto o local**.

En ambos casos deja el PDF listo por debajo del límite de vista previa web de Google Drive (**`< 23.5 MB`**, objetivo **`<= 23.0 MB`**), sube o actualiza el archivo en la subcarpeta de la marca dentro de **`Catalogos`** en Google Drive y envía a la papelera la versión anterior de esa marca **sin pedir confirmación**.

## Dependencias y prerrequisitos

- **Skill `gdrive`** (`antigravity-plugins-official/plugin/gdrive`, cuenta conectada: `seguidurmiendo@gmail.com`). Usar siempre el CLI bare `gdrive readonly ...` y `gdrive mutate ...`.
- **Subagente `browser`** (`Model: "flash"`): obligatorio antes de cualquier descarga por script cuando el usuario pasa un link web nuevo.
- **Python 3** con `pymupdf` (`fitz`) y `pillow` (`pip install pymupdf pillow`).
- **Node.js** (requerido únicamente para visores FlipHTML5 protegidos con `deString.js`).

## Mapa de Google Drive (`Catalogos`)

- **Carpeta raíz `Catalogos`:** `1eiXyk3hAqvhl1xY3TtZBa5IPfU5V7EAZ`

| Subcarpeta en Drive | Folder ID | Notas (`sync_catalogs.js`) |
| :--- | :--- | :--- |
| `All Beauty` | `1-cxysh03ZaodTwHD2YpkyYV9VTI0cmR7` | Mapea a `ALL BEAUTY` |
| `Amodil` | `1cZQwMkcwqAWyYiMnXI9hdElboyLiL5c2` | Mapea a `AMODIL` |
| `Arbell` | `1dn_Rhgo-pZrz_Kq1l5UdD7T9NHioIqR1` | Mapea a `ARBELL` |
| `Avon` | `1tfbZAdQH-s4Ko-sk8N141ogP1e55ZUxe` | Mapea a `AVON` |
| `Bagues` | `1VNUn4K-Vg-o8WOmK8FGuGii-IxW7nDvL` | Mapea a `BAGUÉS` (**carpeta separada de `Unlock`**) |
| `Gigot` | `1bDt1Gf9_7GF_REEFAwU7cGRZbcMLhefM` | Mapea a `GIGOT` |
| `Millanel` | `1C4CVX4KLJLojK40KTq8KQJDqiyAWj6iX` | Mapea a `MILLANEL` |
| `Monique` | `1CDh_cLK89KfpNWOg3uZD4VD-ycRy1R2D` | Mapea a `MONIQUE ARNOLD` |
| `Natura` | `1vRvUgUY3kq5z7XPrEsh5c1FvlnPn6Fl8` | Mapea a `NATURA` |
| `Ofertas Especiales` | `1g8E0ndjPLcIo43s5osTcZUZ0No_4fnL2` | Imágenes sueltas de ofertas |
| `Unlock` | `1swJfPfUOjzyEGbbC91rdgz5jbSIHj5xN` | Línea propia (**no mezclar con `Bagues`**) |

> [!IMPORTANT]
> Siempre consultá `gdrive readonly ls 1eiXyk3hAqvhl1xY3TtZBa5IPfU5V7EAZ --json` antes de crear una carpeta nueva para no duplicar marcas ya creadas.

## Flujo de trabajo obligatorio

### Paso 1: Obtener o inspeccionar el PDF base

#### Caso A: El usuario pasa un enlace web
1. **Delegar primero en el subagente `browser` (`Model: "flash"`)**. No sondear la URL con `curl` ni `python` antes del navegador.
2. Indicarle al subagente:
   - Nunca resolver ni saltar CAPTCHAs, Cloudflare Turnstile, logins o paywalls (`BLOCKED`).
   - Anotar marca, campaña y cantidad total de páginas visibles en la UI.
   - Buscar botón nativo de descarga en PDF y descargarlo si está disponible sin login/CAPTCHA.
   - Si no hay PDF nativo, avanzar una página (`Siguiente` / `#p=2`) y reportar URLs de config/API (`slider?mode=landscape`, `javascript/config.js`, `data.json`, etc.) y URLs reales de 2–4 páginas renderizadas.
3. Verificar `BROWSER_HOST_FACTS` (`visited_origins` incluye el dominio y `blocked_origins` está vacío).
4. Si hubo descarga nativa en el sandbox del navegador, copiar el PDF a una ruta temporal/local e inspeccionarlo con `catalog_tool.py inspect-pdf`. Si no hubo PDF nativo, extraer las URLs ordenadas con `catalog_tool.py extract-urls` (o un extractor específico si es un visor distinto) y compilar con `catalog_tool.py build-from-images --max-mb 23.0 --preview-dir ...`.

#### Caso B: El usuario pasa un PDF adjunto o ruta local
1. Ejecutar:
   ```powershell
   python ".\.agents\skills\vittoria-catalogos-drive\scripts\catalog_tool.py" inspect-pdf --input "<ruta_pdf>" --output "<scratch>\inspect.json" --preview-dir "<scratch>\previews"
   ```
2. Leer `<scratch>\previews\preview_p1.png` con `read_file` para confirmar **marca exacta** y **campaña** (por ejemplo, distinguir `UNLOCK` vs `BAGUÉS`).

#### Caso C: Un archivo ya subido en Drive muestra *"Este archivo es demasiado grande para obtener una vista previa"*
1. Descargarlo desde Drive con `gdrive readonly download <FILE_ID> --out "<scratch>\orig.pdf"`.
2. Optimizarlo debajo de `23.0 MB` con `catalog_tool.py optimize-pdf` y verificar visualmente las muestras.
3. Reemplazar el contenido en el **mismo archivo de Drive** con `gdrive mutate update <FILE_ID> "<pdf_optimizado>"` (conserva ID, link y permisos).

---

### Paso 2: Optimizar por debajo de `23.5 MB` (obligatorio)

Si el archivo resultante pesa **`>= 23.5 MB`** (para prevenir el bloqueo de vista previa de Drive usado por `vittoria.goto10.com.ar`), ejecutar siempre:

```powershell
python ".\.agents\skills\vittoria-catalogos-drive\scripts\catalog_tool.py" optimize-pdf --input "<pdf_origen>" --output-pdf "<pdf_optimizado>" --output "<scratch>\opt.json" --max-mb 23.0 --preview-dir "<scratch>\previews"
```

Antes de subir a Drive:
1. Verificar en el JSON de salida que `pages` coincide con el total esperado y `size_mb < 23.5`.
2. Leer con `read_file` las imágenes de control (`opt_p1.png`, `opt_mid.png`, `opt_last.png` o `build_p1.png`, `build_mid.png`, `build_last.png`) para comprobar colores fieles y nitidez en códigos y precios.

---

### Paso 3: Ubicar carpeta, subir y reemplazar sin preguntar

1. **Resolver carpeta de marca** consultando `gdrive readonly ls 1eiXyk3hAqvhl1xY3TtZBa5IPfU5V7EAZ --json`.
   - Si existe la subcarpeta de la marca, usar su ID.
   - **Si es una marca nueva y no existe su subcarpeta**, crearla automáticamente:
     ```powershell
     gdrive mutate mkdir "<NombreMarca>" --parent 1eiXyk3hAqvhl1xY3TtZBa5IPfU5V7EAZ
     ```
2. **Listar archivos actuales de esa subcarpeta** (`gdrive readonly ls <FOLDER_ID> --json`) para registrar los IDs anteriores de esa marca.
3. **Subir el PDF optimizado (`< 23.5 MB`)**:
   ```powershell
   gdrive mutate upload "<ruta_pdf_listo>" --parent <FOLDER_ID>
   ```
4. **Verificar byte a byte antes de borrar**: volver a ejecutar `gdrive readonly ls <FOLDER_ID> --json` y comprobar que el nuevo archivo aparece en Drive con `size` exactamente igual al `size_bytes` local.
5. **Enviar anteriores a la papelera sin preguntar**: recién después de confirmar la subida del archivo nuevo, mover cada PDF anterior de **esa misma marca** a la papelera de Drive:
   ```powershell
   gdrive mutate trash <OLD_FILE_ID>
   ```
6. **Confirmar estado final**: listar nuevamente `<FOLDER_ID>` y obtener el enlace final con `gdrive readonly url <NEW_FILE_ID>`.

> [!CAUTION]
> - **Nunca** ejecutes `gdrive mutate empty-trash`.
> - **Nunca** modifiques ni borres archivos en subcarpetas de otras marcas.
> - **Nunca** escribas, modifiques ni muevas archivos en `O:\` (solo lectura o copia desde `O:\` hacia local).
> - **Nunca** hagas `git commit` ni `git push` automático sobre el repositorio de `Noelia` sin pedido explícito del usuario (la web actualiza `catalogs.json` mediante Apps Script y `.github/workflows/sync.yml`).

## Scripts incluidos (`scripts/`)

| Script | Uso principal |
| :--- | :--- |
| `scripts/catalog_tool.py inspect-pdf` | Valida PDF, informa páginas/peso y renderiza muestras `p1`, `mid`, `last`. |
| `scripts/catalog_tool.py optimize-pdf` | Reduce PDF `<= 23.0 MB` (`rewrite_images` con verificación RGB o rasterizado controlado) sin perder nitidez. |
| `scripts/catalog_tool.py extract-urls` | Extrae URLs ordenadas para visores `turnjs`, `peiperless` (`slider?mode=landscape`) o `fliphtml5`. |
| `scripts/catalog_tool.py build-from-images` | Descarga con pacing/reintentos, redimensiona a ancho web legible y compila PDF `<= 23.0 MB`. |
| `scripts/decode_fliphtml5.js` | Decodifica `htmlConfig.fliphtml5_pages` de FlipHTML5 en Node.js (`vm` modo Web sin `process`/`require`). |

## Límites de cuota y errores comunes

- **`403 RATE_LIMIT_EXCEEDED` en Google Drive:** la API por minuto del proyecto OAuth puede saturarse si se encadenan varias llamadas seguidas. Usá `schedule` (`DurationSeconds: 65`) —nunca `sleep` en shell— y reintentá una vez reiniciada la ventana de 1 minuto.
- **Imágenes WebP en PyMuPDF:** esta versión de `fitz` no abre streams `.webp` directamente (`FzErrorUnsupported`). `catalog_tool.py` las decodifica primero con Pillow, compone transparencias sobre blanco y las incrusta como JPEG RGB limpio.
- **Límite real de vista previa en `vittoria.goto10.com.ar`:** mantener siempre los PDFs por debajo de `23.5 MB` (objetivo por defecto `--max-mb 23.0`).

---

## Modo Cola Automática 24h (`COLA_CATALOGOS`)

Cuando esta skill corre de forma desatendida en la máquina 24 hs mediante la automatización **`Procesador de Catálogos Vittoria (24h)`**:

1. **Filtro previo de 0 tokens (`scripts/check_and_trigger_cola.py`):** consulta `getPendientesCatalogos` cada 5 minutos. Si no hay ítems nuevos en estado `PENDIENTE` (o ya se dispararon en los últimos 15 min), termina sin iniciar conversación ni gastar cuota de IA.
2. **Lectura y actualización de estados (`scripts/cola_client.py`):**
   - Listar pendientes: `python ".\.agents\skills\vittoria-catalogos-drive\scripts\cola_client.py" list-pending`
   - Marcar en proceso: `python ".\.agents\skills\vittoria-catalogos-drive\scripts\cola_client.py" set-status --id <ID> --status PROCESANDO --result "Procesando en máquina 24h..."`
   - Marcar completado: `python ".\.agents\skills\vittoria-catalogos-drive\scripts\cola_client.py" set-status --id <ID> --status COMPLETADO --result "Publicado (<MB> MB) <URL_DRIVE>"`
   - Marcar error: `python ".\.agents\skills\vittoria-catalogos-drive\scripts\cola_client.py" set-status --id <ID> --status ERROR --result "<Motivo claro>"`
3. **Limpieza de la bandeja temporal:** para envíos de tipo `PDF`, una vez confirmado que el PDF optimizado (`< 23.5 MB`) quedó en la subcarpeta de la marca dentro de `Catalogos` y los anteriores pasaron a papelera, enviar también el archivo temporal `File_ID` de `Vittoria_Bandeja_Catalogos` a la papelera con `gdrive mutate trash <File_ID>`.
4. **Publicación inmediata en la web:** tras procesar uno o más envíos exitosos, ejecutar `node sync_catalogs.js` y, únicamente sobre `catalogs.json`, actualizar el repositorio (`git pull --rebase origin main`, `git add catalogs.json`, `git commit`, `git push origin main`) para que `vittoria.goto10.com.ar` muestre el nuevo catálogo en ~1 minuto sin esperar al cron nocturno.
5. **Instalación en máquina nueva (`scripts/setup_worker_24h.py`):** configura `worker_config.json` y `sidecar.json` en `~/.gemini/config/sidecars/vittoria-cola-catalogos/` sin guardar credenciales ni tokens dentro del repositorio.
