#!/usr/bin/env python3
"""Makes the PowerPoint files the tests read, with python-pptx (a program that is not InSys Slides).

    python3 tests/make_fixtures.py          writes tests/fixtures/*.pptx

basic.pptx   five slides: titles, a list with levels and a link, notes, shapes (one turned, one
             with a gradient), a connector joined to two shapes, a picture, a group, a text box,
             a table with joined cells, a chart, and a hidden slide.
kept.pptx    things Slides 1.0 shows but does not edit, which it must write back as they were:
             a transition it does not know, an animation, and a part of a kind it has never seen.
objects.pptx more of the same, as PowerPoint files carry them: a video with its cover picture, an
             embedded spreadsheet, a diagram (SmartArt) with the drawing PowerPoint stores of it,
             an equation with its stand-in picture, a picture in the EMF format, and a comment.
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


NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
NS_DGM = 'http://schemas.openxmlformats.org/drawingml/2006/diagram'
NS_DSP = 'http://schemas.microsoft.com/office/drawing/2008/diagram'
REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'


def emf():
    """The smallest file a reader takes for an EMF picture: its header and its end record."""
    head = struct.pack('<II', 1, 88) + struct.pack('<8i', 0, 0, 100, 100, 0, 0, 2646, 2646) + b' EMF' + struct.pack('<IIIHHIIII', 0x10000, 108, 2, 1, 0, 0, 0, 0, 0)
    head = head + b'\x00' * (88 - len(head))
    return head + struct.pack('<IIIII', 14, 20, 0, 0, 20)


def dsp_shape(x, text, colour):
    return ('<dsp:sp modelId="{00000000-0000-0000-0000-00000000000%d}"><dsp:nvSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvSpPr/></dsp:nvSpPr><dsp:spPr><a:xfrm><a:off x="%d" y="457200"/><a:ext cx="1600200" cy="914400"/></a:xfrm>'
            '<a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="%s"/></a:solidFill><a:ln w="12700"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln></dsp:spPr>'
            '<dsp:style><a:lnRef idx="2"><a:scrgbClr r="0" g="0" b="0"/></a:lnRef><a:fillRef idx="1"><a:scrgbClr r="0" g="0" b="0"/></a:fillRef><a:effectRef idx="0"><a:scrgbClr r="0" g="0" b="0"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></dsp:style>'
            '<dsp:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-US" sz="2400"/><a:t>%s</a:t></a:r></a:p></dsp:txBody>'
            '<dsp:txXfrm><a:off x="%d" y="457200"/><a:ext cx="1600200" cy="914400"/></dsp:txXfrm></dsp:sp>') % (1 if x == 0 else 2, x, colour, text, x)


def objects(path):
    prs = Presentation()
    s = prs.slides.add_slide(prs.slide_layouts[5])
    s.shapes.title.text = 'A film'
    s.shapes.add_movie(io.BytesIO(b'\x00\x00\x00\x18ftypmp42' + b'not really a film ' * 40), Inches(1), Inches(2), Inches(4), Inches(2.25), poster_frame_image=io.BytesIO(png(64, 36, (30, 40, 90))), mime_type='video/mp4')
    s = prs.slides.add_slide(prs.slide_layouts[5])
    s.shapes.title.text = 'A sheet inside'
    from pptx.enum.shapes import PROG_ID
    s.shapes.add_ole_object(io.BytesIO(b'PK\x03\x04 a spreadsheet would be here ' * 20), PROG_ID.XLSX, Inches(1), Inches(2), Inches(2), Inches(1.5))
    s = prs.slides.add_slide(prs.slide_layouts[5])
    s.shapes.title.text = 'A diagram, an equation, a drawing'
    # a PNG the equation's stand-in uses: added through python-pptx so that the part and its relationship exist
    stand_in = s.shapes.add_picture(io.BytesIO(png(120, 40, (250, 250, 250))), Inches(6), Inches(2), Inches(3), Inches(1))
    stand_rid = stand_in._element.blip_rId
    buf = io.BytesIO()
    prs.save(buf)
    src = zipfile.ZipFile(buf)
    names = src.namelist()
    slide3 = 'ppt/slides/slide3.xml'
    frame = ('<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="40" name="Diagram 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="457200" y="1828800"/><a:ext cx="4114800" cy="1828800"/></p:xfrm>'
             '<a:graphic><a:graphicData uri="%s"><dgm:relIds xmlns:dgm="%s" r:dm="rId901" r:lo="rId902" r:qs="rId903" r:cs="rId904"/></a:graphicData></a:graphic></p:graphicFrame>') % (NS_DGM, NS_DGM)
    emf_pic = ('<p:pic><p:nvPicPr><p:cNvPr id="41" name="Drawing 1" descr="A drawing from another program"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId906"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>'
               '<p:spPr><a:xfrm><a:off x="457200" y="4114800"/><a:ext cx="1828800" cy="1371600"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>')
    nv = '<p:nvSpPr><p:cNvPr id="42" name="Equation 1"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>'
    xfrm = '<a:xfrm><a:off x="5486400" y="1828800"/><a:ext cx="2743200" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
    equation = ('<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" Requires="a14"><p:sp>' + nv + '<p:spPr>' + xfrm + '<a:noFill/></p:spPr>'
                '<p:txBody><a:bodyPr wrap="none"/><a:lstStyle/><a:p><a14:m><m:oMathPara xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:oMath><m:r><m:t>E=mc^2</m:t></m:r></m:oMath></m:oMathPara></a14:m></a:p></p:txBody></p:sp></mc:Choice>'
                '<mc:Fallback><p:sp>' + nv + '<p:spPr>' + xfrm + '<a:blipFill><a:blip r:embed="' + stand_rid + '"/><a:stretch><a:fillRect/></a:stretch></a:blipFill></p:spPr>'
                '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"><a:noFill/></a:rPr><a:t> </a:t></a:r></a:p></p:txBody></p:sp></mc:Fallback></mc:AlternateContent>')
    rels = ('<Relationship Id="rId901" Type="%s/diagramData" Target="../diagrams/data1.xml"/><Relationship Id="rId902" Type="%s/diagramLayout" Target="../diagrams/layout1.xml"/>'
            '<Relationship Id="rId903" Type="%s/diagramQuickStyle" Target="../diagrams/quickStyle1.xml"/><Relationship Id="rId904" Type="%s/diagramColors" Target="../diagrams/colors1.xml"/>'
            '<Relationship Id="rId905" Type="http://schemas.microsoft.com/office/2007/relationships/diagramDrawing" Target="../diagrams/drawing1.xml"/>'
            '<Relationship Id="rId906" Type="%s/image" Target="../media/drawing1.emf"/><Relationship Id="rId907" Type="%s/comments" Target="../comments/comment1.xml"/>') % (REL, REL, REL, REL, REL, REL)
    types = ('<Default Extension="emf" ContentType="image/x-emf"/>'
             '<Override PartName="/ppt/diagrams/data1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.diagramData+xml"/>'
             '<Override PartName="/ppt/diagrams/layout1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.diagramLayout+xml"/>'
             '<Override PartName="/ppt/diagrams/quickStyle1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.diagramStyle+xml"/>'
             '<Override PartName="/ppt/diagrams/colors1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.diagramColors+xml"/>'
             '<Override PartName="/ppt/diagrams/drawing1.xml" ContentType="application/vnd.ms-office.drawingml.diagramDrawing+xml"/>'
             '<Override PartName="/ppt/comments/comment1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.comments+xml"/>'
             '<Override PartName="/ppt/commentAuthors.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.commentAuthors+xml"/>')
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as out:
        for item in src.infolist():
            data = src.read(item.filename)
            if item.filename == slide3:
                text = data.decode('utf-8')
                # the stand-in picture itself goes: the equation's simpler copy uses its file
                a, b = text.index('<p:pic>'), text.index('</p:pic>') + len('</p:pic>')
                text = text[:a] + frame + emf_pic + equation + text[b:]
                assert '</p:spTree>' in text and 'xmlns:r=' in text
                data = text.encode('utf-8')
            elif item.filename == 'ppt/slides/_rels/slide3.xml.rels':
                data = data.replace(b'</Relationships>', rels.encode() + b'</Relationships>')
            elif item.filename == 'ppt/_rels/presentation.xml.rels':
                data = data.replace(b'</Relationships>', ('<Relationship Id="rId950" Type="%s/commentAuthors" Target="commentAuthors.xml"/></Relationships>' % REL).encode())
            elif item.filename == '[Content_Types].xml':
                assert b'Extension="emf"' not in data
                data = data.replace(b'</Types>', types.encode() + b'</Types>')
            out.writestr(item, data)
        assert 'ppt/diagrams/data1.xml' not in names
        out.writestr('ppt/media/drawing1.emf', emf())
        out.writestr('ppt/commentAuthors.xml', HEAD + '<p:cmAuthorLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cmAuthor id="0" name="Sam Reader" initials="SR" lastIdx="1" clrIdx="0"/></p:cmAuthorLst>')
        out.writestr('ppt/comments/comment1.xml', HEAD + '<p:cmLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cm authorId="0" dt="2026-12-01T10:00:00.000" idx="1"><p:pos x="10" y="10"/><p:text>Check this number before the meeting.</p:text></p:cm></p:cmLst>')
        out.writestr('ppt/diagrams/data1.xml', HEAD + ('<dgm:dataModel xmlns:dgm="%s" xmlns:a="%s"><dgm:ptLst><dgm:pt modelId="{00000000-0000-0000-0000-000000000000}" type="doc"><dgm:prSet/><dgm:spPr/><dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></dgm:t></dgm:pt>'
                     '<dgm:pt modelId="{00000000-0000-0000-0000-000000000001}"><dgm:prSet/><dgm:spPr/><dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Plan</a:t></a:r></a:p></dgm:t></dgm:pt>'
                     '<dgm:pt modelId="{00000000-0000-0000-0000-000000000002}"><dgm:prSet/><dgm:spPr/><dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Do</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst><dgm:cxnLst/><dgm:bg/><dgm:whole/>'
                     '<dgm:extLst><a:ext uri="http://schemas.microsoft.com/office/drawing/2008/diagram"><dsp:dataModelExt xmlns:dsp="%s" relId="rId905" minVer="http://schemas.openxmlformats.org/drawingml/2006/diagram"/></a:ext></dgm:extLst></dgm:dataModel>') % (NS_DGM, NS_A, NS_DSP))
        out.writestr('ppt/diagrams/layout1.xml', HEAD + '<dgm:layoutDef xmlns:dgm="%s" xmlns:a="%s" uniqueId="urn:example:insys-test/layout"><dgm:title val=""/><dgm:desc val=""/><dgm:catLst/><dgm:layoutNode name="root"/></dgm:layoutDef>' % (NS_DGM, NS_A))
        out.writestr('ppt/diagrams/quickStyle1.xml', HEAD + '<dgm:styleDef xmlns:dgm="%s" xmlns:a="%s" uniqueId="urn:example:insys-test/style"><dgm:title val=""/><dgm:desc val=""/><dgm:catLst/><dgm:scene3d><a:camera prst="orthographicFront"/><a:lightRig rig="threePt" dir="t"/></dgm:scene3d></dgm:styleDef>' % (NS_DGM, NS_A))
        out.writestr('ppt/diagrams/colors1.xml', HEAD + '<dgm:colorsDef xmlns:dgm="%s" xmlns:a="%s" uniqueId="urn:example:insys-test/colors"><dgm:title val=""/><dgm:desc val=""/><dgm:catLst/></dgm:colorsDef>' % (NS_DGM, NS_A))
        out.writestr('ppt/diagrams/drawing1.xml', HEAD + ('<dsp:drawing xmlns:dgm="%s" xmlns:dsp="%s" xmlns:a="%s"><dsp:spTree><dsp:nvGrpSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvGrpSpPr/></dsp:nvGrpSpPr><dsp:grpSpPr/>' % (NS_DGM, NS_DSP, NS_A))
                     + dsp_shape(0, 'Plan', '2E86C1') + dsp_shape(2057400, 'Do', 'C0392B') + '</dsp:spTree></dsp:drawing>')


def main():
    os.makedirs(OUT, exist_ok=True)
    objects(os.path.join(OUT, 'objects.pptx'))
    basic(os.path.join(OUT, 'basic.pptx'))
    kept(os.path.join(OUT, 'kept.pptx'))
    print('wrote', ', '.join(sorted(os.listdir(OUT))))


if __name__ == '__main__':
    sys.exit(main())
