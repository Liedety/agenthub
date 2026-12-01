#!/usr/bin/env python3
"""Generate monochrome Silk-style AH logo, Tauri icons, and repository banner."""
from __future__ import annotations

import struct
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent

# 16x16 pixel grid for crisp power-of-two scaling (32, 128, 256, 512)
GRID = [
    "................",
    "................",
    "................",
    "................",
    "...###...#...#..",
    "..#...#..#...#..",
    "..#...#..#...#..",
    "..#####..#####..",
    "..#...#..#...#..",
    "..#...#..#...#..",
    "..#...#..#...#..",
    "..#...#..#...#..",
    "................",
    "................",
    "................",
    "................",
]


def render_svg(path: Path) -> None:
    rects = []
    for y, row in enumerate(GRID):
        x = 0
        while x < len(row):
            if row[x] == "#":
                start = x
                while x < len(row) and row[x] == "#":
                    x += 1
                rects.append(f'<rect x="{start}" y="{y}" width="{x - start}" height="1" fill="#fff"/>')
            else:
                x += 1
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" '
        'width="256" height="256" shape-rendering="crispEdges">\n'
        '  <rect width="16" height="16" fill="#000"/>\n  '
        + "\n  ".join(rects)
        + "\n</svg>\n"
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(svg, encoding="utf-8")


def render_mark_image(size: int) -> Image.Image:
    base = Image.new("RGBA", (16, 16), (0, 0, 0, 255))
    px = base.load()
    for y, row in enumerate(GRID):
        for x, ch in enumerate(row):
            if ch == "#":
                px[x, y] = (255, 255, 255, 255)
    return base.resize((size, size), resample=Image.Resampling.NEAREST)


def write_ico(png_path: Path, ico_path: Path) -> None:
    png_data = png_path.read_bytes()
    ico_hdr = struct.pack("<HHH", 0, 1, 1)
    ico_entry = struct.pack("<BBBBHHII", 0, 0, 0, 0, 1, 32, len(png_data), 6 + 16)
    ico_path.write_bytes(ico_hdr + ico_entry + png_data)


def draw_tracked_text(
    draw: ImageDraw.ImageDraw,
    x: float,
    y: float,
    text: str,
    font: ImageFont.FreeTypeFont,
    fill: tuple[int, int, int],
    tracking: float,
) -> float:
    cur_x = x
    for i, ch in enumerate(text):
        draw.text((cur_x, y), ch, font=font, fill=fill)
        cur_x += font.getlength(ch) + (tracking if i < len(text) - 1 else 0)
    return cur_x - x


def measure_tracked_text(text: str, font: ImageFont.FreeTypeFont, tracking: float) -> float:
    if not text:
        return 0.0
    return sum(font.getlength(ch) for ch in text) + tracking * max(0, len(text) - 1)


def render_banner(path: Path) -> None:
    width, height = 1280, 440
    img = Image.new("RGB", (width, height), (0, 0, 0))
    draw = ImageDraw.Draw(img)

    inter_ttc = Path("/usr/share/fonts/inter/Inter.ttc")
    if inter_ttc.is_file():
        title_font = ImageFont.truetype(str(inter_ttc), 92, index=14)  # Inter Bold
        sub_font = ImageFont.truetype(str(inter_ttc), 21, index=0)     # Inter Regular
    else:
        title_font = ImageFont.truetype("/usr/share/fonts/liberation/LiberationSans-Bold.ttf", 92)
        sub_font = ImageFont.truetype("/usr/share/fonts/liberation/LiberationSans-Regular.ttf", 21)

    mark_size = 136
    mark = render_mark_image(mark_size).convert("RGB")

    title_text = "AgentHub"
    title_bbox = draw.textbbox((0, 0), title_text, font=title_font)
    title_w = title_bbox[2] - title_bbox[0]
    title_h = title_bbox[3] - title_bbox[1]

    gap = 20
    top_group_w = mark_size + gap + title_w
    start_x = (width - top_group_w) // 2
    row_center_y = 186

    img.paste(mark, (start_x, row_center_y - mark_size // 2))
    draw.text(
        (start_x + mark_size + gap - title_bbox[0], row_center_y - title_h // 2 - title_bbox[1]),
        title_text,
        font=title_font,
        fill=(255, 255, 255),
    )

    subtitle = "SELF-HOSTED MULTI-AGENT MCP HUB"
    tracking = 6.5
    sub_w = measure_tracked_text(subtitle, sub_font, tracking)
    draw_tracked_text(
        draw,
        (width - sub_w) / 2,
        292,
        subtitle,
        sub_font,
        (139, 139, 139),
        tracking,
    )

    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, format="PNG")


def main() -> None:
    # Docs & Web public assets
    for svg_out in (ROOT / "docs" / "logo.svg", ROOT / "frontend" / "public" / "logo.svg"):
        render_svg(svg_out)

    mark_256 = render_mark_image(256)
    for png_out in (ROOT / "docs" / "logo.png", ROOT / "frontend" / "public" / "icon.png"):
        png_out.parent.mkdir(parents=True, exist_ok=True)
        mark_256.save(png_out, format="PNG")

    # Tauri desktop icons
    tauri_icons = ROOT / "frontend" / "src-tauri" / "icons"
    tauri_icons.mkdir(parents=True, exist_ok=True)
    render_mark_image(32).save(tauri_icons / "32x32.png", format="PNG")
    render_mark_image(128).save(tauri_icons / "128x128.png", format="PNG")
    mark_256.save(tauri_icons / "128x128@2x.png", format="PNG")
    mark_256.save(tauri_icons / "icon.png", format="PNG")
    write_ico(tauri_icons / "icon.png", tauri_icons / "icon.ico")

    # GitHub README banner
    render_banner(ROOT / "docs" / "banner.png")
    print("Generated AH logos, Tauri icons, and banner cleanly.")


if __name__ == "__main__":
    main()
