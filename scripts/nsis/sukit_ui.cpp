#define NOMINMAX
#include <windows.h>
#include <windowsx.h>
#include <commctrl.h>
#include <dwmapi.h>
#include <uxtheme.h>
#include <algorithm>
#include <cmath>
#include <memory>
#include <string>
#include <vector>
using std::max;
using std::min;
#include <gdiplus.h>
#include <pluginapi.h>

using namespace Gdiplus;
using std::wstring;
static_assert(sizeof(void*) == 4, "NSIS x86-unicode");

namespace {
HINSTANCE instance;
constexpr UINT_PTR hookId = 0x534b;
constexpr int minimizeId = 6101, closeId = 6102;
constexpr int trim[] = {1034, 1035, 1036, 1037, 1038, 1039, 1045, 1046, 1028, 1256};
enum class Role { Shell, Page, Button, Choice, Edit, Hidden, Space };

struct Args {
    stack_t** top;
    wstring pop() {
        stack_t* entry = *top;
        *top = entry->next;
        wstring value(entry->text);
        GlobalFree(entry);
        return value;
    }
    HWND handle() { return reinterpret_cast<HWND>(wcstoul(pop().c_str(), nullptr, 0)); }
};

wstring label(HWND h) {
    wchar_t text[1024]{};
    GetWindowTextW(h, text, _countof(text));
    return text;
}

struct Workbench {
    ULONG_PTR token{};
    unsigned references = 1;
    HWND root{}, page{}, hot{}, first{}, second{};
    std::vector<HWND> hooks;
    std::unique_ptr<Bitmap> icon;
    HFONT font{};
    HBRUSH editBrush{};
    float scale = 1;
    bool uninstall{}, contrast{};
    int step = 1, percent = -1;
    wstring product, version, purpose, caption, steps[4];
    wstring kind, title, subtitle, body, info, hint, badge, status;
    HWND outer(int id) const { return GetDlgItem(root, id); }
    HWND inner(int id) const { return GetDlgItem(page, id); }
    int px(float n) const { return int(std::round(n * scale)); }
    void release() {
        if (--references == 0) delete this;
    }
    ~Workbench() {
        DeleteObject(font);
        DeleteObject(editBrush);
        icon.reset();
        if (token) GdiplusShutdown(token);
    }
};
Workbench* ui;

// A button handler may enter a nested nsDialogs loop that outlives GUIUNLOAD.
struct CallbackRef {
    Workbench* owner = ui;
    CallbackRef() { ++owner->references; }
    ~CallbackRef() { owner->release(); }
};

constexpr DWORD paper = 0xECE6DB, canvas = 0xF6F3EC, card = 0xFAF7F0, ink = 0x1C1917;
constexpr DWORD muted = 0x57524B, subtle = 0x625C54, border = 0xDBD4C7, accent = 0xC96442;
constexpr DWORD field = 0xFCFAF5, logBg = 0xF3F0E8, danger = 0xC6362F;

Color color(DWORD rgb, int system = COLOR_WINDOWTEXT) {
    if (!ui->contrast) return Color(0xff000000 | rgb);
    Color c;
    c.SetFromCOLORREF(GetSysColor(system));
    return c;
}
Color surface(DWORD rgb) { return color(rgb, COLOR_WINDOW); }
Color mark(DWORD rgb = accent) { return color(rgb, COLOR_HIGHLIGHT); }
Color edge(DWORD rgb = border) { return color(rgb, COLOR_WINDOWTEXT); }
float weight(float n = 1) { return ui->contrast ? max(2.f, n) : n; }
bool keyboardFocus(HWND h) {
    return GetFocus() == h && (ui->contrast || !(SendMessage(ui->root, WM_QUERYUISTATE, 0, 0) & UISF_HIDEFOCUS));
}

struct Canvas {
    Graphics g;
    explicit Canvas(HDC dc) : g(dc) {
        g.SetPageUnit(UnitPixel);
        g.ScaleTransform(ui->scale, ui->scale);
        g.SetSmoothingMode(SmoothingModeAntiAlias);
        g.SetTextRenderingHint(TextRenderingHintAntiAliasGridFit);
        g.SetInterpolationMode(InterpolationModeHighQualityBicubic);
    }
    void fill(float x, float y, float w, float h, Color c) {
        SolidBrush brush(c);
        g.SetSmoothingMode(SmoothingModeNone);
        g.FillRectangle(&brush, x, y, w, h);
        g.SetSmoothingMode(SmoothingModeAntiAlias);
    }
    void box(float x, float y, float w, float h, float r, Color bg,
             Color stroke = Color(0u), float thickness = 0) {
        float inset = thickness / 2;
        x += inset; y += inset; w -= thickness; h -= thickness;
        float d = min(min(w, h), 2 * r - thickness);
        if (d <= 0) return;
        GraphicsPath path;
        path.AddArc(x, y, d, d, 180, 90);
        path.AddArc(x + w - d, y, d, d, 270, 90);
        path.AddArc(x + w - d, y + h - d, d, d, 0, 90);
        path.AddArc(x, y + h - d, d, d, 90, 90);
        path.CloseFigure();
        SolidBrush brush(bg);
        g.FillPath(&brush, &path);
        if (thickness) {
            Pen pen(stroke, thickness);
            g.DrawPath(&pen, &path);
        }
    }
    void tick(float x, float y, Color c) {
        Pen pen(c, 1.9f);
        pen.SetLineCap(LineCapRound, LineCapRound, DashCapRound);
        pen.SetLineJoin(LineJoinRound);
        PointF points[] = {{x + 4.4f, y + 9}, {x + 7.7f, y + 12.3f}, {x + 13.6f, y + 5.9f}};
        g.DrawLines(&pen, points, 3);
    }
    void logo(int x, int y, int size) {
        if (ui->icon) g.DrawImage(ui->icon.get(), x, y, size, size);
    }
    enum Align { Left, Center, Right, Wrap };
    float text(const wstring& s, float x, float y, float w, float h, float size, Color c,
               bool bold = false, Align align = Left, bool mnemonic = false, bool mono = false) {
        Font font(mono ? L"Consolas" : L"Microsoft YaHei UI", size, bold ? FontStyleBold : FontStyleRegular, UnitPixel);
        StringFormat format(StringFormat::GenericTypographic());
        format.SetFormatFlags(align == Wrap ? 0 : StringFormatFlagsNoWrap);
        format.SetTrimming(StringTrimmingEllipsisCharacter);
        format.SetAlignment(align == Center ? StringAlignmentCenter : align == Right ? StringAlignmentFar : StringAlignmentNear);
        format.SetLineAlignment(align == Wrap ? StringAlignmentNear : StringAlignmentCenter);
        if (mnemonic) format.SetHotkeyPrefix((SendMessage(ui->root, WM_QUERYUISTATE, 0, 0) & UISF_HIDEACCEL)
                                                ? HotkeyPrefixHide : HotkeyPrefixShow);
        RectF rect(x, y, w, h), measured;
        SolidBrush brush(c);
        g.DrawString(s.c_str(), -1, &font, rect, &format, &brush);
        g.MeasureString(s.c_str(), -1, &font, rect, &format, &measured);
        return measured.Width;
    }
    void tag(const wstring& s, float x, float y, float w, Color bg, Color fg) {
        box(x, y, w, 20, 10, bg);
        text(s, x, y, w, 20, 11, fg, true, Center);
    }
};

void drawShell(Canvas& c) {
    auto& u = *ui;
    c.g.Clear(surface(canvas));
    c.fill(0, 0, 720, 38, surface(paper));
    c.fill(0, 38, 216, 442, surface(paper));
    c.fill(0, 38, 720, weight(), edge(0xDBD4C8));
    c.fill(216, 39, weight(), 441, edge());
    c.fill(217, 422, 503, weight(), edge());
    c.logo(15, 7, 24);
    float end = 46 + c.text(u.caption, 46, 0, 380, 38, 12.5f, color(ink), true);
    c.tag(u.version, end + 10, 9, 16 + 7.f * u.version.size(), surface(0xE3DCD0), color(muted));

    c.logo(20, 58, 60);
    c.text(u.product, 22, 125, 172, 28, 19, color(ink), true);
    c.box(22, 156, 22, 3, 1.5f, mark());
    c.text(u.purpose, 22, 168, 172, 55, 12, color(muted), false, Canvas::Wrap);
    const int count = u.uninstall ? 2 : 4;
    for (int i = 0; i < count; ++i) {
        float y = 228.f + i * 44;
        bool active = i + 1 == u.step;
        if (i + 1 < count) c.fill(31, y + 18, weight(), 26, edge(0xD2CABB));
        if (i + 1 < u.step) {
            c.box(22, y, 18, 18, 9, surface(0xE7F6EE), edge(0x9FD8BC), weight());
            c.tick(22, y, color(0x19663F));
        } else if (active) {
            c.box(22, y, 18, 18, 9, surface(0xF4DFD5), mark(), weight(1.5f));
            c.box(28, y + 6, 6, 6, 3, mark());
        } else {
            c.box(22, y, 18, 18, 9, surface(0xE2DBD0), edge(), u.contrast ? 2.f : 0.f);
            c.text(std::to_wstring(i + 1), 22, y, 18, 18, 11, color(subtle), true, Canvas::Center);
        }
        c.text(u.steps[i], 51, y - 3, 158, 24, 13, color(active ? ink : subtle), active);
    }
    c.text(L"SuVenir Desktop", 22, 444, 172, 22, 11.5f, color(subtle));
    c.text(L"STEP 0" + std::to_wstring(u.step) + L"  ·  " + u.steps[u.step - 1],
           246, 56, 444, 20, 11, color(0xB85434), true);
    c.text(u.title, 246, 74, 444, 31, 20, color(ink), true);
    c.text(u.subtitle, 246, 106, 444, 36, 13, color(muted), false, Canvas::Wrap);

    c.g.ResetTransform();
    c.g.SetSmoothingMode(SmoothingModeNone);
    Pen line(edge(0xD5CEC0), weight());
    c.g.DrawRectangle(&line, 0, 0, u.px(720) - 1, u.px(480) - 1);
}

void drawPage(Canvas& c) {
    auto& u = *ui;
    c.g.Clear(surface(canvas));
    if (u.kind == L"maintenance" || u.kind == L"mode") {
        c.text(u.body, 0, 0, 444, 74, 13, color(muted), false, Canvas::Wrap);
        return;
    }
    c.box(0, 0, 444, u.kind == L"confirm" ? 158 : 260, 14, surface(card), edge(), weight());
    if (u.kind == L"welcome") {
        c.text(u.product + L"   " + u.version, 22, 17, 400, 29, 16, color(ink), true);
        c.fill(22, 59, 400, weight(), edge(0xEAE3D7));
        c.text(u.body, 22, 77, 400, 49, 13, color(ink), false, Canvas::Wrap);
        c.text(u.info, 22, 132, 400, 52, 13, color(muted), false, Canvas::Wrap);
        c.box(21, 195, 3, 42, 1.5f, mark());
        c.text(u.hint, 36, 198, 386, 49, 12.5f, color(muted), false, Canvas::Wrap);
    } else if (u.kind == L"directory") {
        bool focused = GetFocus() == u.inner(1019);
        c.text(u.body, 20, 20, 404, 22, 14, color(ink), true);
        if (focused) c.box(17, 52, 317, 40, 12, surface(0xF3DDD3));
        c.box(20, 55, 311, 34, 9, surface(field), focused ? mark() : edge(0xC2BAB0), weight(focused ? 1.5f : 1));
        c.text(u.info, 20, 108, 404, 54, 12, color(muted), false, Canvas::Wrap);
        c.fill(20, 177, 404, weight(), edge(0xEAE3D7));
        c.text(label(u.inner(1023)), 20, 193, 200, 50, 12, color(ink), true, Canvas::Wrap);
        c.text(label(u.inner(1024)), 228, 193, 196, 50, 12, color(ink), true, Canvas::Wrap);
    } else if (u.kind == L"progress") {
        c.text(u.status, 20, 13, 340, 27, 12.5f, color(ink));
        c.text(std::to_wstring(max(0, u.percent)) + L"%", 363, 13, 61, 27, 14, color(0xB85434),
               true, Canvas::Right, false, true);
        c.box(20, 49, 404, 8, 4, surface(0xE6DFD2), edge(), u.contrast ? 2.f : 0.f);
        if (u.percent > 0) c.box(20, 49, 4.04f * u.percent, 8, 4, mark());
        c.box(20, 76, 404, 164, 10, surface(logBg), edge(0xD8D0C3), weight());
    } else if (u.kind == L"finish") {
        c.box(20, 20, 218, 30, 15, surface(0xE7F6EE), edge(0x9FD8BC), weight());
        c.tick(29, 26, color(0x19663F));
        c.text(u.body, 53, 20, 177, 30, 12, color(0x19663F), true);
        c.fill(20, 71, 404, weight(), edge(0xEAE3D7));
    } else if (u.kind == L"confirm") {
        c.text(u.body, 20, 15, 404, 61, 13, color(ink), false, Canvas::Wrap);
        c.text(u.info, 20, 75, 404, 20, 12, color(muted), true);
        c.box(20, 101, 404, 37, 8, surface(logBg), edge(), weight());
        c.text(u.hint, 31, 101, 382, 37, 12.5f, color(ink));
    }
}

void drawChoice(Canvas& c, HWND h, float w, float height) {
    auto& u = *ui;
    bool checked = SendMessage(h, BM_GETCHECK, 0, 0) == BST_CHECKED;
    bool enabled = IsWindowEnabled(h);
    bool hot = enabled && h == u.hot, focused = keyboardFocus(h);
    bool remove = u.kind == L"confirm", finish = u.kind == L"finish";
    int style = GetWindowLong(h, GWL_STYLE) & BS_TYPEMASK;
    bool radio = style == BS_AUTORADIOBUTTON || style == BS_RADIOBUTTON;
    DWORD tone = remove ? danger : accent;
    Color selected = enabled ? mark(tone) : color(0xBDB6AC, COLOR_GRAYTEXT);
    Color fg = enabled ? color(ink) : color(0x9A9389, COLOR_GRAYTEXT);
    Color bg = surface(hot ? field : card);
    Color line = edge(hot ? 0xB5ADA0 : remove ? border : 0xD8D0C3);
    c.g.Clear(surface(finish ? card : canvas));
    if (checked && !finish) {
        bg = surface(!enabled ? 0xEEEAE3 : remove ? 0xFDECEB : 0xF7EDE5);
        line = selected;
    }
    if (!enabled) line = color(0xE5DED2, COLOR_GRAYTEXT);
    c.box(0, 0, w, height, remove ? 14 : 12, bg, line, weight(checked && !finish ? 1.5f : 1));
    if (focused) {
        Color ring = ui->contrast ? mark(remove && checked ? danger : accent)
                                  : Color(0x44000000 | (remove && checked ? danger : accent));
        c.box(2, 2, w - 4, height - 4, remove ? 12 : 10, Color(0u), ring, weight(2.f));
    }
    float y = (height - 18) / 2;
    if (radio) {
        c.box(17, y, 18, 18, 9, surface(card), checked ? selected : edge(0xB5ADA0), weight(1.5f));
        if (checked) c.box(22, y + 5, 8, 8, 4, selected);
    } else {
        c.box(17, y, 18, 18, 5, checked ? selected : surface(card),
              checked ? selected : edge(0xB5ADA0), weight(1.5f));
        if (checked) c.tick(17, y, color(0xFFFFFF, COLOR_HIGHLIGHTTEXT));
    }
    if (u.kind == L"maintenance") {
        bool recommended = h == u.second && !u.badge.empty();
        float end = 49 + c.text(label(h), 49, 11, recommended ? 248 : 384, 24, 13.5f, fg, true, Canvas::Left, true);
        if (recommended)
            c.tag(u.badge, end + 10, 13, u.badge.size() > 4 ? 112.f : 44.f, surface(0xF3DDD3), color(0xA84B2C));
        c.text(h == u.first ? u.info : u.hint, 49, 37, 380, 23, 12, enabled ? color(muted) : fg);
    } else {
        c.text(label(h), 49, 0, w - 62, height, 13, checked && remove ? color(danger) : fg,
               remove, Canvas::Left, true);
    }
}

void drawButton(Canvas& c, HWND h, float w, float height) {
    int id = GetDlgCtrlID(h);
    bool enabled = IsWindowEnabled(h), hot = enabled && h == ui->hot;
    bool down = enabled && (SendMessage(h, BM_GETSTATE, 0, 0) & BST_PUSHED);
    bool focus = keyboardFocus(h);
    if (id == closeId || id == minimizeId) {
        bool red = id == closeId && (hot || down);
        c.g.Clear(red ? mark(danger) : color(hot ? 0xDFD8CA : paper, COLOR_BTNFACE));
        Color glyph = red ? color(0xFFFFFF, COLOR_HIGHLIGHTTEXT)
                          : enabled ? color(ink, COLOR_BTNTEXT) : color(0x9A9389, COLOR_GRAYTEXT);
        Pen pen(glyph, weight(1.4f));
        if (id == closeId) {
            c.g.DrawLine(&pen, 17, 13, 27, 23);
            c.g.DrawLine(&pen, 27, 13, 17, 23);
        } else {
            c.fill(16, 18, 12, weight(), glyph);
        }
        if (focus) c.g.DrawRectangle(&pen, 3, 3, 37, 30);
        c.g.ResetTransform();
        c.fill(0, 0, float(ui->px(44)), 1, edge(0xD5CEC0));
        if (id == closeId) c.fill(float(ui->px(44) - 1), 0, 1, float(ui->px(38)), edge(0xD5CEC0));
        return;
    }
    c.g.Clear(surface(GetParent(h) == ui->root ? canvas : card));
    bool primary = id == IDOK, warn = ui->kind == L"confirm";
    Color bg, fg, line;
    if (!enabled) {
        bg = color(primary ? 0xE4DDD0 : 0xEFEAE0, COLOR_BTNFACE);
        fg = color(primary ? 0x8C857B : 0x9A9389, COLOR_GRAYTEXT);
        line = color(0xD8D0C3, COLOR_GRAYTEXT);
    } else if (primary) {
        bg = mark(warn ? (hot || down ? 0xAB2923 : danger) : down ? 0x934026 : hot ? 0xA84B2E : 0xBD5636);
        fg = color(0xFFFFFF, COLOR_HIGHLIGHTTEXT);
        line = bg;
    } else {
        bg = color(down ? 0xE5DFD3 : hot ? 0xEFEAE0 : card, COLOR_BTNFACE);
        line = color(hot ? muted : 0xC2BAB0, COLOR_BTNTEXT);
        fg = color(ink, COLOR_BTNTEXT);
    }
    c.box(0, 0, w, height, 9, bg, line, weight());
    if (focus) {
        Color ring = ui->contrast ? color(0xFFFFFF, primary ? COLOR_HIGHLIGHTTEXT : COLOR_HIGHLIGHT)
                                  : Color(0x55000000 | accent);
        c.box(1.5f, 1.5f, w - 3, height - 3, 7.5f, Color(0u), ring, weight(2.f));
    }
    c.text(label(h), 4, 0, w - 8, height, 13, fg, primary, Canvas::Center, true);
}

// Keep the native edit's selection, scroll offset and caret, including on Ctrl+A.
void drawSelection(HDC dc, HWND h, RECT rect) {
    DWORD first, last;
    SendMessage(h, EM_GETSEL, reinterpret_cast<WPARAM>(&first), reinterpret_cast<LPARAM>(&last));
    wstring text(GetWindowTextLengthW(h) + 1, L'\0');
    text.resize(GetWindowTextW(h, text.data(), int(text.size())));
    auto font = SelectObject(dc, ui->font);
    LRESULT origin = SendMessage(h, EM_POSFROMCHAR, 0, 0);
    int x = GET_X_LPARAM(origin), y = GET_Y_LPARAM(origin);
    auto position = [&](DWORD i) {
        SIZE extent{};
        GetTextExtentPoint32W(dc, text.data(), i, &extent);
        return x + extent.cx;
    };
    auto write = [&](DWORD bg, DWORD fg) {
        SetBkColor(dc, surface(bg).ToCOLORREF());
        SetTextColor(dc, color(fg).ToCOLORREF());
        ExtTextOutW(dc, x, y, ETO_OPAQUE | ETO_CLIPPED, &rect, text.data(), UINT(text.size()), nullptr);
    };
    write(field, ink);
    rect.left = position(first);
    rect.right = position(last);
    write(0xF3DDD3, ink);
    SelectObject(dc, font);
}

void paint(HWND h, Role role, HDC target) {
    RECT rect;
    GetClientRect(h, &rect);
    int w = rect.right, height = rect.bottom;
    if (w <= 0 || height <= 0) return;
    HDC dc = CreateCompatibleDC(target);
    HBITMAP bitmap = CreateCompatibleBitmap(target, w, height);
    auto previous = SelectObject(dc, bitmap);
    if (role == Role::Edit) {
        drawSelection(dc, h, rect);
    } else {
        Canvas c(dc);
        if (role == Role::Shell) drawShell(c);
        else if (role == Role::Page) drawPage(c);
        else if (role == Role::Choice) drawChoice(c, h, w / ui->scale, height / ui->scale);
        else drawButton(c, h, w / ui->scale, height / ui->scale);
    }
    BitBlt(target, 0, 0, w, height, dc, 0, 0, SRCCOPY);
    SelectObject(dc, previous);
    DeleteObject(bitmap);
    DeleteDC(dc);
}

LRESULT CALLBACK subclass(HWND, UINT, WPARAM, LPARAM, UINT_PTR, DWORD_PTR);

void attach(HWND h, Role role) {
    if (!h) return;
    DWORD_PTR current;
    if (GetWindowSubclass(h, subclass, hookId, &current)) return;
    if (role == Role::Choice || role == Role::Button || role == Role::Edit)
        SetWindowTheme(h, L"", L"");
    SetWindowSubclass(h, subclass, hookId, static_cast<DWORD_PTR>(role));
    ui->hooks.push_back(h);
}

void hide(HWND h, Role role = Role::Hidden) {
    if (!h) return;
    attach(h, role);
    ShowWindow(h, SW_HIDE);
}

void place(HWND h, int x, int y, int w, int height) {
    if (!h) return;
    auto& u = *ui;
    SetWindowPos(h, nullptr, u.px(x), u.px(y), u.px(x + w) - u.px(x), u.px(y + height) - u.px(y),
                 SWP_NOZORDER | SWP_NOACTIVATE);
}

void nativeField(HWND h) {
    SetWindowLong(h, GWL_STYLE, GetWindowLong(h, GWL_STYLE) & ~WS_BORDER);
    SetWindowLong(h, GWL_EXSTYLE, GetWindowLong(h, GWL_EXSTYLE) & ~WS_EX_CLIENTEDGE);
    SetWindowPos(h, nullptr, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_FRAMECHANGED | SWP_NOACTIVATE | SWP_NOZORDER);
    SendMessage(h, WM_SETFONT, reinterpret_cast<WPARAM>(ui->font), TRUE);
}

void refreshProgress() {
    auto& u = *ui;
    HWND bar = u.inner(1004);
    PBRANGE range{};
    SendMessage(bar, PBM_GETRANGE, 0, reinterpret_cast<LPARAM>(&range));
    int pos = int(SendMessage(bar, PBM_GETPOS, 0, 0));
    int percent = std::clamp(MulDiv(pos - range.iLow, 100, max(1, range.iHigh - range.iLow)), 0, 100);
    wstring status = label(u.inner(1006));
    if (u.percent != percent || u.status != status) {
        u.percent = percent;
        u.status = status;
        InvalidateRect(u.page, nullptr, FALSE);
    }
    wstring title = label(u.outer(1037)), subtitle = label(u.outer(1038));
    if (title != u.title || subtitle != u.subtitle) {
        u.title = title;
        u.subtitle = subtitle;
        InvalidateRect(u.root, nullptr, FALSE);
    }
}

void layout() {
    auto& u = *ui;
    for (int id : trim) hide(u.outer(id));
    for (int id : {1018, 1044}) place(u.outer(id), 246, 144, 444, 260);
    place(u.outer(minimizeId), 632, 0, 44, 38);
    place(u.outer(closeId), 676, 0, 44, 38);
    place(u.outer(3), 382, 435, 96, 34);
    place(u.outer(IDOK), 488, 435, 96, 34);
    place(u.outer(IDCANCEL), 594, 435, 96, 34);
    if (!u.page) return;
    place(u.page, 246, 144, 444, 260);
    if (u.kind == L"maintenance" || u.kind == L"mode") {
        place(u.first, 0, 76, 444, 74);
        place(u.second, 0, 162, 444, 74);
    } else if (u.kind == L"directory") {
        nativeField(u.inner(1019));
        place(u.inner(1019), 30, 62, 291, 20);
        place(u.inner(1001), 341, 55, 83, 34);
    } else if (u.kind == L"progress") {
        HWND log = u.inner(1016);
        nativeField(log);
        ListView_SetBkColor(log, surface(logBg).ToCOLORREF());
        ListView_SetTextBkColor(log, surface(logBg).ToCOLORREF());
        ListView_SetTextColor(log, color(0x26221F).ToCOLORREF());
        place(u.inner(1006), 20, 13, 404, 27);
        place(u.inner(1004), 20, 49, 404, 8);
        place(u.inner(1027), 30, 85, 152, 32);
        place(log, 30, 84, 384, 148);
        ListView_SetColumnWidth(log, 0, u.px(360));
    } else if (u.kind == L"finish") {
        place(u.first, 20, 89, 404, 62);
        place(u.second, 20, 163, 404, 62);
    } else if (u.kind == L"confirm") {
        place(u.first, 0, 174, 444, 86);
    } else if (u.kind == L"license") {
        place(u.inner(1040), 14, 9, 416, 35);
        place(u.inner(1000), 14, 48, 416, 144);
        place(u.inner(1006), 14, 198, 416, 54);
    } else if (u.kind == L"menu") {
        place(u.inner(1002), 18, 66, 408, 26);
        place(u.inner(1004), 18, 102, 408, 140);
    }
}

void updateColors() {
    HIGHCONTRASTW hc{sizeof(hc)};
    SystemParametersInfoW(SPI_GETHIGHCONTRAST, sizeof(hc), &hc, 0);
    ui->contrast = (hc.dwFlags & HCF_HIGHCONTRASTON) != 0;
    DeleteObject(ui->editBrush);
    ui->editBrush = CreateSolidBrush(surface(field).ToCOLORREF());
}

void resize(UINT dpi, RECT* suggested = nullptr) {
    auto& u = *ui;
    HMONITOR monitor = suggested ? MonitorFromRect(suggested, MONITOR_DEFAULTTONEAREST)
                                 : MonitorFromWindow(u.root, MONITOR_DEFAULTTONEAREST);
    MONITORINFO info{sizeof(info)};
    GetMonitorInfoW(monitor, &info);
    RECT area = info.rcWork;
    int w = area.right - area.left, h = area.bottom - area.top;
    u.scale = min({dpi / 96.f, w / 720.f, h / 480.f});
    int x = suggested ? suggested->left : area.left + (w - u.px(720)) / 2;
    int y = suggested ? suggested->top : area.top + (h - u.px(480)) / 2;
    SetWindowPos(u.root, nullptr, std::clamp<int>(x, area.left, area.right - u.px(720)),
                 std::clamp<int>(y, area.top, area.bottom - u.px(480)), u.px(720), u.px(480),
                 SWP_FRAMECHANGED | SWP_NOZORDER | SWP_NOACTIVATE);
    HFONT old = u.font;
    u.font = CreateFontW(-u.px(13), 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS,
                         CLIP_DEFAULT_PRECIS, ANTIALIASED_QUALITY, DEFAULT_PITCH, L"Microsoft YaHei UI");
    layout();
    DeleteObject(old);
    RedrawWindow(u.root, nullptr, nullptr, RDW_INVALIDATE | RDW_ALLCHILDREN);
}

LRESULT CALLBACK subclass(HWND h, UINT msg, WPARAM wp, LPARAM lp, UINT_PTR id, DWORD_PTR data) {
    CallbackRef ref;
    auto& u = *ref.owner;
    Role role = static_cast<Role>(data);
    if (msg == WM_NCDESTROY) {
        RemoveWindowSubclass(h, subclass, id);
        u.hooks.erase(std::remove(u.hooks.begin(), u.hooks.end(), h), u.hooks.end());
        if (u.hot == h) u.hot = nullptr;
        if (u.page == h) {
            KillTimer(h, hookId);
            u.page = nullptr;
        }
        return DefSubclassProc(h, msg, wp, lp);
    }
    if (role == Role::Hidden || role == Role::Space) {
        if (msg == WM_WINDOWPOSCHANGING)
            reinterpret_cast<WINDOWPOS*>(lp)->flags &= ~SWP_SHOWWINDOW;
        if (msg == WM_SETTEXT && role == Role::Space)
            InvalidateRect(GetParent(h), nullptr, FALSE);
        return DefSubclassProc(h, msg, wp, lp);
    }
    if (role == Role::Edit) {
        if (msg == WM_SETFOCUS || msg == WM_KILLFOCUS)
            InvalidateRect(GetParent(h), nullptr, FALSE);
        if (msg == EM_SETSEL || msg == WM_SETFOCUS || msg == WM_KEYDOWN || msg == WM_CHAR ||
            msg == WM_LBUTTONUP || (msg == WM_MOUSEMOVE && (wp & MK_LBUTTON)))
            InvalidateRect(h, nullptr, FALSE);
        if (u.contrast || GetFocus() != h || (msg != WM_PAINT && msg != WM_PRINTCLIENT && msg != WM_PRINT))
            return DefSubclassProc(h, msg, wp, lp);
        LRESULT range = SendMessage(h, EM_GETSEL, 0, 0);
        if (LOWORD(range) == HIWORD(range)) return DefSubclassProc(h, msg, wp, lp);
    }
    if (role == Role::Shell) {
        switch (msg) {
        case WM_NCCALCSIZE:
        case WM_NCPAINT: return 0;
        case WM_NCACTIVATE: return TRUE;
        case WM_NCHITTEST: {
            POINT pt{GET_X_LPARAM(lp), GET_Y_LPARAM(lp)};
            ScreenToClient(h, &pt);
            return pt.y < u.px(38) && pt.x < u.px(632) ? HTCAPTION : HTCLIENT;
        }
        case WM_DPICHANGED:
            resize(HIWORD(wp), reinterpret_cast<RECT*>(lp));
            return 0;
        case WM_SETTINGCHANGE:
        case WM_SYSCOLORCHANGE:
            updateColors();
            layout();
            RedrawWindow(h, nullptr, nullptr, RDW_INVALIDATE | RDW_ALLCHILDREN);
            break;
        case WM_COMMAND:
            if (LOWORD(wp) == minimizeId && HIWORD(wp) == BN_CLICKED) {
                ShowWindow(h, SW_MINIMIZE);
                return 0;
            }
            if (LOWORD(wp) != closeId || HIWORD(wp) != BN_CLICKED) break;
            [[fallthrough]];
        case WM_SYSCOMMAND:
            if (msg == WM_SYSCOMMAND && (wp & 0xfff0) != SC_CLOSE) break;
            // NSIS also sends WM_CLOSE internally to finish its own page loop.
            if (IsWindowEnabled(u.outer(IDCANCEL))) SendMessage(u.outer(IDCANCEL), BM_CLICK, 0, 0);
            return 0;
        }
    } else if (role == Role::Page) {
        if (msg == WM_TIMER && wp == hookId && u.kind == L"progress") {
            refreshProgress();
            return 0;
        }
        if (msg == WM_CTLCOLOREDIT && u.kind == L"directory") {
            HDC dc = reinterpret_cast<HDC>(wp);
            SetTextColor(dc, color(ink).ToCOLORREF());
            SetBkColor(dc, surface(field).ToCOLORREF());
            return reinterpret_cast<LRESULT>(u.editBrush);
        }
    } else {
        if (msg == WM_MOUSEMOVE && h != u.hot) {
            TRACKMOUSEEVENT tracking{sizeof(tracking), TME_LEAVE, h, 0};
            TrackMouseEvent(&tracking);
            u.hot = h;
            InvalidateRect(h, nullptr, FALSE);
        }
        if (msg == WM_MOUSELEAVE && u.hot == h) {
            u.hot = nullptr;
            InvalidateRect(h, nullptr, FALSE);
        }
        if (msg == WM_ENABLE && h == u.outer(IDCANCEL))
            EnableWindow(u.outer(closeId), BOOL(wp));
        switch (msg) {
        case BM_SETCHECK: case BM_SETSTATE: case BM_SETSTYLE: case WM_ENABLE: case WM_SETTEXT:
        case WM_SETFOCUS: case WM_KILLFOCUS: case WM_UPDATEUISTATE:
            InvalidateRect(h, nullptr, FALSE);
            break;
        case WM_PRINT:
            paint(h, role, reinterpret_cast<HDC>(wp));
            return 0;
        }
    }
    if (msg == WM_ERASEBKGND) return 1;
    if (msg == WM_PRINTCLIENT || msg == WM_PAINT) {
        PAINTSTRUCT ps{};
        HDC dc = wp ? reinterpret_cast<HDC>(wp) : BeginPaint(h, &ps);
        paint(h, role, dc);
        if (!wp) EndPaint(h, &ps);
        return 0;
    }
    return DefSubclassProc(h, msg, wp, lp);
}

UINT_PTR __cdecl PluginCallback(NSPIM event) {
    if ((event == NSPIM_GUIUNLOAD || event == NSPIM_UNLOAD) && ui) {
        if (ui->page) KillTimer(ui->page, hookId);
        for (HWND h : ui->hooks) RemoveWindowSubclass(h, subclass, hookId);
        ui->release();
        ui = nullptr;
    }
    return 0;
}
} // namespace

BOOL WINAPI DllMain(HINSTANCE dll, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) instance = dll;
    return TRUE;
}

extern "C" __declspec(dllexport) void Init(HWND parent, int, wchar_t*, stack_t** stack, extra_parameters* extra) {
    Args args{stack};
    auto model = std::make_unique<Workbench>();
    auto& u = *model;
    u.root = parent;
    u.uninstall = args.pop() == L"uninstall";
    wstring image = args.pop();
    u.product = args.pop();
    u.version = args.pop();
    u.purpose = args.pop();
    u.caption = args.pop();
    for (int i = 0; i < (u.uninstall ? 2 : 4); ++i) u.steps[i] = args.pop();
    if (ui || extra->RegisterPluginCallback(instance, PluginCallback) < 0) return;
    GdiplusStartupInput input;
    if (GdiplusStartup(&u.token, &input, nullptr) != Ok) return;
    ui = model.release();
    u.icon.reset(Bitmap::FromFile(image.c_str()));
    updateColors();
    attach(parent, Role::Shell);
    LONG style = GetWindowLong(parent, GWL_STYLE);
    SetWindowLong(parent, GWL_STYLE, (style & ~(WS_THICKFRAME | WS_MAXIMIZEBOX)) |
                  WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN);
    DWORD corners = 2;
    DwmSetWindowAttribute(parent, 33, &corners, sizeof(corners));
    for (int id : {minimizeId, closeId}) {
        wchar_t title[80]{};
        GetMenuStringW(GetSystemMenu(parent, FALSE), id == closeId ? SC_CLOSE : SC_MINIMIZE,
                       title, _countof(title), MF_BYCOMMAND);
        wstring name(title, wcscspn(title, L"(\t"));
        name.erase(std::remove(name.begin(), name.end(), L'&'), name.end());
        HWND h = CreateWindowExW(0, L"BUTTON", name.c_str(), WS_CHILD | WS_VISIBLE | BS_PUSHBUTTON,
                                 0, 0, 0, 0, parent, reinterpret_cast<HMENU>(id), instance, nullptr);
        attach(h, Role::Button);
    }
    for (int id : {IDOK, IDCANCEL, 3}) attach(u.outer(id), Role::Button);
    EnableWindow(u.outer(closeId), IsWindowEnabled(u.outer(IDCANCEL)));
    resize(GetDpiForWindow(parent));
}

extern "C" __declspec(dllexport) void BindPage(HWND, int, wchar_t*, stack_t** stack, extra_parameters*) {
    Args args{stack};
    wstring kind = args.pop();
    HWND page = args.handle();
    if (!ui) {
        int count = kind == L"maintenance" ? 6 : kind == L"mode" ? 3 : kind == L"directory" ? 2 :
                    kind == L"confirm" ? 4 : kind == L"welcome" || kind == L"finish" ? 5 : 0;
        while (count--) args.pop();
        return;
    }
    auto& u = *ui;
    if (u.page) KillTimer(u.page, hookId);
    u.kind = kind;
    u.page = page;
    u.first = u.second = nullptr;
    u.step = kind == L"welcome" || kind == L"confirm" ? 1 : kind == L"finish" ? 4 :
             kind == L"progress" && !u.uninstall ? 3 : 2;
    u.title = label(u.outer(1037));
    u.subtitle = label(u.outer(1038));
    attach(page, Role::Page);
    SetWindowLong(page, GWL_STYLE, GetWindowLong(page, GWL_STYLE) | WS_CLIPCHILDREN);
    if (kind == L"welcome" || kind == L"finish") {
        u.title = args.pop();
        u.subtitle = args.pop();
        u.body = args.pop();
        if (kind == L"finish") {
            u.first = args.handle();
            u.second = args.handle();
        } else {
            u.info = args.pop();
            u.hint = args.pop();
        }
        for (HWND h = GetWindow(page, GW_CHILD); h; h = GetWindow(h, GW_HWNDNEXT)) {
            wchar_t name[32]{};
            GetClassNameW(h, name, _countof(name));
            if (!_wcsicmp(name, L"Static")) hide(h);
        }
    } else if (kind == L"maintenance" || kind == L"mode") {
        HWND description = args.handle();
        u.body = label(description);
        hide(description);
        u.first = args.handle();
        u.second = args.handle();
        if (kind == L"maintenance") {
            u.info = args.pop();
            u.hint = args.pop();
            u.badge = args.pop();
        }
    } else if (kind == L"directory") {
        u.body = args.pop();
        u.info = args.pop();
        for (int id : {1006, 1020, 1008}) hide(u.inner(id));
        for (int id : {1023, 1024}) hide(u.inner(id), Role::Space);
        attach(u.inner(1019), Role::Edit);
        attach(u.inner(1001), Role::Button);
        PostMessage(u.inner(1019), EM_SETSEL, 0, 0);
        PostMessage(u.inner(1019), EM_SCROLLCARET, 0, 0);
    } else if (kind == L"progress") {
        hide(u.inner(1004));
        hide(u.inner(1006));
        attach(u.inner(1027), Role::Button);
        u.percent = -1;
        refreshProgress();
        SetTimer(page, hookId, 80, nullptr);
    } else if (kind == L"confirm") {
        u.first = args.handle();
        u.body = args.pop();
        u.info = args.pop();
        u.hint = args.pop();
        for (int id : {1000, 1006, 1029}) hide(u.inner(id));
        if (u.first) {
            EnableWindow(u.first, TRUE);
            ShowWindow(u.first, SW_SHOWNA);
        }
    }
    attach(u.first, Role::Choice);
    attach(u.second, Role::Choice);
    layout();
    RedrawWindow(u.root, nullptr, nullptr, RDW_INVALIDATE | RDW_ALLCHILDREN);
}
