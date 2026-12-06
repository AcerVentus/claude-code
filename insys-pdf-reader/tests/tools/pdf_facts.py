"""Dump structural facts about a PDF as JSON (independent of the app's own code)."""
import sys, json
import pikepdf
from pikepdf import Name, Dictionary, Array

pdf = pikepdf.open(sys.argv[1], password=sys.argv[2] if len(sys.argv) > 2 else "")
pages = list(pdf.pages)
index = {p.objgen: i for i, p in enumerate(pages)}

def named_dests():
    out = {}
    def walk(node):
        if "/Names" in node:
            arr = node.Names
            for i in range(0, len(arr), 2):
                out[str(arr[i])] = arr[i + 1]
        for k in node.get("/Kids", []):
            walk(k)
    if "/Names" in pdf.Root and "/Dests" in pdf.Root.Names:
        walk(pdf.Root.Names.Dests)
    if "/Dests" in pdf.Root:
        for k, v in pdf.Root.Dests.items():
            out[k[1:]] = v
    return out
NAMED = named_dests()

def dest_page(d):
    if d is None: return None
    if isinstance(d, (pikepdf.String, pikepdf.Name)):
        d = NAMED.get(str(d).lstrip("/"))
        if d is None: return "unresolved"
    if isinstance(d, Dictionary): d = d.get("/D")
    if isinstance(d, Array) and len(d):
        try:
            return index.get(d[0].objgen, "dangling")
        except Exception:
            return "dangling"
    return None

def target(obj):
    if "/Dest" in obj: return dest_page(obj.Dest)
    if "/A" in obj and obj.A.get("/S") == Name.GoTo: return dest_page(obj.A.get("/D"))
    return None

def outline(node, depth=0):
    res = []
    cur = node.get("/First")
    while cur is not None:
        res.append({"title": str(cur.Title), "page": target(cur), "count": int(cur.get("/Count", 0)), "children": outline(cur, depth + 1)})
        cur = cur.get("/Next")
    return res

def fields():
    out = []
    def walk(f, prefix):
        name = prefix + ("." if prefix and "/T" in f else "") + (str(f.T) if "/T" in f else "")
        kids = f.get("/Kids")
        if kids is not None and any("/T" in k for k in kids):
            for k in kids: walk(k, name)
            return
        widgets = list(kids) if kids is not None else [f]
        out.append({"name": name, "ft": str(f.get("/FT", "")), "value": str(f.get("/V", "")),
                    "pages": [index.get(w.P.objgen, "dangling") if "/P" in w else None for w in widgets]})
    if "/AcroForm" in pdf.Root:
        for f in pdf.Root.AcroForm.get("/Fields", []): walk(f, "")
    return out

def struct():
    if "/StructTreeRoot" not in pdf.Root: return None
    root = pdf.Root.StructTreeRoot
    elems = []
    def walk(el):
        if not isinstance(el, Dictionary): return
        if el.get("/Type") in (Name.MCR, Name.OBJR): return
        if "/S" in el:
            pg = el.get("/Pg")
            elems.append({"s": str(el.S), "page": (index.get(pg.objgen, "dangling") if pg is not None else None),
                          "actual": str(el.get("/ActualText", ""))})
        k = el.get("/K")
        if isinstance(k, Array):
            for x in k: walk(x)
        elif k is not None: walk(k)
    walk(root.get("/K")) if not isinstance(root.get("/K"), Array) else [walk(x) for x in root.K]
    pt = [int(x) for i, x in enumerate(root.ParentTree.Nums) if i % 2 == 0] if "/ParentTree" in root else []
    ids = [str(x) for i, x in enumerate(root.IDTree.Names) if i % 2 == 0] if "/IDTree" in root else []
    return {"elems": elems, "parentKeys": pt, "ids": ids}

info = {
    "pages": len(pages),
    "rotate": [int(p.get("/Rotate", 0)) for p in pages],
    "boxes": [[round(float(x), 2) for x in (p.get("/CropBox") or p.MediaBox)] for p in pages],
    "outline": outline(pdf.Root.Outlines) if "/Outlines" in pdf.Root else [],
    "outlineCount": int(pdf.Root.Outlines.get("/Count", 0)) if "/Outlines" in pdf.Root else 0,
    "links": [[target(a) for a in p.get("/Annots", []) if a.get("/Subtype") == Name.Link] for p in pages],
    "annots": [[str(a.get("/Subtype")) for a in p.get("/Annots", [])] for p in pages],
    "fields": fields(),
    "struct": struct(),
    "labels": [str(l) for l in (pikepdf.Page(p).label for p in pages)],
    "openAction": dest_page(pdf.Root.get("/OpenAction")) if isinstance(pdf.Root.get("/OpenAction"), Array) else None,
    "objects": len(pdf.objects),
    "title": str(pdf.docinfo.get("/Title", "")),
}
# Every stream decoded and concatenated lets tests grep for leaked content.
if len(sys.argv) > 3:
    blob = b""
    for obj in pdf.objects:
        try:
            if isinstance(obj, pikepdf.Stream): blob += obj.read_bytes() + b"\n"
            else: blob += obj.unparse(resolved=True) + b"\n"
        except Exception:
            pass
    open(sys.argv[3], "wb").write(blob)
print(json.dumps(info))
