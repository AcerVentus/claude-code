#!/usr/bin/env python3
"""Reads a PowerPoint file with python-pptx (a program that is not InSys Slides) and prints
what it finds as JSON, so that the tests can check a file Slides wrote against another reader.

    python3 read_pptx.py file.pptx
"""
import json, sys
from pptx import Presentation
from pptx.util import Emu


def shape_info(sh):
    out = {'type': str(sh.shape_type).split('.')[-1].split(' ')[0] if sh.shape_type is not None else None, 'name': sh.name,
           'x': sh.left, 'y': sh.top, 'w': sh.width, 'h': sh.height, 'rot': getattr(sh, 'rotation', 0)}
    if sh.is_placeholder:
        out['ph'] = str(sh.placeholder_format.type).split('.')[-1].split(' ')[0]
    if sh.has_text_frame:
        out['text'] = '\n'.join(p.text for p in sh.text_frame.paragraphs)
        out['levels'] = [p.level for p in sh.text_frame.paragraphs]
        out['runs'] = [[{'t': r.text, 'b': r.font.bold, 'i': r.font.italic, 'sz': r.font.size.pt if r.font.size else None, 'link': r.hyperlink.address} for r in p.runs] for p in sh.text_frame.paragraphs]
    if getattr(sh, 'has_table', False) and sh.has_table:
        out['table'] = [[c.text for c in row.cells] for row in sh.table.rows]
        out['spans'] = [[(c.span_width if c.is_merge_origin else (0 if c.is_spanned else 1)) for c in row.cells] for row in sh.table.rows]
    if getattr(sh, 'has_chart', False) and sh.has_chart:
        out['chart'] = {'series': [s.name for s in sh.chart.plots[0].series], 'categories': list(sh.chart.plots[0].categories)}
    if sh.shape_type is not None and 'GROUP' in str(sh.shape_type):
        out['shapes'] = [shape_info(c) for c in sh.shapes]
    if sh.shape_type is not None and 'PICTURE' in str(sh.shape_type):
        out['image'] = {'type': sh.image.content_type, 'bytes': len(sh.image.blob), 'crop': [sh.crop_left, sh.crop_top, sh.crop_right, sh.crop_bottom]}
    if hasattr(sh, 'begin_x'):
        out['line'] = [sh.begin_x, sh.begin_y, sh.end_x, sh.end_y]
    return out


def main(path):
    prs = Presentation(path)
    slides = []
    for s in prs.slides:
        slides.append({
            'layout': s.slide_layout.name,
            'hidden': s._element.get('show') == '0',
            'notes': s.notes_slide.notes_text_frame.text if s.has_notes_slide and s.notes_slide.notes_text_frame is not None else None,
            'transition': [el.tag.split('}')[-1] for el in s._element.iter() if el.tag.endswith('}transition')] != [],
            'timing': any(el.tag.endswith('}timing') for el in s._element),
            'shapes': [shape_info(sh) for sh in s.shapes],
        })
    print(json.dumps({
        'size': [prs.slide_width, prs.slide_height],
        'title': prs.core_properties.title, 'author': prs.core_properties.author,
        'layouts': [l.name for l in prs.slide_layouts],
        'masters': len(prs.slide_masters),
        'slides': slides,
    }))


if __name__ == '__main__':
    main(sys.argv[1])
