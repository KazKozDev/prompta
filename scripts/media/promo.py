"""Render Prompta's review spot on macOS with Pillow and FFmpeg.

Run python3 scripts/media/promo.py for the README GIF and silent MP4,
pass a destination .mp4 for video only, or --preview for a contact sheet.
"""

from functools import lru_cache
from pathlib import Path
import math
import random
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[2]
ASSETS = ROOT / 'docs/assets'
W, H, FPS, LENGTH = 1920, 1080, 60, 25
INK, CREAM, GOLD, PAPER = '#191917', '#f4f0e5', '#ffca28', '#fffdf6'
ICON = Image.open(ROOT / 'apps/desktop/assets/images/icon.png').convert('RGBA')
ICON = ICON.crop(ICON.getbbox())
WINDOW = Image.open(ASSETS / 'app-window.png').convert('RGBA')


def ease(t):
    t = min(1, max(0, t))
    return t**3 * (10 + t * (-15 + 6 * t))


@lru_cache(None)
def font(size, style):
    if style == 'mono':
        return ImageFont.truetype('/System/Library/Fonts/Menlo.ttc', size)
    return ImageFont.truetype('/System/Library/Fonts/HelveticaNeue.ttc', size, index=style)


def label(im, x, y, value, size, color=INK, style=1, anchor='lm'):
    ImageDraw.Draw(im).text((round(x), round(y)), value, color, font=font(size, style), anchor=anchor)


def place(im, item, x, y):
    im.paste(item, (round(x - item.width / 2), round(y - item.height / 2)), item)


def lifted(item, angle=0):
    if angle:
        item = item.rotate(angle, Image.Resampling.BICUBIC, expand=True)
    mask = Image.new('L', (item.width + 180, item.height + 180))
    mask.paste(item.getchannel('A'), (90, 114))
    layer = Image.new('RGBA', mask.size)
    layer.putalpha(mask.filter(ImageFilter.GaussianBlur(24)).point(lambda a: a * 0.23))
    layer.alpha_composite(item, (90, 90))
    return layer


@lru_cache(None)
def brand(dark=False):
    layer = Image.new('RGBA', (350, 98))
    place(layer, ICON.resize((82, 82), Image.Resampling.LANCZOS), 46, 49)
    label(layer, 111, 47, 'Prompta', 54, PAPER if dark else INK)
    return layer


def barcode(draw, x, y, width, height):
    rng = random.Random(12)
    end = x + width
    while x < end:
        w = rng.choice((2, 3, 5, 8))
        draw.rectangle((x, y, x + w, y + height), INK)
        x += w + rng.choice((4, 6, 9))


@lru_cache(None)
def review(i):
    card = Image.new('RGBA', (738, 256))
    d = ImageDraw.Draw(card)
    d.rounded_rectangle((0, 0, 737, 255), 20, GOLD if i == 1 else PAPER)
    for x in range(32, 707, 17):
        d.line((x, 97, x + 8, 97), '#a29a80', 2)
    label(card, 42, 50, f'REVIEW  /  0{i + 1}', 28, INK, 'mono')
    barcode(d, 537, 30, 152, 40)
    quote = ('“Too expensive.”', '“It keeps crashing.”', '“The price doubled.”')[i]
    label(card, 40, 167, quote, 65)
    return lifted(card, (-7, 4, -4)[i])


def question(t):
    im = Image.new('RGB', (W, H), CREAM)
    place(im, brand(), 280, 125)
    for i, line in enumerate(('Why do', 'people', 'cancel?')):
        y = 340 + 201 * i
        if i == 2:
            x = 70 + 810 * ease((t - 0.42) / 0.57)
            ImageDraw.Draw(im).polygon([(70, 706), (x, 680), (x, 850), (70, 866)], GOLD)
        label(im, 92, y, line, 203)
    for i, x in enumerate((1390, 1320, 1430)):
        enter = ease((t - i * 0.17) / 0.72)
        leave = ease((t - 2.67 - i * 0.09) / 0.56)
        y = 266 + i * 272 + 12 * math.sin(t * 2.7 + i)
        place(im, review(i), x + (1 - enter) * 120 - leave * 160, y + 50 * (1 - enter) - leave * 1280)
    return im


@lru_cache(1)
def desktop():
    im = Image.new('RGB', (W, H), GOLD)
    place(im, brand(), 280, 125)
    label(im, 102, 418, 'In your', 138)
    label(im, 102, 566, 'own', 138)
    label(im, 102, 714, 'words.', 138)
    place(im, lifted(WINDOW), 1260, 540)
    return im


def request(t):
    im = desktop().copy()
    d = ImageDraw.Draw(im)
    # Coordinates are relative to the 1160 x 847 app screenshot.
    d.rounded_rectangle((712, 190, 1109, 260), 10, WINDOW.getpixel((60, 150))[:3])
    lines = ('Read these reviews.', 'Why do people cancel?', 'What should we fix first?')
    for i, line in enumerate(lines):
        k = min(1, max(0, (t - 0.15 - i * 0.56) / 0.49))
        if not k:
            break
        value = line[: round(k * len(line))]
        y = 225 + 42 * i
        label(im, 723, y, value, 30, INK, 10)
        if k < 1:
            x = 725 + font(30, 10).getlength(value)
            d.line((x, y - 16, x, y + 17), INK, 3)
    move = ease((t - 1.55) / 0.87)
    x, y = round(1620 - 633 * move), round(1120 - 231 * move)
    press = ease((t - 2.43) / 0.12) - ease((t - 2.55) / 0.18)
    if press:
        r = 34 * press
        d.ellipse((x - r, y - r, x + r, y + r), outline=INK, width=4)
    shape = [(0, 0), (3, 64), (19, 49), (32, 76), (46, 69), (33, 42), (56, 41), (0, 0)]
    points = [(x + a * (1 - press * 0.22), y + b * (1 - press * 0.22)) for a, b in shape]
    d.polygon(points, INK)
    d.line(points, PAPER, 4, joint='curve')
    return im


def receipt(t):
    paper = Image.new('RGBA', (980, 910), PAPER)
    d = ImageDraw.Draw(paper)
    for x in range(0, 980, 28):
        for y, dy in ((0, 14), (909, -14)):
            d.polygon([(x, y), (x + 14, y + dy), (x + 28, y)], (0, 0, 0, 0))
    label(paper, 65, 92, 'PROMPTA  /  01', 32, INK, 'mono')
    barcode(d, 663, 62, 245, 60)
    for y in (159, 767):
        for x in range(64, 915, 22):
            d.line((x, y, x + 12, y), INK, 3)
    for i, (action, rest, second) in enumerate(
        (
            ('Group', ' these reviews by', 'reason for cancellation.'),
            ('Count', ' each reason and', 'quote one review per group.'),
            ('Suggest', ' one fix for each', 'of the top three reasons.'),
        )
    ):
        y = 241 + 190 * i
        width = font(57, 1).getlength(action)
        highlight = ease((t - 1.15 - i * 1.85) / 0.46)
        if highlight:
            d.rectangle((59, y - 32, 59 + (17 + width) * highlight, y + 37), GOLD)
        label(paper, 67, y, action, 57)
        label(paper, 67 + width, y, rest, 57, INK, 0)
        label(paper, 67, y + 70, second, 57, INK, 0)
    label(paper, 65, 831, 'INPUT   /   [PASTE REVIEWS HERE]', 32, INK, 'mono')
    return paper


def output(t):
    im = Image.new('RGB', (W, H), INK)
    place(im, brand(True), 280, 125)
    label(im, 97, 377, 'Your', 156, PAPER)
    label(im, 97, 536, 'prompt,', 156, PAPER)
    label(im, 97, 693, 'ready to', 156, GOLD)
    label(im, 97, 850, 'paste.', 156, GOLD)
    height = round(910 * ease(t / 1.18))
    if height:
        place(im, receipt(t).crop((0, 0, 980, height)), 1336, 85 + height / 2)
    return im


@lru_cache(2)
def source_card(model):
    card = Image.new('RGBA', (832, 620))
    d = ImageDraw.Draw(card)
    d.rounded_rectangle((0, 0, 831, 619), 26, INK if model else PAPER)
    color = PAPER if model else INK
    if model:
        section, count, title = 'MODEL GUIDANCE', '25', 'models'
        lines = ('Official guides and model cards', 'from OpenAI, Anthropic,', 'Google and others.')
    else:
        section, count, title = 'PROMPT RESEARCH', '90', 'catalog entries'
        lines = ('Explore prompting techniques', 'from academic papers, books', 'and Google’s whitepaper.')
    label(card, 52, 65, section, 34, color, 'mono')
    for x in range(52, 776, 22):
        d.line((x, 124, x + 12, 124), color, 2)
    if not model:
        d.rectangle((43, 216, 302, 343), GOLD)
    label(card, 46, 236, count, 210, GOLD if model else INK)
    label(card, 325, 293, title, 62, color)
    for i, line in enumerate(lines):
        label(card, 52, 412 + 68 * i, line, 49, color, 0)
    return lifted(card)


def sources(t):
    im = Image.new('RGB', (W, H), CREAM)
    place(im, brand(), 280, 109)
    label(im, 98, 256, 'Compare up to 5 prompts', 121)
    for i in range(2):
        k = ease((t - 0.22 - i * 0.32) / 0.67)
        place(im, source_card(i), 520 + 880 * i, 690 + 800 * (1 - k))
    return im


@lru_cache(1)
def logo():
    return lifted(ICON.resize((262, 262), Image.Resampling.LANCZOS))


def closing(t):
    im = Image.new('RGB', (W, H), GOLD)
    k = ease(t / 0.62)
    place(im, logo(), 485, 420 + (1 - k) * 90)
    label(im, 669, 404 + (1 - k) * 90, 'Prompta', 208)
    label(im, 960, 686 + 35 * (1 - k), 'Get Prompta for Mac', 72, INK, 1, 'mm')
    label(im, 960, 798, 'github.com/KazKozDev/prompta', 43, INK, 'mono', 'mm')
    return im


SCENES = ((0, question), (3, request), (6, output), (14, sources), (21, closing))


def frame(t):
    i = max(j for j, (start, _) in enumerate(SCENES) if start <= t)
    start, scene = SCENES[i]
    elapsed = t - start
    im = scene(elapsed)
    if i and elapsed < 0.44:
        prev, draw = SCENES[i - 1]
        old = draw(t - prev)
        if i == 2:
            # The black stage rises from the bottom as the button is pressed.
            im.paste(old, (0, -round(H * ease(elapsed / 0.44))))
        else:
            im.paste(old, (-round(W * ease(elapsed / 0.44)), 0))
    return im


def render(path):
    args = [
        'ffmpeg',
        '-v',
        'error',
        '-y',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        '-s',
        f'{W}x{H}',
        '-r',
        str(FPS),
        '-i',
        '-',
        '-an',
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        '15',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        str(path),
    ]
    with subprocess.Popen(args, stdin=subprocess.PIPE) as proc:
        for j in range(FPS * LENGTH):
            t = j / FPS
            if j == 0 or not (11.4 < t < 14 or 15.25 < t < 21 or t > 21.65):
                pixels = frame(t).tobytes()
            proc.stdin.write(pixels)
        proc.stdin.close()
        if proc.wait():
            raise SystemExit(proc.returncode)


if __name__ == '__main__':
    if '--preview' in sys.argv:
        sheet = Image.new('RGB', (1088, 1224))
        for i, t in enumerate((1.5, 4.95, 5.55, 9, 14.8, 16, 20, 23)):
            sheet.paste(frame(t).resize((544, 306)), (i % 2 * 544, i // 2 * 306))
        sheet.save('/tmp/promopreview.png')
    elif len(sys.argv) > 1:
        render(sys.argv[1])
    else:
        render(ASSETS / 'demo.mp4')
        filters = (
            'fps=15,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen[p];'
            '[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle'
        )
        subprocess.run(
            [
                'ffmpeg',
                '-v',
                'error',
                '-y',
                '-i',
                ASSETS / 'demo.mp4',
                '-filter_complex',
                filters,
                '-loop',
                '0',
                ASSETS / 'demo.gif',
            ],
            check=True,
        )
