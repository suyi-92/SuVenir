#define NOMINMAX
#include <windows.h>
#include <windowsx.h>
#include <commctrl.h>
#include <dwmapi.h>
#include <uxtheme.h>
#include <algorithm>
#include <cmath>
#include <map>
#include <memory>
#include <string>
#include <tuple>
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
constexpr UINT checkPage = WM_APP + 1;
constexpr int minimizeId = 6101, closeId = 6102;
constexpr int trim[] = {1034, 1035, 1036, 1037, 1038, 1039, 1045, 1046, 1028, 1256};
enum class Role { Shell, Page, Button, Choice, Edit, Log, Hidden, Space };
constexpr wchar_t shieldClass[] = L"SuKit.PaintShield";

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

struct Buffer {
    HDC dc{};
    HBITMAP bitmap{};
    HGDIOBJ previous{};
    DWORD* bits{};
    int width{}, height{};
    bool ensure(HDC target, int w, int h) {
        if (width == w && height == h) return true;
        if (!dc) dc = CreateCompatibleDC(target);
        if (!dc) return false;
        BITMAPINFO info{};
        info.bmiHeader = {sizeof(BITMAPINFOHEADER), w, -h, 1, 32, BI_RGB};
        void* pixels{};
        auto next = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &pixels, nullptr, 0);
        if (!next) return false;
        auto old = SelectObject(dc, next);
        if (!old || old == HGDI_ERROR) {
            DeleteObject(next);
            return false;
        }
        if (!previous) previous = old;
        if (bitmap) DeleteObject(bitmap);
        bitmap = next;
        bits = static_cast<DWORD*>(pixels);
        width = w;
        height = h;
        return true;
    }
    ~Buffer() {
        if (previous) SelectObject(dc, previous);
        if (bitmap) DeleteObject(bitmap);
        if (dc) DeleteDC(dc);
    }
};

struct Fonts {
    using Key = std::tuple<int, int, bool, BYTE>;
    std::map<Key, HFONT> handles;
    BYTE quality = DEFAULT_QUALITY;
    float scale{};
    HFONT get(int height, bool bold, bool mono) const {
        auto it = handles.find({height, bold ? FW_BOLD : FW_NORMAL, mono, quality});
        return it == handles.end() ? static_cast<HFONT>(GetStockObject(DEFAULT_GUI_FONT)) : it->second;
    }
    bool build(float scale) {
        BOOL smoothing{};
        UINT type{};
        if (SystemParametersInfoW(SPI_GETFONTSMOOTHING, 0, &smoothing, 0)) {
            if (!smoothing) quality = NONANTIALIASED_QUALITY;
            else if (SystemParametersInfoW(SPI_GETFONTSMOOTHINGTYPE, 0, &type, 0) &&
                     type == FE_FONTSMOOTHINGCLEARTYPE) quality = CLEARTYPE_QUALITY;
        }
        auto add = [&](float size, int weight, bool mono = false) {
            int height = int(std::round(size * scale));
            auto& h = handles[{height, weight, mono, quality}];
            if (!h) h = CreateFontW(-height, 0, 0, 0, weight, FALSE, FALSE, FALSE, DEFAULT_CHARSET,
                                    OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, quality, DEFAULT_PITCH,
                                    mono ? L"Consolas" : L"Microsoft YaHei UI");
            return h != nullptr;
        };
        for (float n : {11.5f, 12.f, 12.5f, 13.f}) if (!add(n, FW_NORMAL)) return false;
        for (float n : {11.f, 12.f, 12.5f, 13.f, 13.5f, 14.f, 16.f, 19.f, 20.f})
            if (!add(n, FW_BOLD)) return false;
        return add(14, FW_BOLD, true);
    }
    ~Fonts() {
        for (auto& item : handles) if (item.second) DeleteObject(item.second);
    }
};

struct Workbench {
    ULONG_PTR token{};
    unsigned references = 1;
    HWND root{}, page{}, outgoing{}, hot{}, first{}, second{};
    POINT hit{};
    std::vector<HWND> hooks;
    std::unique_ptr<Bitmap> icon, iconTitle, iconHero;
    std::map<HWND, Buffer> buffers;
    Fonts fonts;
    HFONT font = static_cast<HFONT>(GetStockObject(DEFAULT_GUI_FONT));
    HBRUSH editBrush{};
    float scale = 1;
    bool uninstall{}, contrast{}, dwmBorder{}, pending{}, printingEdit{}, caret{};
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
        DeleteObject(editBrush);
        iconTitle.reset();
        iconHero.reset();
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
    enum Align { Left, Center, Right, Wrap, Path };
    int text(const wstring& s, float x, float y, float w, float h, float size, Color c,
             bool bold = false, Align align = Left, bool mnemonic = false, bool mono = false,
             bool measure = false) {
        auto& u = *ui;
        RECT rect{u.px(x), u.px(y), u.px(x + w), u.px(y + h)};
        UINT flags = align == Wrap ? DT_WORDBREAK | DT_EDITCONTROL :
                     DT_SINGLELINE | DT_VCENTER | (align == Path ? DT_PATH_ELLIPSIS : DT_END_ELLIPSIS);
        if (align == Center) flags |= DT_CENTER;
        if (align == Right) flags |= DT_RIGHT;
        if (!mnemonic) flags |= DT_NOPREFIX;
        else if (SendMessage(u.root, WM_QUERYUISTATE, 0, 0) & UISF_HIDEACCEL) flags |= DT_HIDEPREFIX;
        if (measure) flags = (flags & ~(DT_END_ELLIPSIS | DT_VCENTER)) | DT_CALCRECT;
        HDC dc = g.GetHDC();
        if (!dc) return 0;
        int saved = SaveDC(dc);
        SelectObject(dc, u.fonts.get(u.px(size), bold, mono));
        SetBkMode(dc, TRANSPARENT);
        SetTextColor(dc, c.ToCOLORREF());
        DrawTextW(dc, s.c_str(), int(s.size()), &rect, flags);
        RestoreDC(dc, saved);
        g.ReleaseHDC(dc);
        return rect.right - rect.left;
    }
    void tagged(const wstring& title, const wstring& tag, float x, float y, float right, float height,
                float size, Color fg, Color bg, Color tagFg, bool mnemonic = false) {
        auto& u = *ui;
        float width = right - x;
        if (!tag.empty()) {
            int tagWidth = min(u.px(width / 2), text(tag, 0, 0, 0, 0, 11, tagFg, true, Left, false, false, true) + u.px(16));
            int titleWidth = text(title, 0, 0, 0, 0, size, fg, true, Left, mnemonic, false, true);
            int left = min(u.px(right) - tagWidth, u.px(x) + titleWidth + u.px(10));
            width = (left - u.px(10) - u.px(x)) / u.scale;
            float tx = left / u.scale, ty = y + (height - 20) / 2, tw = tagWidth / u.scale;
            box(tx, ty, tw, 20, 10, bg);
            text(tag, tx, ty, tw, 20, 11, tagFg, true, Center);
        }
        text(title, x, y, width, height, size, fg, true, Left, mnemonic);
    }
    void logo(Bitmap* image, int x, int y, int size) {
        if (!image) {
            box(x, y, size, size, size / 4.f, mark());
            text(ui->product.substr(0, 1), x, y, size, size, size > 24 ? 20 : 13,
                 color(0xFFFFFF, COLOR_HIGHLIGHTTEXT), true, Center);
            return;
        }
        auto state = g.Save();
        g.ResetTransform();
        g.SetSmoothingMode(SmoothingModeNone);
        g.SetInterpolationMode(InterpolationModeNearestNeighbor);
        int n = ui->px(size);
        g.DrawImage(image, Rect(ui->px(x), ui->px(y), n, n), 0, 0, n, n, UnitPixel);
        g.Restore(state);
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
    c.logo(u.iconTitle.get(), 15, 7, 24);
    c.tagged(u.caption, u.version, 46, 0, 624, 38, 12.5f, color(ink), surface(0xE3DCD0), color(muted));

    c.logo(u.iconHero.get(), 20, 58, 60);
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

    if (u.dwmBorder) return;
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
        c.text(u.hint, 31, 101, 382, 37, 12.5f, color(ink), false, Canvas::Path);
    }
}

void drawChoice(Canvas& c, HWND h, float w, float height) {
    auto& u = *ui;
    bool checked = SendMessage(h, BM_GETCHECK, 0, 0) == BST_CHECKED;
    bool enabled = IsWindowEnabled(h);
    bool hot = enabled && h == u.hot, focused = keyboardFocus(h);
    bool pushed = enabled && (SendMessage(h, BM_GETSTATE, 0, 0) & BST_PUSHED);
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
    if (checked && hot) bg = surface(remove ? 0xFBDDDC : 0xF4E2D6);
    if (pushed) bg = surface(remove ? 0xF6CECA : checked ? 0xECD3C5 : 0xEDE7DB);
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
        c.tagged(label(h), h == u.second ? u.badge : L"", 49, 11, w - 15, 24, 13.5f,
                 fg, surface(0xF3DDD3), color(0xA84B2C), true);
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
        if (ui->dwmBorder) return;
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
    bool isDefault = enabled && !primary && (GetWindowLong(h, GWL_STYLE) & BS_TYPEMASK) == BS_DEFPUSHBUTTON;
    c.box(0, 0, w, height, 9, bg, isDefault ? mark() : line, weight(isDefault ? 2.f : 1.f));
    if (focus) {
        c.box(0, 0, w, height, 9, Color(0u), mark(warn ? danger : accent), weight(2.f));
        if (primary) c.box(2, 2, w - 4, height - 4, 7, Color(0u), color(0xFFFDF9, COLOR_HIGHLIGHTTEXT), weight(1.5f));
    }
    c.text(label(h), 4, 0, w - 8, height, 13, fg, primary, Canvas::Center, true);
}

void warmSelection(Buffer& b, COLORREF bg, COLORREF fg) {
    int start[] = {GetRValue(bg), GetGValue(bg), GetBValue(bg)};
    int delta[] = {GetRValue(fg) - start[0], GetGValue(fg) - start[1], GetBValue(fg) - start[2]};
    int best = 0;
    for (int i : {1, 2}) if (std::abs(delta[i]) > std::abs(delta[best])) best = i;
    if (std::abs(delta[best]) < 32) return;
    DWORD highlight = RGB(GetBValue(bg), GetGValue(bg), GetRValue(bg));
    GdiFlush();
    // Solid background pixels identify selected columns even for disjoint bidi runs.
    for (int x = 0; x < b.width; ++x) {
        int top = 0, bottom = b.height - 1;
        while (top <= bottom && (b.bits[top * b.width + x] & 0xffffff) != highlight) ++top;
        while (bottom >= top && (b.bits[bottom * b.width + x] & 0xffffff) != highlight) --bottom;
        for (int y = top; y <= bottom; ++y) {
            DWORD& p = b.bits[y * b.width + x];
            int value[] = {GetBValue(p), GetGValue(p), GetRValue(p)};
            auto blend = [&](int i, int base, int text) {
                // A shared channel (e.g. blue on white) has no independent coverage.
                int j = std::abs(delta[i]) >= 32 ? i : best;
                float t = std::clamp((value[j] - start[j]) / float(delta[j]), 0.f, 1.f);
                return int(std::round(base + t * (text - base)));
            };
            p = RGB(blend(2, 0xB8, 0x17), blend(1, 0xC8, 0x19), blend(0, 0xEC, 0x1C));
        }
    }
}

void drawEdit(HDC dc, HWND h, RECT rect, Buffer* buffer) {
    auto& u = *ui;
    FillRect(dc, &rect, u.editBrush);
    u.printingEdit = true;
    SendMessage(h, WM_PRINTCLIENT, reinterpret_cast<WPARAM>(dc), PRF_CLIENT);
    u.printingEdit = false;
    if (GetFocus() != h) return;
    DWORD first{}, last{};
    SendMessage(h, EM_GETSEL, reinterpret_cast<WPARAM>(&first), reinterpret_cast<LPARAM>(&last));
    if (first != last) {
        if (buffer && !u.contrast)
            warmSelection(*buffer, GetSysColor(COLOR_HIGHLIGHT), GetSysColor(COLOR_HIGHLIGHTTEXT));
    } else if (u.caret) {
        POINT pt{};
        if (!GetCaretPos(&pt)) return;
        int width = max(1, u.px(1.5f));
        int x = std::clamp<int>(pt.x, 0, max(0L, rect.right - width));
        RECT bar{x, pt.y, x + width, pt.y + rect.bottom - 2};
        SetDCBrushColor(dc, color(ink).ToCOLORREF());
        FillRect(dc, &bar, static_cast<HBRUSH>(GetStockObject(DC_BRUSH)));
    }
}

bool deferred(HWND h) {
    auto& u = *ui;
    return u.pending && (h == u.root || GetParent(h) == u.root ||
                         (u.outgoing && GetParent(h) == u.outgoing));
}

bool paint(HWND h, Role role, HDC target) {
    RECT rect{};
    GetClientRect(h, &rect);
    int w = rect.right, height = rect.bottom;
    if (!target || w <= 0 || height <= 0) return false;
    auto& b = ui->buffers[h];
    auto draw = [&](HDC dc, Buffer* buffer) {
        if (role == Role::Edit) return drawEdit(dc, h, rect, buffer);
        Canvas c(dc);
        if (role == Role::Shell) drawShell(c);
        else if (role == Role::Page) drawPage(c);
        else if (role == Role::Choice) drawChoice(c, h, w / ui->scale, height / ui->scale);
        else drawButton(c, h, w / ui->scale, height / ui->scale);
    };
    if (deferred(h) && b.dc && b.width > 0 && b.height > 0) {
        if (b.width == w && b.height == height)
            return BitBlt(target, 0, 0, w, height, b.dc, 0, 0, SRCCOPY) != FALSE;
        int mode = SetStretchBltMode(target, HALFTONE);
        SetBrushOrgEx(target, 0, 0, nullptr);
        BOOL ok = StretchBlt(target, 0, 0, w, height, b.dc, 0, 0, b.width, b.height, SRCCOPY);
        SetStretchBltMode(target, mode);
        return ok != FALSE;
    }
    if (b.ensure(target, w, height)) {
        draw(b.dc, &b);
        if (BitBlt(target, 0, 0, w, height, b.dc, 0, 0, SRCCOPY)) return true;
    }
    draw(target, nullptr);
    return false;
}

HWND shield(HWND h) { return FindWindowExW(h, nullptr, shieldClass, nullptr); }

void invalidate(HWND h) {
    if (!h) return;
    InvalidateRect(h, nullptr, FALSE);
    if (HWND child = shield(h)) InvalidateRect(child, nullptr, FALSE);
}

void setHot(HWND h) {
    if (ui->hot == h) return;
    invalidate(ui->hot);
    ui->hot = h;
    invalidate(h);
    POINT cursor{};
    if (h && GetCursorPos(&cursor)) {
        TRACKMOUSEEVENT tracking{sizeof(tracking), TME_LEAVE, h, 0};
        TrackMouseEvent(&tracking);
    }
}

LRESULT CALLBACK shieldProc(HWND h, UINT msg, WPARAM wp, LPARAM lp) {
    if (msg == WM_NCHITTEST) return HTTRANSPARENT;
    if (msg == WM_ERASEBKGND) return 1;
    if (ui && (msg == WM_PAINT || msg == WM_PRINT || msg == WM_PRINTCLIENT)) {
        CallbackRef ref;
        HWND parent = GetParent(h);
        Role role = static_cast<Role>(GetWindowLongPtr(h, GWLP_USERDATA));
        PAINTSTRUCT ps{};
        HDC dc = wp ? reinterpret_cast<HDC>(wp) : BeginPaint(h, &ps);
        paint(parent, role, dc);
        if (!wp) EndPaint(h, &ps);
        return 0;
    }
    return DefWindowProcW(h, msg, wp, lp);
}

LRESULT CALLBACK subclass(HWND, UINT, WPARAM, LPARAM, UINT_PTR, DWORD_PTR);

bool attach(HWND h, Role role) {
    if (!h) return false;
    DWORD_PTR current;
    if (GetWindowSubclass(h, subclass, hookId, &current)) return true;
    if (!SetWindowSubclass(h, subclass, hookId, static_cast<DWORD_PTR>(role))) return false;
    if (role == Role::Choice || role == Role::Button || role == Role::Edit) {
        RECT r{};
        GetClientRect(h, &r);
        SetWindowLong(h, GWL_STYLE, GetWindowLong(h, GWL_STYLE) | WS_CLIPCHILDREN);
        HWND child = CreateWindowExW(0, shieldClass, nullptr, WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                                     0, 0, r.right, r.bottom, h, nullptr, instance, nullptr);
        if (!child) {
            RemoveWindowSubclass(h, subclass, hookId);
            return false;
        }
        SetWindowLongPtr(child, GWLP_USERDATA, static_cast<LONG_PTR>(role));
        SetWindowTheme(h, L"", L"");
    }
    ui->hooks.push_back(h);
    return true;
}

void hide(HWND h, Role role = Role::Hidden) {
    if (!h) return;
    attach(h, role);
    ShowWindow(h, SW_HIDE);
}

constexpr UINT moveFlags = SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOREDRAW;
struct Layout {
    HDWP batch;
    struct Move { HWND h; int x, y, w, height; UINT flags; };
    std::vector<Move> moves;
    explicit Layout(int count) : batch(BeginDeferWindowPos(count)) { moves.reserve(count); }
    void move(HWND h, int x, int y, int w, int height, UINT flags = 0) {
        if (!h) return;
        moves.push_back({h, x, y, w, height, moveFlags | flags});
        if (batch) batch = DeferWindowPos(batch, h, nullptr, x, y, w, height, moveFlags | flags);
    }
    void place(HWND h, int x, int y, int w, int height, UINT flags = 0) {
        auto& u = *ui;
        move(h, u.px(x), u.px(y), u.px(x + w) - u.px(x), u.px(y + height) - u.px(y), flags);
    }
    void apply() {
        if (!batch || !EndDeferWindowPos(batch))
            for (const auto& m : moves)
                SetWindowPos(m.h, nullptr, m.x, m.y, m.w, m.height, m.flags);
    }
};

int nativeField(HWND h) {
    SetWindowLong(h, GWL_STYLE, GetWindowLong(h, GWL_STYLE) & ~WS_BORDER);
    SetWindowLong(h, GWL_EXSTYLE, GetWindowLong(h, GWL_EXSTYLE) & ~WS_EX_CLIENTEDGE);
    SendMessage(h, WM_SETFONT, reinterpret_cast<WPARAM>(ui->font), FALSE);
    TEXTMETRICW tm{};
    HDC dc = GetDC(h);
    auto old = SelectObject(dc, ui->font);
    GetTextMetricsW(dc, &tm);
    SelectObject(dc, old);
    ReleaseDC(h, dc);
    return tm.tmHeight;
}

void fitLog(HWND log) {
    RECT r{};
    GetClientRect(log, &r);
    if (r.right > 0 && ListView_GetColumnWidth(log, 0) != r.right)
        ListView_SetColumnWidth(log, 0, r.right);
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
        RECT header{0, 0, u.px(444), u.px(74)};
        InvalidateRect(u.page, &header, FALSE);
    }
    wstring title = label(u.outer(1037)), subtitle = label(u.outer(1038));
    if (title != u.title || subtitle != u.subtitle) {
        u.title = title;
        u.subtitle = subtitle;
        SetWindowTextW(u.page, (title + L" — " + subtitle).c_str());
        InvalidateRect(u.root, nullptr, FALSE);
    }
}

void layout() {
    auto& u = *ui;
    for (int id : trim) hide(u.outer(id));
    Layout outer(8);
    for (int id : {1018, 1044}) outer.place(u.outer(id), 246, 144, 444, 260);
    outer.place(u.outer(minimizeId), 632, 0, 44, 38);
    outer.place(u.outer(closeId), 676, 0, 44, 38);
    outer.place(u.outer(3), 382, 435, 96, 34);
    outer.place(u.outer(IDOK), 488, 435, 96, 34);
    outer.place(u.outer(IDCANCEL), 594, 435, 96, 34);
    outer.place(u.page, 246, 144, 444, 260);
    outer.apply();
    if (!u.page) return;
    Layout inner(4);
    if (u.kind == L"maintenance" || u.kind == L"mode") {
        inner.place(u.first, 0, 76, 444, 74);
        inner.place(u.second, 0, 162, 444, 74);
    } else if (u.kind == L"directory") {
        HWND edit = u.inner(1019);
        int height = nativeField(edit) + 2;
        int top = (u.px(55) + u.px(89) - height) / 2;
        inner.move(edit, u.px(28), top, u.px(323) - u.px(28), height, SWP_FRAMECHANGED);
        inner.place(u.inner(1001), 341, 55, 83, 34);
        SendMessage(edit, EM_SETMARGINS, EC_LEFTMARGIN | EC_RIGHTMARGIN, 0);
    } else if (u.kind == L"progress") {
        HWND log = u.inner(1016);
        nativeField(log);
        constexpr DWORD styles = LVS_EX_DOUBLEBUFFER | LVS_EX_LABELTIP;
        ListView_SetExtendedListViewStyleEx(log, styles, styles);
        ListView_SetBkColor(log, surface(logBg).ToCOLORREF());
        ListView_SetTextBkColor(log, surface(logBg).ToCOLORREF());
        ListView_SetTextColor(log, color(0x26221F).ToCOLORREF());
        inner.place(u.inner(1006), 20, 13, 404, 27);
        inner.place(u.inner(1004), 20, 49, 404, 8);
        inner.place(u.inner(1027), 30, 85, 152, 32);
        inner.place(log, 30, 84, 384, 148, SWP_FRAMECHANGED);
    } else if (u.kind == L"finish") {
        inner.place(u.first, 20, 89, 404, 62);
        inner.place(u.second, 20, 163, 404, 62);
    } else if (u.kind == L"confirm") {
        inner.place(u.first, 0, 174, 444, 86);
    } else if (u.kind == L"license") {
        inner.place(u.inner(1040), 14, 9, 416, 35);
        inner.place(u.inner(1000), 14, 48, 416, 144);
        inner.place(u.inner(1006), 14, 198, 416, 54);
    } else if (u.kind == L"menu") {
        inner.place(u.inner(1002), 18, 66, 408, 26);
        inner.place(u.inner(1004), 18, 102, 408, 140);
    }
    inner.apply();
    if (u.kind == L"progress") fitLog(u.inner(1016));
}

void updateColors() {
    HIGHCONTRASTW hc{sizeof(hc)};
    SystemParametersInfoW(SPI_GETHIGHCONTRAST, sizeof(hc), &hc, 0);
    ui->contrast = (hc.dwFlags & HCF_HIGHCONTRASTON) != 0;
    if (auto brush = CreateSolidBrush(surface(field).ToCOLORREF())) {
        DeleteObject(ui->editBrush);
        ui->editBrush = brush;
    }
    DWORD corners = 2;
    COLORREF borderColor = ui->contrast ? 0xFFFFFFFF : RGB(0xD5, 0xCE, 0xC0);
    ui->dwmBorder = DwmSetWindowAttribute(ui->root, 33, &corners, sizeof(corners)) == S_OK &&
                    DwmSetWindowAttribute(ui->root, 34, &borderColor, sizeof(borderColor)) == S_OK && !ui->contrast;
}

bool downsample(Bitmap* source, Bitmap* target, int from, int to) {
    Rect src(0, 0, from, from), dst(0, 0, to, to);
    BitmapData input{}, output{};
    if (source->LockBits(&src, ImageLockModeRead, PixelFormat32bppPARGB, &input) != Ok) return false;
    if (target->LockBits(&dst, ImageLockModeWrite, PixelFormat32bppPARGB, &output) != Ok) {
        source->UnlockBits(&input);
        return false;
    }
    // Integrate premultiplied pixels on a common integer grid to keep both rims aligned.
    const int area = from * from;
    for (int y = 0; y < to; ++y) {
        auto row = static_cast<BYTE*>(output.Scan0) + y * output.Stride;
        int top = y * from, bottom = top + from;
        for (int x = 0; x < to; ++x) {
            int left = x * from, right = left + from;
            int sum[4]{};
            for (int v = top / to; v * to < bottom; ++v) {
                auto line = static_cast<BYTE*>(input.Scan0) + v * input.Stride;
                int dy = min(bottom, (v + 1) * to) - max(top, v * to);
                for (int i = left / to; i * to < right; ++i) {
                    int dx = min(right, (i + 1) * to) - max(left, i * to);
                    for (int c = 0; c < 4; ++c) sum[c] += line[4 * i + c] * dx * dy;
                }
            }
            for (int c = 0; c < 4; ++c) row[4 * x + c] = BYTE((sum[c] + area / 2) / area);
        }
    }
    source->UnlockBits(&input);
    return target->UnlockBits(&output) == Ok;
}

std::unique_ptr<Bitmap> scaledIcon(Bitmap* source, int size) {
    std::unique_ptr<Bitmap> result;
    if (!source || size <= 0) return result;
    int side = int(source->GetWidth());
    if (side <= 0) return result;
    do {
        int from = side;
        side = from > size ? max(size, (from + 1) / 2) : size;
        auto next = std::make_unique<Bitmap>(side, side, PixelFormat32bppPARGB);
        if (next->GetLastStatus() != Ok || !downsample(source, next.get(), from, side)) return {};
        result = std::move(next);
        source = result.get();
    } while (side > size);
    return result;
}

void beginTransition() {
    auto& u = *ui;
    if (!u.pending) u.outgoing = u.page;
    u.pending = SetTimer(u.root, hookId, 120, nullptr) != 0;
}

void commit() {
    auto& u = *ui;
    KillTimer(u.root, hookId);
    u.pending = false;
    u.outgoing = nullptr;
    RedrawWindow(u.root, nullptr, nullptr, RDW_INVALIDATE | RDW_NOERASE | RDW_ALLCHILDREN | RDW_UPDATENOW);
}

void commitVisiblePage() {
    auto& u = *ui;
    if (u.pending && IsWindowVisible(u.page) && !IsWindowVisible(u.outgoing)) commit();
}

void resize(UINT dpi, RECT* suggested = nullptr, bool settings = false) {
    auto& u = *ui;
    if (!dpi) dpi = GetDpiForWindow(u.root);
    if (!dpi) dpi = 96;
    HMONITOR monitor = suggested ? MonitorFromRect(suggested, MONITOR_DEFAULTTONEAREST)
                                 : MonitorFromWindow(u.root, MONITOR_DEFAULTTONEAREST);
    MONITORINFO info{sizeof(info)};
    RECT area{};
    if (monitor && GetMonitorInfoW(monitor, &info)) area = info.rcWork;
    if (area.right <= area.left || area.bottom <= area.top) {
        if (!SystemParametersInfoW(SPI_GETWORKAREA, 0, &area, 0) ||
            area.right <= area.left || area.bottom <= area.top) {
            area = {0, 0, max(720, MulDiv(720, int(dpi), 96)), max(480, MulDiv(480, int(dpi), 96))};
        }
    }
    int w = area.right - area.left, h = area.bottom - area.top;
    float scale = std::clamp(min({dpi / 96.f, w / 720.f, h / 480.f}), 0.5f, 8.f);
    Fonts next;
    if (scale != u.fonts.scale || settings) {
        u.fonts.scale = 0;
        if (next.build(scale)) {
            u.fonts.scale = scale;
            u.fonts.handles.swap(next.handles);
            u.fonts.quality = next.quality;
            u.font = u.fonts.get(int(std::round(13 * scale)), false, false);
        }
    }
    if (!u.iconTitle || scale != u.scale) {
        u.iconTitle = scaledIcon(u.icon.get(), max(1, int(std::round(24 * scale))));
        u.iconHero = scaledIcon(u.icon.get(), max(1, int(std::round(60 * scale))));
    }
    u.scale = scale;
    int x = suggested ? suggested->left : area.left + (w - u.px(720)) / 2;
    int y = suggested ? suggested->top : area.top + (h - u.px(480)) / 2;
    int clampedX = max<int>(area.left, min<int>(x, area.right - u.px(720)));
    int clampedY = max<int>(area.top, min<int>(y, area.bottom - u.px(480)));
    SetWindowPos(u.root, nullptr, clampedX, clampedY, u.px(720), u.px(480),
                 SWP_FRAMECHANGED | moveFlags);
    layout();
    if (!u.pending) commit();
}

LRESULT logDraw(NMLVCUSTOMDRAW& draw) {
    auto& item = draw.nmcd;
    if (item.dwDrawStage == CDDS_PREPAINT) return CDRF_NOTIFYITEMDRAW;
    if (item.dwDrawStage != CDDS_ITEMPREPAINT) return CDRF_DODEFAULT;
    HWND log = item.hdr.hwndFrom;
    int row = int(item.dwItemSpec);
    if (!ListView_GetItemState(log, row, LVIS_SELECTED | LVIS_FOCUSED)) return CDRF_DODEFAULT;
    RECT r = item.rc;
    wchar_t text[1024]{};
    ListView_GetItemText(log, row, 0, text, _countof(text));
    int saved = SaveDC(item.hdc);
    SetDCBrushColor(item.hdc, RGB(0xE8, 0xE0, 0xD2));
    FillRect(item.hdc, &r, static_cast<HBRUSH>(GetStockObject(DC_BRUSH)));
    SelectObject(item.hdc, ui->font);
    SetTextColor(item.hdc, color(ink).ToCOLORREF());
    SetBkMode(item.hdc, TRANSPARENT);
    r.left += ui->px(2);
    DrawTextW(item.hdc, text, -1, &r, DT_SINGLELINE | DT_VCENTER | DT_END_ELLIPSIS | DT_NOPREFIX);
    RestoreDC(item.hdc, saved);
    return CDRF_SKIPDEFAULT;
}

void resetCaret(HWND h) {
    KillTimer(h, hookId);
    ui->caret = GetFocus() == h;
    UINT interval = GetCaretBlinkTime();
    if (ui->caret && interval && interval != INFINITE) SetTimer(h, hookId, interval, nullptr);
    invalidate(h);
}

LRESULT CALLBACK subclass(HWND h, UINT msg, WPARAM wp, LPARAM lp, UINT_PTR id, DWORD_PTR data) {
    CallbackRef ref;
    auto& u = *ref.owner;
    Role role = static_cast<Role>(data);
    if (msg == WM_NCDESTROY) {
        RemoveWindowSubclass(h, subclass, id);
        u.hooks.erase(std::remove(u.hooks.begin(), u.hooks.end(), h), u.hooks.end());
        u.buffers.erase(h);
        if (u.hot == h) setHot(nullptr);
        if (u.page == h) {
            beginTransition();
            u.page = nullptr;
        }
        if (u.outgoing == h) {
            u.outgoing = nullptr;
            PostMessage(u.root, checkPage, 0, 0);
        }
        if (role == Role::Edit || role == Role::Page || role == Role::Shell) KillTimer(h, hookId);
        return DefSubclassProc(h, msg, wp, lp);
    }
    if (role == Role::Hidden || role == Role::Space) {
        if (msg == WM_WINDOWPOSCHANGING)
            reinterpret_cast<WINDOWPOS*>(lp)->flags &= ~SWP_SHOWWINDOW;
        if (msg == WM_SETTEXT && role == Role::Space)
            InvalidateRect(GetParent(h), nullptr, FALSE);
        LRESULT result = DefSubclassProc(h, msg, wp, lp);
        if (ui && u.kind == L"progress" && u.page == GetParent(h) &&
            ((GetDlgCtrlID(h) == 1006 && msg == WM_SETTEXT) ||
             (GetDlgCtrlID(h) == 1004 && (msg == PBM_SETRANGE || msg == PBM_SETRANGE32 ||
              msg == PBM_SETPOS || msg == PBM_DELTAPOS || msg == PBM_STEPIT))))
            refreshProgress();
        return result;
    }
    if (role == Role::Log) {
        LRESULT result = DefSubclassProc(h, msg, wp, lp);
        if (msg == WM_SIZE || msg == LVM_INSERTITEMW || msg == LVM_INSERTITEMA ||
            msg == LVM_DELETEITEM || msg == LVM_DELETEALLITEMS || msg == LVM_SETITEMCOUNT)
            fitLog(h);
        return result;
    }
    bool control = role == Role::Edit || role == Role::Button || role == Role::Choice;
    if (control && msg == WM_SIZE) {
        if (HWND child = shield(h))
            SetWindowPos(child, nullptr, 0, 0, LOWORD(lp), HIWORD(lp), moveFlags);
        invalidate(h);
    }
    if (role == Role::Edit) {
        if (msg == WM_PRINTCLIENT && u.printingEdit) return DefSubclassProc(h, msg, wp, lp);
        if (msg == WM_TIMER && wp == hookId) {
            u.caret = !u.caret;
            invalidate(h);
            return 0;
        }
        if (msg == WM_SETFOCUS || msg == WM_KILLFOCUS)
            InvalidateRect(GetParent(h), nullptr, FALSE);
        if (msg == WM_SETFOCUS || msg == WM_KILLFOCUS || msg == EM_SETSEL || msg == EM_SCROLLCARET ||
            msg == EM_REPLACESEL || msg == WM_KEYDOWN || msg == WM_CHAR || msg == WM_SETTEXT ||
            msg == WM_CUT || msg == WM_PASTE || msg == WM_CLEAR || msg == WM_UNDO || msg == EM_UNDO ||
            msg == WM_LBUTTONDOWN || msg == WM_LBUTTONUP || msg == WM_LBUTTONDBLCLK ||
            msg == WM_IME_COMPOSITION || msg == WM_IME_ENDCOMPOSITION || msg == WM_HSCROLL ||
            (msg == WM_MOUSEMOVE && (wp & MK_LBUTTON))) {
            LRESULT result = DefSubclassProc(h, msg, wp, lp);
            if (ui && IsWindow(h)) resetCaret(h);
            return result;
        }
    } else if (role == Role::Shell) {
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
        case WM_DISPLAYCHANGE:
        case WM_SETTINGCHANGE:
        case WM_SYSCOLORCHANGE: {
            if (msg != WM_DISPLAYCHANGE) updateColors();
            RECT pos{};
            GetWindowRect(h, &pos);
            resize(GetDpiForWindow(h), &pos, msg == WM_SETTINGCHANGE);
            break;
        }
        case WM_PARENTNOTIFY:
            if (LOWORD(wp) == WM_CREATE || LOWORD(wp) == WM_DESTROY) {
                HWND child = reinterpret_cast<HWND>(lp);
                wchar_t name[16]{};
                if ((LOWORD(wp) == WM_CREATE || child == u.page) &&
                    GetClassNameW(child, name, _countof(name)) && !wcscmp(name, L"#32770"))
                    beginTransition();
            }
            break;
        case WM_SHOWWINDOW:
            if (wp && u.pending) PostMessage(h, checkPage, 0, 0);
            break;
        case checkPage:
            commitVisiblePage();
            return 0;
        case WM_TIMER:
            if (wp == hookId && u.pending) {
                // Recover a cancelled replacement without publishing a hidden incoming page.
                KillTimer(h, hookId);
                if (!u.page || u.page == u.outgoing) commit();
                else commitVisiblePage();
                return 0;
            }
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
        if (h == u.page && ((msg == WM_SHOWWINDOW && !wp) ||
            ((msg == WM_WINDOWPOSCHANGING || msg == WM_WINDOWPOSCHANGED) &&
             (reinterpret_cast<WINDOWPOS*>(lp)->flags & SWP_HIDEWINDOW))))
            beginTransition();
        if (msg == WM_SHOWWINDOW && wp && h == u.page && u.pending)
            PostMessage(u.root, checkPage, 0, 0);
        if (msg == WM_WINDOWPOSCHANGED && u.pending) {
            if (h == u.page && IsWindowVisible(h)) commitVisiblePage();
            else if (h == u.outgoing && !IsWindowVisible(h)) PostMessage(u.root, checkPage, 0, 0);
        }
        if (msg == WM_TIMER && wp == hookId && u.kind == L"progress") {
            refreshProgress();
            return 0;
        }
        if (msg == WM_NOTIFY && !u.contrast && u.kind == L"progress") {
            auto hdr = reinterpret_cast<NMHDR*>(lp);
            if (hdr->code == NM_CUSTOMDRAW && hdr->hwndFrom == u.inner(1016))
                return logDraw(*reinterpret_cast<NMLVCUSTOMDRAW*>(lp));
        }
        if (msg == WM_CTLCOLOREDIT && u.kind == L"directory") {
            HDC dc = reinterpret_cast<HDC>(wp);
            SetTextColor(dc, color(ink).ToCOLORREF());
            SetBkColor(dc, surface(field).ToCOLORREF());
            return reinterpret_cast<LRESULT>(u.editBrush);
        }
        if (u.kind == L"directory" && msg == WM_NCHITTEST) {
            u.hit = {GET_X_LPARAM(lp), GET_Y_LPARAM(lp)};
        }
        if (u.kind == L"directory" && (msg == WM_SETCURSOR || msg == WM_LBUTTONDOWN || msg == WM_LBUTTONDBLCLK)) {
            RECT box{u.px(20), u.px(55), u.px(331), u.px(89)};
            POINT pt{GET_X_LPARAM(lp), GET_Y_LPARAM(lp)};
            if (msg == WM_SETCURSOR) {
                if (!GetCursorPos(&pt)) pt = u.hit;
                ScreenToClient(h, &pt);
            }
            if (PtInRect(&box, pt)) {
                if (msg == WM_SETCURSOR) {
                    SetCursor(LoadCursorW(nullptr, IDC_IBEAM));
                    return TRUE;
                }
                HWND edit = u.inner(1019);
                MapWindowPoints(h, edit, &pt, 1);
                RECT r{};
                GetClientRect(edit, &r);
                int x = std::clamp(pt.x, 0L, max(0L, r.right - 1));
                LRESULT result = SendMessage(edit, msg, wp, MAKELPARAM(x, r.bottom / 2));
                if (msg == WM_LBUTTONDOWN && !(wp & MK_SHIFT) && (pt.x < 0 || pt.x >= r.right)) {
                    int end = pt.x < 0 ? 0 : GetWindowTextLengthW(edit);
                    SendMessage(edit, EM_SETSEL, end, end);
                    SendMessage(edit, EM_SCROLLCARET, 0, 0);
                }
                return result;
            }
        }
    } else {
        if (msg == WM_MOUSEMOVE || msg == WM_LBUTTONDOWN) {
            RECT r{};
            GetClientRect(h, &r);
            POINT pt{GET_X_LPARAM(lp), GET_Y_LPARAM(lp)};
            if (IsWindowEnabled(h) && PtInRect(&r, pt)) setHot(h);
            else if (u.hot == h) setHot(nullptr);
            // Only a captured drag needs the native button's pressed-state tracking.
            if (msg == WM_MOUSEMOVE && GetCapture() != h) return 0;
        }
        if (u.hot == h && (msg == WM_MOUSELEAVE || msg == WM_CAPTURECHANGED || msg == WM_CANCELMODE ||
            (msg == WM_ENABLE && !wp) || (msg == WM_SHOWWINDOW && !wp) ||
            (msg == WM_WINDOWPOSCHANGED && (reinterpret_cast<WINDOWPOS*>(lp)->flags & SWP_HIDEWINDOW))))
            setHot(nullptr);
        if (msg == WM_ENABLE && h == u.outer(IDCANCEL))
            EnableWindow(u.outer(closeId), BOOL(wp));
        if (msg == WM_SETTEXT && lp && label(h) == reinterpret_cast<const wchar_t*>(lp)) return TRUE;
        switch (msg) {
        case WM_ENABLE: case WM_SETTEXT: case WM_UPDATEUISTATE: {
            LRESULT result = DefWindowProcW(h, msg, wp, lp);
            invalidate(h);
            return result;
        }
        case BM_SETCHECK: case BM_SETSTATE: case BM_SETSTYLE:
        case WM_SETFOCUS: case WM_KILLFOCUS: case WM_CANCELMODE: case WM_CAPTURECHANGED:
            invalidate(h);
            break;
        }
    }
    if (msg == WM_ERASEBKGND) return 1;
    if (msg == WM_PRINTCLIENT || (msg == WM_PRINT && control) || msg == WM_PAINT) {
        PAINTSTRUCT ps{};
        HDC dc = wp ? reinterpret_cast<HDC>(wp) : BeginPaint(h, &ps);
        if (wp || !control) paint(h, role, dc);
        if (!wp) EndPaint(h, &ps);
        return 0;
    }
    return DefSubclassProc(h, msg, wp, lp);
}

UINT_PTR __cdecl PluginCallback(NSPIM event) {
    if ((event == NSPIM_GUIUNLOAD || event == NSPIM_UNLOAD) && ui) {
        for (HWND h : ui->hooks) {
            KillTimer(h, hookId);
            RemoveWindowSubclass(h, subclass, hookId);
            if (HWND child = shield(h)) DestroyWindow(child);
        }
        UnregisterClassW(shieldClass, instance);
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
    WNDCLASSW wc{};
    wc.hInstance = instance;
    wc.lpfnWndProc = shieldProc;
    wc.lpszClassName = shieldClass;
    if (!RegisterClassW(&wc)) return;
    ui = model.release();
    u.icon.reset(Bitmap::FromFile(image.c_str()));
    if (!u.icon || u.icon->GetLastStatus() != Ok || !u.icon->GetWidth() || !u.icon->GetHeight())
        u.icon.reset();
    if (!attach(parent, Role::Shell)) {
        PluginCallback(NSPIM_GUIUNLOAD);
        return;
    }
    updateColors();
    LONG style = GetWindowLong(parent, GWL_STYLE);
    SetWindowLong(parent, GWL_STYLE, (style & ~(WS_THICKFRAME | WS_MAXIMIZEBOX)) |
                  WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN);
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
    beginTransition();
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
    setHot(nullptr);
    if (!IsWindowVisible(page)) beginTransition();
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
        attach(u.inner(1016), Role::Log);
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
    SetWindowTextW(page, (u.title + L" — " + u.subtitle).c_str());
    layout();
    if (IsWindowVisible(page) && !IsWindowVisible(u.outgoing)) commit();
    else PostMessage(u.root, checkPage, 0, 0);
}
