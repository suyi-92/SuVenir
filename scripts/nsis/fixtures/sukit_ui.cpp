#include "../sukit_ui.cpp"

namespace {
HWND incoming, outgoing;
int width;
int px(int n) { return MulDiv(n, width, 720); }

COLORREF sample(HWND h, int x, int y, bool damage = false) {
    HDC dc = GetDC(h);
    COLORREF value = GetPixel(dc, x, y);
    if (damage && (!SetPixelV(dc, x, y, 0) || GetPixel(dc, x, y) != 0)) value = CLR_INVALID;
    ReleaseDC(h, dc);
    return value;
}

void result(HWND root, const wchar_t* name, bool passed) {
    SetPropW(root, name, reinterpret_cast<HANDLE>(passed ? 1 : 2));
}

LRESULT CALLBACK observe(HWND h, UINT msg, WPARAM wp, LPARAM lp, UINT_PTR id, DWORD_PTR) {
    if (msg == WM_TIMER && wp == hookId) {
        result(h, L"VisibleCommit", false);
        RemoveWindowSubclass(h, observe, id);
        return DefSubclassProc(h, msg, wp, lp);
    }
    LRESULT value = DefSubclassProc(h, msg, wp, lp);
    RECT cur{};
    GetClientRect(h, &cur);
    // The second step's solid center first appears when the maintenance frame is published.
    if (msg == WM_PAINT && cur.right > 0 &&
        sample(h, MulDiv(31, cur.right, 720), MulDiv(281, cur.right, 720)) == RGB(0xC9, 0x64, 0x42)) {
        result(h, L"VisibleCommit", IsWindowVisible(incoming) && !IsWindowVisible(outgoing));
        RemoveWindowSubclass(h, observe, id);
    }
    return value;
}
}

extern "C" __declspec(dllexport) void Watch(HWND root, int, wchar_t*, stack_t** stack, extra_parameters*) {
    Args args{stack};
    outgoing = args.handle();
    incoming = args.handle();
    RECT client{};
    GetClientRect(root, &client);
    width = client.right;
    if (!SetWindowSubclass(root, observe, 1, 0)) result(root, L"VisibleCommit", false);

    DWORD pixels[] = {0x0000FF, 0xFFFFFF, 0x0000FF};
    Buffer b;
    b.width = 1;
    b.height = 3;
    b.bits = pixels;
    warmSelection(b, RGB(0, 0, 255), RGB(255, 255, 255));
    result(root, L"BluePalette", pixels[0] == 0xECC8B8 && pixels[1] == ink && pixels[2] == 0xECC8B8);
    ULONG_PTR probeToken{};
    GdiplusStartupInput gdiInput;
    bool guardOk = false;
    if (GdiplusStartup(&probeToken, &gdiInput, nullptr) == Ok) {
        {
            Bitmap probeBmp(8, 8, PixelFormat32bppPARGB);
            guardOk = probeBmp.GetLastStatus() == Ok &&
                      scaledIcon(&probeBmp, 4) != nullptr &&
                      !scaledIcon(&probeBmp, 0) &&
                      !scaledIcon(&probeBmp, -4);
        }
        GdiplusShutdown(probeToken);
    }
    result(root, L"ZeroIconGuard", guardOk);
}

extern "C" __declspec(dllexport) void Expose(HWND root, int, wchar_t*, stack_t**, extra_parameters*) {
    HWND cancel = GetDlgItem(root, IDCANCEL);
    HWND button = shield(cancel);
    int x = px(31), y = px(237);
    auto dot = sample(root, x, y, true);
    auto fill = sample(button, 9, 9, true);
    SendMessage(cancel, BM_SETSTATE, TRUE, 0);
    RedrawWindow(root, nullptr, nullptr, RDW_INVALIDATE | RDW_NOERASE | RDW_ALLCHILDREN | RDW_UPDATENOW);
    result(root, L"IncomingHidden", !IsWindowVisible(incoming));
    result(root, L"RestoredShell", dot == RGB(0xC9, 0x64, 0x42) && sample(root, x, y) == dot);
    result(root, L"RestoredButton", fill == RGB(0xFA, 0xF7, 0xF0) && sample(button, 9, 9) == fill);
    SendMessage(cancel, BM_SETSTATE, FALSE, 0);

    UINT origDpi = GetDpiForWindow(root);
    if (!origDpi) origDpi = 96;
    UINT altDpi = origDpi > 96 ? 96 : 120;
    RECT origPos{};
    GetWindowRect(root, &origPos);
    RECT altPos = origPos;
    SendMessage(root, WM_DPICHANGED, MAKEWPARAM(altDpi, altDpi), reinterpret_cast<LPARAM>(&altPos));
    RedrawWindow(root, nullptr, nullptr, RDW_INVALIDATE | RDW_NOERASE | RDW_ALLCHILDREN | RDW_UPDATENOW);
    RECT scaledClient{};
    GetClientRect(root, &scaledClient);
    COLORREF step1Scaled = sample(root, MulDiv(31, scaledClient.right, 720), MulDiv(237, scaledClient.right, 720));
    COLORREF step2Scaled = sample(root, MulDiv(31, scaledClient.right, 720), MulDiv(281, scaledClient.right, 720));
    bool step1Preserved = GetRValue(step1Scaled) > 160 && GetRValue(step1Scaled) > GetBValue(step1Scaled) + 50;
    bool hiddenStep2 = !(GetRValue(step2Scaled) > 160 && GetRValue(step2Scaled) > GetBValue(step2Scaled) + 50);
    bool resized = scaledClient.right != width && scaledClient.right > 0;
    SendMessage(root, WM_DPICHANGED, MAKEWPARAM(origDpi, origDpi), reinterpret_cast<LPARAM>(&origPos));
    RedrawWindow(root, nullptr, nullptr, RDW_INVALIDATE | RDW_NOERASE | RDW_ALLCHILDREN | RDW_UPDATENOW);
    result(root, L"DpiFrozenTransition", resized && step1Preserved && hiddenStep2 && !IsWindowVisible(incoming));
}

extern "C" __declspec(dllexport) void Validate(HWND root, int, wchar_t*, stack_t**, extra_parameters*) {
    HWND button = GetDlgItem(root, IDCANCEL);
    HWND surface = shield(button);
    SendMessage(button, BM_SETSTATE, TRUE, 0);
    UpdateWindow(surface);
    bool pressed = sample(surface, 9, 9) == RGB(0xE5, 0xDF, 0xD3);
    SendMessage(button, BM_SETSTATE, FALSE, 0);
    UpdateWindow(surface);
    result(root, L"LiveValidation", pressed && sample(surface, 9, 9) == RGB(0xFA, 0xF7, 0xF0));
}
