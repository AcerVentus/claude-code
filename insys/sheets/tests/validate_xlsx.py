"""Check an .xlsx file against the Office Open XML schemas and open it with openpyxl.

Usage: python3 validate_xlsx.py <schema folder> <file.xlsx> [more files]
Prints one line per problem and exits with 1 when there is any.
The schema folder holds sml.xsd, dml-chart.xsd and dml-spreadsheetDrawing.xsd (ISO/IEC 29500-4).
"""
import sys
import zipfile
from pathlib import Path

from lxml import etree

SCHEMA_FOR = [
    ("xl/workbook.xml", "sml.xsd"),
    ("xl/styles.xml", "sml.xsd"),
    ("xl/sharedStrings.xml", "sml.xsd"),
    ("xl/metadata.xml", "sml.xsd"),
    ("xl/worksheets/", "sml.xsd"),
    ("xl/charts/", "dml-chart.xsd"),
    ("xl/drawings/", "dml-spreadsheetDrawing.xsd"),
]


def main():
    schema_dir = Path(sys.argv[1])
    cache = {}
    problems = 0
    for name in sys.argv[2:]:
        with zipfile.ZipFile(name) as z:
            names = z.namelist()
            if names[0] != "[Content_Types].xml":
                print(f"{name}: [Content_Types].xml is not the first entry")
                problems += 1
            types = etree.fromstring(z.read("[Content_Types].xml"))
            declared = {o.get("PartName") for o in types if o.tag.endswith("Override")}
            for part in names:
                data = z.read(part)
                if part.endswith(".xml") or part.endswith(".rels"):
                    try:
                        doc = etree.fromstring(data)
                    except etree.XMLSyntaxError as e:
                        print(f"{name}: {part}: not well formed: {e}")
                        problems += 1
                        continue
                else:
                    continue
                if part.endswith(".rels"):
                    base = Path(part).parent.parent
                    for rel in doc:
                        if rel.get("TargetMode") == "External":
                            continue
                        target = rel.get("Target")
                        full = target[1:] if target.startswith("/") else str((base / target)).replace("\\", "/")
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
                if part.startswith("xl/") and "/" + part not in declared and not part.endswith(".rels"):
                    print(f"{name}: {part}: no content type")
                    problems += 1
                for prefix, xsd in SCHEMA_FOR:
                    if part == prefix or (prefix.endswith("/") and part.startswith(prefix) and "/_rels/" not in part):
                        if xsd not in cache:
                            cache[xsd] = etree.XMLSchema(etree.parse(str(schema_dir / xsd)))
                        schema = cache[xsd]
                        if not schema.validate(doc):
                            for err in list(schema.error_log)[:8]:
                                # Excel itself writes xml:space on <t>; the published schema leaves it out
                                if "namespace}space' is not allowed" in err.message:
                                    continue
                                print(f"{name}: {part}: line {err.line}: {err.message}")
                                problems += 1
                        break
        try:
            import openpyxl
            openpyxl.load_workbook(name)
        except Exception as e:  # noqa: BLE001
            print(f"{name}: openpyxl could not open it: {e}")
            problems += 1
    print("ok" if not problems else f"{problems} problems")
    sys.exit(1 if problems else 0)


main()
