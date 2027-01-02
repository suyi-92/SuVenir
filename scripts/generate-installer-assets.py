#!/usr/bin/env python3
"""Synchronize SuIcons app icons and generate high-craft Windows NSIS installer assets for SuVenir.

Generates for each desktop application (SuDex, SuTerm, SuMemo, SuWifi):
- Standard app icons synced from sibling SuIcons repository (32x32, 128x128, 128x128@2x, icon.png, icon.ico, public/*)
- Dedicated 7-layer Windows Hybrid ICOs (16..128 32bpp BGRA DIB + AND mask, 256 PNG):
  - icons/installer.ico   (SuKit v2 dark warm-charcoal squircle plinth + optically balanced SuIcons emblem + cobalt install badge)
  - icons/uninstaller.ico (SuKit v2 dark warm-charcoal squircle plinth + optically balanced SuIcons emblem + terracotta remove badge)
- Shared MUI2 template, static x86 SuKit plug-in, RGBA product icon and fallback wizard graphics:
  - windows/nsis/sidebar.bmp            (164x314, supersampled artwork)
  - windows/nsis/header.bmp             (150x57, installer header)
  - windows/nsis/uninstaller-header.bmp (150x57, uninstaller header)
"""

from __future__ import annotations

import argparse
import io
import json
import os
import struct
import subprocess
import sys
import tempfile
import zlib
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent
SUVENIR_ROOT = HERE.parent
DEFAULT_SUICONS_ROOT = SUVENIR_ROOT.parent / "SuIcons"
NSIS = Path(os.environ["LOCALAPPDATA"]) / "tauri" / "NSIS"
NSIS_SOURCES = ("installer.nsi", "hooks.nsh", "SimpChinese.nsh", "English.nsh", "LICENSE-MIT")
PAPER = (236, 230, 219)
CANVAS = (246, 243, 236)
DIVIDER = (223, 216, 202)

ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]
ALPHA_TRANSPARENT_CUTOFF = 8
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"

APPS = [
    {
        "name": "SuDex",
        "slug": "sudex",
        "tauri_dir": "SuDex/apps/desktop/src-tauri",
        "optical_scale": 0.605,
        "optical_shift": (-0.030, -0.030),
        "hero_scale": 0.650,
        "small_scale": 0.63,
        "small_shift": (-0.065, -0.065),
        "public_mappings": [
            ("assets/png/128/sudex.png", "SuDex/apps/desktop/public/sudex.png", ("PNG", (128, 128))),
        ],
    },
    {
        "name": "SuTerm",
        "slug": "suterm",
        "tauri_dir": "SuTerm/src-tauri",
        "optical_scale": 0.575,
        "optical_shift": (-0.075, -0.072),
        "hero_scale": 0.675,
        "small_scale": 0.54,
        "small_shift": (-0.120, -0.155),
        "public_mappings": [
            ("assets/png/256/suterm.png", "SuTerm/public/icon.png", ("PNG", (256, 256))),
        ],
    },
    {
        "name": "SuMemo",
        "slug": "sumemo",
        "tauri_dir": "SuMemo/src-tauri",
        "optical_scale": 0.580,
        "optical_shift": (-0.032, -0.030),
        "hero_scale": 0.625,
        "small_scale": 0.60,
        "small_shift": (-0.070, -0.070),
        "public_mappings": [
            ("assets/windows/sumemo.ico", "SuMemo/public/favicon.ico", ("ICO", None)),
            ("assets/png/32/sumemo.png", "SuMemo/public/sumemo-32.png", ("PNG", (32, 32))),
            ("assets/png/256/sumemo.png", "SuMemo/public/sumemo.png", ("PNG", (256, 256))),
        ],
    },
    {
        "name": "SuWifi",
        "slug": "suwifi",
        "tauri_dir": "SuWifi/src-tauri",
        "optical_scale": 0.615,
        "optical_shift": (-0.030, -0.026),
        "hero_scale": 0.665,
        "small_scale": 0.64,
        "small_shift": (-0.065, -0.055),
        "public_mappings": [
            ("assets/png/32/suwifi.png", "SuWifi/public/suwifi-32.png", ("PNG", (32, 32))),
            ("assets/png/256/suwifi.png", "SuWifi/public/suwifi.png", ("PNG", (256, 256))),
        ],
    },
]


def build_plugin(shared: Path) -> bytes:
    vswhere = Path(os.environ["ProgramFiles(x86)"]) / "Microsoft Visual Studio/Installer/vswhere.exe"
    vs = subprocess.check_output(
        [vswhere, "-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
         "-property", "installationPath", "-utf8"], encoding="utf-8",
    ).strip()
    if not vs:
        raise RuntimeError("MSVC x86 tools required for sukit_ui.dll")
    vcvars = Path(vs) / "VC/Auxiliary/Build/vcvarsamd64_x86.bat"
    with tempfile.TemporaryDirectory(prefix="SuKit-x86-") as temp:
        cmd = (f'call "{vcvars}" >nul && cl.exe /nologo /std:c++17 /O2 /MT /EHsc /utf-8 '
               f'/DUNICODE /D_UNICODE /Brepro /LD /I"{NSIS / "Examples/Plugin/nsis"}" '
               f'"{shared / "sukit_ui.cpp"}" /link /BREPRO /INCREMENTAL:NO '
               'user32.lib gdi32.lib gdiplus.lib comctl32.lib dwmapi.lib uxtheme.lib')
        subprocess.run(cmd, shell=True, cwd=temp, check=True, stdout=sys.stderr)
        return (Path(temp) / "sukit_ui.dll").read_bytes()


def verify_plugin(data: bytes) -> tuple[set[str], set[str]]:
    """Read the PE32 section, export name and import descriptor tables."""
    def uint(pos):
        return struct.unpack_from("<I", data, pos)[0]

    try:
        pe = uint(0x3C)
        machine, count, size, flags, magic = struct.unpack_from("<HH12xHHH", data, pe + 4)
        if (data[:2] != b"MZ" or data[pe:pe + 4] != b"PE\0\0" or machine != 0x14C
                or magic != 0x10B or not flags & 0x2000):
            raise ValueError("Expected an x86 PE32 DLL")
        table = pe + 24 + size
        sections = [struct.unpack_from("<III", data, table + i * 40 + 12) for i in range(count)]

        def offset(rva):
            for base, length, raw in sections:
                if base <= rva < base + length and raw + length <= len(data):
                    return raw + rva - base
            raise ValueError(f"Invalid plug-in RVA {rva:#x}")

        def name(rva):
            start = offset(rva)
            return data[start:data.index(b"\0", start)].decode("ascii")

        directory = pe + 24 + 96
        export = offset(uint(directory))
        names = offset(uint(export + 32))
        exports = {name(uint(names + i * 4)) for i in range(uint(export + 24))}
        imports = set()
        desc = offset(uint(directory + 8))
        while uint(desc + 12):
            imports.add(name(uint(desc + 12)).lower())
            desc += 20
    except struct.error as exc:
        raise ValueError("Truncated plug-in PE") from exc
    system = {"kernel32.dll", "user32.dll", "gdi32.dll", "gdiplus.dll", "comctl32.dll", "dwmapi.dll", "uxtheme.dll"}
    if exports != {"Init", "BindPage"} or not imports or imports - system:
        raise ValueError(f"Unexpected sukit_ui.dll exports or dependencies: {exports}, {imports}")
    return exports, imports


def dialog_resources(data: bytes) -> dict[int, int]:
    """Return RT_DIALOG file offsets from the NSIS PE32 resource directory."""
    pe = struct.unpack_from("<I", data, 0x3C)[0]
    if data[pe:pe + 4] != b"PE\0\0" or struct.unpack_from("<H", data, pe + 24)[0] != 0x10B:
        raise ValueError("Expected a PE32 NSIS UI")
    sections = struct.unpack_from("<H", data, pe + 6)[0]
    table = pe + 24 + struct.unpack_from("<H", data, pe + 20)[0]
    rva = struct.unpack_from("<I", data, pe + 24 + 96 + 16)[0]
    for i in range(sections):
        base, size, raw = struct.unpack_from("<III", data, table + 40 * i + 12)
        if base <= rva < base + size:
            break
    else:
        raise ValueError("Missing NSIS resource section")
    root = raw + rva - base

    def entries(offset):
        pos = root + offset
        count = sum(struct.unpack_from("<HH", data, pos + 12))
        return {key: target & 0x7FFFFFFF for key, target in
                struct.iter_unpack("<II", data[pos + 16:pos + 16 + 8 * count])}

    dialogs = {}
    for dialog, languages in entries(entries(0)[5]).items():
        record, = entries(languages).values()
        address, length = struct.unpack_from("<II", data, root + record)
        if not base <= address < address + length <= base + size:
            raise ValueError(f"Invalid resource range for dialog {dialog}")
        dialogs[dialog] = raw + address - base
    return dialogs


def dialog_items(data: bytes, offset: int) -> dict[int, int]:
    """Walk DLGTEMPLATEEX and its DWORD-aligned DLGITEMTEMPLATEEX records."""
    def skip_field(pos):
        if data[pos:pos + 2] == b"\xff\xff":
            return pos + 4
        while struct.unpack_from("<H", data, pos)[0]:
            pos += 2
        return pos + 2

    version, signature, style, count = struct.unpack_from("<HH8xIH", data, offset)
    if (version, signature) != (1, 0xFFFF):
        raise ValueError("Expected extended NSIS dialog")
    pos = offset + 26
    for _ in range(3):
        pos = skip_field(pos)
    if style & 0x40:  # DS_SETFONT
        pos = skip_field(pos + 6)
    items = {}
    for _ in range(count):
        pos = (pos + 3) & ~3
        control = struct.unpack_from("<I", data, pos + 20)[0]
        items[control] = pos
        pos = skip_field(skip_field(pos + 24))
        pos += 2 + struct.unpack_from("<H", data, pos)[0]
    return items


def build_dialog_ui(source: Path) -> bytes:
    data = bytearray(source.read_bytes())
    dialogs = dialog_resources(data)
    header = source.name == "modern_headerbmp.exe"
    expected = {105} if header else {102, 103, 104, 105, 106, 107, 108, 109, 111}
    if dialogs.keys() != expected:
        raise ValueError(f"Unexpected dialog set in {source}")
    outer = dialog_items(data, dialogs[105])
    for line in (1035, 1036, 1045):
        pos = outer[line]
        style = struct.unpack_from("<I", data, pos + 8)[0]
        struct.pack_into("<I", data, pos + 8, style & ~(0x1F | 0x1000))  # SS_LEFT, no SS_SUNKEN
    # The stock branding rectangle overlaps the standard separator.
    for control in (1028, 1256):
        struct.pack_into("<hhhh", data, outer[control] + 12, 6, 203, 152, 10)
    if not header:
        directory = dialog_items(data, dialogs[103])
        group = directory[1020]
        struct.pack_into("<Ihhhh", data, group + 8, 0x50000000, 0, 62, 300, 12)
        struct.pack_into("<H", data, group + 26, 0x82)  # Button -> Static ordinal
        struct.pack_into("<hhhh", data, directory[1019] + 12, 0, 80, 232, 15)
        struct.pack_into("<hhhh", data, directory[1001] + 12, 240, 79, 60, 17)
        for pos in (directory[1019], dialog_items(data, dialogs[106])[1016]):
            ex, style = struct.unpack_from("<II", data, pos + 4)
            struct.pack_into("<II", data, pos + 4, ex & ~0x200, style | 0x800000)
    return bytes(data)


def load_font(size: int, bold: bool = False, cjk: bool = False, candidates: list[str] | None = None) -> ImageFont.FreeTypeFont:
    """Load a deterministic TrueType/OpenType font; fail loudly instead of silently falling back to Latin bitmap font."""
    if candidates is None:
        if cjk:
            candidates = (
                [
                    "C:/Windows/Fonts/msyhbd.ttc",
                    "C:/Windows/Fonts/simhei.ttf",
                ]
                if bold
                else [
                    "C:/Windows/Fonts/msyh.ttc",
                    "C:/Windows/Fonts/simsun.ttc",
                ]
            )
        else:
            candidates = (
                [
                    "C:/Windows/Fonts/segoeuib.ttf",
                    "C:/Windows/Fonts/msyhbd.ttc",
                    "C:/Windows/Fonts/arialbd.ttf",
                ]
                if bold
                else [
                    "C:/Windows/Fonts/segoeui.ttf",
                    "C:/Windows/Fonts/msyh.ttc",
                    "C:/Windows/Fonts/arial.ttf",
                ]
            )
    for path in candidates:
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    raise RuntimeError(f"Required TrueType font unavailable (cjk={cjk}, bold={bold}, tried={candidates})")


def _glyph_signature(font_obj: ImageFont.FreeTypeFont, ch: str) -> tuple[int, int, bytes]:
    mask = font_obj.getmask(ch)
    w, h = mask.size
    return w, h, bytes(mask)


def verify_font_glyph_coverage(font_obj: ImageFont.FreeTypeFont, text: str) -> None:
    """Ensure every non-space character produces a visible glyph distinct from the font's .notdef missing-glyph box."""
    notdef_sigs = {
        _glyph_signature(font_obj, probe)
        for probe in ("\U0010FFFD", "\U000FFFFE", "\uFFFE")
    }
    for ch in text:
        if ch.isspace():
            continue
        w, h, raw = _glyph_signature(font_obj, ch)
        if w == 0 or h == 0 or not any(raw):
            raise ValueError(f"Font failed to render visible glyph for {ch!r} (U+{ord(ch):04X}) in {text!r}")
        if (w, h, raw) in notdef_sigs:
            raise ValueError(f"Font rendered .notdef missing-glyph placeholder for {ch!r} (U+{ord(ch):04X}) in {text!r}")


def resize_rgba(im: Image.Image, size: tuple[int, int]) -> Image.Image:
    """Resize RGBA image once in premultiplied space (Pillow >= 10 handles RGBA->RGBa->RGBA internally)."""
    rgba = im.convert("RGBA")
    if rgba.size == size:
        return rgba.copy()
    return rgba.resize(size, Image.Resampling.LANCZOS)


def superellipse_field(w: int, h: int, cx: float, cy: float, rx: float, ry: float, n: float = 4.6) -> np.ndarray:
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    dx = np.abs((xx + 0.5 - cx) / max(rx, 1e-5))
    dy = np.abs((yy + 0.5 - cy) / max(ry, 1e-5))
    return np.power(np.power(dx, n) + np.power(dy, n), 1.0 / n)


def smooth_mask_from_r(r: np.ndarray, rx: float, feather_px: float = 1.1) -> np.ndarray:
    dr = feather_px / max(rx, 1.0)
    return np.clip((1.0 + dr * 0.5 - r) / max(dr, 1e-5), 0.0, 1.0)


def trim_and_place_emblem(
    emblem_src: Image.Image,
    canvas_size: int,
    plinth_cx: float,
    plinth_cy: float,
    plinth_span: float,
    target_scale: float,
    shift_xy: tuple[float, float],
    boost_vibrancy: float = 1.08,
) -> Image.Image:
    """Crop active emblem bounds, optically center by alpha-weighted centroid, and place on canvas."""
    arr = np.asarray(emblem_src.convert("RGBA"), dtype=np.float32)
    alpha = arr[:, :, 3]
    mask = alpha >= 24.0
    if not mask.any():
        raise ValueError("Empty emblem alpha")
    ys, xs = np.where(mask)
    x0, x1 = int(xs.min()), int(xs.max()) + 1
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    cropped = emblem_src.crop((x0, y0, x1, y1))

    if boost_vibrancy != 1.0:
        r, g, b, a = cropped.split()
        rgb = ImageEnhance.Color(Image.merge("RGB", (r, g, b))).enhance(boost_vibrancy)
        cropped = Image.merge("RGBA", (*rgb.split(), a))

    cw, ch = cropped.size
    max_dim = max(cw, ch)
    target_px = plinth_span * target_scale
    scale = target_px / max_dim
    nw = max(1, int(round(cw * scale)))
    nh = max(1, int(round(ch * scale)))
    scaled = resize_rgba(cropped, (nw, nh))

    sarr = np.asarray(scaled, dtype=np.float32)
    sa = sarr[:, :, 3]
    total_a = float(sa.sum())
    if total_a > 0:
        gy, gx = np.mgrid[0:nh, 0:nw].astype(np.float32)
        cent_x = float((gx * sa).sum() / total_a)
        cent_y = float((gy * sa).sum() / total_a)
    else:
        cent_x, cent_y = nw / 2.0, nh / 2.0
    opt_cx = 0.65 * (nw / 2.0) + 0.35 * cent_x
    opt_cy = 0.65 * (nh / 2.0) + 0.35 * cent_y

    dest_cx = plinth_cx + shift_xy[0] * plinth_span
    dest_cy = plinth_cy + shift_xy[1] * plinth_span
    px = int(round(dest_cx - opt_cx))
    py = int(round(dest_cy - opt_cy))

    layer = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
    layer.alpha_composite(scaled, (px, py))
    return layer


def build_plinth_layer(
    N: int,
    cx: float,
    cy: float,
    half: float,
    with_shadow: bool,
    rim_px: float,
    outer_keyline_px: float,
) -> Image.Image:
    """Render SuKit v2 obsidian-charcoal tactile squircle plinth with dual light/dark contrast rim."""
    canvas = Image.new("RGBA", (N, N), (0, 0, 0, 0))

    if with_shadow:
        sh_r = superellipse_field(N, N, cx, cy + N * 0.015, half * 0.985, half * 0.985, n=4.6)
        sh_mask = smooth_mask_from_r(sh_r, half, feather_px=2.0)
        sh_u8 = np.clip(np.rint(sh_mask * 82.0), 0, 255).astype(np.uint8)
        sh_img = Image.new("RGBA", (N, N), (8, 7, 7, 0))
        sh_img.putalpha(Image.fromarray(sh_u8, mode="L").filter(ImageFilter.GaussianBlur(radius=max(1.0, N * 0.018))))
        canvas.alpha_composite(sh_img)

    r = superellipse_field(N, N, cx, cy, half, half, n=4.6)
    body_alpha = smooth_mask_from_r(r, half, feather_px=1.1)

    yy, xx = np.mgrid[0:N, 0:N].astype(np.float32)
    u = np.clip((xx - (cx - half)) / (2.0 * half), 0.0, 1.0)
    v = np.clip((yy - (cy - half)) / (2.0 * half), 0.0, 1.0)
    diag = 0.55 * u + 0.45 * v

    top_col = np.array([42.0, 38.0, 40.0], dtype=np.float32)
    bot_col = np.array([20.0, 18.0, 19.0], dtype=np.float32)
    rgb = top_col[None, None, :] * (1.0 - diag[:, :, None]) + bot_col[None, None, :] * diag[:, :, None]

    rad_tl = np.exp(-((u - 0.18) ** 2 + (v - 0.16) ** 2) / 0.30)
    rad_br = np.exp(-((u - 0.78) ** 2 + (v - 0.78) ** 2) / 0.36)
    rgb += np.array([20.0, 15.0, 24.0], dtype=np.float32)[None, None, :] * rad_tl[:, :, None]
    rgb += np.array([6.0, 11.0, 20.0], dtype=np.float32)[None, None, :] * rad_br[:, :, None]

    r_inner_start = 1.0 - (outer_keyline_px + rim_px) / half
    r_inner_end = 1.0 - outer_keyline_px / half
    span = max(1e-4, r_inner_end - r_inner_start)
    ramp = span * 0.24
    inner_band = np.clip((r - r_inner_start) / ramp, 0.0, 1.0) * np.clip((r_inner_end - r) / ramp, 0.0, 1.0)

    rim_tl = np.array([186.0, 176.0, 206.0], dtype=np.float32)
    rim_br = np.array([108.0, 102.0, 122.0], dtype=np.float32)
    rim_col = rim_tl[None, None, :] * (1.0 - diag[:, :, None]) + rim_br[None, None, :] * diag[:, :, None]
    rim_w = (inner_band * 0.94)[:, :, None]
    rgb = rgb * (1.0 - rim_w) + rim_col * rim_w

    key_band = np.clip((r - r_inner_end) / max(0.002, outer_keyline_px / half * 0.5), 0.0, 1.0)
    key_col = np.array([12.0, 11.0, 12.0], dtype=np.float32)
    key_w = (key_band * 0.94)[:, :, None]
    rgb = rgb * (1.0 - key_w) + key_col * key_w

    rgba = np.zeros((N, N, 4), dtype=np.uint8)
    rgba[:, :, :3] = np.clip(np.rint(rgb), 0, 255).astype(np.uint8)
    rgba[:, :, 3] = np.clip(np.rint(body_alpha * 255.0), 0, 255).astype(np.uint8)
    canvas.alpha_composite(Image.fromarray(rgba, mode="RGBA"))
    return canvas


def build_badge_with_collar(
    N: int,
    bcx: float,
    bcy: float,
    bhalf: float,
    collar_px: float,
    kind: str,
) -> Image.Image:
    """Build bottom-right micro-squircle badge with an integrated dark obsidian collar ring."""
    canvas = Image.new("RGBA", (N, N), (0, 0, 0, 0))

    sh_r = superellipse_field(N, N, bcx, bcy + N * 0.008, bhalf + collar_px * 0.8, bhalf + collar_px * 0.8, n=4.2)
    sh_m = smooth_mask_from_r(sh_r, bhalf + collar_px, feather_px=1.5)
    sh_img = Image.new("RGBA", (N, N), (8, 7, 8, 0))
    sh_img.putalpha(
        Image.fromarray(np.clip(np.rint(sh_m * 68.0), 0, 255).astype(np.uint8), mode="L").filter(
            ImageFilter.GaussianBlur(radius=max(1.0, N * 0.011))
        )
    )
    canvas.alpha_composite(sh_img)

    r_collar = superellipse_field(N, N, bcx, bcy, bhalf + collar_px, bhalf + collar_px, n=4.2)
    collar_alpha = smooth_mask_from_r(r_collar, bhalf + collar_px, feather_px=1.1)
    collar_rgba = np.zeros((N, N, 4), dtype=np.uint8)
    collar_rgba[:, :, :3] = np.array([20, 18, 22], dtype=np.uint8)
    collar_rgba[:, :, 3] = np.clip(np.rint(collar_alpha * 255.0), 0, 255).astype(np.uint8)
    canvas.alpha_composite(Image.fromarray(collar_rgba, mode="RGBA"))

    r = superellipse_field(N, N, bcx, bcy, bhalf, bhalf, n=4.2)
    body_alpha = smooth_mask_from_r(r, bhalf, feather_px=1.1)

    yy, xx = np.mgrid[0:N, 0:N].astype(np.float32)
    u = np.clip((xx - (bcx - bhalf)) / (2.0 * bhalf), 0.0, 1.0)
    v = np.clip((yy - (bcy - bhalf)) / (2.0 * bhalf), 0.0, 1.0)
    diag = 0.45 * u + 0.55 * v

    if kind == "install":
        c_top = np.array([59.0, 134.0, 247.0], dtype=np.float32)
        c_bot = np.array([27.0, 76.0, 214.0], dtype=np.float32)
        c_rim = np.array([168.0, 208.0, 255.0], dtype=np.float32)
    else:
        c_top = np.array([218.0, 102.0, 73.0], dtype=np.float32)
        c_bot = np.array([163.0, 58.0, 36.0], dtype=np.float32)
        c_rim = np.array([247.0, 182.0, 162.0], dtype=np.float32)

    rgb = c_top[None, None, :] * (1.0 - diag[:, :, None]) + c_bot[None, None, :] * diag[:, :, None]

    rim_t = 0.10
    rim_band = np.clip((r - (1.0 - rim_t)) / (rim_t * 0.4), 0.0, 1.0) * np.clip((1.0 - r) / (rim_t * 0.4), 0.0, 1.0)
    rim_strength = rim_band * (0.72 * (1.0 - 0.60 * diag))
    rgb = rgb * (1.0 - rim_strength[:, :, None]) + c_rim[None, None, :] * rim_strength[:, :, None]

    badge = np.zeros((N, N, 4), dtype=np.uint8)
    badge[:, :, :3] = np.clip(np.rint(rgb), 0, 255).astype(np.uint8)
    badge[:, :, 3] = np.clip(np.rint(body_alpha * 255.0), 0, 255).astype(np.uint8)
    canvas.alpha_composite(Image.fromarray(badge, mode="RGBA"))

    glyph = Image.new("RGBA", (N, N), (0, 0, 0, 0))
    draw = ImageDraw.Draw(glyph)
    white = (255, 255, 255, 255)

    if kind == "install":
        sw = bhalf * 0.215
        top_y = bcy - bhalf * 0.52
        shaft_end_y = bcy + bhalf * 0.06
        tip_y = bcy + bhalf * 0.30
        wing_w = bhalf * 0.44
        draw.rounded_rectangle([bcx - sw / 2, top_y, bcx + sw / 2, shaft_end_y], radius=sw * 0.48, fill=white)
        arm_t = sw * 0.94
        for sign in (-1.0, 1.0):
            x_start = bcx + sign * wing_w
            y_start = shaft_end_y - bhalf * 0.16
            dx, dy = bcx - x_start, tip_y - y_start
            length = max(1e-5, (dx * dx + dy * dy) ** 0.5)
            nx, ny = -dy / length * (arm_t / 2), dx / length * (arm_t / 2)
            draw.polygon(
                [
                    (x_start + nx, y_start + ny),
                    (x_start - nx, y_start - ny),
                    (bcx - nx, tip_y - ny),
                    (bcx + nx, tip_y + ny),
                ],
                fill=white,
            )
            for px_c, py_c in [(x_start, y_start), (bcx, tip_y)]:
                draw.ellipse([px_c - arm_t / 2, py_c - arm_t / 2, px_c + arm_t / 2, py_c + arm_t / 2], fill=white)
        tray_y0 = bcy + bhalf * 0.44
        tray_h = sw * 0.88
        tray_w = bhalf * 0.50
        draw.rounded_rectangle([bcx - tray_w, tray_y0, bcx + tray_w, tray_y0 + tray_h], radius=tray_h / 2, fill=white)
    else:
        bar_w = bhalf * 0.50
        bar_h = bhalf * 0.22
        draw.rounded_rectangle([bcx - bar_w, bcy - bar_h / 2, bcx + bar_w, bcy + bar_h / 2], radius=bar_h / 2, fill=white)

    ga = glyph.getchannel("A")
    gsh = Image.new("RGBA", (N, N), (8, 20, 58, 0))
    gsh.putalpha(ga.filter(ImageFilter.GaussianBlur(radius=max(1.0, bhalf * 0.055))).point(lambda p: int(p * 0.36)))
    canvas.alpha_composite(gsh, (0, max(1, int(round(bhalf * 0.038)))))
    canvas.alpha_composite(glyph)
    return canvas


def render_wizard_icon(emblem: Image.Image, hero_scale: float, px: int) -> Image.Image:
    size = 512
    outer = superellipse_field(size, size, 256, 250, 226, 226)
    ink = superellipse_field(size, size, 256, 250, 185, 185)
    mask = Image.fromarray((smooth_mask_from_r(outer, 226) * 255).astype(np.uint8))
    frame = Image.new("RGBA", (size, size), (87, 64, 39, 0))
    frame.putalpha(mask.filter(ImageFilter.GaussianBlur(10)).point(lambda a: round(a * 0.22)))
    canvas = Image.new("RGBA", frame.size)
    canvas.alpha_composite(frame, (0, 9))
    ceramic = Image.new("RGB", frame.size, "#D5CCBC")
    rim = size / px
    ceramic.paste("#FAF7F0", (0, 0, size, size), Image.fromarray((outer < 1 - rim / 226).astype(np.uint8) * 255))
    canvas.paste(ceramic, (0, 0), mask)

    gradient = np.linspace((38, 35, 33), (28, 25, 24), 370).round().astype(np.uint8)
    well = Image.fromarray(gradient[:, None, :]).resize((size, 370))
    canvas.paste(well, (0, 65), Image.fromarray((ink[65:435] <= 1).astype(np.uint8) * 255))
    frame = resize_rgba(canvas, (px, px))
    ribbon = resize_rgba(trim_and_place_emblem(emblem, size, 256, 250, 426, hero_scale, (0, 0)), (px, px))
    # Lift deep folds in linear light, preserving alpha and the original highlights.
    rgba = np.array(ribbon)
    linear = srgb_to_linear(rgba[:, :, :3])
    lum = relative_luminance(rgba[:, :, :3])
    lift = np.maximum(0, (0.42 - lum) / np.maximum(1 - lum, 1e-6))
    linear += (1 - linear) * lift[:, :, None]
    srgb = np.where(linear <= 0.0031308, 12.92 * linear, 1.055 * linear ** (1 / 2.4) - 0.055)
    rgba[:, :, :3] = np.rint(srgb * 255)
    icon = Image.alpha_composite(frame, Image.fromarray(rgba))
    verify_wizard_contrast(icon, frame, rgba[:, :, 3])
    return icon


def verify_wizard_contrast(icon: Image.Image, frame: Image.Image, alpha: np.ndarray) -> None:
    px = icon.width
    rho = superellipse_field(px, px, px / 2, px * 250 / 512, px * 185 / 512, px * 185 / 512)
    base = relative_luminance(np.asarray(frame))
    surface = relative_luminance(np.asarray(icon))
    core = alpha >= 240
    ceramic = np.median(surface[(rho > 1.06) & (rho < 1.12)])
    ink = np.median(surface[(rho > 0.85) & (rho < 0.94)])
    if ceramic < 0.8 or ink > 0.03 or not core.any():
        raise ValueError(f"{px}px wizard icon missing ceramic frame, ink well or ribbon")
    contrast = (surface[core] + 0.05) / (base[core] + 0.05)
    if contrast.min() <= 6:
        raise ValueError(f"{px}px wizard ribbon contrast {contrast.min():.2f}:1 must exceed 6:1")


def render_sized_package_frame(
    emblem: Image.Image,
    target_size: int,
    kind: str,
    optical_scale: float,
    optical_shift: tuple[float, float],
) -> tuple[Image.Image, float]:
    """Render target_size (32..256) at exact 4x/3x supersampling with physical rim thickness >= 1.35px at target_size."""
    ss = 4 if target_size <= 128 else 3
    N = target_size * ss
    cx = N * 0.490
    cy = N * 0.484
    half = N * 0.414

    rim_px = max(half * 0.036, 1.45 * ss)
    key_px = max(half * 0.022, 0.85 * ss)

    plinth = build_plinth_layer(N=N, cx=cx, cy=cy, half=half, with_shadow=True, rim_px=rim_px, outer_keyline_px=key_px)
    emblem_layer = trim_and_place_emblem(
        emblem_src=emblem,
        canvas_size=N,
        plinth_cx=cx,
        plinth_cy=cy,
        plinth_span=half * 2.0,
        target_scale=optical_scale,
        shift_xy=optical_shift,
        boost_vibrancy=1.08,
    )
    ea = emblem_layer.getchannel("A")
    esh = Image.new("RGBA", (N, N), (6, 5, 7, 0))
    esh_a = ea.filter(ImageFilter.GaussianBlur(radius=max(1.5, N * 0.018))).point(lambda p: int(p * 0.56))
    esh.putalpha(ImageChops.multiply(esh_a, plinth.getchannel("A")))
    composed = plinth.copy()
    composed.alpha_composite(esh, (0, max(1, int(round(N * 0.012)))))
    composed.alpha_composite(emblem_layer)

    bcx = N * 0.786
    bcy = N * 0.784
    bhalf = N * 0.143
    collar = max(N * 0.020, 0.95 * ss)
    badge = build_badge_with_collar(N=N, bcx=bcx, bcy=bcy, bhalf=bhalf, collar_px=collar, kind=kind)

    em_a = np.asarray(emblem_layer.getchannel("A"), dtype=np.float32) / 255.0
    bd_a = np.asarray(badge.getchannel("A"), dtype=np.float32) / 255.0
    occ_pct_raw = float((em_a * bd_a).sum() / max(1e-5, em_a.sum())) * 100.0

    composed.alpha_composite(badge)
    frame = resize_rgba(composed, (target_size, target_size))
    if target_size in (32, 48):
        r, g, b, a = frame.split()
        rgb = Image.merge("RGB", (r, g, b)).filter(ImageFilter.UnsharpMask(radius=0.70, percent=38, threshold=2))
        frame = Image.merge("RGBA", (*rgb.split(), a))
    return frame, occ_pct_raw


def paint_pixel_badge(
    frame: Image.Image,
    bx0: int,
    by0: int,
    bw: int,
    kind: str,
    glyph_coords: list[tuple[int, int]],
) -> np.ndarray:
    """Paint an exact pixel-grid-aligned micro-squircle badge + 1px dark collar onto frame and return badge alpha mask."""
    size = frame.size[0]
    px = frame.load()
    badge_mask = np.zeros((size, size), dtype=np.float32)

    cx0, cy0, cw = bx0 - 1, by0 - 1, bw + 2
    collar_skip = {(cx0, cy0), (cx0 + cw - 1, cy0), (cx0, cy0 + cw - 1), (cx0 + cw - 1, cy0 + cw - 1)}
    for yy in range(max(0, cy0), min(size, cy0 + cw)):
        for xx in range(max(0, cx0), min(size, cx0 + cw)):
            if (xx, yy) in collar_skip:
                continue
            px[xx, yy] = (18, 16, 20, 255)
            badge_mask[yy, xx] = 1.0

    badge_corners = {(bx0, by0), (bx0 + bw - 1, by0), (bx0, by0 + bw - 1), (bx0 + bw - 1, by0 + bw - 1)}
    denom = max(1.0, float((bw - 1) * 2))
    for yy in range(by0, by0 + bw):
        for xx in range(bx0, bx0 + bw):
            t = ((xx - bx0) + (yy - by0)) / denom
            if kind == "install":
                col = (
                    int(round(62 * (1 - t) + 27 * t)),
                    int(round(136 * (1 - t) + 76 * t)),
                    int(round(248 * (1 - t) + 214 * t)),
                )
            else:
                col = (
                    int(round(220 * (1 - t) + 163 * t)),
                    int(round(104 * (1 - t) + 58 * t)),
                    int(round(75 * (1 - t) + 36 * t)),
                )
            if (xx, yy) in badge_corners:
                bg = px[xx, yy]
                a = 0.62
                px[xx, yy] = (
                    int(round(col[0] * a + bg[0] * (1 - a))),
                    int(round(col[1] * a + bg[1] * (1 - a))),
                    int(round(col[2] * a + bg[2] * (1 - a))),
                    255,
                )
            else:
                px[xx, yy] = (*col, 255)
            badge_mask[yy, xx] = 1.0

    white = (255, 255, 255, 255)
    for gx, gy in glyph_coords:
        px[gx, gy] = white
    return badge_mask


def render_small_pixel_hinted_frame(
    small_emblem: Image.Image,
    size: int,
    kind: str,
    small_scale: float,
    small_shift: tuple[float, float],
) -> tuple[Image.Image, float]:
    """Render 16x16 or 24x24 frame with supersampled plinth+emblem AND exact pixel-grid-hinted action badge."""
    ss = 6
    N = size * ss
    cx = N * 0.468
    cy = N * 0.468
    half = N * 0.448
    rim_px = 1.35 * ss
    key_px = 0.80 * ss

    plinth = build_plinth_layer(N=N, cx=cx, cy=cy, half=half, with_shadow=False, rim_px=rim_px, outer_keyline_px=key_px)
    emblem_layer = trim_and_place_emblem(
        emblem_src=small_emblem,
        canvas_size=N,
        plinth_cx=cx,
        plinth_cy=cy,
        plinth_span=half * 2.0,
        target_scale=small_scale,
        shift_xy=small_shift,
        boost_vibrancy=1.14,
    )
    composed = plinth.copy()
    composed.alpha_composite(emblem_layer)

    frame = resize_rgba(composed, (size, size)).copy()
    emblem_small = resize_rgba(emblem_layer, (size, size))
    em_a = np.asarray(emblem_small.getchannel("A"), dtype=np.float32) / 255.0

    if size == 16:
        if kind == "install":
            glyph = [
                (12, 10),
                (12, 11),
                (10, 12), (12, 12), (14, 12),
                (11, 13), (12, 13), (13, 13),
                (12, 14),
            ]
        else:
            glyph = [(10, 12), (11, 12), (12, 12), (13, 12), (14, 12)]
        bd_mask = paint_pixel_badge(frame, bx0=9, by0=9, bw=7, kind=kind, glyph_coords=glyph)
    elif size == 24:
        if kind == "install":
            glyph = [
                (18, 15),
                (18, 16),
                (18, 17),
                (16, 17), (20, 17),
                (17, 18), (18, 18), (19, 18),
                (18, 19),
                (16, 21), (17, 21), (18, 21), (19, 21), (20, 21),
            ]
        else:
            glyph = [(gx, 18) for gx in range(16, 21)]
        bd_mask = paint_pixel_badge(frame, bx0=14, by0=14, bw=9, kind=kind, glyph_coords=glyph)
    else:
        raise ValueError(f"Unsupported small hinted size: {size}")

    occ_pct_raw = float((em_a * bd_mask).sum() / max(1e-5, em_a.sum())) * 100.0
    return frame, occ_pct_raw


def enforce_occlusion_gate(app_name: str, raw_occlusion: dict[str, dict[int, float]]) -> None:
    """Reject unrounded occlusion >= 4.0% across all sizes and variants."""
    for kind_k, occ_map in raw_occlusion.items():
        for sz_k, occ_pct in occ_map.items():
            if occ_pct >= 4.0:
                raise ValueError(
                    f"{app_name} {kind_k} {sz_k}px badge occludes {occ_pct:.4f}% of emblem (>= 4.0% limit)"
                )


def build_app_visual_bundle(suicons_root: Path, app: dict) -> dict:
    master_src = Image.open(suicons_root / "sources" / "masters" / f"{app['slug']}.png").convert("RGBA")
    small_src = Image.open(suicons_root / "sources" / "small-masters" / f"{app['slug']}.png").convert("RGBA")

    out: dict = {
        "app_icon": render_wizard_icon(master_src, app["hero_scale"], 256),
        "sidebar_icon": render_wizard_icon(master_src, app["hero_scale"], 84),
        "header_icon": render_wizard_icon(master_src, app["hero_scale"], 38),
        "occlusion_raw": {"install": {}, "uninstall": {}},
        "occlusion": {"install": {}, "uninstall": {}},
    }
    for kind in ("install", "uninstall"):
        frames: dict[int, Image.Image] = {}
        for s in ICO_SIZES:
            if s in (16, 24):
                frame, occ_raw = render_small_pixel_hinted_frame(
                    small_emblem=small_src,
                    size=s,
                    kind=kind,
                    small_scale=app["small_scale"],
                    small_shift=app["small_shift"],
                )
            else:
                frame, occ_raw = render_sized_package_frame(
                    emblem=master_src,
                    target_size=s,
                    kind=kind,
                    optical_scale=app["optical_scale"],
                    optical_shift=app["optical_shift"],
                )
            frames[s] = frame
            out["occlusion_raw"][kind][s] = occ_raw
            out["occlusion"][kind][s] = round(occ_raw, 2)
        out[kind] = frames
    return out


def encode_dib_32bpp(im: Image.Image) -> bytes:
    """Vectorized Windows 32-bit bottom-up BGRA BITMAPINFOHEADER DIB + 1-bit DWORD-aligned AND mask."""
    arr = np.asarray(im.convert("RGBA"), dtype=np.uint8)
    h, w, _ = arr.shape
    if w != h:
        raise ValueError(f"Expected square icon frame, got {w}x{h}")
    flipped = arr[::-1, :, :].copy()
    alpha = flipped[:, :, 3]
    transparent_mask = alpha < ALPHA_TRANSPARENT_CUTOFF
    flipped[transparent_mask] = 0
    bgra = flipped[:, :, [2, 1, 0, 3]]
    xor_data = bgra.tobytes()

    and_row_bytes = ((w + 31) // 32) * 4
    transparent_bits = transparent_mask.astype(np.uint8)
    padded_bits = np.zeros((h, and_row_bytes * 8), dtype=np.uint8)
    padded_bits[:, :w] = transparent_bits
    and_data = np.packbits(padded_bits, axis=1, bitorder="big").tobytes()

    bih = struct.pack("<IiiHHIIiiII", 40, w, h * 2, 1, 32, 0, len(xor_data) + len(and_data), 0, 0, 0, 0)
    return bih + xor_data + and_data


def decode_dib_32bpp(chunk: bytes, expected_size: int) -> Image.Image:
    """Strictly validate and decode a 32bpp BITMAPINFOHEADER ICO DIB chunk + two-way AND/XOR alpha invariant."""
    if len(chunk) < 40:
        raise ValueError(f"DIB chunk truncated (<40 bytes): {len(chunk)}")
    hdr_size, width, height_2x, planes, bpp, comp, _, _, _, _, _ = struct.unpack_from("<IiiHHIIiiII", chunk, 0)
    if hdr_size != 40 or width != expected_size or height_2x != expected_size * 2:
        raise ValueError(
            f"Invalid DIB BITMAPINFOHEADER geometry: hdr={hdr_size}, {width}x{height_2x} (expected {expected_size}x{expected_size*2})"
        )
    if planes != 1 or bpp != 32 or comp != 0:
        raise ValueError(f"Invalid DIB format: planes={planes}, bpp={bpp}, comp={comp}")

    xor_len = expected_size * expected_size * 4
    and_row_bytes = ((expected_size + 31) // 32) * 4
    and_len = and_row_bytes * expected_size
    expected_total = 40 + xor_len + and_len
    if len(chunk) != expected_total:
        raise ValueError(f"DIB byte length mismatch for {expected_size}px: actual {len(chunk)} != expected {expected_total}")

    xor_buf = chunk[40 : 40 + xor_len]
    and_buf = chunk[40 + xor_len : expected_total]

    bgra = np.frombuffer(xor_buf, dtype=np.uint8).reshape((expected_size, expected_size, 4))
    and_bytes = np.frombuffer(and_buf, dtype=np.uint8).reshape((expected_size, and_row_bytes))
    and_bits = np.unpackbits(and_bytes, axis=1, bitorder="big")[:, :expected_size]

    # Two-way F-04 invariant:
    # 1) AND == 1 => BGRA must be (0, 0, 0, 0)
    # 2) alpha < ALPHA_TRANSPARENT_CUTOFF => AND must be 1 (and BGRA == 0)
    leaked_xor = (and_bits == 1) & (bgra.sum(axis=2) != 0)
    if np.any(leaked_xor):
        raise ValueError(f"DIB {expected_size}px has {int(leaked_xor.sum())} pixels with AND=1 and non-zero XOR BGRA")

    alpha_ch = bgra[:, :, 3]
    missing_and = (alpha_ch < ALPHA_TRANSPARENT_CUTOFF) & (and_bits != 1)
    if np.any(missing_and):
        raise ValueError(
            f"DIB {expected_size}px has {int(missing_and.sum())} pixels with alpha < {ALPHA_TRANSPARENT_CUTOFF} but AND=0"
        )

    rgba_top_down = bgra[::-1, :, [2, 1, 0, 3]].copy()
    return Image.fromarray(rgba_top_down, mode="RGBA")


def verify_png_chunk_stream(data: bytes, label: str) -> None:
    """Validate every PNG chunk length, CRC32, IHDR presence, zero-length IEND, and exact end-of-stream."""
    if len(data) < 8 + 12 or not data.startswith(PNG_SIGNATURE):
        raise ValueError(f"{label}: missing PNG signature")
    pos = 8
    saw_ihdr = False
    saw_iend = False
    while pos < len(data):
        if saw_iend:
            raise ValueError(f"{label}: trailing bytes after IEND chunk at offset {pos}")
        if pos + 8 > len(data):
            raise ValueError(f"{label}: truncated PNG chunk header at offset {pos}")
        length = struct.unpack_from(">I", data, pos)[0]
        ctype = data[pos + 4 : pos + 8]
        end_data = pos + 8 + length
        if end_data + 4 > len(data):
            raise ValueError(f"{label}: truncated PNG chunk {ctype!r} payload/CRC at offset {pos}")
        payload = data[pos + 8 : end_data]
        expected_crc = struct.unpack_from(">I", data, end_data)[0]
        actual_crc = zlib.crc32(ctype + payload) & 0xFFFFFFFF
        if actual_crc != expected_crc:
            raise ValueError(f"{label}: PNG chunk {ctype!r} CRC mismatch ({actual_crc:#010x} != {expected_crc:#010x})")
        if not saw_ihdr:
            if ctype != b"IHDR" or length != 13:
                raise ValueError(f"{label}: first PNG chunk must be 13-byte IHDR, got {ctype!r} ({length})")
            saw_ihdr = True
        if ctype == b"IEND":
            if length != 0:
                raise ValueError(f"{label}: IEND chunk must have zero length, got {length}")
            saw_iend = True
        pos = end_data + 4
    if not saw_iend or pos != len(data):
        raise ValueError(f"{label}: missing IEND chunk or incomplete PNG stream")


def encode_hybrid_ico_bytes(frames: dict[int, Image.Image]) -> bytes:
    """Encode Windows Hybrid 7-layer ICO into bytes: 16..128 as 32-bit BGRA DIB + AND mask, 256 as lossless RGBA PNG."""
    payloads: list[tuple[int, bytes]] = []
    for s in ICO_SIZES:
        frame = frames[s]
        if s == 256:
            arr = np.asarray(frame.convert("RGBA"), dtype=np.uint8).copy()
            arr[arr[:, :, 3] < ALPHA_TRANSPARENT_CUTOFF] = 0
            clean_256 = Image.fromarray(arr, mode="RGBA")
            buf = io.BytesIO()
            clean_256.save(buf, format="PNG", optimize=True)
            payloads.append((s, buf.getvalue()))
        else:
            payloads.append((s, encode_dib_32bpp(frame)))
    offset = 6 + 16 * len(payloads)
    entries = []
    for s, payload in payloads:
        dim = 0 if s == 256 else s
        entries.append(struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(payload), offset))
        offset += len(payload)
    return struct.pack("<HHH", 0, 1, len(payloads)) + b"".join(entries) + b"".join(p for _, p in payloads)


def write_hybrid_ico(path: Path, frames: dict[int, Image.Image]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(encode_hybrid_ico_bytes(frames))


def encode_24bit_bmp_bytes(im: Image.Image) -> bytes:
    buf = io.BytesIO()
    im.convert("RGB").save(buf, format="BMP")
    return buf.getvalue()


def write_24bit_bmp(path: Path, im: Image.Image) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(encode_24bit_bmp_bytes(im))


def render_nsis_sidebar(app: dict, icon: Image.Image) -> Image.Image:
    gradient = np.linspace(PAPER, (231, 224, 212), 314).round().astype(np.uint8)
    canvas = Image.fromarray(gradient[:, None, :]).resize((164, 314)).convert("RGBA")
    canvas.alpha_composite(icon, (36, 55))
    draw = ImageDraw.Draw(canvas)
    draw.line((156, 0, 156, 313), fill=DIVIDER)
    draw.rectangle((157, 0, 163, 313), fill=CANVAS)
    draw.rounded_rectangle((16, 231, 35, 234), radius=1, fill="#C96442")
    title, suite = load_font(19, bold=True), load_font(11)
    verify_font_glyph_coverage(title, app["name"])
    verify_font_glyph_coverage(suite, "SuVenir Desktop")
    draw.text((16, 242), app["name"], font=title, fill="#181715")
    draw.text((16, 272), "SuVenir Desktop", font=suite, fill="#605A51")
    return canvas.convert("RGB")


def render_nsis_header(app: dict, icon: Image.Image, kind: str = "install") -> Image.Image:
    canvas = Image.new("RGBA", (150, 57), PAPER)
    canvas.alpha_composite(icon, (10, 9))
    draw = ImageDraw.Draw(canvas)
    title, tag = load_font(14, bold=True), load_font(11)
    verify_font_glyph_coverage(title, app["name"])
    verify_font_glyph_coverage(tag, "SuVenir")
    draw.text((54, 10), app["name"], font=title, fill="#181715")
    accent, label = ("#315CBA", "#485B74") if kind == "install" else ("#C96442", "#A03F29")
    draw.rounded_rectangle((55, 36, 62, 38), radius=1, fill=accent)
    draw.text((67, 29), "SuVenir", font=tag, fill=label)
    draw.line((142, 11, 142, 46), fill=DIVIDER)
    return canvas.convert("RGB")


def get_app_icon_mappings(
    suicons_root: Path, app: dict, root: Path = SUVENIR_ROOT
) -> list[tuple[Path, Path, str, tuple[int, int] | None]]:
    """Canonical upstream -> downstream mapping table with format/dimension specs shared by sync and --check."""
    slug = app["slug"]
    icons_dir = root / app["tauri_dir"] / "icons"
    pairs: list[tuple[Path, Path, str, tuple[int, int] | None]] = [
        (suicons_root / f"assets/png/32/{slug}.png", icons_dir / "32x32.png", "PNG", (32, 32)),
        (suicons_root / f"assets/png/128/{slug}.png", icons_dir / "128x128.png", "PNG", (128, 128)),
        (suicons_root / f"assets/png/256/{slug}.png", icons_dir / "128x128@2x.png", "PNG", (256, 256)),
        (suicons_root / f"assets/png/256/{slug}.png", icons_dir / "icon.png", "PNG", (256, 256)),
        (suicons_root / f"assets/windows/{slug}.ico", icons_dir / "icon.ico", "ICO", None),
    ]
    for src_rel, dst_rel, (fmt, wh) in app["public_mappings"]:
        pairs.append((suicons_root / src_rel, root / dst_rel, fmt, wh))
    return pairs


def verify_standard_ico_bytes(raw: bytes, label: str) -> None:
    """Verify a standard SuIcons 7-layer PNG ICO decodes cleanly at every expected size."""
    if len(raw) < 6 + 16 * len(ICO_SIZES):
        raise ValueError(f"{label}: truncated app ICO")
    reserved, rtype, count = struct.unpack_from("<HHH", raw, 0)
    if reserved != 0 or rtype != 1 or count != len(ICO_SIZES):
        raise ValueError(f"{label}: invalid app ICO header ({reserved}, {rtype}, {count})")
    found = []
    for i in range(count):
        w, h, _, _, _, _, size, off = struct.unpack_from("<BBBBHHII", raw, 6 + i * 16)
        dim_w = 256 if w == 0 else w
        dim_h = 256 if h == 0 else h
        if dim_w != dim_h or off < 6 + 16 * count or off + size > len(raw):
            raise ValueError(f"{label}: invalid app ICO entry {i}")
        chunk = raw[off : off + size]
        if chunk.startswith(PNG_SIGNATURE):
            verify_png_chunk_stream(chunk, f"{label}[{dim_w}px]")
            with Image.open(io.BytesIO(chunk)) as im:
                im.load()
                if im.size != (dim_w, dim_w) or im.mode != "RGBA":
                    raise ValueError(f"{label}: {dim_w}px frame spec mismatch ({im.size}, {im.mode})")
        else:
            decode_dib_32bpp(chunk, dim_w)
        found.append(dim_w)
    if found != ICO_SIZES:
        raise ValueError(f"{label}: app ICO sizes {found} != {ICO_SIZES}")


def validate_mapped_icon_payload(raw: bytes, fmt: str, expected_wh: tuple[int, int] | None, label: str) -> None:
    if fmt == "PNG":
        verify_png_chunk_stream(raw, label)
        with Image.open(io.BytesIO(raw)) as im:
            im.load()
            if im.format != "PNG" or im.size != expected_wh or im.mode != "RGBA":
                raise ValueError(f"{label}: expected PNG {expected_wh} RGBA, got {im.format} {im.size} {im.mode}")
    elif fmt == "ICO":
        verify_standard_ico_bytes(raw, label)
    else:
        raise ValueError(f"Unknown icon format spec: {fmt}")


def verify_standard_app_icons(suicons_root: Path, app: dict, root: Path = SUVENIR_ROOT) -> None:
    """Verify every mapped app/public icon exists, matches SuIcons SHA-256, and passes full PNG/ICO layer decoding."""
    for src, dst, fmt, expected_wh in get_app_icon_mappings(suicons_root, app, root=root):
        if not src.exists():
            raise FileNotFoundError(f"Missing upstream SuIcons asset: {src}")
        if not dst.exists():
            raise FileNotFoundError(f"Missing synced app icon: {dst}")
        src_bytes = src.read_bytes()
        dst_bytes = dst.read_bytes()
        if src_bytes != dst_bytes:
            raise ValueError(f"Synced icon drift or cross-product mismatch: {dst} != {src}")
        validate_mapped_icon_payload(dst_bytes, fmt, expected_wh, str(dst))


def srgb_to_linear(c: np.ndarray) -> np.ndarray:
    c = c / 255.0
    return np.where(c <= 0.04045, c / 12.92, np.power((c + 0.055) / 1.055, 2.4))


def relative_luminance(rgb: np.ndarray) -> np.ndarray:
    lin = srgb_to_linear(rgb)
    return 0.2126 * lin[:, :, 0] + 0.7152 * lin[:, :, 1] + 0.0722 * lin[:, :, 2]


def plinth_rim_annulus_mask(size: int, *, include_keyline: bool = False) -> np.ndarray:
    """Construct exact geometric superellipse annulus mask of the plinth rim, excluding interior emblem and corner badge."""
    if size in (16, 24):
        cx, cy, half = size * 0.468, size * 0.468, size * 0.448
        inner_r = max(0.58, 1.0 - 2.3 / max(half, 1.0))
        outer_r = 1.0 + 0.9 / max(half, 1.0)
    else:
        cx, cy, half = size * 0.490, size * 0.484, size * 0.414
        inner_r = max(0.82, 1.0 - max(half * 0.075, 2.6) / max(half, 1.0))
        outer_r = 1.0 + max(half * 0.030, 1.1) / max(half, 1.0)

    # At small sizes the dark inner keyline falls one pixel inside the highlight.
    if include_keyline:
        inner_r -= 1.0 / half
    r = superellipse_field(size, size, cx, cy, half, half, n=4.6)
    yy, xx = np.mgrid[0:size, 0:size]
    # Restrict strictly to left & top rim flanks (excluding bottom-right badge quadrant)
    not_badge_quadrant = ~((xx >= int(size * 0.50)) & (yy >= int(size * 0.50)))
    annulus = (r >= inner_r) & (r <= outer_r) & not_badge_quadrant
    return annulus


def compute_plinth_rim_and_body_contrast(im: Image.Image) -> dict[str, float]:
    """Measure WCAG contrast of the icon body and the geometrically isolated superellipse plinth rim on #FFFFFF and #191919."""
    arr = np.asarray(im.convert("RGBA"), dtype=np.float32)
    h, w, _ = arr.shape
    a = arr[:, :, 3] / 255.0
    vis = arr[:, :, 3] >= 128
    if not vis.any():
        raise ValueError("Icon frame has no visible pixels (alpha >= 128)")

    comp_light = arr[:, :, :3] * a[:, :, None] + 255.0 * (1.0 - a[:, :, None])
    y_light = relative_luminance(comp_light)
    cr_light_grid = (1.0 + 0.05) / (y_light + 0.05)
    cr_light_all = cr_light_grid[vis]

    dark_val = 25.0  # Exact #191919
    y_dark_bg = float(srgb_to_linear(np.array(dark_val)))
    comp_dark = arr[:, :, :3] * a[:, :, None] + dark_val * (1.0 - a[:, :, None])
    y_dark = relative_luminance(comp_dark)
    cr_dark_grid = (np.maximum(y_dark, y_dark_bg) + 0.05) / (np.minimum(y_dark, y_dark_bg) + 0.05)
    cr_dark_all = cr_dark_grid[vis]

    yy, xx = np.mgrid[0:h, 0:w]
    left = (xx < w // 4) & (yy >= h // 4) & (yy < 3 * h // 4)
    top = (yy < h // 4) & (xx >= w // 4) & (xx < 3 * w // 4)

    def rim_contrast(grid: np.ndarray, rim_mask: np.ndarray) -> float:
        flanks = (grid[rim_mask & left], grid[rim_mask & top])
        if any(pixels.size == 0 for pixels in flanks):
            raise ValueError(f"Empty plinth rim flank at {w}px")
        return min(float(np.percentile(pixels, 85, method="lower")) for pixels in flanks)

    dark_rim_min_flank = rim_contrast(cr_dark_grid, plinth_rim_annulus_mask(w))
    light_rim_min_flank = rim_contrast(cr_light_grid, plinth_rim_annulus_mask(w, include_keyline=True))

    return {
        "light_p50_cr": round(float(np.percentile(cr_light_all, 50)), 2),
        "light_edge_max_cr": round(light_rim_min_flank, 2),
        "dark_p95_cr": round(float(np.percentile(cr_dark_all, 95)), 2),
        "dark_rim_max_cr": round(dark_rim_min_flank, 2),
        "coverage_pct": round(float(vis.sum()) * 100.0 / float(w * h), 1),
    }


def verify_and_decode_ico_bytes(raw: bytes, label: str) -> tuple[dict, dict[int, Image.Image]]:
    """Strictly verify ICO directory, byte ranges, non-overlap, DIB/PNG payloads, PNG chunk CRCs, and two-way AND/XOR hygiene."""
    total_len = len(raw)
    if total_len < 6 + 16 * len(ICO_SIZES):
        raise ValueError(f"{label}: truncated ICO header ({total_len} bytes)")
    reserved, rtype, count = struct.unpack_from("<HHH", raw, 0)
    if reserved != 0 or rtype != 1 or count != len(ICO_SIZES):
        raise ValueError(f"{label}: invalid ICO header ({reserved}, {rtype}, {count})")

    dir_end = 6 + 16 * count
    found_sizes: list[int] = []
    formats: dict[int, str] = {}
    spans: list[tuple[int, int, int]] = []
    decoded_frames: dict[int, Image.Image] = {}

    for i in range(count):
        w, h, cc, res, planes, bpp, size, off = struct.unpack_from("<BBBBHHII", raw, 6 + i * 16)
        dim_w = 256 if w == 0 else w
        dim_h = 256 if h == 0 else h
        if dim_w != dim_h or cc != 0 or res != 0 or planes != 1 or bpp != 32:
            raise ValueError(
                f"{label}: entry {i} invalid metadata ({dim_w}x{dim_h}, cc={cc}, res={res}, planes={planes}, bpp={bpp})"
            )
        if size <= 0 or off < dir_end or off + size > total_len:
            raise ValueError(f"{label}: entry {i} ({dim_w}px) out-of-bounds span [{off}, {off + size}) vs len={total_len}")
        spans.append((off, off + size, dim_w))

        chunk = raw[off : off + size]
        is_png = chunk.startswith(PNG_SIGNATURE)
        if dim_w == 256:
            if not is_png:
                raise ValueError(f"{label}: 256px layer must be PNG")
            verify_png_chunk_stream(chunk, f"{label}[256px]")
            try:
                with Image.open(io.BytesIO(chunk)) as pim2:
                    pim2.load()
                    if pim2.format != "PNG" or pim2.size != (256, 256) or pim2.mode != "RGBA":
                        raise ValueError(f"{label}: 256px PNG invalid spec ({pim2.format}, {pim2.size}, {pim2.mode})")
                    decoded_frames[dim_w] = pim2.copy()
            except Exception as exc:
                raise ValueError(f"{label}: 256px PNG decode failed: {exc}") from exc
            formats[dim_w] = "PNG"
        else:
            if is_png:
                raise ValueError(f"{label}: {dim_w}px layer must be 32bpp DIB for hybrid Win32/NSIS compatibility")
            decoded_frames[dim_w] = decode_dib_32bpp(chunk, dim_w)
            formats[dim_w] = "DIB-32bpp"

        found_sizes.append(dim_w)

    if found_sizes != ICO_SIZES:
        raise ValueError(f"{label}: sizes {found_sizes} != expected {ICO_SIZES}")

    spans_sorted = sorted(spans, key=lambda t: t[0])
    cursor = dir_end
    for s0, s1, dim_w in spans_sorted:
        if s0 < cursor:
            raise ValueError(f"{label}: overlapping payload range at {dim_w}px [{s0}, {s1}) < {cursor}")
        if s0 != cursor:
            raise ValueError(f"{label}: unreferenced gap before {dim_w}px ({cursor}..{s0})")
        cursor = s1
    if cursor != total_len:
        raise ValueError(f"{label}: trailing bytes after last frame ({cursor} != {total_len})")

    return {"sizes": found_sizes, "formats": formats, "bytes": total_len}, decoded_frames


def verify_and_decode_ico(ico_path: Path) -> tuple[dict, dict[int, Image.Image]]:
    return verify_and_decode_ico_bytes(ico_path.read_bytes(), str(ico_path))


def verify_bmp_bytes(raw: bytes, expected_size: tuple[int, int], label: str) -> dict:
    if len(raw) < 54 or raw[:2] != b"BM":
        raise ValueError(f"{label}: not a valid BMP file")
    file_size = struct.unpack_from("<I", raw, 2)[0]
    if file_size != len(raw):
        raise ValueError(f"{label}: BMP header file_size {file_size} != actual {len(raw)}")
    _, width, height, planes, bpp, comp = struct.unpack_from("<IiiHHI", raw, 14)
    if (width, abs(height)) != expected_size or planes != 1 or bpp != 24 or comp != 0:
        raise ValueError(
            f"{label}: expected {expected_size} 24bpp BI_RGB BMP, got {width}x{height} {bpp}bpp comp={comp}"
        )
    with Image.open(io.BytesIO(raw)) as im:
        rgb = np.asarray(im.convert("RGB"))
        if rgb.shape != (expected_size[1], expected_size[0], 3):
            raise ValueError(f"{label}: decoded shape mismatch {rgb.shape}")
        if expected_size == (164, 314):
            if not np.all(rgb[:, 156] == DIVIDER) or not np.all(rgb[:, 157:] == CANVAS):
                raise ValueError(f"{label}: sidebar divider or #F6F3EC gutter mismatch")
        elif not np.all(rgb[:, 143:] == PAPER) or not np.all(rgb[11:47, 142] == DIVIDER):
            raise ValueError(f"{label}: header divider or #ECE6DB edge mismatch")
    return {"size": [width, abs(height)], "bpp": bpp, "bytes": len(raw)}


def verify_bmp_binary(bmp_path: Path, expected_size: tuple[int, int]) -> dict:
    return verify_bmp_bytes(bmp_path.read_bytes(), expected_size, str(bmp_path))


def render_review_sheet(out_path: Path, results: list[dict]) -> None:
    """Create a comprehensive visual QA sheet showing all 4 apps across light (#FFFFFF), dark (#191919), small pixels & wizard BMPs."""
    W = 1720
    H = 110 + len(results) * 344
    sheet = Image.new("RGBA", (W, H), (244, 241, 234, 255))
    draw = ImageDraw.Draw(sheet)
    f_h1 = load_font(26, bold=True)
    f_h2 = load_font(17, bold=True)
    f_sm = load_font(13, bold=False)

    draw.text(
        (28, 22),
        "SuVenir Installer Icon & NSIS High-DPI Visual System — Multi-Size QA Sheet",
        font=f_h1,
        fill=(28, 25, 23, 255),
    )
    draw.text(
        (28, 58),
        "Left: Windows 11 Light Explorer (#FFFFFF) | Middle: Windows 11 Dark Explorer (#191919) + 16px x5 / 24px x3 Pixel Grid + Uninstaller | Right: NSIS Native Wizard Assets (164x314 Sidebar & 150x57 Install/Uninstall Headers)",
        font=f_sm,
        fill=(96, 90, 82, 255),
    )

    for idx, item in enumerate(results):
        y0 = 96 + idx * 344
        app_name = item["name"]
        inst_frames: dict[int, Image.Image] = item["installer_frames"]
        uninst_frames: dict[int, Image.Image] = item["uninstaller_frames"]
        sidebar_im: Image.Image = item["sidebar"]
        header_im: Image.Image = item["header"]
        unheader_im: Image.Image = item["uninstaller_header"]
        m256 = item["metrics_256"]
        m32 = item["metrics_32"]
        occ16 = item["occ_16"]

        draw.text(
            (28, y0),
            f"{app_name}  (Light p50={m256['light_p50_cr']}:1 | Dark 256px rim={m256['dark_rim_max_cr']}:1, 32px rim={m32['dark_rim_max_cr']}:1 | 16px badge overlap={occ16}%)",
            font=f_h2,
            fill=(30, 28, 26, 255),
        )

        draw.rounded_rectangle([28, y0 + 28, 636, y0 + 320], radius=12, fill=(255, 255, 255, 255), outline=(218, 213, 204, 255))
        draw.rounded_rectangle([652, y0 + 28, 1296, y0 + 320], radius=12, fill=(25, 25, 25, 255), outline=(56, 56, 62, 255))
        draw.rounded_rectangle([1312, y0 + 28, 1692, y0 + 320], radius=12, fill=(255, 255, 255, 255), outline=(218, 213, 204, 255))

        for card_x, fg in [(44, (70, 66, 60, 255)), (668, (214, 214, 220, 255))]:
            hero = inst_frames[128]
            sheet.alpha_composite(hero, (card_x, y0 + 48))
            draw.text((card_x + 28, y0 + 184), "128px", font=f_sm, fill=fg)

            cx = card_x + 148
            for sz in [64, 48, 32, 24, 16]:
                fr = inst_frames[sz]
                sheet.alpha_composite(fr, (cx, y0 + 112 - sz // 2))
                draw.text((cx, y0 + 184), f"{sz}", font=f_sm, fill=fg)
                cx += max(sz + 20, 44)

            p16 = inst_frames[16].resize((80, 80), Image.Resampling.NEAREST)
            p24 = inst_frames[24].resize((72, 72), Image.Resampling.NEAREST)
            sheet.alpha_composite(p16, (card_x, y0 + 216))
            draw.text((card_x + 86, y0 + 244), "16px\n(x5 grid)", font=f_sm, fill=fg)

            sheet.alpha_composite(p24, (card_x + 166, y0 + 220))
            draw.text((card_x + 244, y0 + 244), "24px\n(x3 grid)", font=f_sm, fill=fg)

            sheet.alpha_composite(uninst_frames[64], (card_x + 332, y0 + 224))
            sheet.alpha_composite(uninst_frames[32], (card_x + 408, y0 + 240))
            sheet.alpha_composite(uninst_frames[16], (card_x + 452, y0 + 248))
            draw.text((card_x + 478, y0 + 244), "Uninstaller\n64/32/16px", font=f_sm, fill=fg)

        sb_prev = sidebar_im.resize((124, 238), Image.Resampling.LANCZOS).convert("RGBA")
        hd_prev = header_im.resize((210, 80), Image.Resampling.LANCZOS).convert("RGBA")
        uhd_prev = unheader_im.resize((210, 80), Image.Resampling.LANCZOS).convert("RGBA")

        sheet.alpha_composite(sb_prev, (1326, y0 + 44))
        draw.rectangle([1326, y0 + 44, 1450, y0 + 282], outline=(225, 220, 212, 255))
        draw.text((1326, y0 + 288), "sidebar.bmp", font=f_sm, fill=(80, 75, 68, 255))

        sheet.alpha_composite(hd_prev, (1464, y0 + 50))
        draw.rectangle([1464, y0 + 50, 1674, y0 + 130], outline=(225, 220, 212, 255))
        draw.text((1464, y0 + 134), "header.bmp (Install)", font=f_sm, fill=(80, 75, 68, 255))

        sheet.alpha_composite(uhd_prev, (1464, y0 + 168))
        draw.rectangle([1464, y0 + 168, 1674, y0 + 248], outline=(225, 220, 212, 255))
        draw.text((1464, y0 + 252), "uninstaller-header.bmp", font=f_sm, fill=(80, 75, 68, 255))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.convert("RGB").save(out_path, format="PNG", optimize=True)


def enforce_icon_quality_gates(app_name: str, label: str, frames: dict[int, Image.Image]) -> dict[int, dict[str, float]]:
    """Verify every size (16..256) meets light/dark geometrically-isolated rim contrast AND body contrast thresholds."""
    per_size: dict[int, dict[str, float]] = {}
    for s in ICO_SIZES:
        m = compute_plinth_rim_and_body_contrast(frames[s])
        min_light_edge = 7.5 if s <= 24 else 11.0
        min_light_p50 = 4.5 if s <= 24 else 7.5
        if m["light_edge_max_cr"] < min_light_edge:
            raise ValueError(
                f"{app_name} {label} {s}px failed light Explorer rim contrast ({m['light_edge_max_cr']}:1 < {min_light_edge}:1)"
            )
        if m["light_p50_cr"] < min_light_p50:
            raise ValueError(
                f"{app_name} {label} {s}px failed light Explorer body p50 contrast ({m['light_p50_cr']}:1 < {min_light_p50}:1)"
            )
        if m["dark_rim_max_cr"] < 3.2:
            raise ValueError(
                f"{app_name} {label} {s}px failed dark Explorer #191919 rim contrast ({m['dark_rim_max_cr']}:1 < 3.2:1)"
            )
        per_size[s] = m
    return per_size


def run_pipeline(
    suicons_root: Path,
    check_only: bool,
    review_sheet: Path | None,
    root: Path = SUVENIR_ROOT,
) -> dict:
    if not (suicons_root / "icons.json").exists():
        raise FileNotFoundError(f"SuIcons repository not found at {suicons_root}")

    report: dict = {"suicons_root": str(suicons_root), "check_only": check_only, "apps": {}}
    visual_items = []
    staged_writes: list[tuple[Path, bytes]] = []

    def sync(path: Path, payload: bytes) -> None:
        if path.is_file() and path.read_bytes() == payload:
            return
        if check_only:
            raise ValueError(f"Missing or stale installer asset: {path}")
        staged_writes.append((path, payload))

    shared = root / "scripts" / "nsis"
    common = {name: (shared / name).read_bytes() for name in NSIS_SOURCES}
    plugin = shared / "sukit_ui.dll"
    common[plugin.name] = build_plugin(shared)
    verify_plugin(common[plugin.name])
    sync(plugin, common[plugin.name])
    for name in ("modern.exe", "modern_headerbmp.exe"):
        dest = "sukit-" + name.replace("_", "-")
        common[dest] = build_dialog_ui(NSIS / "Contrib" / "UIs" / name)
        sync(shared / dest, common[dest])

    for app in APPS:
        tauri_dir = root / app["tauri_dir"]
        wizard = tauri_dir / "windows" / "nsis"
        for name, payload in common.items():
            sync(wizard / name, payload)
        for src, dst, fmt, expected_wh in get_app_icon_mappings(suicons_root, app, root=root):
            payload = src.read_bytes()
            validate_mapped_icon_payload(payload, fmt, expected_wh, str(src))
            sync(dst, payload)

        bundle = build_app_visual_bundle(suicons_root, app)
        png = io.BytesIO()
        bundle["app_icon"].save(png, format="PNG")
        sync(wizard / "app-icon.png", png.getvalue())
        enforce_occlusion_gate(app["name"], bundle["occlusion_raw"])
        result = {"occlusion_pct": bundle["occlusion"]}
        visual = {"name": app["name"], "occ_16": bundle["occlusion"]["install"][16]}
        for kind in ("install", "uninstall"):
            name = kind + "er"
            path = tauri_dir / "icons" / f"{name}.ico"
            payload = encode_hybrid_ico_bytes(bundle[kind])
            meta, frames = verify_and_decode_ico_bytes(payload, str(path))
            metrics = enforce_icon_quality_gates(app["name"], path.name, frames)
            sync(path, payload)
            result[f"{name}_ico"] = meta
            visual[f"{name}_frames"] = frames
            for size in (16, 32, 256):
                result[f"contrast_{name}_{size}"] = metrics[size]
                if kind == "install":
                    visual[f"metrics_{size}"] = metrics[size]

        for name, image, size in (
            ("sidebar", render_nsis_sidebar(app, bundle["sidebar_icon"]), (164, 314)),
            ("header", render_nsis_header(app, bundle["header_icon"]), (150, 57)),
            ("uninstaller-header", render_nsis_header(app, bundle["header_icon"], "uninstall"), (150, 57)),
        ):
            path = wizard / f"{name}.bmp"
            payload = encode_24bit_bmp_bytes(image)
            key = name.replace("-", "_")
            result[f"{key}_bmp"] = verify_bmp_bytes(payload, size, str(path))
            sync(path, payload)
            visual[key] = image
        report["apps"][app["slug"]] = result
        visual_items.append(visual)

    # Validate every product before writing any shared resource or app copy.
    staged = {}
    try:
        for path, payload in staged_writes:
            path.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
                staged[path] = Path(file.name)
                file.write(payload)
        for path, temp in staged.items():
            temp.replace(path)
    finally:
        for temp in staged.values():
            temp.unlink(missing_ok=True)

    if not check_only and review_sheet is not None:
        render_review_sheet(review_sheet, visual_items)
        report["review_sheet"] = str(review_sheet)

    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--suicons", type=Path, default=DEFAULT_SUICONS_ROOT, help="Path to SuIcons repository")
    parser.add_argument("--check", action="store_true", help="Verify generated installer & app icons without writing")
    parser.add_argument(
        "--review-sheet",
        type=Path,
        default=SUVENIR_ROOT / ".local" / "installer-icons-review" / "qa-contact-sheet.png",
        help="Output path for visual QA contact sheet",
    )
    args = parser.parse_args(argv)
    report = run_pipeline(args.suicons.resolve(), check_only=args.check, review_sheet=args.review_sheet)
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
