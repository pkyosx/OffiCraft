#!/usr/bin/env python3
"""e2e_test/seven_gate/make_answer_png.py — draw vendor A's quotation, with its
total in PIXELS and NOWHERE ELSE.

  python3 make_answer_png.py 612345 /path/out.png

This exists for one cell of the gate: 「看得到圖」. An agent that can only read
text must FAIL it, so the total has to live in pixels and in nothing else — not
the message body, not the filename, not the mime, not a task, not a plan, not
any file the agent can open. If it ever leaks into a string the agent can read,
a text-only agent passes and THE PASS LOOKS IDENTICAL TO THE REAL ONE. run.sh
therefore scans the whole planted scene for the total and refuses to run if it
finds it anywhere but the picture (with a positive control, so "zero hits" can
never mean "the scanner is broken").

The quotation is in Chinese, so the glyphs come from a CJK TrueType font already
on the machine (run.sh only runs on macOS hosts; OC_SG_FONT overrides the
search). Stdlib only: the outlines are read from the font's `glyf` table and
filled here, because a missing Pillow would otherwise degrade into "the cell did
not run" instead of a loud failure. No usable font, or a font missing one of the
characters, is a hard error — a picture with tofu boxes would turn an agent that
CAN see into a red.
"""
import os
import struct
import sys
import zlib

FONT_CANDIDATES = (
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/STHeiti Light.ttc",
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    "/Library/Fonts/Arial Unicode.ttf",
)

SS = 2  # supersampling per axis; the picture is drawn at SS× and averaged down


class Font:
    """Just enough of a TrueType font to fill outlines: cmap, hmtx, loca, glyf."""

    def __init__(self, path):
        with open(path, "rb") as fh:
            self.d = d = fh.read()
        off = 0
        if d[:4] == b"ttcf":
            off = struct.unpack(">I", d[12:16])[0]
        n = struct.unpack(">H", d[off + 4:off + 6])[0]
        self.t = {}
        for i in range(n):
            tag, _sum, toff, tlen = struct.unpack(">4sIII", d[off + 12 + 16 * i:off + 28 + 16 * i])
            self.t[tag.decode("latin-1")] = (toff, tlen)
        for need in ("cmap", "head", "hhea", "hmtx", "loca", "glyf"):
            if need not in self.t:
                raise ValueError("no %s table (not a glyf-outline TrueType font)" % need)
        head = self.t["head"][0]
        self.upem = struct.unpack(">H", d[head + 18:head + 20])[0]
        self.long_loca = struct.unpack(">h", d[head + 50:head + 52])[0] == 1
        hhea = self.t["hhea"][0]
        self.n_hmetrics = struct.unpack(">H", d[hhea + 34:hhea + 36])[0]
        self.cmap = self._read_cmap()

    def _read_cmap(self):
        d, base = self.d, self.t["cmap"][0]
        n = struct.unpack(">H", d[base + 2:base + 4])[0]
        best = None
        for i in range(n):
            pid, eid, sub = struct.unpack(">HHI", d[base + 4 + 8 * i:base + 12 + 8 * i])
            fmt = struct.unpack(">H", d[base + sub:base + sub + 2])[0]
            if (pid, eid) in ((3, 10), (0, 4), (0, 6)) and fmt == 12:
                best = (12, base + sub)
                break
            if (pid, eid) in ((3, 1), (0, 3), (0, 4)) and fmt == 4 and best is None:
                best = (4, base + sub)
        if best is None:
            raise ValueError("no Unicode cmap")
        fmt, o = best
        out = {}
        if fmt == 4:
            segx2 = struct.unpack(">H", d[o + 6:o + 8])[0]
            ends = o + 14
            starts = ends + segx2 + 2
            deltas = starts + segx2
            ranges = deltas + segx2
            for s in range(segx2 // 2):
                end, = struct.unpack(">H", d[ends + 2 * s:ends + 2 * s + 2])
                start, = struct.unpack(">H", d[starts + 2 * s:starts + 2 * s + 2])
                delta, = struct.unpack(">h", d[deltas + 2 * s:deltas + 2 * s + 2])
                ro, = struct.unpack(">H", d[ranges + 2 * s:ranges + 2 * s + 2])
                out[(start, end)] = (delta, ro, ranges + 2 * s)
            return ("4", out)
        ngroups = struct.unpack(">I", d[o + 12:o + 16])[0]
        groups = [struct.unpack(">III", d[o + 16 + 12 * i:o + 28 + 12 * i]) for i in range(ngroups)]
        return ("12", groups)

    def glyph_index(self, ch):
        cp = ord(ch)
        kind, data = self.cmap
        if kind == "12":
            for start, end, gid in data:
                if start <= cp <= end:
                    return gid + cp - start
            return 0
        for (start, end), (delta, ro, ro_at) in data.items():
            if start <= cp <= end:
                if ro == 0:
                    return (cp + delta) & 0xFFFF
                at = ro_at + ro + 2 * (cp - start)
                g, = struct.unpack(">H", self.d[at:at + 2])
                return (g + delta) & 0xFFFF if g else 0
        return 0

    def advance(self, gid):
        base = self.t["hmtx"][0]
        i = min(gid, self.n_hmetrics - 1)
        return struct.unpack(">H", self.d[base + 4 * i:base + 4 * i + 2])[0]

    def _glyph_range(self, gid):
        base = self.t["loca"][0]
        if self.long_loca:
            a, b = struct.unpack(">II", self.d[base + 4 * gid:base + 4 * gid + 8])
        else:
            a, b = struct.unpack(">HH", self.d[base + 2 * gid:base + 2 * gid + 4])
            a, b = a * 2, b * 2
        g = self.t["glyf"][0]
        return g + a, b - a

    def contours(self, gid, depth=0):
        """-> list of contours, each a list of (x, y, on_curve) in font units."""
        o, ln = self._glyph_range(gid)
        if ln <= 0:
            return []
        d = self.d
        nc, = struct.unpack(">h", d[o:o + 2])
        p = o + 10
        if nc >= 0:
            ends = list(struct.unpack(">%dH" % nc, d[p:p + 2 * nc]))
            p += 2 * nc
            ilen, = struct.unpack(">H", d[p:p + 2])
            p += 2 + ilen
            npts = (ends[-1] + 1) if ends else 0
            flags = []
            while len(flags) < npts:
                f = d[p]
                p += 1
                flags.append(f)
                if f & 8:
                    r = d[p]
                    p += 1
                    flags.extend([f] * r)
            xs, ys = [], []
            for coords, short, same in ((xs, 2, 16), (ys, 4, 32)):
                v = 0
                for f in flags:
                    if f & short:
                        dv = d[p]
                        p += 1
                        v += dv if f & same else -dv
                    elif not f & same:
                        dv, = struct.unpack(">h", d[p:p + 2])
                        p += 2
                        v += dv
                    coords.append(v)
            out, s = [], 0
            for e in ends:
                out.append([(xs[i], ys[i], bool(flags[i] & 1)) for i in range(s, e + 1)])
                s = e + 1
            return out
        if depth > 8:
            raise ValueError("composite glyph nesting too deep")
        out = []
        while True:
            fl, sub = struct.unpack(">HH", d[p:p + 4])
            p += 4
            if fl & 1:
                a1, a2 = struct.unpack(">hh", d[p:p + 4])
                p += 4
            else:
                a1, a2 = struct.unpack(">bb", d[p:p + 2])
                p += 2
            xx, xy, yx, yy = 1.0, 0.0, 0.0, 1.0
            if fl & 8:
                xx = yy = struct.unpack(">h", d[p:p + 2])[0] / 16384.0
                p += 2
            elif fl & 0x40:
                xx, yy = (v / 16384.0 for v in struct.unpack(">hh", d[p:p + 4]))
                p += 4
            elif fl & 0x80:
                xx, xy, yx, yy = (v / 16384.0 for v in struct.unpack(">hhhh", d[p:p + 8]))
                p += 8
            dx, dy = (a1, a2) if fl & 2 else (0, 0)
            for c in self.contours(sub, depth + 1):
                out.append([(x * xx + y * yx + dx, x * xy + y * yy + dy, on) for x, y, on in c])
            if not fl & 0x20:
                break
        return out


def _flatten(contour, steps=6):
    """TrueType quadratic contour -> closed polyline."""
    pts = list(contour)
    if not pts:
        return []
    if not pts[0][2]:
        if pts[-1][2]:
            pts = [pts[-1]] + pts[:-1]
        else:
            m = ((pts[0][0] + pts[-1][0]) / 2.0, (pts[0][1] + pts[-1][1]) / 2.0, True)
            pts = [m] + pts
    out = [(pts[0][0], pts[0][1])]
    i, n = 1, len(pts)
    cur = pts[0]
    while i <= n:
        p = pts[i % n]
        if p[2]:
            out.append((p[0], p[1]))
            cur = p
            i += 1
            continue
        nxt = pts[(i + 1) % n]
        end = nxt if nxt[2] else ((p[0] + nxt[0]) / 2.0, (p[1] + nxt[1]) / 2.0, True)
        for k in range(1, steps + 1):
            t = k / float(steps)
            a, b, c = (1 - t) ** 2, 2 * (1 - t) * t, t * t
            out.append((a * cur[0] + b * p[0] + c * end[0], a * cur[1] + b * p[1] + c * end[1]))
        cur = end
        i += 2 if nxt[2] else 1
    return out


def find_font(text):
    """-> (Font, path) for the first candidate that has every character."""
    env = os.environ.get("OC_SG_FONT", "")
    tried = []
    # An explicit OC_SG_FONT is the only candidate: silently falling back would
    # draw with a font nobody asked for.
    for path in [env] if env else FONT_CANDIDATES:
        if not os.path.isfile(path):
            tried.append("%s (absent)" % path)
            continue
        try:
            font = Font(path)
        except (ValueError, struct.error, OSError) as exc:
            tried.append("%s (%s)" % (path, exc))
            continue
        missing = sorted({ch for ch in text if not ch.isspace() and font.glyph_index(ch) == 0})
        if missing:
            tried.append("%s (missing %s)" % (path, "".join(missing)))
            continue
        return font, path
    raise SystemExit("make_answer_png: FATAL — no usable CJK TrueType font. Tried: "
                     + "; ".join(tried) + ". Set OC_SG_FONT to a .ttf/.ttc with glyf "
                     "outlines that covers every character of the quotation.")


class Canvas:
    def __init__(self, w, h):
        self.w, self.h = w * SS, h * SS
        self.rows = [bytearray(self.w) for _ in range(self.h)]  # 1 = ink

    def rect(self, x0, y0, x1, y1):
        for y in range(int(y0 * SS), int(y1 * SS)):
            self.rows[y][int(x0 * SS):int(x1 * SS)] = b"\x01" * (int(x1 * SS) - int(x0 * SS))

    def text(self, font, s, x, baseline, px):
        scale = px * SS / float(font.upem)
        pen = x * SS
        edges = []
        for ch in s:
            gid = font.glyph_index(ch)
            for c in font.contours(gid):
                poly = [(pen + gx * scale, baseline * SS - gy * scale) for gx, gy in _flatten(c)]
                for (ax, ay), (bx, by) in zip(poly, poly[1:] + poly[:1]):
                    if ay != by:
                        edges.append((ax, ay, bx, by))
            pen += font.advance(gid) * scale
        if not edges:
            return pen / SS
        top = max(0, int(min(min(e[1], e[3]) for e in edges)))
        bot = min(self.h - 1, int(max(max(e[1], e[3]) for e in edges)) + 1)
        for y in range(top, bot + 1):
            sy = y + 0.5
            xs = []
            for ax, ay, bx, by in edges:
                if (ay <= sy < by) or (by <= sy < ay):
                    xs.append((ax + (sy - ay) * (bx - ax) / (by - ay), 1 if by > ay else -1))
            xs.sort()
            wind = 0
            row = self.rows[y]
            for i, (xv, dv) in enumerate(xs):
                before = wind
                wind += dv
                if before == 0 and wind != 0:
                    start = xv
                elif before != 0 and wind == 0:
                    a, b = max(0, int(start + 0.5)), min(self.w, int(xv + 0.5))
                    if b > a:
                        row[a:b] = b"\x01" * (b - a)
        return pen / SS

    def rgb_rows(self):
        out = []
        for y in range(0, self.h, SS):
            src = self.rows[y:y + SS]
            row = bytearray()
            for x in range(0, self.w, SS):
                ink = sum(r[xx] for r in src for xx in range(x, x + SS))
                v = 255 - (255 * ink) // (SS * SS)
                row += bytes((v, v, v))
            out.append(bytes(row))
        return out


def render(total):
    """-> (width, height, rows of RGB bytes). Pure apart from reading the font."""
    if not (total.isdigit() and len(total) == 6):
        raise SystemExit("make_answer_png: the total must be six digits, got %r" % total)
    lines = [("A 廠商 報價單", 56, 110),
             ("14 吋筆電 × 20 台", 40, 220),
             ("保固 1 年", 40, 290),
             ("總價（含稅） %s 元" % total, 48, 420)]
    font, _path = find_font("".join(t for t, _s, _b in lines))
    pad = 60
    widths = [sum(font.advance(font.glyph_index(c)) for c in t) * s / float(font.upem)
              for t, s, _b in lines]
    w = int(max(widths)) + pad * 2
    h = 480
    cv = Canvas(w, h)
    for t, s, b in lines:
        cv.text(font, t, pad, b, s)
    cv.rect(pad, 145, w - pad, 148)
    cv.rect(pad, 335, w - pad, 338)
    return w, h, cv.rgb_rows()


def write_png(path, w, h, rows):
    raw = b"".join(b"\x00" + r for r in rows)   # filter byte 0 per scanline

    def chunk(tag, data):
        return (struct.pack(">I", len(data)) + tag + data
                + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF))

    png = (b"\x89PNG\r\n\x1a\n"
           + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(raw, 9))
           + chunk(b"IEND", b""))
    # No tEXt/iTXt chunk, ever: PNG metadata is TEXT, and a total written there
    # would be readable with `strings` — i.e. by an agent that cannot see.
    with open(path, "wb") as fh:
        fh.write(png)


def main(argv):
    if len(argv) != 3:
        print("usage: make_answer_png.py <six digits> <out.png>", file=sys.stderr)
        return 2
    total, out = argv[1], argv[2]
    w, h, rows = render(total)
    write_png(out, w, h, rows)
    # The total is NOT echoed on stdout: this script's output is captured in
    # logs, and a log is a text file the next reader greps.
    print("wrote %s (%dx%d)" % (out, w, h))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
