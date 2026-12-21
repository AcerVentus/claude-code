"""Checks InSys Projects against MPXJ, an independent library for project files that has its own
implementation of Microsoft Project's scheduling rules.

    check_schedule.py has-mpxj                 prints "yes" when MPXJ and Java can be used
    check_schedule.py schedule FILE...         MPXJ reads each Microsoft Project XML file, works out the
                                               schedule itself from the project's start date, and prints
                                               the dates and slack it gets, as JSON (one entry per file)
    check_schedule.py read FILE...             what MPXJ sees in each file (any format it reads), as JSON
    check_schedule.py convert IN OUT FORMAT    MPXJ reads IN and writes OUT as mspdi, xer or pmxml
"""
import json
import sys


def start_mpxj():
    import jpype
    import mpxj  # noqa: F401  (adds the Java libraries to the class path)
    if not jpype.isJVMStarted():
        jpype.startJVM("-Xss8m")


def stamp(v):
    return None if v is None else str(v)[:16]


def minutes(d, props):
    if d is None:
        return None
    from org.mpxj import Duration, TimeUnit
    return float(Duration.convertUnits(d.getDuration(), d.getUnits(), TimeUnit.MINUTES, props).getDuration())


def task_rows(project, scheduled):
    props = project.getProjectProperties()
    rows = []
    for t in project.getTasks():
        if t.getID() is None or int(t.getID()) == 0 or t.getName() is None:
            continue
        row = {
            "id": int(t.getID()), "name": str(t.getName()), "level": int(t.getOutlineLevel()), "summary": bool(t.getSummary()),
            "start": stamp(t.getStart()), "finish": stamp(t.getFinish()),
            "es": stamp(t.getEarlyStart()), "ef": stamp(t.getEarlyFinish()), "ls": stamp(t.getLateStart()), "lf": stamp(t.getLateFinish()),
        }
        if scheduled:
            row["totalSlack"] = minutes(t.getTotalSlack(), props)
            row["freeSlack"] = minutes(t.getFreeSlack(), props)
            row["critical"] = bool(t.getCritical())
        rows.append(row)
    return rows


def schedule(path):
    from org.mpxj.reader import UniversalProjectReader
    from org.mpxj.cpm import MicrosoftScheduler
    project = UniversalProjectReader().read(path)
    start = project.getProjectProperties().getStartDate()
    try:
        MicrosoftScheduler().schedule(project, start)
    except Exception as e:  # MPXJ could not schedule this file
        return {"error": str(e)}
    props = project.getProjectProperties()
    return {"start": stamp(props.getStartDate()), "finish": stamp(props.getFinishDate()), "tasks": task_rows(project, True)}


def read(path):
    from org.mpxj.reader import UniversalProjectReader
    from java.time import DayOfWeek
    project = UniversalProjectReader().read(path)
    props = project.getProjectProperties()
    num = lambda v: None if v is None else float(v.doubleValue()) if hasattr(v, "doubleValue") else float(v)
    tasks = []
    for t in project.getTasks():
        if t.getID() is None or int(t.getID()) == 0 or t.getName() is None:
            continue
        cal = t.getCalendar()
        tasks.append({
            "id": int(t.getID()), "name": str(t.getName()), "level": int(t.getOutlineLevel()), "summary": bool(t.getSummary()), "milestone": bool(t.getMilestone()),
            "wbs": None if t.getWBS() is None else str(t.getWBS()),
            "start": stamp(t.getStart()), "finish": stamp(t.getFinish()), "duration": minutes(t.getDuration(), props),
            "durationUnits": None if t.getDuration() is None else str(t.getDuration().getUnits()),
            "percent": num(t.getPercentageComplete()) or 0.0, "actualStart": stamp(t.getActualStart()), "actualFinish": stamp(t.getActualFinish()),
            "constraint": None if t.getConstraintType() is None else str(t.getConstraintType().name()), "constraintDate": stamp(t.getConstraintDate()),
            "deadline": stamp(t.getDeadline()), "calendar": None if cal is None else str(cal.getName()), "priority": None if t.getPriority() is None else int(t.getPriority().getValue()),
            "type": None if t.getType() is None else str(t.getType().name()), "notes": str(t.getNotes() or ""),
            "work": minutes(t.getWork(), props), "cost": num(t.getCost()), "fixedCost": num(t.getFixedCost()), "actualCost": num(t.getActualCost()),
            "critical": bool(t.getCritical()), "totalSlack": minutes(t.getTotalSlack(), props),
            "baselineStart": stamp(t.getBaselineStart()), "baselineFinish": stamp(t.getBaselineFinish()), "baselineCost": num(t.getBaselineCost()),
            "links": sorted([[int(r.getPredecessorTask().getID()), str(r.getType().name()), float(r.getLag().getDuration()), str(r.getLag().getUnits())] for r in t.getPredecessors()]),
            "resources": sorted([[str(a.getResource().getName()), num(a.getUnits()), minutes(a.getWork(), props), num(a.getCost())] for a in t.getResourceAssignments() if a.getResource() is not None]),
        })
    resources = []
    for r in project.getResources():
        if r.getName() is None:
            continue
        rate = r.getStandardRate()
        cal = r.getCalendar()
        resources.append({"name": str(r.getName()), "type": str(r.getType().name()), "max": num(r.getMaxUnits()), "rate": None if rate is None else float(rate.getAmount()),
                          "rateUnits": None if rate is None else str(rate.getUnits()), "perUse": num(r.getCostPerUse()), "group": str(r.getGroup() or ""),
                          "calendar": None if cal is None else str(cal.getName()), "calendarParent": None if cal is None or cal.getParent() is None else str(cal.getParent().getName())})
    calendars = []
    for c in project.getCalendars():
        days = {}
        for d in range(1, 8):  # 1 = Monday
            day = DayOfWeek.of(d)
            hours = c.getHours(day)
            days[str(day)] = [[str(h.getStart())[:5], str(h.getEnd())[:5]] for h in hours] if hours is not None else None
        calendars.append({"name": str(c.getName()), "parent": None if c.getParent() is None else str(c.getParent().getName()), "days": days,
                          "exceptions": sorted([[str(e.getFromDate()), str(e.getToDate()), bool(e.getWorking())] for e in c.getCalendarExceptions()])})
    default = project.getDefaultCalendar()
    return {"name": None if props.getName() is None else str(props.getName()), "title": None if props.getProjectTitle() is None else str(props.getProjectTitle()),
            "start": stamp(props.getStartDate()), "finish": stamp(props.getFinishDate()), "statusDate": stamp(props.getStatusDate()),
            "calendar": None if default is None else str(default.getName()), "minutesPerDay": num(props.getMinutesPerDay()),
            "currency": None if props.getCurrencySymbol() is None else str(props.getCurrencySymbol()),
            "tasks": tasks, "resources": resources, "calendars": calendars}


def convert(src, dst, fmt):
    from org.mpxj.reader import UniversalProjectReader
    project = UniversalProjectReader().read(src)
    if fmt == "mspdi":
        from org.mpxj.mspdi import MSPDIWriter
        MSPDIWriter().write(project, dst)
    elif fmt == "xer":
        from org.mpxj.primavera import PrimaveraXERFileWriter
        PrimaveraXERFileWriter().write(project, dst)
    elif fmt == "pmxml":
        from org.mpxj.primavera import PrimaveraPMFileWriter
        PrimaveraPMFileWriter().write(project, dst)
    else:
        raise SystemExit("unknown format %s" % fmt)
    return {"ok": True}


def main(argv):
    kind = argv[1]
    if kind == "has-mpxj":
        try:
            start_mpxj()
            from org.mpxj.cpm import MicrosoftScheduler  # noqa: F401
            print("yes")
        except Exception as e:  # no Java, or MPXJ not installed, or too old to schedule
            print("no: %s" % e)
        return
    start_mpxj()
    if kind == "convert":
        print(json.dumps(convert(argv[2], argv[3], argv[4])))
        return
    fn = {"schedule": schedule, "read": read}[kind]
    out = []
    for path in argv[2:]:
        try:
            out.append(fn(path))
        except Exception as e:  # report it against this file and carry on with the rest
            out.append({"error": str(e)})
    print(json.dumps(out))


if __name__ == "__main__":
    main(sys.argv)
