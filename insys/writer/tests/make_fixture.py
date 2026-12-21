"""Make a Word file with python-docx, so the tests can check that InSys Writer reads a file
that another program wrote.  Usage: python3 make_fixture.py <out.docx>"""
import base64
import io
import sys

from docx import Document
from docx.enum.section import WD_ORIENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.shared import Inches, Pt, RGBColor

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC")

doc = Document()
doc.core_properties.title = "Fixture title"
doc.core_properties.author = "Fixture Author"
doc.add_heading("Made by python-docx", level=0)
doc.add_heading("First part", level=1)
p = doc.add_paragraph("Plain then ")
r = p.add_run("bold")
r.bold = True
p.add_run(" then ")
r = p.add_run("italic green")
r.italic = True
r.font.color.rgb = RGBColor(0x00, 0x80, 0x00)
r.font.size = Pt(14)
p.add_run(" and ")
r = p.add_run("underlined")
r.underline = True
p = doc.add_paragraph("Centred line")
p.alignment = WD_ALIGN_PARAGRAPH.CENTER
doc.add_paragraph("Apples", style="List Bullet")
doc.add_paragraph("Pears", style="List Bullet")
doc.add_paragraph("Step one", style="List Number")
doc.add_paragraph("Step two", style="List Number")
doc.add_heading("A table", level=2)
t = doc.add_table(rows=2, cols=3)
t.style = "Table Grid"
for i, row in enumerate(t.rows):
    for j, cell in enumerate(row.cells):
        cell.text = f"r{i + 1}c{j + 1}"
doc.add_paragraph().add_run().add_picture(io.BytesIO(PNG), width=Inches(0.5))
doc.add_paragraph("Before the break").add_run().add_break(WD_BREAK.PAGE)
doc.add_paragraph("After the break")
sec = doc.sections[0]
sec.header.paragraphs[0].text = "Fixture header"
sec.footer.paragraphs[0].text = "Fixture footer"
new = doc.add_section()
new.orientation = WD_ORIENT.LANDSCAPE
new.page_width, new.page_height = new.page_height, new.page_width
doc.add_paragraph("On the wide page")
doc.save(sys.argv[1])
