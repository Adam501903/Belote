"""Builds the French deck in assets/belote/cards. Run: python3 tool/generate_cards.py <court-dir> <suit-dir>

<court-dir>: the 500 px wide PNG renderings of "Jack/Queen/King of <suit> fr.svg" by David Bellot, from Wikimedia Commons.
<suit-dir>: assets/card_imagery of the playing_cards package, for the suit shapes.
Aces and number cards are drawn here to match: same frame, red and index size.
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

COURTS, SUITS = Path(sys.argv[1]), Path(sys.argv[2])
OUT = Path(__file__).resolve().parent.parent / 'assets' / 'belote' / 'cards'
FONT = '/usr/share/fonts/google-noto-vf/NotoSerif[wght].ttf'
W, H, SCALE = 500, 727, 3
RED, BLACK = (230, 20, 8), (0, 0, 0)
LEFT, MIDDLE, RIGHT = 160, 250, 340

THREE, FOUR = (145, 363.5, 582), (125, 284, 443, 602)
PIPS = {
    '7': [(x, y) for x in (LEFT, RIGHT) for y in THREE] + [(MIDDLE, 254)],
    '8': [(x, y) for x in (LEFT, RIGHT) for y in THREE] + [(MIDDLE, 254), (MIDDLE, 473)],
    '9': [(x, y) for x in (LEFT, RIGHT) for y in FOUR] + [(MIDDLE, 363.5)],
    '10': [(x, y) for x in (LEFT, RIGHT) for y in FOUR] + [(MIDDLE, 204), (MIDDLE, 523)],
}


def suit_shape(suit, height):
    color = RED if suit in ('hearts', 'diamonds') else BLACK
    alpha = Image.open(SUITS / f'{suit[:-1]}.png').convert('RGBA').getchannel('A')
    alpha = alpha.crop(alpha.getbbox())
    size = (round(alpha.width * height / alpha.height), round(height))
    shape = Image.new('RGBA', size, color + (255,))
    shape.putalpha(alpha.resize(size, Image.LANCZOS))
    return shape


def index(text, color):
    font = ImageFont.truetype(FONT, 300)
    font.set_variation_by_axes([800])
    box = font.getbbox(text)
    glyph = Image.new('RGBA', (box[2] - box[0], box[3] - box[1]), color + (0,))
    ImageDraw.Draw(glyph).text((-box[0], -box[1]), text, font=font, fill=color + (255,))
    width = 44 if text == '10' else 22 if text == '1' else 28
    return glyph.resize((width * SCALE, 54 * SCALE), Image.LANCZOS)


def number_card(rank, suit):
    card = Image.new('RGBA', (W * SCALE, H * SCALE), (255, 255, 255, 0))
    draw = ImageDraw.Draw(card)
    s = SCALE
    draw.rounded_rectangle((0, 0, W * s - 1, H * s - 1), 22 * s, fill=(255, 255, 255, 255), outline=BLACK + (255,), width=s)
    draw.rectangle((22 * s, 13 * s, (W - 22) * s, (H - 13) * s), outline=BLACK + (255,), width=4 * s)

    def paste(shape, x, y):
        card.alpha_composite(shape, (round(x * s - shape.width / 2), round(y * s - shape.height / 2)))

    color = RED if suit in ('hearts', 'diamonds') else BLACK
    if rank == 'A':
        paste(suit_shape(suit, 190 * s), W / 2, H / 2)
    else:
        pip = suit_shape(suit, 104 * s)
        for x, y in PIPS[rank]:
            paste(pip if y < H / 2 + 1 else pip.rotate(180), x, y)
    corner = Image.new('RGBA', card.size, (255, 255, 255, 0))
    number = index('1' if rank == 'A' else rank, color)
    corner.alpha_composite(number, (round(50 * s - number.width / 2) if rank != '10' else 31 * s, 24 * s))
    small = suit_shape(suit, 30 * s)
    corner.alpha_composite(small, (round(50 * s - small.width / 2), 86 * s))
    card.alpha_composite(corner)
    card.alpha_composite(corner.rotate(180))
    return card.resize((W, H), Image.LANCZOS)


for suit in ('spades', 'hearts', 'diamonds', 'clubs'):
    for rank in ('A', *PIPS, 'J', 'Q', 'K'):
        name = {'J': 'Jack', 'Q': 'Queen', 'K': 'King'}.get(rank)
        card = Image.open(COURTS / f'{name}_of_{suit}_fr.svg.png').convert('RGBA') if name else number_card(rank, suit)
        # A small palette keeps the download light; these are flat colors.
        card.quantize(96, method=Image.Quantize.FASTOCTREE).save(OUT / f'{rank}_{suit}.png', optimize=True)
