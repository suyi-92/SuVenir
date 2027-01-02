import ctypes
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import importlib.util
import json
import os
import re
import shutil
import struct
import subprocess
import tempfile
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

import numpy as np
import win32con as win
import win32event
import win32gui as gui
import win32process
from PIL import Image

SCRIPT_PATH = Path(__file__).resolve().parent / "generate-installer-assets.py"
spec = importlib.util.spec_from_file_location("generate_installer_assets", SCRIPT_PATH)
mod = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(mod)
SHARED = SCRIPT_PATH.parent / "nsis"


class InstallerAssetsAuditRegressionTests(unittest.TestCase):
    def test_resize_rgba_single_premultiplication(self):
        """Regression for F-02: half-opaque + transparent downsample must NOT double-premultiply/brighten RGB."""
        im = Image.new("RGBA", (2, 1))
        im.putpixel((0, 0), (200, 100, 50, 255))
        im.putpixel((1, 0), (0, 0, 0, 0))
        out = mod.resize_rgba(im, (1, 1))
        r, g, b, a = out.getpixel((0, 0))
        self.assertTrue(126 <= a <= 129, f"unexpected alpha: {a}")
        self.assertTrue(195 <= r <= 205, f"double premul brightening detected: r={r}")
        self.assertTrue(95 <= g <= 105, f"double premul brightening detected: g={g}")
        self.assertTrue(45 <= b <= 55, f"double premul brightening detected: b={b}")

    def test_dib_two_way_and_xor_invariants(self):
        """Regression for F-04: AND=1 <=> alpha < 8 and BGRA=(0,0,0,0)."""
        im = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
        im.putpixel((7, 0), (255, 255, 255, 4))
        im.putpixel((8, 8), (120, 160, 220, 255))
        dib = mod.encode_dib_32bpp(im)
        decoded = mod.decode_dib_32bpp(dib, 16)
        self.assertEqual(decoded.getpixel((7, 0)), (0, 0, 0, 0))
        self.assertEqual(decoded.getpixel((8, 8)), (120, 160, 220, 255))

        # 1) Non-zero XOR RGB where AND=1 must fail
        bad_xor = bytearray(dib)
        off = 40 + (15 * 16 + 7) * 4
        bad_xor[off] = 255
        with self.assertRaises(ValueError):
            mod.decode_dib_32bpp(bytes(bad_xor), 16)

        # 2) Zeroing out the AND mask while transparent alpha=0 pixels remain must fail
        bad_and = bytearray(dib)
        xor_len = 16 * 16 * 4
        bad_and[40 + xor_len :] = b"\x00" * (len(bad_and) - (40 + xor_len))
        with self.assertRaises(ValueError):
            mod.decode_dib_32bpp(bytes(bad_and), 16)

    def test_verify_and_decode_ico_rejects_dib_and_png_iend_corruptions(self):
        """Regression for F-01: reject out-of-bounds offsets, zeroed DIBs, truncated ICOs, and flipped PNG IEND CRC."""
        frames = {s: Image.new("RGBA", (s, s), (40, 50, 60, 255)) for s in mod.ICO_SIZES}
        raw = mod.encode_hybrid_ico_bytes(frames)
        meta, decoded = mod.verify_and_decode_ico_bytes(raw, "valid.ico")
        self.assertEqual(meta["sizes"], mod.ICO_SIZES)
        self.assertEqual(len(decoded), 7)

        # 1) 32px entry offset beyond EOF
        bad_off = bytearray(raw)
        struct.pack_into("<I", bad_off, 6 + 2 * 16 + 12, len(raw) + 1)
        with self.assertRaises(ValueError):
            mod.verify_and_decode_ico_bytes(bytes(bad_off), "bad_off.ico")

        # 2) Zeroed 32px DIB payload
        bad_zero = bytearray(raw)
        size32, off32 = struct.unpack_from("<II", raw, 6 + 2 * 16 + 8)
        bad_zero[off32 : off32 + size32] = b"\x00" * size32
        with self.assertRaises(ValueError):
            mod.verify_and_decode_ico_bytes(bytes(bad_zero), "bad_zero.ico")

        # 3) Flipped last byte of 256px PNG IEND CRC (directory span stays valid!)
        bad_crc = bytearray(raw)
        bad_crc[-1] ^= 0xFF
        with self.assertRaises(ValueError):
            mod.verify_and_decode_ico_bytes(bytes(bad_crc), "bad_crc.ico")

        # 4) Truncate 4 bytes from 256px PNG AND update 256px directory entry size to match EOF
        bad_trunc_synced = bytearray(raw[:-4])
        size256, _ = struct.unpack_from("<II", raw, 6 + 6 * 16 + 8)
        struct.pack_into("<I", bad_trunc_synced, 6 + 6 * 16 + 8, size256 - 4)
        with self.assertRaises(ValueError):
            mod.verify_and_decode_ico_bytes(bytes(bad_trunc_synced), "bad_trunc_synced.ico")

    def test_missing_font_and_single_missing_glyph_rejected(self):
        """Regression for F-06: unavailable font or a single unmapped character mixed with valid CJK must fail."""
        with self.assertRaises(RuntimeError):
            mod.load_font(15, cjk=True, candidates=["C:/Windows/Fonts/__nonexistent_suvenir_font__.ttf"])

        f_cjk = mod.load_font(15, cjk=True)
        mod.verify_font_glyph_coverage(f_cjk, "三协议智能编码与对话工作台")
        with self.assertRaises(ValueError):
            mod.verify_font_glyph_coverage(f_cjk, "三协议智能编码\U00020BB7工作台")

    def test_unrounded_occlusion_gate_and_rim_annulus_isolation(self):
        """Regression for F-05 & F-08: 4.0006% unrounded occlusion fails; erased left rim fails even with bright center."""
        with self.assertRaises(ValueError):
            mod.enforce_occlusion_gate("SuMemo", {"install": {24: 4.000626}})

        # Bright center emblem with erased #191919 left rim must NOT pass dark_rim_max_cr >= 3.2
        im = Image.new("RGBA", (256, 256), (25, 25, 25, 255))
        for y in range(70, 186):
            for x in range(70, 186):
                im.putpixel((x, y), (245, 210, 235, 255))
        metrics = mod.compute_plinth_rim_and_body_contrast(im)
        self.assertLess(metrics["dark_rim_max_cr"], 1.5)

    def test_isolated_highlights_cannot_fake_a_rim(self):
        path = mod.SUVENIR_ROOT / mod.APPS[0]["tauri_dir"] / "icons/installer.ico"
        _, frames = mod.verify_and_decode_ico_bytes(path.read_bytes(), path.name)
        for size in mod.ICO_SIZES:
            y, x = np.mgrid[:size, :size]
            rim = mod.plinth_rim_annulus_mask(size)
            corner = rim & (x < size // 4) & (y < size // 4)
            left = rim & (x < size // 4) & (y == size // 2)
            top = rim & (y < size // 4) & (x == size // 2)
            for masks in ((corner,), (left, top)):
                with self.subTest(size=size, highlights=len(masks)):
                    fake = Image.new("RGBA", (size, size), "#191919")
                    for mask in masks:
                        row, col = np.argwhere(mask)[0]
                        fake.putpixel((col, row), (255, 255, 255, 255))
                    with self.assertRaisesRegex(ValueError, f"{size}px failed dark Explorer .*rim contrast"):
                        mod.enforce_icon_quality_gates("fixture", path.name, frames | {size: fake})

    def test_atomic_staging_writes_nothing_if_font_fails(self):
        """Regression for F-09: failure mid-pipeline must write zero formal files to disk."""
        orig_load_font = mod.load_font

        def fail_brand_font(size, bold=False, cjk=False, candidates=None):
            if size == 14 and bold:
                raise RuntimeError("Simulated missing header font")
            return orig_load_font(size, bold=bold, cjk=cjk, candidates=candidates)

        with patch.object(mod, "load_font", side_effect=fail_brand_font), \
                patch.object(mod, "build_plugin", return_value=(SHARED / "sukit_ui.dll").read_bytes()), \
                patch.object(Path, "replace", autospec=True) as replace:
            with self.assertRaisesRegex(RuntimeError, "Simulated missing header font"):
                mod.run_pipeline(mod.DEFAULT_SUICONS_ROOT, check_only=False, review_sheet=None)
            replace.assert_not_called()

    def test_wizard_seams_and_low_contrast_ribbon(self):
        for name, size, pixel in (("sidebar", (164, 314), (157, 80)), ("header", (150, 57), (149, 10))):
            path = mod.SUVENIR_ROOT / mod.APPS[0]["tauri_dir"] / "windows/nsis" / f"{name}.bmp"
            with Image.open(path) as im:
                im.putpixel(pixel, (255, 255, 255))
                with self.assertRaisesRegex(ValueError, "mismatch"):
                    mod.verify_bmp_bytes(mod.encode_24bit_bmp_bytes(im), size, name)
        frame = mod.render_wizard_icon(Image.new("RGBA", (32, 32), "white"), 0.4, 84)
        frame.putpixel((42, 42), (35, 32, 29, 255))
        mask = np.zeros((84, 84), dtype=np.uint8)
        mask[42, 42] = 255
        with self.assertRaisesRegex(ValueError, "contrast"):
            mod.verify_wizard_contrast(frame, frame, mask)


class WizardTemplateTests(unittest.TestCase):
    def test_x86_plugin_and_product_icons(self):
        raw = (SHARED / "sukit_ui.dll").read_bytes()
        exports, imports = mod.verify_plugin(raw)
        self.assertEqual(exports, {"Init", "BindPage"})
        self.assertEqual(imports, {"kernel32.dll", "user32.dll", "gdi32.dll", "gdiplus.dll",
                                   "comctl32.dll", "dwmapi.dll", "uxtheme.dll"})
        wrong_machine = bytearray(raw)
        struct.pack_into("<H", wrong_machine, struct.unpack_from("<I", raw, 60)[0] + 4, 0x8664)
        for invalid in (wrong_machine, raw[:512], raw.replace(b"USER32.dll", b"MSVCP1.dll"),
                        raw.replace(b"BindPage", b"BadEntry")):
            with self.assertRaises(ValueError):
                mod.verify_plugin(invalid)
        for app in mod.APPS:
            wizard = mod.SUVENIR_ROOT / app["tauri_dir"] / "windows/nsis"
            self.assertEqual((wizard / "sukit_ui.dll").read_bytes(), raw)
            with Image.open(wizard / "app-icon.png") as icon:
                self.assertEqual((icon.mode, icon.size), ("RGBA", (128, 128)))
                self.assertEqual(icon.getextrema()[3], (0, 255))

    def test_dialog_resources(self):
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.LoadLibraryExW.argtypes = (ctypes.c_wchar_p, ctypes.c_void_p, ctypes.c_uint)
        kernel.LoadLibraryExW.restype = ctypes.c_void_p
        kernel.FindResourceW.argtypes = (ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p)
        kernel.FindResourceW.restype = ctypes.c_void_p
        kernel.FreeLibrary.argtypes = (ctypes.c_void_p,)
        for base, output in (("modern.exe", "sukit-modern.exe"), ("modern_headerbmp.exe", "sukit-modern-headerbmp.exe")):
            path = SHARED / output
            raw = path.read_bytes()
            stock = (mod.NSIS / "Contrib" / "UIs" / base).read_bytes()
            dialogs = mod.dialog_resources(raw)
            header = base.endswith("headerbmp.exe")
            self.assertEqual(set(dialogs), {105} if header else {102, 103, 104, 105, 106, 107, 108, 109, 111})
            handle = kernel.LoadLibraryExW(str(path), None, 2)  # LOAD_LIBRARY_AS_DATAFILE
            self.assertTrue(handle, ctypes.get_last_error())
            try:
                for dialog, address in dialogs.items():
                    self.assertTrue(kernel.FindResourceW(handle, dialog, 5), (path, dialog))
                    controls = mod.dialog_items(raw, address)
                    self.assertEqual(controls.keys(), mod.dialog_items(stock, address).keys())
                    dims = (331, 222) if dialog == 105 else (167, 43) if dialog == 111 else (300, 140)
                    self.assertEqual(struct.unpack_from("<hh", raw, address + 22), dims)
            finally:
                kernel.FreeLibrary(handle)
            main = mod.dialog_items(raw, dialogs[105])
            self.assertTrue({1, 2, 3, 1018, 1044, 1034, 1037, 1038, 1046 if header else 1039} <= main.keys())
            for ident in (1035, 1036, 1045):
                self.assertEqual(struct.unpack_from("<I", raw, main[ident] + 8)[0] & 0x101F, 0)
                self.assertEqual(struct.unpack_from("<h", raw, main[ident] + 18)[0], 1)
            if not header:
                directory = mod.dialog_items(raw, dialogs[103])
                self.assertEqual(raw[directory[1020] + 24:directory[1020] + 28], b"\xff\xff\x82\x00")
                files = mod.dialog_items(raw, dialogs[106])
                self.assertTrue({1004, 1016, 1027} <= files.keys())
                self.assertIn(1000, mod.dialog_items(raw, dialogs[107]))
                for pos in (directory[1019], files[1016]):
                    ex, style = struct.unpack_from("<II", raw, pos + 4)
                    self.assertFalse(ex & 0x200)
                    self.assertTrue(style & 0x800000)

    def test_language_contract(self):
        template = (SHARED / "installer.nsi").read_text(encoding="utf-8")
        utils = (SHARED / "fixtures/utils.nsh").read_text(encoding="utf-8-sig")
        hooks = (SHARED / "hooks.nsh").read_text(encoding="utf-8")
        keys = set(re.findall(r"\$\(([a-zA-Z]\w*)\)", template + hooks + utils))
        keys.add("productPurpose")
        for language in ("SimpChinese", "English"):
            source = (SHARED / f"{language}.nsh").read_text(encoding="utf-8")
            names = re.findall(r'LangString (\w+) \$\{LANG_' + language.upper() + r'\} ".+"', source)
            self.assertEqual(keys, set(names))
            self.assertEqual(names.count("productPurpose"), 4)
            self.assertEqual(source.count("{{product_name}}"), 3)
            self.assertIn("$(productPurpose)", source)

    def test_reinstall_does_not_read_gui_state(self):
        source = (SHARED / "installer.nsi").read_text(encoding="utf-8")
        leave = source.split("Function PageLeaveReinstall\n")[1].split("FunctionEnd")[0]
        self.assertIn('$ReinstallAction == "inplace"', leave)
        self.assertNotIn("NSD_GetState", source)
        self.assertNotIn("$R2", leave)
        self.assertNotIn(r"$TEMP\MicrosoftEdge", source)

    def test_update_requires_original_directory_and_checks_previous_executable(self):
        source = (SHARED / "installer.nsi").read_text(encoding="utf-8")
        resolve = source.split("Function SuVenirResolveReinstall\n")[1].split("FunctionEnd")[0]
        update = resolve.split("  ${If} $UpdateMode = 1\n")[1].split("\n  ${ElseIf}")[0]
        self.assertIn('StrCpy $ReinstallAction "uninstall"', resolve)
        self.assertRegex(update, r'^\s*\$\{If\} \$SuVenirUpgradeDir != ""\s+StrCpy \$ReinstallAction "inplace"')
        self.assertIn('${ElseIf} $R0 = 0', update)
        self.assertIn('ReadRegStr $0 SHCTX "${MANUPRODUCTKEY}" ""', update)
        self.assertRegex(update, r'\$\{AndIf\} \$0 == \$INSTDIR\s+StrCpy \$ReinstallAction "inplace"')
        leave = source.split("Function PageLeaveReinstall\n")[1].split("FunctionEnd")[0]
        before, after = leave.split("HideWindow")
        self.assertIn('ReadRegStr $OldMainBinaryName SHCTX "${UNINSTKEY}" "MainBinaryName"', before)
        self.assertIn('StrCpy $OldMainBinaryName "${MAINBINARYNAME}.exe"', before)
        self.assertIn(r'StrCpy $R7 "$4\$OldMainBinaryName"', before)
        self.assertIn('${OrIf} ${FileExists} "$R7"', after)
        self.assertNotIn(r'${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"', after)

    def test_wix_enumeration_skips_non_msi_matches(self):
        source = (SHARED / "installer.nsi").read_text(encoding="utf-8")
        wix = source.split("Function FindWixInstall\n")[1].split("FunctionEnd")[0]
        self.assertIn('StrCmp $R0 "${PRODUCTNAME}" 0 wix_loop', wix)
        self.assertIn('StrCmp $R1 "${MANUFACTURER}" 0 wix_loop', wix)
        self.assertIn('StrCmp $R0 0 0 wix_loop\n    StrCpy $R6 ', wix)

    def test_install_and_uninstall_failure_boundaries(self):
        source = (SHARED / "installer.nsi").read_text(encoding="utf-8")
        self.assertLess(source.index("Section WebView2"), source.index("Section Install"))
        self.assertNotIn("Call PageReinstall", source.split("Function .onInit\n")[1].split("FunctionEnd")[0])
        install = source.split("Section Install\n")[1].split("SectionEnd")[0]
        self.assertLess(install.index("SuVenirCheckServiceDir $INSTDIR Quit"), install.index("SetOutPath"))
        files, registration = install.split('WriteUninstaller "$INSTDIR\\uninstall.exe"')
        self.assertIn('AllowSkipFiles off\n  ClearErrors\n  File "${MAINBINARYSRCPATH}"', files)
        self.assertIn("{{#each resources}}", files)
        self.assertIn("{{#each binaries}}", files)
        failure = "SetErrorLevel 2\n    Abort"
        self.assertIn("${If} ${Errors}\n    " + failure, registration.split("WriteRegStr")[0])
        uninstall = source.split("Section Uninstall\n")[1].split("SectionEnd")[0]
        before = uninstall.split('Delete "$INSTDIR\\uninstall.exe"')[0]
        for binary in ("${MAINBINARYNAME}.exe", "suwifi-service.exe"):
            check = '${If} ${FileExists} "$INSTDIR\\' + binary + '"'
            branch = before.split(check)[1].split("${EndIf}")[0]
            self.assertRegex(branch, r"SetErrorLevel 2\s+Abort")
        cleanup = uninstall.split("${If} $DeleteAppDataCheckboxState = 1")[1].split("${EndIf}")[0]
        for guard in ("${AndIf} $UpdateMode <> 1", "${AndIf} $PassiveMode <> 1", "${AndIfNot} ${Silent}"):
            self.assertLess(cleanup.index(guard), cleanup.index("ui.xml"))
        self.assertIn(r'Delete "$LOCALAPPDATA\SuWifi\ui.xml"', cleanup)
        self.assertIn(r'RMDir "$LOCALAPPDATA\SuWifi"', cleanup)
        self.assertNotIn(r'RMDir /r "$LOCALAPPDATA\SuWifi"', uninstall)

    def test_makensis_bilingual(self):
        for app in mod.APPS:
            root = mod.SUVENIR_ROOT / app["tauri_dir"]
            config = json.loads((root / "tauri.conf.json").read_text(encoding="utf-8"))
            nsis = config["bundle"]["windows"]["nsis"]
            self.assertEqual(nsis["languages"], ["SimpChinese", "English"])
            self.assertFalse(nsis["displayLanguageSelector"])
            modes = ("currentUser", "both", "perMachine") if app["name"] == "SuWifi" else ("currentUser",)
            for mode in modes:
                with self.subTest(product=app["name"], mode=mode), tempfile.TemporaryDirectory(prefix="SuVenir UI ") as tmp:
                    work = Path(tmp)
                    for name in ("FileAssociation.nsh", "utils.nsh"):
                        shutil.copyfile(SHARED / "fixtures" / name, work / name)
                    script = self.render_smoke_fixture(root, config, work, mode)
                    if app["name"] == "SuWifi":
                        self.assertIn("Call SuVenirValidateInstallDir", script)
                        self.assertIn('File /a "/oname=suwifi-service.exe"', script)
                    (work / "installer.nsi").write_text(script, encoding="utf-8-sig")
                    result = subprocess.run(
                        [mod.NSIS / "makensis.exe", "-INPUTCHARSET", "UTF8", "-OUTPUTCHARSET", "UTF8",
                         "-V4", "-WX", "installer.nsi"], cwd=work, stdout=subprocess.PIPE,
                        stderr=subprocess.STDOUT, encoding="utf-8", errors="replace", timeout=60,
                    )
                    self.assertEqual(result.returncode, 0, result.stdout[-3000:])
                    self.assertEqual(result.stdout.count("2 language tables"), 2, result.stdout[-1000:])
                    self.assertEqual(result.stdout.count("RSTRTMGR::RmShutdown("), 2)
                    for prefix, action in (("", "install"), ("un.", "uninstall")):
                        init = result.stdout.split(f'Function: "{prefix}SuVenirGUIInit"')[1].split("FunctionEnd")[0]
                        for name in ("app-icon.png", "sukit_ui.dll"):
                            self.assertIn(f'File: "{name}"->"$PLUGINSDIR\\{name}"', init)
                        self.assertIn(f"Plugin command: Init {action} ", init)
                    for call in ("GetLongPathNameW(", "CreateFileW(", "GetFileInformationByHandle(", "SuWifi\\ui.xml"):
                        self.assertEqual(call in result.stdout, app["name"] == "SuWifi", call)
                    raw = (work / "SuVenir-test.exe").read_bytes()
                    dialogs = mod.dialog_resources(raw)
                    self.assertIn(1046, mod.dialog_items(raw, dialogs[105]))
                    for dialog in (103, 105, 106, 107):
                        pos = dialogs[dialog]
                        self.assertIn("Microsoft YaHei UI".encode("utf-16le"), raw[pos:pos + 100])

    @staticmethod
    def render_smoke_fixture(root, config, work, mode):
        """Expand only the Tauri blocks used by these four small synthetic packages."""
        nsis = config["bundle"]["windows"]["nsis"]
        main = work / (config["mainBinaryName"] + ".exe")
        main.write_bytes(b"NSIS smoke fixture")
        version = config["version"]
        data = dict(
            compression="lzma", installer_hooks=root / nsis["installerHooks"],
            manufacturer="suvenir", product_name=config["productName"], bundle_id=config["identifier"],
            main_binary_name=main.stem, main_binary_path=main, version=version, version_with_build=version + ".0",
            installer_icon=root / nsis["installerIcon"], uninstaller_icon=root / nsis["uninstallerIcon"],
            sidebar_image=root / nsis["sidebarImage"], header_image=root / nsis["headerImage"],
            uninstaller_header_image=root / nsis["uninstallerHeaderImage"], install_mode=mode,
            arch="x64", out_file="SuVenir-test.exe", estimated_size=1, allow_downgrades="false" if mode == "both" else "true",
            additional_plugins_path=mod.NSIS / "Plugins/x86-unicode/additional",
            install_webview2_mode={"currentUser": "downloadBootstrapper", "both": "embedBootstrapper",
                                   "perMachine": "offlineInstaller"}[mode],
            webview2_installer_args="/silent", webview2_bootstrapper_path=main, webview2_installer_path=main,
            minimum_webview2_version="120.0.0.0" if mode == "perMachine" else "",
            display_language_selector="false",
        )
        groups = {"languages": [], "language_files": [], "resources": []}
        for language in nsis["languages"]:
            src = root / nsis["customLanguageFiles"][language]
            dest = work / src.name
            dest.write_text(src.read_text(encoding="utf-8"), encoding="utf-8-sig")
            groups["languages"].append({"this": language})
            groups["language_files"].append({"this": dest})
        if main.stem == "suwifi":
            helper = work / "suwifi-service.exe"
            helper.write_bytes(b"companion fixture")
            groups["resources"].append({"this.[1]": helper.name, "no-escape @key": helper})

        source = (root / nsis["template"]).read_text(encoding="utf-8")
        source = re.sub(r"{{#if (\w+)}}(.*?){{/if}}", lambda m: m[2] if data.get(m[1]) else "", source, flags=re.S)
        # Expand innermost loops first (file associations have nested extensions).
        while "{{#each" in source:
            start = source.rindex("{{#each")
            body = source.index("}}", start) + 2
            end = source.index("{{/each}}", body)
            group = source[start:body - 2].split()[1]
            items = (re.sub(r"{{([^}]+)}}", lambda m: str(row[m[1]]), source[body:end])
                     for row in groups.get(group, []))
            source = source[:start] + "".join(items) + source[end + len("{{/each}}"):]
        return re.sub(r"{{(\w+)}}", lambda m: str(data.get(m[1], "")), source)


def preview_source(source, lang):
    """Use the real pages and choice callbacks with a synthetic previous installation and inert sections."""
    prefix = source.split("Function FindWixInstall\n")[0]
    prefix = re.sub(r"(?m)^!define MUI_LANGDLL_REGISTRY_.*$", "", prefix)
    choices = source[source.index('  ${If} $ReinstallPageCheck == ""'):source.index("Function SuVenirPreferInPlaceUpgrade\n")]
    callbacks = source[source.index("Function PageReinstallUpdateSelection\n"):source.index("Function PageLeaveReinstall\n")]
    pages = source[source.index("; 5. Choose install directory page"):source.index("Function .onInit\n")]
    pages = re.sub(r"Function RunMainBinary\n.*?FunctionEnd", "Function RunMainBinary\nFunctionEnd", pages, flags=re.S)
    skip = source[source.index("Function Skip\n"):source.index("Function CreateOrUpdateStartMenuShortcut\n")]
    return prefix + r'''
Function PageReinstall
  StrCpy $WixMode 0
  StrCpy $R0 1
  StrCpy $SuVenirUpgradeDir $INSTDIR
  StrCpy $R1 "$(upgradeDetected)"
  StrCpy $R2 "$(uninstallBeforeInstalling)"
  StrCpy $R3 "$(upgradeInPlace)"
  !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(chooseHowToInstall)"
''' + choices + callbacks + r'''
Function PageLeaveReinstall
  ${If} $ReinstallAction == "uninstall"
    StrCpy $SuVenirUpgradeDir ""
  ${EndIf}
FunctionEnd
''' + pages + skip + f'''
Function .onInit
  StrCpy $LANGUAGE {lang}
  StrCpy $INSTDIR "$EXEDIR\\Preview"
FunctionEnd
Function un.onInit
  StrCpy $LANGUAGE {lang}
FunctionEnd
''' + r'''
Function CreateOrUpdateDesktopShortcut
FunctionEnd
Section
  DetailPrint "Preparing files"
  WriteUninstaller "$EXEDIR\uninstall.exe"
  DetailPrint "Copying application files"
  Sleep 2200
  DetailPrint "Ready"
SectionEnd
Section Uninstall
  DetailPrint "Removing files"
  Sleep 1500
  DetailPrint "Done"
SectionEnd
'''


@contextmanager
def hidden_desktop():
    user = ctypes.WinDLL("user32", use_last_error=True)
    user.CreateDesktopW.restype = user.GetThreadDesktop.restype = ctypes.c_void_p
    user.SetThreadDesktop.argtypes = user.CloseDesktop.argtypes = (ctypes.c_void_p,)
    user.SetThreadDpiAwarenessContext.argtypes = (ctypes.c_void_p,)
    user.SetThreadDpiAwarenessContext.restype = ctypes.c_void_p
    original = user.GetThreadDesktop(ctypes.windll.kernel32.GetCurrentThreadId())
    name = "SuKit-" + uuid.uuid4().hex
    desktop = user.CreateDesktopW(name, None, None, 0, 0x000F01FF, None)
    if not desktop:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        if not user.SetThreadDesktop(desktop):
            raise ctypes.WinError(ctypes.get_last_error())
        previous = user.SetThreadDpiAwarenessContext(-4)
        try:
            yield name, desktop
        finally:
            user.SetThreadDpiAwarenessContext(previous)
            user.SetThreadDesktop(original)
    finally:
        user.CloseDesktop(desktop)


def wait_for(probe, description):
    until = time.monotonic() + 8
    while time.monotonic() < until:
        result = probe()
        if result:
            return result
        time.sleep(0.04)
    raise AssertionError(f"Timed out waiting for {description}")


@contextmanager
def preview_window(desktop, exe, uninstall=False, expected_exit=0):
    name, handle = desktop
    startup = win32process.STARTUPINFO()
    startup.lpDesktop = name
    command = f'"{exe}"' + (f' _?={exe.parent}' if uninstall else "")
    env = dict(os.environ, TEMP=str(exe.parent), TMP=str(exe.parent))
    process, thread, pid, _ = win32process.CreateProcess(str(exe), command, None, None, False, 0,
                                                         env, str(exe.parent), startup)
    thread.Close()
    try:
        def window():
            found = []

            def check(hwnd, _):
                if (win32process.GetWindowThreadProcessId(hwnd)[1] == pid and gui.IsWindowVisible(hwnd)
                        and gui.GetClassName(hwnd) == "#32770" and child(hwnd, 6102)):
                    found.append(hwnd)
                return True

            gui.EnumDesktopWindows(handle, check, None)
            if win32event.WaitForSingleObject(process, 0) == 0:
                raise AssertionError(f"{exe.name} exited early: {win32process.GetExitCodeProcess(process)}")
            return found[0] if found else None

        yield wait_for(window, exe.name)
        if win32event.WaitForSingleObject(process, 5000) != 0:
            raise AssertionError(f"{exe.name} did not close")
        if win32process.GetExitCodeProcess(process) != expected_exit:
            raise AssertionError(f"{exe.name} failed: {win32process.GetExitCodeProcess(process)}")
    finally:
        if win32event.WaitForSingleObject(process, 0) != 0:
            win32process.TerminateProcess(process, 1)
            win32event.WaitForSingleObject(process, 3000)
        process.Close()


def child(parent, ident):
    return ctypes.windll.user32.GetDlgItem(parent, ident)


def children(parent, cls):
    windows = []
    gui.EnumChildWindows(parent, lambda h, _: windows.append(h) or True, None)
    return [h for h in windows if gui.GetParent(h) == parent and gui.IsWindowVisible(h)
            and gui.GetClassName(h).lower() == cls.lower()]


def capture(hwnd):
    _, _, width, height = gui.GetClientRect(hwnd)
    dc = gui.GetDC(hwnd)
    buffer = gui.CreateCompatibleDC(dc)
    gui.ReleaseDC(hwnd, dc)
    bits = ctypes.c_void_p()
    header = struct.pack("<IiiHH24x", 40, width, -height, 1, 32)
    bitmap = ctypes.windll.gdi32.CreateDIBSection(buffer, header, 0, ctypes.byref(bits), None, 0)
    if not bitmap:
        gui.DeleteDC(buffer)
        raise ctypes.WinError()
    old = gui.SelectObject(buffer, bitmap)
    try:
        if not ctypes.windll.user32.PrintWindow(hwnd, buffer, 1):
            raise ctypes.WinError()
        pixels = ctypes.string_at(bits, width * height * 4)
        return np.frombuffer(pixels, dtype=np.uint8).reshape(height, width, 4)[:, :, 2::-1]
    finally:
        gui.SelectObject(buffer, old)
        gui.DeleteObject(bitmap)
        gui.DeleteDC(buffer)


class WizardDesktopTests(unittest.TestCase):
    def test_hidden_desktop(self):
        root = mod.SUVENIR_ROOT / mod.APPS[0]["tauri_dir"]
        config = json.loads((root / "tauri.conf.json").read_text(encoding="utf-8"))
        for lang in (2052, 1033):
            with self.subTest(lang=lang), tempfile.TemporaryDirectory(prefix="SuKit UI ") as tmp:
                work = Path(tmp)
                for name in ("FileAssociation.nsh", "utils.nsh"):
                    shutil.copyfile(SHARED / "fixtures" / name, work / name)
                source = WizardTemplateTests.render_smoke_fixture(root, config, work, "currentUser")
                preview = preview_source(source, lang)
                self.assertNotRegex(preview, r"(?im)^\s*(WriteReg|Exec|Delete |RMDir |nsis_tauri_utils::|NSISdl::)")
                (work / "preview.nsi").write_text(preview, encoding="utf-8-sig")
                result = subprocess.run([mod.NSIS / "makensis.exe", "-OUTPUTCHARSET", "UTF8", "-V2", "preview.nsi"],
                                        cwd=work, capture_output=True, encoding="utf-8", timeout=30)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                with ThreadPoolExecutor(1) as pool:
                    pool.submit(self.exercise, work).result()

    def exercise(self, work):
        with hidden_desktop() as desktop:
            with preview_window(desktop, work / "SuVenir-test.exe") as root:
                self.geometry = None
                page = self.check_page(root, "welcome")
                self.advance(root)
                page = self.check_page(root, "maintenance", page)
                radios = sorted(children(page, "Button"), key=lambda h: gui.GetWindowRect(h)[1])
                self.assertEqual(len(radios), 2)
                self.assertEqual([gui.SendMessage(r, win.BM_GETCHECK) for r in radios], [0, 1])
                for index, key in ((1, win.VK_UP), (0, win.VK_DOWN)):
                    gui.PostMessage(radios[index], win.WM_KEYDOWN, key, 1)
                    gui.PostMessage(radios[index], win.WM_KEYUP, key, 0xC0000001)
                    wait_for(lambda: gui.SendMessage(radios[1 - index], win.BM_GETCHECK), "arrow key selection")
                for index in (0, 1, 0):
                    self.click_row(radios[index])
                    self.assertEqual([gui.SendMessage(r, win.BM_GETCHECK) for r in radios], [1 - index, index])
                    self.check_page(root, "maintenance")
                self.advance(root)
                page = self.check_page(root, "directory", page)
                self.assertTrue(gui.IsWindowVisible(child(page, 1019)))
                self.advance(root)
                page = self.check_page(root, "progress", page)
                self.assertFalse(gui.IsWindowEnabled(child(root, 6102)))
                gui.PostMessage(root, win.WM_SYSCOMMAND, win.SC_CLOSE, 0)
                self.advance(root)
                page = self.check_page(root, "finish", page)
                rows = children(page, "Button")
                self.assertEqual(len(rows), 2)
                for checkbox in rows:
                    self.assertEqual(gui.SendMessage(checkbox, win.BM_GETCHECK), 1)
                    self.click_row(checkbox)
                    self.assertEqual(gui.SendMessage(checkbox, win.BM_GETCHECK), 0)
                self.advance(root)
            with preview_window(desktop, work / "uninstall.exe", True) as root:
                page = self.check_page(root, "confirm")
                box, = children(page, "Button")
                self.assertEqual(gui.SendMessage(box, win.BM_GETCHECK), 0)
                self.click_row(box)
                self.assertEqual(gui.SendMessage(box, win.BM_GETCHECK), 1)
                self.check_page(root, "warning")
                self.click_row(box)
                self.advance(root)
                self.check_page(root, "removing", page)
                self.advance(root)
            with preview_window(desktop, work / "SuVenir-test.exe", expected_exit=1) as root:
                wait_for(lambda: children(root, "#32770"), "welcome")
                self.assertTrue(gui.IsWindowEnabled(child(root, 6102)))
                gui.PostMessage(child(root, 6102), win.BM_CLICK, 0, 0)

    @staticmethod
    def click_row(h):
        _, _, w, height = gui.GetClientRect(h)
        point = (height // 2 << 16) | (w - 24)
        gui.SendMessage(h, win.WM_LBUTTONDOWN, win.MK_LBUTTON, point)
        gui.SendMessage(h, win.WM_LBUTTONUP, 0, point)

    @staticmethod
    def advance(root):
        button = child(root, win.IDOK)
        wait_for(lambda: gui.IsWindowEnabled(button), "enabled primary button")
        # nsDialogs runs a nested message loop before the preceding click returns.
        gui.PostMessage(button, win.WM_LBUTTONDOWN, win.MK_LBUTTON, 0x000F0020)
        gui.PostMessage(button, win.WM_LBUTTONUP, 0, 0x000F0020)

    def check_page(self, root, kind, previous=None):
        page = wait_for(lambda: next((p for p in children(root, "#32770") if p != previous), None), kind)
        time.sleep(0.15)
        rect = gui.GetClientRect(root)
        scale = rect[2] / 720
        px = lambda n: int(n * scale + 0.5)
        self.assertEqual(rect[3], px(480))
        self.assertEqual(gui.GetWindowRect(root)[2] - gui.GetWindowRect(root)[0], rect[2])
        for ident in (1034, 1035, 1036, 1037, 1038, 1039, 1045, 1046, 1028, 1256):
            self.assertFalse(gui.IsWindowVisible(child(root, ident)), (kind, ident))
        geometry = (rect, gui.GetWindowRect(root), gui.GetWindowRect(page),
                    *(gui.GetWindowRect(child(root, i)) for i in (3, 1, 2)))
        if self.geometry is None:
            self.geometry = geometry
        self.assertEqual(geometry, self.geometry, kind)
        self.assertEqual(gui.ScreenToClient(root, geometry[2][:2]), (px(246), px(144)))
        self.assertEqual(gui.ScreenToClient(root, geometry[4][:2]), (px(488), px(435)))
        self.assertEqual(gui.IsWindowEnabled(child(root, 6102)), gui.IsWindowEnabled(child(root, win.IDCANCEL)))
        frame = capture(root)
        for x, y, rgb in ((10, 200, 0xECE6DB), (230, 300, 0xF6F3EC), (32, 157, 0xC96442)):
            self.assertEqual(tuple(frame[px(y), px(x)]), tuple(rgb.to_bytes(3)), (kind, x, y))
        self.assertTrue((frame[px(422), px(217):-1] == (219, 212, 199)).all(), f"footer divider on {kind}")
        self.assertTrue((frame[px(40):-1, px(216)] == (219, 212, 199)).all(), f"sidebar divider on {kind}")
        area = frame[px(40):px(476), px(218):px(718)].astype(int)
        r, g, b = area.transpose(2, 0, 1)
        self.assertFalse(((b > 150) & (b > r + 75) & (b > g + 40)).any(), f"cold blue on {kind}")
        self.assertFalse(((g > 160) & (g > r + 70) & (g > b + 70)).any(), f"bright green on {kind}")
        def pixels(region, rgb):
            return np.all(region == tuple(rgb.to_bytes(3)), axis=2).sum()

        content = frame[px(144):px(404), px(246):px(690)]
        self.assertGreater(pixels(content, 0xFAF7F0), 3000, kind)
        if kind in ("progress", "removing"):
            bar = frame[px(193):px(201), px(266):px(670)]
            self.assertGreater(pixels(bar, 0xC96442), 50, kind)
            self.assertFalse(gui.IsWindowVisible(child(page, 1004)))
            self.assertTrue(gui.IsWindowVisible(child(page, 1016)))
        else:
            primary = frame[px(435):px(469), px(488):px(584)]
            self.assertGreater(pixels(primary, 0xC6362F if kind in ("confirm", "warning") else 0xBD5636), 600, kind)
        if kind == "maintenance":
            for row, y in zip(sorted(children(page, "Button"), key=lambda h: gui.GetWindowRect(h)[1]), (76, 162)):
                self.assertEqual(gui.ScreenToClient(page, gui.GetWindowRect(row)[:2]), (0, px(y)))
                self.assertEqual(gui.GetClientRect(row)[2:], (px(444), px(y + 74) - px(y)))
                area = content[px(y):px(y + 74)]
                if gui.SendMessage(row, win.BM_GETCHECK):
                    self.assertGreater(pixels(area, 0xF7EDE5), 1000)
                    self.assertGreater(pixels(area[:, :px(40)], 0xC96442), 25)
        if kind == "finish":
            self.assertGreater(pixels(content, 0xC96442), 40, kind)
        if kind == "warning":
            self.assertGreater(pixels(content, 0xFDECEB), 1000)
        return page


if __name__ == "__main__":
    unittest.main()
