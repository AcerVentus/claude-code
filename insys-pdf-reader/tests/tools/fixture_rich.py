"""Build a realistic 4-page fixture: bookmarks (explicit + named destinations),
internal links, form fields, page labels and a tagged structure tree.
usage: fixture_rich.py out.pdf [prefix]"""
import sys
from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import letter
import pikepdf
from pikepdf import Dictionary, Array, Name, String

out = sys.argv[1]
prefix = sys.argv[2] if len(sys.argv) > 2 else ""
tmp = out + ".tmp.pdf"
c = canvas.Canvas(tmp, pagesize=letter, pageCompression=0)
c.setTitle(prefix + "Rich fixture")
for i in range(1, 5):
    c.setFont("Helvetica", 18)
    c.drawString(72, 700, f"{prefix}Page {i} SECRET{i} text")
    c.bookmarkPage(f"{prefix}dest{i}")
    c.addOutlineEntry(f"{prefix}Chapter {i}", f"{prefix}dest{i}", level=0)
    if i == 2:
        c.addOutlineEntry(f"{prefix}Section 2.1", f"{prefix}dest2", level=1)
    # link to the next page (wraps around) and to page 1
    nxt = i % 4 + 1
    c.linkAbsolute(f"go {nxt}", f"{prefix}dest{nxt}", (72, 600, 200, 620))
    c.drawString(72, 605, f"to page {nxt}")
    c.acroForm.textfield(name=f"{prefix}name{i}", x=72, y=500, width=200, height=20, value=f"val{i}", forceBorder=True)
    if i in (1, 3):
        c.acroForm.radio(name=f"{prefix}choice", value=f"opt{i}", x=72, y=450, selected=(i == 1))
    c.showPage()
c.save()

pdf = pikepdf.open(tmp)
# Page labels: i, ii, then 1, 2
pdf.Root.PageLabels = Dictionary(Nums=Array([0, Dictionary(S=Name.r), 2, Dictionary(S=Name.D, P=String("P-"))]))
# Minimal structure tree: one /P element per page, plus an element with ActualText.
root = pdf.make_indirect(Dictionary(Type=Name.StructTreeRoot))
doc_el = pdf.make_indirect(Dictionary(Type=Name.StructElem, S=Name.Document, P=root))
kids = []
nums = []
ids = []
for i, page in enumerate(pdf.pages):
    el = pdf.make_indirect(Dictionary(Type=Name.StructElem, S=Name.P, P=doc_el, Pg=page.obj, K=0,
                                      ActualText=String(f"{prefix}ALTTEXT{i+1}"), ID=String(f"{prefix}id{i+1}")))
    span = pdf.make_indirect(Dictionary(Type=Name.StructElem, S=Name.Span, P=el,
                                        K=Dictionary(Type=Name.MCR, Pg=page.obj, MCID=1)))
    el.K = Array([0, span])
    kids.append(el)
    page.obj.StructParents = i
    nums += [i, Array([el, span])]
    ids += [String(f"{prefix}id{i+1}"), el]
doc_el.K = Array(kids)
root.K = doc_el
root.ParentTree = Dictionary(Nums=Array(nums))
root.IDTree = Dictionary(Names=Array(ids))
pdf.Root.StructTreeRoot = root
pdf.Root.MarkInfo = Dictionary(Marked=True)
# An explicit-destination bookmark and OpenAction pointing at page 2.
first = pdf.Root.Outlines.First
extra = pdf.make_indirect(Dictionary(Title=String(f"{prefix}Explicit to 2"), Parent=pdf.Root.Outlines,
                                     Dest=Array([pdf.pages[1].obj, Name.Fit])))
last = pdf.Root.Outlines.Last
last.Next = extra; extra.Prev = last; pdf.Root.Outlines.Last = extra
pdf.Root.Outlines.Count = int(pdf.Root.Outlines.Count) + 1
pdf.Root.OpenAction = Array([pdf.pages[1].obj, Name.Fit])
pdf.save(out, object_stream_mode=pikepdf.ObjectStreamMode.generate)
