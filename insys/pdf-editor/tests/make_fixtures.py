"""Builds the PDF files the automated tests work on. Run: python3 tests/make_fixtures.py"""
import io, os, random, sys
from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import A4, letter, landscape
from reportlab.lib.utils import ImageReader
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, FloatObject, NameObject, NumberObject, TextStringObject
from PIL import Image

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")
os.makedirs(OUT, exist_ok=True)
p = lambda name: os.path.join(OUT, name)


def photo(w, h, seed):
    """A noisy, photo-like picture that does not compress to nothing."""
    rnd = random.Random(seed)
    img = Image.new("RGB", (w, h))
    px = img.load()
    for y in range(h):
        for x in range(w):
            n = rnd.randint(-18, 18)
            px[x, y] = (max(0, min(255, int(120 + 100 * (x / w)) + n)), max(0, min(255, int(90 + 120 * (y / h)) + n)), max(0, min(255, 160 + n)))
    return img


def basic():
    c = canvas.Canvas(p("basic.pdf"), pagesize=A4)
    c.setTitle("Basic fixture"); c.setAuthor("InSys tests")
    for n in range(1, 6):
        c.bookmarkPage(f"p{n}")
        c.addOutlineEntry(f"Chapter {n}", f"p{n}", level=0)
        c.setFont("Helvetica-Bold", 24)
        c.drawString(72, 760, f"Page {n} heading")
        c.setFont("Times-Roman", 12)
        for i in range(12):
            c.drawString(72, 720 - i * 18, f"Line {i + 1} of page {n}: the quick brown fox jumps over the lazy dog.")
        c.setFont("Courier", 11)
        c.drawString(72, 480, f"UNIQUE-MARKER-{n:03d}")
        c.showPage()
    c.save()


def mixed():
    """Different sizes, a landscape page, a rotated page and a page with a crop box."""
    w = PdfWriter()
    def page(size, text):
        buf = io.BytesIO()
        c = canvas.Canvas(buf, pagesize=size)
        c.setFont("Helvetica", 18)
        c.drawString(60, size[1] - 80, text)
        c.rect(20, 20, size[0] - 40, size[1] - 40)
        c.save()
        return PdfReader(io.BytesIO(buf.getvalue())).pages[0]
    w.add_page(page(A4, "Mixed one portrait A4"))
    w.add_page(page(landscape(letter), "Mixed two landscape letter"))
    r = page(A4, "Mixed three rotated ninety"); r.rotate(90); w.add_page(r)
    r = page(A4, "Mixed four rotated two-seventy"); r.rotate(270); w.add_page(r)
    cb = page(A4, "Mixed five crop box")
    cb[NameObject("/CropBox")] = ArrayObject([FloatObject(40), FloatObject(100), FloatObject(500), FloatObject(800)])
    w.add_page(cb)
    r = page(A4, "Mixed six upside down"); r.rotate(180); w.add_page(r)
    with open(p("mixed.pdf"), "wb") as f:
        w.write(f)


def images():
    """Photos stored the three ways PDFs usually store them: JPEG, JPEG behind a text filter, and lossless."""
    tmp = os.path.join(OUT, "_tmp.pdf")
    c = canvas.Canvas(tmp, pagesize=A4)
    for n in range(3):
        photo(1800, 1300, n).save(p(f"_photo{n}.jpg"), "JPEG", quality=95)
        c.setFont("Helvetica", 14); c.drawString(72, 780, f"Photo page {n + 1} searchable caption")
        c.drawImage(p(f"_photo{n}.jpg"), 60, 300, width=475, height=343)  # kept as JPEG, behind ASCII85
        c.drawImage(ImageReader(photo(700, 500, 10 + n)), 60, 60, width=280, height=200)  # lossless
        c.showPage()
    c.save()
    # Rewrite the first page's JPEG as a plain JPEG stream, the most common form in the wild.
    r = PdfReader(tmp)
    w = PdfWriter()
    for pg in r.pages:
        w.add_page(pg)
    for name, xo in w.pages[0]["/Resources"]["/XObject"].items():
        xo = xo.get_object()
        f = xo.get("/Filter")
        if isinstance(f, list) and "/DCTDecode" in f:
            import base64
            raw = base64.a85decode(xo._data.strip(), adobe=True) if not xo._data.strip().startswith(b"<~") else base64.a85decode(xo._data.strip(), adobe=True)
            xo._data = raw
            xo[NameObject("/Filter")] = NameObject("/DCTDecode")
    with open(p("images.pdf"), "wb") as f:
        w.write(f)
    os.remove(tmp)
    for n in range(3):
        os.remove(p(f"_photo{n}.jpg"))


def form():
    c = canvas.Canvas(p("form.pdf"), pagesize=A4)
    c.setFont("Helvetica", 12)
    c.drawString(72, 760, "Name:"); c.drawString(72, 720, "Agree:"); c.drawString(72, 680, "Colour:")
    f = c.acroForm
    f.textfield(name="fullname", x=140, y=750, width=250, height=22, borderStyle="inset", forceBorder=True)
    f.checkbox(name="agree", x=140, y=712, size=18, buttonStyle="check", forceBorder=True)
    f.choice(name="colour", x=140, y=672, width=120, height=22, options=["Red", "Green", "Blue"], value="Red", forceBorder=True)
    c.save()


def encrypted():
    for name, user, owner in (("locked-user.pdf", "open-sesame", "owner-pass"), ("locked-owner.pdf", "", "owner-only")):
        r = PdfReader(p("basic.pdf"))
        w = PdfWriter()
        for pg in r.pages[:2]:
            w.add_page(pg)
        # owner-only file: nothing is allowed without the owner password
        w.encrypt(user_password=user, owner_password=owner, algorithm="AES-256", permissions_flag=(-1 if user else -3904))
        with open(p(name), "wb") as f:
            w.write(f)


def annotated():
    """A page with comments made by another program: a highlight, an underline and a sticky note."""
    r = PdfReader(p("basic.pdf"))
    w = PdfWriter()
    w.add_page(r.pages[0]); w.add_page(r.pages[1])
    def add(page, d):
        ref = w._add_object(DictionaryObject(d))
        if "/Annots" not in page:
            page[NameObject("/Annots")] = ArrayObject()
        page["/Annots"].append(ref)
    num = lambda xs: ArrayObject([FloatObject(x) for x in xs])
    pg = w.pages[0]
    add(pg, {NameObject("/Type"): NameObject("/Annot"), NameObject("/Subtype"): NameObject("/Highlight"), NameObject("/Rect"): num([72, 716, 300, 732]),
             NameObject("/QuadPoints"): num([72, 732, 300, 732, 72, 716, 300, 716]), NameObject("/C"): num([1, 0.9, 0.2]),
             NameObject("/Contents"): TextStringObject("Check this claim"), NameObject("/T"): TextStringObject("Asha"), NameObject("/F"): NumberObject(4)})
    add(pg, {NameObject("/Type"): NameObject("/Annot"), NameObject("/Subtype"): NameObject("/Underline"), NameObject("/Rect"): num([72, 698, 250, 714]),
             NameObject("/QuadPoints"): num([72, 714, 250, 714, 72, 698, 250, 698]), NameObject("/C"): num([0, 0.6, 0.2]),
             NameObject("/Contents"): TextStringObject(""), NameObject("/T"): TextStringObject("Asha"), NameObject("/F"): NumberObject(4)})
    add(pg, {NameObject("/Type"): NameObject("/Annot"), NameObject("/Subtype"): NameObject("/Text"), NameObject("/Rect"): num([400, 740, 420, 760]),
             NameObject("/Contents"): TextStringObject("A sticky note from elsewhere"), NameObject("/T"): TextStringObject("Ben"), NameObject("/Name"): NameObject("/Comment"),
             NameObject("/C"): num([1, 0.8, 0.3]), NameObject("/F"): NumberObject(4)})
    with open(p("annotated.pdf"), "wb") as f:
        w.write(f)


def pictures():
    photo(640, 420, 77).save(p("photo.jpg"), "JPEG", quality=88)
    img = Image.new("RGBA", (300, 120), (0, 0, 0, 0))
    for x in range(20, 280):
        for t in range(-2, 3):
            y = int(60 + 30 * __import__("math").sin(x / 22.0)) + t
            img.putpixel((x, y), (10, 30, 140, 255))
    img.save(p("stamp.png"))


if __name__ == "__main__":
    basic(); mixed(); images(); form(); encrypted(); annotated(); pictures()
    print("fixtures written to", OUT)
