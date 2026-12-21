"""Check a .docx file against the Office Open XML schemas and open it with python-docx.

Usage: python3 validate_docx.py <schema folder> <file.docx> [more files]
Prints one line per problem and exits with 1 when there is any.
The schema folder holds wml.xsd and the files it includes (ISO/IEC 29500-4).
Pass "-" as the schema folder to skip the schema check and only do the others.
"""
import sys
import zipfile
from pathlib import Path

from lxml import etree

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
WML_PARTS = ("word/document.xml", "word/styles.xml", "word/numbering.xml", "word/settings.xml", "word/footnotes.xml",
             "word/endnotes.xml", "word/comments.xml")
# Things Word itself writes that the published schema does not list.
KNOWN_OK = (
    "namespace}space' is not allowed",          # xml:space on w:t
    "wordml}paraId' is not allowed",            # w14:paraId on comment paragraphs
)


def main():
    schema_dir = None if sys.argv[1] == "-" else Path(sys.argv[1])
    schema = etree.XMLSchema(etree.parse(str(schema_dir / "wml.xsd"))) if schema_dir else None
    problems = 0
    for name in sys.argv[2:]:
        with zipfile.ZipFile(name) as z:
            names = z.namelist()
            if names[0] != "[Content_Types].xml":
                print(f"{name}: [Content_Types].xml is not the first entry")
                problems += 1
            types = etree.fromstring(z.read("[Content_Types].xml"))
            declared = {o.get("PartName") for o in types if o.tag.endswith("Override")}
            defaults = {o.get("Extension").lower() for o in types if o.tag.endswith("Default")}
            ids = {}
            for part in names:
                ext = part.rsplit(".", 1)[-1].lower()
                if "/" + part not in declared and ext not in defaults:
                    print(f"{name}: {part}: no content type")
                    problems += 1
                if not (part.endswith(".xml") or part.endswith(".rels")):
                    continue
                try:
                    doc = etree.fromstring(z.read(part))
                except etree.XMLSyntaxError as e:
                    print(f"{name}: {part}: not well formed: {e}")
                    problems += 1
                    continue
                if part.endswith(".rels"):
                    base = Path(part).parent.parent
                    seen = set()
                    for rel in doc:
                        if rel.get("Id") in seen:
                            print(f"{name}: {part}: relationship id {rel.get('Id')} is used twice")
                            problems += 1
                        seen.add(rel.get("Id"))
                        if rel.get("TargetMode") == "External":
                            continue
                        target = rel.get("Target")
                        full = target[1:] if target.startswith("/") else str(base / target).replace("\\", "/")
                        parts = []
                        for seg in full.split("/"):
                            if seg == "..":
                                parts.pop()
                            elif seg not in ("", "."):
                                parts.append(seg)
                        if "/".join(parts) not in names:
                            print(f"{name}: {part}: target {target} does not exist")
                            problems += 1
                    continue
                is_wml = part in WML_PARTS or part.startswith("word/header") or part.startswith("word/footer")
                if is_wml:
                    # every r:id used in the part must be in the part's relationships
                    rels_name = f"{Path(part).parent}/_rels/{Path(part).name}.rels"
                    have = set()
                    if rels_name in names:
                        have = {r.get("Id") for r in etree.fromstring(z.read(rels_name))}
                    R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                    for el in doc.iter():
                        for key in (f"{{{R}}}id", f"{{{R}}}embed"):
                            rid = el.get(key)
                            if rid and rid not in have:
                                print(f"{name}: {part}: {rid} is not in the part's relationships")
                                problems += 1
                    # ids that must be unique in the document
                    for tag in ("bookmarkStart", "ins", "del"):
                        for el in doc.iter(f"{{{W}}}{tag}"):
                            key = ("change" if tag != "bookmarkStart" else "bookmark", el.get(f"{{{W}}}id"))
                            if key in ids:
                                print(f"{name}: {part}: {key[0]} id {key[1]} is used twice")
                                problems += 1
                            ids[key] = True
                if is_wml and schema is not None and not schema.validate(doc):
                    shown = 0
                    for err in schema.error_log:
                        if any(k in err.message for k in KNOWN_OK):
                            continue
                        print(f"{name}: {part}: line {err.line}: {err.message}")
                        problems += 1
                        shown += 1
                        if shown >= 8:
                            break
        main_type = next((o.get("ContentType") for o in types if o.get("PartName") == "/word/document.xml"), "")
        if name.lower().endswith(".dotx"):
            # python-docx only opens documents; for a template the type of the main part is checked instead
            if not main_type.endswith("wordprocessingml.template.main+xml"):
                print(f"{name}: a template's main part has the type {main_type}")
                problems += 1
            continue
        try:
            import docx
            docx.Document(name)
        except Exception as e:  # noqa: BLE001
            print(f"{name}: python-docx could not open it: {e}")
            problems += 1
    print("ok" if not problems else f"{problems} problems")
    sys.exit(1 if problems else 0)


main()
