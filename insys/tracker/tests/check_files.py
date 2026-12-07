"""Reads files written by InSys Tracker with other programs' libraries and prints what they see as JSON.

    check_files.py xlsx FILE            every sheet's cells, read with openpyxl
    check_files.py ics FILE             the events, read with icalendar
    check_files.py mspdi FILE           the tasks, read with MPXJ (Microsoft Project formats)
    check_files.py mspdi-rewrite IN OUT MPXJ reads IN and writes it again as Microsoft Project XML
    check_files.py has-mpxj             prints "yes" when MPXJ and Java can be used
"""
import json
import sys


def xlsx(path):
    import datetime
    import openpyxl
    wb = openpyxl.load_workbook(path)
    out = {}
    for ws in wb.worksheets:
        rows = []
        for row in ws.iter_rows(values_only=True):
            rows.append([v.date().isoformat() if isinstance(v, datetime.datetime) else v for v in row])
        out[ws.title] = {"rows": rows, "freeze": ws.freeze_panes, "filter": ws.auto_filter.ref, "bold": bool(ws["A1"].font.b)}
    return out


def ics(path):
    import icalendar
    with open(path, "rb") as f:
        cal = icalendar.Calendar.from_ical(f.read())
    events = []
    for e in cal.walk("VEVENT"):
        events.append({"uid": str(e["UID"]), "summary": str(e["SUMMARY"]), "start": e["DTSTART"].dt.isoformat(), "end": e["DTEND"].dt.isoformat(),
                       "description": str(e.get("DESCRIPTION", ""))})
    return {"name": str(cal.get("X-WR-CALNAME", "")), "events": events}


def start_mpxj():
    import jpype
    import mpxj  # noqa: F401  (adds the Java libraries to the class path)
    if not jpype.isJVMStarted():
        jpype.startJVM()


def mspdi(path):
    start_mpxj()
    from org.mpxj.reader import UniversalProjectReader
    project = UniversalProjectReader().read(path)
    day = lambda v: None if v is None else str(v)[:10]
    tasks = []
    for t in project.getTasks():
        if t.getName() is None:
            continue
        tasks.append({
            "id": int(t.getID()), "name": str(t.getName()), "level": int(t.getOutlineLevel()), "start": day(t.getStart()), "finish": day(t.getFinish()),
            "days": None if t.getDuration() is None else float(t.getDuration().getDuration()), "percent": float(t.getPercentageComplete() or 0),
            "milestone": bool(t.getMilestone()), "summary": bool(t.getSummary()), "notes": str(t.getNotes() or ""), "priority": int(t.getPriority().getValue()),
            "links": [[str(r.getPredecessorTask().getName()), str(r.getType()), float(r.getLag().getDuration())] for r in t.getPredecessors()],
            "people": [str(a.getResource().getName()) for a in t.getResourceAssignments() if a.getResource() is not None],
        })
    cal = project.getDefaultCalendar()
    from java.time import DayOfWeek
    working = [d for d in range(1, 8) if cal.isWorkingDay(DayOfWeek.of(d))]  # 1 = Monday
    return {"name": str(project.getProjectProperties().getName()), "tasks": tasks, "people": [str(r.getName()) for r in project.getResources() if r.getName() is not None], "workingDays": working}


def mspdi_rewrite(src, dst):
    start_mpxj()
    from org.mpxj.reader import UniversalProjectReader
    from org.mpxj.mspdi import MSPDIWriter
    MSPDIWriter().write(UniversalProjectReader().read(src), dst)
    return {"ok": True}


def main(argv):
    kind = argv[1]
    if kind == "has-mpxj":
        try:
            start_mpxj()
            print("yes")
        except Exception as e:  # no Java, or MPXJ not installed
            print("no: %s" % e)
        return
    result = {"xlsx": xlsx, "ics": ics, "mspdi": mspdi}[kind](argv[2]) if kind != "mspdi-rewrite" else mspdi_rewrite(argv[2], argv[3])
    print(json.dumps(result))


if __name__ == "__main__":
    main(sys.argv)
