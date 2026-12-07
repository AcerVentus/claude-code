"""Read a Word file with python-docx and print what it holds as JSON, so the tests can check
a file InSys Writer wrote with a reader the app did not write.  Usage: python3 read_docx.py <file.docx>"""
import json
import sys

from docx import Document

doc = Document(sys.argv[1])
out = {
    "title": doc.core_properties.title,
    "author": doc.core_properties.author,
    "paragraphs": [{"text": p.text, "style": p.style.name, "bold": [r.text for r in p.runs if r.bold], "italic": [r.text for r in p.runs if r.italic]} for p in doc.paragraphs],
    "tables": [[[c.text for c in row.cells] for row in t.rows] for t in doc.tables],
    "sections": [{"w": round(s.page_width.pt, 1), "h": round(s.page_height.pt, 1), "left": round(s.left_margin.pt, 1),
                  "header": [p.text for p in s.header.paragraphs], "footer": [p.text for p in s.footer.paragraphs]} for s in doc.sections],
    "pictures": len(doc.inline_shapes),
    "styles": sorted(s.name for s in doc.styles if s.type == 1)[:60],
}
print(json.dumps(out))
