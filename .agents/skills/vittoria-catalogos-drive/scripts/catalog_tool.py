#!/usr/bin/env python3
"""Helper CLI for preparing, optimizing, and compiling Vittoria catalog PDFs."""

import argparse
import html
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from urllib import error as urllib_error
from urllib import parse as urllib_parse
from urllib import request as urllib_request

try:
    import fitz
except ImportError:
    print("Missing dependency: pymupdf. Install with: pip install pymupdf pillow", file=sys.stderr)
    sys.exit(1)

try:
    from PIL import Image, ImageChops, ImageStat
except ImportError:
    print("Missing dependency: pillow. Install with: pip install pymupdf pillow", file=sys.stderr)
    sys.exit(1)

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


class RateLimiter:
    """Thread-safe request rate limiter using monotonic timestamps."""

    def __init__(self, requests_per_second: float):
        self.delay = 0.0 if requests_per_second <= 0 else 1.0 / requests_per_second
        self._lock = threading.Lock()
        self._last = 0.0

    def wait(self):
        if self.delay <= 0:
            return
        with self._lock:
            now = time.monotonic()
            elapsed = now - self._last
            if elapsed < self.delay:
                time.sleep(self.delay - elapsed)
            self._last = time.monotonic()


def http_get_bytes(
    url: str,
    referer: str | None = None,
    limiter: RateLimiter | None = None,
    timeout: int = 25,
    retries: int = 4,
) -> bytes:
    """Fetch binary content with rate limiting and exponential backoff on transient failures."""
    last_err: Exception | None = None
    for attempt in range(retries):
        if limiter is not None:
            limiter.wait()
        headers = {"User-Agent": USER_AGENT}
        if referer:
            headers["Referer"] = referer
        req = urllib_request.Request(url, headers=headers)
        try:
            with urllib_request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except urllib_error.HTTPError as exc:
            body_snippet = ""
            try:
                body_snippet = exc.read(300).decode("utf-8", errors="replace").strip()
            except Exception:
                pass
            if exc.code in (429, 500, 502, 503, 504):
                wait = 2 ** attempt
                print(
                    f"HTTP {exc.code} fetching {url}, retrying in {wait}s "
                    f"(attempt {attempt + 1}/{retries})...",
                    file=sys.stderr,
                )
                last_err = exc
                time.sleep(wait)
                continue
            raise RuntimeError(
                f"HTTP {exc.code} fetching {url}: {body_snippet or exc.reason}"
            ) from exc
        except (urllib_error.URLError, TimeoutError, OSError) as exc:
            wait = 2 ** attempt
            print(
                f"Network error fetching {url} ({exc}), retrying in {wait}s "
                f"(attempt {attempt + 1}/{retries})...",
                file=sys.stderr,
            )
            last_err = exc
            time.sleep(wait)
    raise RuntimeError(f"Failed fetching {url} after {retries} retries: {last_err}")


def write_json(path: str, payload: dict) -> None:
    parent = os.path.dirname(os.path.abspath(path))
    os.makedirs(parent, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2, ensure_ascii=False)
        f.write("\n")


def pix_to_rgb(pix: fitz.Pixmap) -> Image.Image:
    return Image.frombytes("RGB", (pix.width, pix.height), pix.samples)


def to_rgb_image(im: Image.Image) -> Image.Image:
    """Convert any image cleanly to opaque RGB on white background."""
    if im.mode == "P" and "transparency" in im.info:
        im = im.convert("RGBA")
    if im.mode in ("RGBA", "LA"):
        bg = Image.new("RGB", im.size, (255, 255, 255))
        bg.paste(im, mask=im.split()[-1])
        return bg
    if im.mode != "RGB":
        return im.convert("RGB")
    return im


def render_previews(pdf_path: str, preview_dir: str | None, prefix: str, dpi: int = 120) -> list[str]:
    if not preview_dir:
        return []
    os.makedirs(preview_dir, exist_ok=True)
    doc = fitz.open(pdf_path)
    n = len(doc)
    if n == 0:
        doc.close()
        return []
    indices = [("p1", 0), ("mid", n // 2), ("last", n - 1)]
    written: list[str] = []
    for tag, idx in indices:
        out_png = os.path.abspath(os.path.join(preview_dir, f"{prefix}_{tag}.png"))
        doc[idx].get_pixmap(dpi=dpi, alpha=False, colorspace=fitz.csRGB).save(out_png)
        written.append(out_png)
    doc.close()
    return written


def check_pdf_valid(pdf_path: str, expected_pages: int | None = None) -> int:
    with open(pdf_path, "rb") as f:
        hdr = f.read(5)
    if hdr != b"%PDF-":
        raise RuntimeError(f"Invalid PDF header in {pdf_path}: {hdr!r}")
    doc = fitz.open(pdf_path)
    pages = len(doc)
    doc.close()
    if expected_pages is not None and pages != expected_pages:
        raise RuntimeError(f"Page count mismatch: expected {expected_pages}, got {pages}")
    return pages


def cmd_inspect_pdf(args: argparse.Namespace) -> None:
    if not os.path.isfile(args.input):
        raise RuntimeError(f"Input file not found: {args.input}")
    pages = check_pdf_valid(args.input)
    doc = fitz.open(args.input)
    rect = doc[0].rect if pages > 0 else fitz.Rect(0, 0, 0, 0)
    meta = doc.metadata or {}
    doc.close()

    size_bytes = os.path.getsize(args.input)
    size_mb = round(size_bytes / (1024 * 1024), 2)
    previews = render_previews(args.input, args.preview_dir, "preview", dpi=args.dpi)

    result = {
        "input": os.path.abspath(args.input),
        "pages": pages,
        "size_bytes": size_bytes,
        "size_mb": size_mb,
        "needs_optimization": size_mb >= 23.5,
        "page_dimensions_pt": [round(rect.width, 2), round(rect.height, 2)],
        "metadata": meta,
        "previews": previews,
    }
    write_json(args.output, result)
    print(f"INSPECT_OK pages={pages} size_mb={size_mb:.2f} needs_opt={result['needs_optimization']} out={args.output}")


def try_rewrite_stage(
    orig_pdf: str,
    tmp_pdf: str,
    max_mb: float,
    sample_pages: list[int],
    orig_refs: dict[int, Image.Image],
) -> tuple[bool, float]:
    total_pages = len(orig_refs)
    doc1 = fitz.open(orig_pdf)
    orig_count = len(doc1)
    try:
        doc1.subset_fonts()
    except Exception:
        pass
    doc1.rewrite_images(
        dpi_threshold=130,
        dpi_target=105,
        quality=72,
        lossy=True,
        lossless=True,
        bitonal=True,
        color=True,
        gray=True,
        set_to_gray=False,
    )
    doc1.save(tmp_pdf, garbage=4, deflate=True, clean=True)
    doc1.close()

    size_mb = os.path.getsize(tmp_pdf) / (1024 * 1024)
    if not (0.2 < size_mb <= max_mb):
        return False, size_mb

    vdoc = fitz.open(tmp_pdf)
    if len(vdoc) != orig_count or total_pages == 0:
        vdoc.close()
        return False, size_mb

    for p in sample_pages:
        im1 = pix_to_rgb(vdoc[p].get_pixmap(dpi=72, alpha=False, colorspace=fitz.csRGB))
        ref = orig_refs[p]
        if im1.size != ref.size:
            im1 = im1.resize(ref.size, Image.Resampling.BILINEAR)
        means = ImageStat.Stat(ImageChops.difference(ref, im1)).mean
        if any(c >= 8.0 for c in means):
            vdoc.close()
            return False, size_mb

    vdoc.close()
    return True, size_mb


def encode_jpegs_to_budget(
    images_by_index: list[tuple[float, float, bytes]],
    max_mb: float,
    initial_w: int,
    initial_q: int,
    allow_smaller_passthrough: bool = False,
) -> tuple[int, int, list[tuple[float, float, int, int, bytes]]]:
    budget_mb = max_mb * 0.9 if max_mb <= 2.0 else max_mb - 0.8
    max_jpeg_sum = int(budget_mb * 1024 * 1024)
    target_w = initial_w
    quality = initial_q

    def worker(item: tuple[int, float, float, bytes], tw: int, q: int):
        idx, pw, ph, raw = item
        im = Image.open(io.BytesIO(raw))
        im.load()
        w, h = im.size
        if allow_smaller_passthrough and raw[:2] == b"\xff\xd8" and w <= tw and pw == 0:
            return idx, pw, ph, w, h, raw
        rgb = to_rgb_image(im)
        if w > tw:
            nw = tw
            nh = max(1, round(tw * h / w))
            rgb = rgb.resize((nw, nh), Image.Resampling.LANCZOS)
        else:
            nw, nh = w, h
        buf = io.BytesIO()
        rgb.save(buf, format="JPEG", quality=q, optimize=True)
        return idx, pw, ph, nw, nh, buf.getvalue()

    while True:
        indexed = [(i, pw, ph, raw) for i, (pw, ph, raw) in enumerate(images_by_index)]
        results = [None] * len(indexed)
        with ThreadPoolExecutor(max_workers=10) as ex:
            futs = [ex.submit(worker, item, target_w, quality) for item in indexed]
            for fut in as_completed(futs):
                idx, pw, ph, nw, nh, jpg = fut.result()
                results[idx] = (pw, ph, nw, nh, jpg)
        total_jpeg_bytes = sum(len(r[4]) for r in results)
        if total_jpeg_bytes <= max_jpeg_sum or target_w <= 400:
            return target_w, quality, results
        target_w = max(400, int(target_w * 0.86))
        quality = min(quality, 72)


def cmd_optimize_pdf(args: argparse.Namespace) -> None:
    if not os.path.isfile(args.input):
        raise RuntimeError(f"Input file not found: {args.input}")
    total_pages = check_pdf_valid(args.input)
    orig_bytes = os.path.getsize(args.input)
    orig_mb = orig_bytes / (1024 * 1024)

    os.makedirs(os.path.dirname(os.path.abspath(args.output_pdf)), exist_ok=True)
    if orig_mb <= args.max_mb:
        if os.path.abspath(args.input) != os.path.abspath(args.output_pdf):
            shutil.copy2(args.input, args.output_pdf)
        previews = render_previews(args.output_pdf, args.preview_dir, "opt", dpi=120)
        result = {
            "method": "already_under_limit",
            "pages": total_pages,
            "orig_mb": round(orig_mb, 2),
            "size_bytes": orig_bytes,
            "size_mb": round(orig_mb, 2),
            "output_pdf": os.path.abspath(args.output_pdf),
            "previews": previews,
        }
        write_json(args.output, result)
        print(f"OPT_OK method=already_under_limit pages={total_pages} size_mb={orig_mb:.2f} out={args.output}")
        return

    with tempfile.TemporaryDirectory() as tmpdir:
        try1_pdf = os.path.join(tmpdir, "try1.pdf")
        try2_pdf = os.path.join(tmpdir, "try2.pdf")

        orig_doc = fitz.open(args.input)
        sample_pages = sorted({0, total_pages // 2, total_pages - 1})
        orig_refs = {
            p: pix_to_rgb(orig_doc[p].get_pixmap(dpi=72, alpha=False, colorspace=fitz.csRGB))
            for p in sample_pages
        }

        ok1, _ = try_rewrite_stage(args.input, try1_pdf, args.max_mb, sample_pages, orig_refs)
        if ok1:
            method = "rewrite_images"
            winner = try1_pdf
        else:
            initial_w = 820 if total_pages <= 190 else 740
            initial_q = 75 if total_pages <= 190 else 74
            raw_renders: list[tuple[float, float, bytes]] = []
            for p in range(total_pages):
                page = orig_doc[p]
                rect = page.rect
                zoom = initial_w / rect.width
                pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False, colorspace=fitz.csRGB)
                im = pix_to_rgb(pix)
                buf = io.BytesIO()
                im.save(buf, format="JPEG", quality=92)
                raw_renders.append((rect.width, rect.height, buf.getvalue()))

            used_w, used_q, encoded = encode_jpegs_to_budget(raw_renders, args.max_mb, initial_w, initial_q)
            doc2 = fitz.open()
            for pw, ph, _, _, jpg in encoded:
                page = doc2.new_page(width=pw, height=ph)
                page.insert_image(page.rect, stream=jpg)
            meta = orig_doc.metadata or {}
            doc2.set_metadata({
                "title": meta.get("title") or os.path.splitext(os.path.basename(args.output_pdf))[0],
                "author": meta.get("author") or "Vittoria Catalogos",
            })
            doc2.save(try2_pdf, garbage=4, deflate=True)
            doc2.close()
            method = f"raster_w{used_w}_q{used_q}"
            winner = try2_pdf

        orig_doc.close()
        check_pdf_valid(winner, expected_pages=total_pages)
        final_mb = os.path.getsize(winner) / (1024 * 1024)
        if final_mb > args.max_mb:
            raise RuntimeError(f"Compressed PDF {final_mb:.2f} MB still exceeds limit {args.max_mb:.2f} MB")
        shutil.copy2(winner, args.output_pdf)

    final_bytes = os.path.getsize(args.output_pdf)
    final_mb = final_bytes / (1024 * 1024)
    previews = render_previews(args.output_pdf, args.preview_dir, "opt", dpi=120)
    result = {
        "method": method,
        "pages": total_pages,
        "orig_mb": round(orig_mb, 2),
        "size_bytes": final_bytes,
        "size_mb": round(final_mb, 2),
        "output_pdf": os.path.abspath(args.output_pdf),
        "previews": previews,
    }
    write_json(args.output, result)
    print(f"OPT_OK method={method} pages={total_pages} size_mb={final_mb:.2f} out={args.output}")


def resolve_relative_url(base_url: str, rel: str) -> str:
    if rel.startswith("http://") or rel.startswith("https://"):
        return rel
    if rel.startswith("//"):
        return "https:" + rel
    return urllib_parse.urljoin(base_url, rel.lstrip("./"))


def cmd_extract_urls(args: argparse.Namespace) -> None:
    limiter = RateLimiter(args.rps)
    base_url = args.url.split("#", 1)[0]
    referer = args.referer or base_url

    if args.viewer == "turnjs":
        if not args.pages or args.pages <= 0:
            raise RuntimeError("--pages (> 0) is required for viewer=turnjs")
        clean_base = base_url.rstrip("/")
        urls = [f"{clean_base}/{args.pattern.format(n=i)}" for i in range(1, args.pages + 1)]
    elif args.viewer == "peiperless":
        slider_url = base_url
        if "/slider" not in slider_url:
            page_html = http_get_bytes(base_url, referer=referer, limiter=limiter).decode("utf-8", errors="replace")
            m = re.search(r"https?://[^\s\x22\x27<>]+/catalogue/\d+/slider\?mode=landscape|/catalogue/\d+/slider(?:\?mode=landscape)?", page_html)
            if not m:
                raise RuntimeError("Could not locate /catalogue/<id>/slider URL in Peiperless page HTML")
            slider_url = urllib_parse.urljoin(base_url, html.unescape(m.group(0)))
            if "mode=" not in slider_url:
                slider_url += ("&" if "?" in slider_url else "?") + "mode=landscape"

        slider_html = http_get_bytes(slider_url, referer=referer, limiter=limiter).decode("utf-8", errors="replace")
        pages_map: dict[int, str] = {}
        for m in re.finditer(r'<div\b[^>]*class="[^"]*\bvirtual-page\b[^"]*"[^>]*>', slider_html, re.S):
            tag = m.group(0)
            m_page = re.search(r'data-page="(\d+)"', tag)
            m_bg = re.search(r'data-background="([^"]+)"', tag)
            if not m_page or not m_bg:
                continue
            pnum = int(m_page.group(1))
            img_url = html.unescape(m_bg.group(1)).strip()
            pages_map[pnum] = resolve_relative_url(slider_url, img_url)

        if not pages_map:
            raise RuntimeError(f"No virtual-page entries found in {slider_url}")
        keys = sorted(pages_map.keys())
        expected = list(range(1, keys[-1] + 1))
        if keys != expected:
            raise RuntimeError(f"Non-contiguous Peiperless pages: {keys[:10]}..{keys[-5:]}")
        if args.pages and len(keys) != args.pages:
            raise RuntimeError(f"Expected {args.pages} pages, found {len(keys)}")
        urls = [pages_map[k] for k in keys]
    elif args.viewer == "fliphtml5":
        clean_base = base_url if base_url.endswith("/") else base_url + "/"
        cfg_url = f"{clean_base}javascript/config.js"
        cfg_bytes = http_get_bytes(cfg_url, referer=referer, limiter=limiter)
        with tempfile.TemporaryDirectory() as tmpdir:
            cfg_file = os.path.join(tmpdir, "config.js")
            pages_file = os.path.join(tmpdir, "pages.json")
            with open(cfg_file, "wb") as f:
                f.write(cfg_bytes)
            proc = subprocess.run(
                [
                    "node",
                    args.node_decoder,
                    "--config",
                    cfg_file,
                    "--output",
                    pages_file,
                    "--base-url",
                    clean_base,
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            if proc.returncode != 0:
                raise RuntimeError(f"decode_fliphtml5.js failed: {proc.stderr.strip() or proc.stdout.strip()}")
            with open(pages_file, "r", encoding="utf-8") as f:
                items = json.load(f)
        if args.pages and len(items) != args.pages:
            raise RuntimeError(f"Expected {args.pages} FlipHTML5 pages, got {len(items)}")
        urls = []
        for item in items:
            rel = item.get("l")
            if not rel:
                n_val = item.get("n")
                rel = n_val[0] if isinstance(n_val, list) else n_val
            if not rel or not isinstance(rel, str):
                raise RuntimeError(f"Missing page image path in FlipHTML5 item: {item!r}")
            urls.append(resolve_relative_url(clean_base, rel))
    else:
        raise RuntimeError(f"Unsupported viewer: {args.viewer}")

    payload = {
        "viewer": args.viewer,
        "referer": referer,
        "count": len(urls),
        "urls": urls,
    }
    write_json(args.output, payload)
    print(f"EXTRACT_OK viewer={args.viewer} count={len(urls)} out={args.output}")


def cmd_build_from_images(args: argparse.Namespace) -> None:
    with open(args.urls_file, "r", encoding="utf-8") as f:
        loaded = json.load(f)

    if isinstance(loaded, dict):
        urls = loaded.get("urls") or []
        referer = args.referer or loaded.get("referer")
    elif isinstance(loaded, list):
        urls = loaded
        referer = args.referer
    else:
        raise RuntimeError("urls-file must contain a JSON array or object with 'urls'")

    if not urls:
        raise RuntimeError("No URLs provided in urls-file")

    limiter = RateLimiter(args.rps)
    raw_by_idx: dict[int, tuple[float, float, bytes]] = {}

    def fetch_one(idx: int, url: str) -> tuple[int, bytes]:
        data = http_get_bytes(url, referer=referer, limiter=limiter)
        im = Image.open(io.BytesIO(data))
        im.load()
        if im.size[0] <= 0 or im.size[1] <= 0:
            raise RuntimeError(f"Invalid image dimensions for page {idx + 1}: {im.size}")
        return idx, data

    with ThreadPoolExecutor(max_workers=10) as ex:
        futs = [ex.submit(fetch_one, i, u) for i, u in enumerate(urls)]
        for fut in as_completed(futs):
            idx, data = fut.result()
            raw_by_idx[idx] = (0.0, 0.0, data)

    ordered_raw = [raw_by_idx[i] for i in range(len(urls))]
    used_w, used_q, encoded = encode_jpegs_to_budget(
        ordered_raw,
        max_mb=args.max_mb,
        initial_w=args.max_width,
        initial_q=args.quality,
        allow_smaller_passthrough=True,
    )

    os.makedirs(os.path.dirname(os.path.abspath(args.output_pdf)), exist_ok=True)
    doc = fitz.open()
    first_px = (encoded[0][2], encoded[0][3])
    for _, _, nw, nh, jpg in encoded:
        pw = nw * (72.0 / 120.0)
        ph = nh * (72.0 / 120.0)
        page = doc.new_page(width=pw, height=ph)
        page.insert_image(page.rect, stream=jpg)

    doc.set_metadata({
        "title": args.title or os.path.splitext(os.path.basename(args.output_pdf))[0],
        "author": args.author or "Vittoria Catalogos",
    })
    doc.save(args.output_pdf, garbage=4, deflate=True)
    doc.close()

    check_pdf_valid(args.output_pdf, expected_pages=len(urls))
    vdoc = fitz.open(args.output_pdf)
    for i in range(len(urls)):
        if len(vdoc[i].get_images()) != 1:
            vdoc.close()
            raise RuntimeError(f"Page {i + 1} missing embedded image")
    vdoc.close()

    size_bytes = os.path.getsize(args.output_pdf)
    size_mb = size_bytes / (1024 * 1024)
    if size_mb > args.max_mb:
        raise RuntimeError(f"Built PDF {size_mb:.2f} MB exceeds limit {args.max_mb:.2f} MB")

    previews = render_previews(args.output_pdf, args.preview_dir, "build", dpi=120)
    result = {
        "pages": len(urls),
        "size_bytes": size_bytes,
        "size_mb": round(size_mb, 2),
        "max_width_used": used_w,
        "quality_used": used_q,
        "first_page_px": list(first_px),
        "output_pdf": os.path.abspath(args.output_pdf),
        "previews": previews,
    }
    write_json(args.output, result)
    print(f"BUILD_OK pages={len(urls)} size_mb={size_mb:.2f} px={first_px[0]}x{first_px[1]} out={args.output}")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="CLI helper for Vittoria PDF catalogs.")
    sub = parser.add_subparsers(dest="command", required=True)

    p_insp = sub.add_parser("inspect-pdf", help="Inspect a PDF file and render preview PNGs.")
    p_insp.add_argument("--input", required=True, help="Path to local PDF.")
    p_insp.add_argument("--output", required=True, help="Path for JSON summary output.")
    p_insp.add_argument("--preview-dir", help="Optional directory to save preview PNGs.")
    p_insp.add_argument("--dpi", type=int, default=120, help="Preview PNG DPI (default: 120).")
    p_insp.set_defaults(func=cmd_inspect_pdf)

    p_opt = sub.add_parser("optimize-pdf", help="Optimize a PDF under max-mb while checking visual fidelity.")
    p_opt.add_argument("--input", required=True, help="Source PDF path.")
    p_opt.add_argument("--output-pdf", required=True, help="Target optimized PDF path.")
    p_opt.add_argument("--output", required=True, help="Path for JSON summary output.")
    p_opt.add_argument("--max-mb", type=float, default=23.0, help="Target max MB (default: 23.0).")
    p_opt.add_argument("--preview-dir", help="Optional directory to save opt PNGs.")
    p_opt.set_defaults(func=cmd_optimize_pdf)

    p_ext = sub.add_parser("extract-urls", help="Extract ordered page image URLs from supported flipbooks.")
    p_ext.add_argument("--viewer", required=True, choices=["turnjs", "peiperless", "fliphtml5"])
    p_ext.add_argument("--url", required=True, help="Catalog base or slider URL.")
    p_ext.add_argument("--output", required=True, help="Path for extracted URLs JSON.")
    p_ext.add_argument("--pages", type=int, help="Total page count (required for turnjs; verified otherwise).")
    p_ext.add_argument("--pattern", default="pages/{n}.jpg", help="Page template for turnjs.")
    p_ext.add_argument(
        "--node-decoder",
        default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "decode_fliphtml5.js"),
        help="Path to decode_fliphtml5.js.",
    )
    p_ext.add_argument("--referer", help="HTTP Referer header.")
    p_ext.add_argument("--rps", type=float, default=5.0, help="Rate limit requests/sec (default: 5.0).")
    p_ext.set_defaults(func=cmd_extract_urls)

    p_bld = sub.add_parser("build-from-images", help="Download ordered page images and compile an optimized PDF.")
    p_bld.add_argument("--urls-file", required=True, help="JSON file from extract-urls or plain list of URLs.")
    p_bld.add_argument("--output-pdf", required=True, help="Output PDF path.")
    p_bld.add_argument("--output", required=True, help="Path for JSON summary output.")
    p_bld.add_argument("--referer", help="Override HTTP Referer header.")
    p_bld.add_argument("--title", help="PDF title metadata.")
    p_bld.add_argument("--author", help="PDF author metadata.")
    p_bld.add_argument("--max-mb", type=float, default=23.0, help="Target max MB (default: 23.0).")
    p_bld.add_argument("--max-width", type=int, default=820, help="Max pixel width per page (default: 820).")
    p_bld.add_argument("--quality", type=int, default=75, help="Initial JPEG quality (default: 75).")
    p_bld.add_argument("--rps", type=float, default=5.0, help="Rate limit requests/sec (default: 5.0).")
    p_bld.add_argument("--preview-dir", help="Optional directory to save build PNGs.")
    p_bld.set_defaults(func=cmd_build_from_images)

    return parser


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()
    try:
        args.func(args)
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
