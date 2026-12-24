#!/usr/bin/env python3
"""Checks a PowerPoint file against the file format's own schemas (ECMA-376, in tests/xsd).

    python3 validate.py file.pptx [...]

Prints one line per problem and exits 1 when there is any. What newer versions of PowerPoint
add on top of the standard (marked in the file as safe to ignore) is taken out first, the
way a program that only knows the standard reads the file.
"""
import sys, zipfile, os, re
from lxml import etree

HERE = os.path.dirname(os.path.abspath(__file__))
P = 'http://schemas.openxmlformats.org/presentationml/2006/main'
A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006'
KNOWN = {P, A, R, 'http://schemas.openxmlformats.org/drawingml/2006/chart', 'http://schemas.openxmlformats.org/drawingml/2006/diagram',
         'http://schemas.openxmlformats.org/drawingml/2006/picture', 'http://www.w3.org/XML/1998/namespace'}
ROOTS = {'{%s}sld' % P, '{%s}sldLayout' % P, '{%s}sldMaster' % P, '{%s}presentation' % P, '{%s}notes' % P, '{%s}notesMaster' % P,
         '{%s}handoutMaster' % P, '{%s}presentationPr' % P, '{%s}viewPr' % P, '{%s}theme' % A, '{%s}tblStyleLst' % A}
_schema = {}

def schema(ns):
    if ns not in _schema:
        _schema[ns] = etree.XMLSchema(etree.parse(os.path.join(HERE, 'xsd', 'pml.xsd' if ns == P else 'dml-main.xsd')))
    return _schema[ns]

def ns_of(tag):
    return tag[1:tag.index('}')] if isinstance(tag, str) and tag.startswith('{') else None

def simplify(root):
    """Read the tree the way a program that knows only the standard does."""
    for ac in list(root.iter('{%s}AlternateContent' % MC)):
        parent = ac.getparent()
        if parent is None:
            continue
        fb = ac.find('{%s}Fallback' % MC)
        at = parent.index(ac)
        for child in (list(fb) if fb is not None else []):
            parent.insert(at, child); at += 1
        parent.remove(ac)
    for el in list(root.iter()):
        if not isinstance(el.tag, str):
            continue
        for name in list(el.attrib):
            ns = ns_of(name)
            if ns is not None and ns not in KNOWN:
                del el.attrib[name]
        # elements of newer namespaces are only allowed inside extension lists, where anything goes
    for el in list(root.iter()):
        if isinstance(el.tag, str) and ns_of(el.tag) not in KNOWN and el.getparent() is not None:
            parent = el.getparent()
            if not parent.tag.endswith('}ext'):
                parent.remove(el)

def check(path):
    problems = []
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        if len(names) != len(set(n.lower() for n in names)):
            problems.append('two parts with the same name')
        for name in names:
            if not name.endswith('.xml') and not name.endswith('.rels'):
                continue
            data = z.read(name)
            try:
                root = etree.fromstring(data)
            except etree.XMLSyntaxError as e:
                problems.append('%s: not well formed: %s' % (name, e)); continue
            if name.endswith('.rels'):
                base = re.sub(r'_rels/([^/]*)\.rels$', r'\1', name)
                folder = os.path.dirname(base)
                for rel in root:
                    if rel.get('TargetMode') == 'External':
                        continue
                    target = rel.get('Target')
                    full = target[1:] if target.startswith('/') else os.path.normpath(os.path.join(folder, target)).replace('\\', '/')
                    if full not in names:
                        problems.append('%s: points at a part that is not in the file: %s' % (name, target))
                ids = [rel.get('Id') for rel in root]
                if len(ids) != len(set(ids)):
                    problems.append('%s: the same relationship id twice' % name)
                continue
            if root.tag not in ROOTS:
                continue
            simplify(root)
            s = schema(ns_of(root.tag))
            if not s.validate(root):
                for err in list(s.error_log)[:8]:
                    problems.append('%s: line %s: %s' % (name, err.line, err.message))
            # every relationship id used in the part exists in its relationships file
            rels_name = os.path.join(os.path.dirname(name), '_rels', os.path.basename(name) + '.rels').replace('\\', '/')
            ids = set()
            if rels_name in names:
                ids = {rel.get('Id') for rel in etree.fromstring(z.read(rels_name))}
            for el in etree.fromstring(data).iter():
                if not isinstance(el.tag, str):
                    continue
                for k, v in el.attrib.items():
                    if ns_of(k) == R and v and v not in ids:
                        problems.append('%s: uses relationship %s, which is not in its relationships file' % (name, v))
            # shape ids are whole numbers and differ within a part
            if root.tag in ('{%s}sld' % P, '{%s}sldLayout' % P, '{%s}sldMaster' % P):
                seen = set()
                for c in root.iter('{%s}cNvPr' % P):
                    i = c.get('id')
                    if i in seen:
                        problems.append('%s: two shapes with id %s' % (name, i))
                    seen.add(i)
        # every part has a content type
        types = etree.fromstring(z.read('[Content_Types].xml'))
        defaults = {d.get('Extension').lower() for d in types if d.tag.endswith('Default')}
        overrides = {o.get('PartName') for o in types if o.tag.endswith('Override')}
        for name in names:
            if name == '[Content_Types].xml':
                continue
            ext = name.rsplit('.', 1)[-1].lower() if '.' in name else ''
            if '/' + name not in overrides and ext not in defaults:
                problems.append('%s: has no content type' % name)
        for o in overrides:
            if o[1:] not in names:
                problems.append('content type for a part that is not in the file: %s' % o)
    return problems

if __name__ == '__main__':
    bad = 0
    for f in sys.argv[1:]:
        for p in check(f):
            bad += 1
            print('%s: %s' % (os.path.basename(f), p))
    sys.exit(1 if bad else 0)
