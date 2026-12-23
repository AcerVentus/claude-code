#!/usr/bin/env python3
"""Makes the PowerPoint files the tests read, with python-pptx (a program that is not InSys Slides).

    python3 tests/make_fixtures.py          writes tests/fixtures/*.pptx

basic.pptx   five slides: titles, a list with levels and a link, notes, shapes (one turned, one
             with a gradient), a connector joined to two shapes, a picture, a group, a text box,
             a table with joined cells, a chart, and a hidden slide.
kept.pptx    things Slides 1.0 shows but does not edit, which it must write back as they were:
             a transition it does not know, an animation, and a part of a kind it has never seen.
"""
import io, os, struct, sys, zipfile, zlib
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.enum.shapes import MSO_SHAPE, MSO_CONNECTOR
from pptx.dml.color import RGBColor

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'fixtures')


def png(w, h, rgb):
    raw = b''.join(b'\x00' + bytes(rgb) * w for _ in range(h))

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')


def basic(path):
    prs = Presentation()
    s = prs.slides.add_slide(prs.slide_layouts[0])
    s.shapes.title.text = 'Quarterly review'
    s.placeholders[1].text = 'InSys Slides fixture'

    s = prs.slides.add_slide(prs.slide_layouts[1])
    s.shapes.title.text = 'Agenda'
    tf = s.placeholders[1].text_frame
    tf.text = 'First point'
    p = tf.add_paragraph(); p.text = 'Second level'; p.level = 1
    p = tf.add_paragraph(); r = p.add_run(); r.text = 'Bold link'; r.font.bold = True; r.hyperlink.address = 'https://example.com/'
    s.notes_slide.notes_text_frame.text = 'Remember to smile.\nSecond note line.'

    s = prs.slides.add_slide(prs.slide_layouts[5])
    s.shapes.title.text = 'Shapes'
    a = s.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(1), Inches(2), Inches(2), Inches(1))
    a.text = 'Box'; a.fill.solid(); a.fill.fore_color.rgb = RGBColor(0x2e, 0x86, 0xc1); a.rotation = 15
    b = s.shapes.add_shape(MSO_SHAPE.OVAL, Inches(5), Inches(2), Inches(2), Inches(1.5))
    b.fill.gradient(); b.line.width = Pt(3)
    c = s.shapes.add_connector(MSO_CONNECTOR.ELBOW, Inches(3), Inches(2.5), Inches(5), Inches(2.75))
    c.begin_connect(a, 3); c.end_connect(b, 1)
    s.shapes.add_picture(io.BytesIO(png(40, 30, (200, 60, 40))), Inches(1), Inches(4), Inches(2), Inches(1.5))
    g = s.shapes.add_group_shape()
    g.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(6), Inches(4.5), Inches(1), Inches(1))
    g.shapes.add_shape(MSO_SHAPE.ISOSCELES_TRIANGLE, Inches(7.2), Inches(4.5), Inches(1), Inches(1))
    tb = s.shapes.add_textbox(Inches(3.5), Inches(5.8), Inches(3), Inches(0.6))
    tb.text_frame.text = 'A text box'

    s = prs.slides.add_slide(prs.slide_layouts[5])
    s.shapes.title.text = 'Table and chart'
    t = s.shapes.add_table(3, 3, Inches(0.5), Inches(1.6), Inches(4.2), Inches(1.5)).table
    for r in range(3):
        for col in range(3):
            t.cell(r, col).text = f'r{r}c{col}'
    t.cell(1, 0).merge(t.cell(1, 1))
    cd = CategoryChartData(); cd.categories = ['East', 'West', 'North']
    cd.add_series('2025', (19.2, 21.4, 16.7)); cd.add_series('2026', (22.3, 28.6, 15.2))
    s.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(5), Inches(1.6), Inches(4.5), Inches(3.5), cd)

    s = prs.slides.add_slide(prs.slide_layouts[6])
    s._element.set('show', '0')
    prs.core_properties.title = 'Fixture deck'; prs.core_properties.author = 'Tester'
    prs.save(path)


TRANSITION = ('<p:transition xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" spd="slow" advTm="4000"><p:dissolve/></p:transition>')
TIMING = ('<p:timing xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot">'
          '<p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst><p:par><p:cTn id="3" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst>'
          '<p:childTnLst><p:par><p:cTn id="4" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="5" presetID="1" presetClass="entr" presetSubtype="0" fill="hold" nodeType="clickEffect">'
          '<p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:set><p:cBhvr><p:cTn id="6" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="SPID"/></p:tgtEl>'
          '<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>'
          '</p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst>'
          '</p:seq></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>')


def kept(path):
    prs = Presentation()
    s = prs.slides.add_slide(prs.slide_layouts[1])
    s.shapes.title.text = 'Kept as it was'
    s.placeholders[1].text_frame.text = 'This text flies in'
    body_id = s.placeholders[1].shape_id
    s = prs.slides.add_slide(prs.slide_layouts[5])
    s.shapes.title.text = 'A plain slide'
    buf = io.BytesIO()
    prs.save(buf)
    # python-pptx writes neither transitions nor animations: put them into the first slide by hand,
    # and add a part of a kind no version of Slides knows, to see that it is carried along.
    src = zipfile.ZipFile(buf)
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as out:
        for item in src.infolist():
            data = src.read(item.filename)
            if item.filename == 'ppt/slides/slide1.xml':
                text = data.decode('utf-8')
                inner = TRANSITION.replace(' xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"', '') + TIMING.replace(' xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"', '').replace('SPID', str(body_id))
                at = text.index('</p:clrMapOvr>') + len('</p:clrMapOvr>')
                data = (text[:at] + inner + text[at:]).encode('utf-8')
            elif item.filename == '[Content_Types].xml':
                data = data.replace(b'</Types>', b'<Override PartName="/customXml/item1.xml" ContentType="application/xml"/></Types>')
            elif item.filename == 'ppt/_rels/presentation.xml.rels':
                # as PowerPoint files do it: the presentation points at the part
                data = data.replace(b'</Relationships>', b'<Relationship Id="rId900" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item1.xml"/></Relationships>')
            out.writestr(item, data)
        out.writestr('customXml/item1.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><notes xmlns="urn:example:insys-test"><n>carried along</n></notes>')


def main():
    os.makedirs(OUT, exist_ok=True)
    basic(os.path.join(OUT, 'basic.pptx'))
    kept(os.path.join(OUT, 'kept.pptx'))
    print('wrote', ', '.join(sorted(os.listdir(OUT))))


if __name__ == '__main__':
    sys.exit(main())
