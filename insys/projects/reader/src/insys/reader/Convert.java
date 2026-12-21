// InSys Projects: the file reader that runs beside the app.
//
// The app itself reads and writes Microsoft Project XML and Primavera XER. This small program
// turns the files it cannot read on its own (Microsoft Project .mpp, .mpt and .mpx, Primavera
// P6 XML) into one of those two, and writes Primavera P6 XML from an XER file. The reading and
// writing is done by the MPXJ library (LGPL, https://www.mpxj.org), used unchanged.
//
//   Convert --in FILE --out FILE --to mspdi|xer|pmxml [--baseline FILE]
//
// It prints one line of JSON: {"ok":true,...} or {"ok":false,"code":"...","error":"..."}.
package insys.reader;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.List;

import org.mpxj.Duration;
import org.mpxj.ProjectFile;
import org.mpxj.ProjectProperties;
import org.mpxj.Task;
import org.mpxj.TimeUnit;
import org.mpxj.mspdi.MSPDIWriter;
import org.mpxj.primavera.PrimaveraPMFileWriter;
import org.mpxj.primavera.PrimaveraXERFileWriter;
import org.mpxj.reader.UniversalProjectReader;

public final class Convert {
  private Convert() {
  }

  public static void main(String[] args) {
    // Only the answer goes to standard output; anything a library prints goes to standard error.
    PrintStream answer = new PrintStream(new java.io.FileOutputStream(java.io.FileDescriptor.out), true, StandardCharsets.UTF_8);
    System.setOut(System.err);
    int code;
    String line;
    try {
      line = run(args);
      code = 0;
    } catch (Problem p) {
      line = "{\"ok\":false,\"code\":" + quote(p.code) + ",\"error\":" + quote(p.getMessage()) + "}";
      code = 2;
    } catch (OutOfMemoryError e) {
      line = "{\"ok\":false,\"code\":\"memory\",\"error\":\"The file is too large to read.\"}";
      code = 3;
    } catch (Throwable t) {
      String text = String.valueOf(t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage());
      String kind = text.toLowerCase().contains("password") ? "password" : "unreadable";
      line = "{\"ok\":false,\"code\":" + quote(kind) + ",\"error\":" + quote(text) + "}";
      t.printStackTrace(System.err);
      code = 2;
    }
    answer.println(line);
    answer.flush();
    System.exit(code);
  }

  private static final class Problem extends Exception {
    private static final long serialVersionUID = 1L;
    final String code;

    Problem(String code, String message) {
      super(message);
      this.code = code;
    }
  }

  private static String run(String[] args) throws Exception {
    String in = null, out = null, to = null, baseline = null;
    for (int i = 0; i + 1 < args.length; i += 2) {
      if (args[i].equals("--in")) in = args[i + 1];
      else if (args[i].equals("--out")) out = args[i + 1];
      else if (args[i].equals("--to")) to = args[i + 1];
      else if (args[i].equals("--baseline")) baseline = args[i + 1];
    }
    if (in == null || out == null || to == null) throw new Problem("usage", "Convert --in FILE --out FILE --to mspdi|xer|pmxml");

    List<ProjectFile> all = new UniversalProjectReader().readAll(new File(in));
    if (all == null || all.isEmpty()) throw new Problem("unknown", "This is not a kind of project file that can be read.");
    // A Primavera file can hold several projects: the one marked for export is the one meant, else the first.
    ProjectFile project = all.get(0);
    for (ProjectFile p : all) {
      if (p.getProjectProperties().getExportFlag()) {
        project = p;
        break;
      }
    }
    ProjectProperties props = project.getProjectProperties();

    try (OutputStream stream = new FileOutputStream(out)) {
      switch (to) {
        case "mspdi":
          new MSPDIWriter().write(project, stream);
          break;
        case "xer":
          new PrimaveraXERFileWriter().write(project, stream);
          break;
        case "pmxml": {
          PrimaveraPMFileWriter writer = new PrimaveraPMFileWriter();
          if (baseline != null) {
            // The baseline is a second project in the same form; its activities are matched by their IDs.
            ProjectFile base = new UniversalProjectReader().read(new File(baseline));
            if (base == null) throw new Problem("unknown", "The baseline could not be read.");
            project.setBaseline(base);
            writer.setWriteBaselines(true);
          }
          writer.write(project, stream);
          break;
        }
        default:
          throw new Problem("usage", "Unknown format: " + to);
      }
    }

    StringBuilder json = new StringBuilder(256);
    json.append("{\"ok\":true");
    field(json, "type", props.getFileType());
    field(json, "application", props.getFileApplication());
    if (props.getMppFileType() != null) json.append(",\"mpp\":").append(props.getMppFileType().intValue());
    field(json, "name", props.getName() != null ? props.getName() : props.getProjectTitle());
    json.append(",\"projects\":").append(all.size());
    json.append(",\"tasks\":").append(project.getTasks().size());

    // A Primavera XML file can carry a baseline beside the project. An XER file has no place for one, so
    // the baseline dates travel here, by activity id. (Without a baseline in the file MPXJ gives the
    // planned dates as the baseline, as Primavera shows them; that is not a baseline to keep.)
    if (to.equals("xer") && project.getBaseline() != null) {
      StringBuilder rows = new StringBuilder();
      for (Task task : project.getTasks()) {
        String id = task.getActivityID();
        LocalDateTime start = task.getBaselineStart(), finish = task.getBaselineFinish();
        if (id == null || start == null || finish == null) continue;
        if (rows.length() > 0) rows.append(',');
        rows.append("{\"id\":").append(quote(id)).append(",\"start\":").append(quote(stamp(start))).append(",\"finish\":").append(quote(stamp(finish)));
        Duration length = task.getBaselineDuration();
        if (length != null) rows.append(",\"hours\":").append(number(length.convertUnits(TimeUnit.HOURS, props).getDuration()));
        Duration work = task.getBaselineWork();
        if (work != null) rows.append(",\"work\":").append(number(work.convertUnits(TimeUnit.HOURS, props).getDuration()));
        Number cost = task.getBaselineCost();
        if (cost != null) rows.append(",\"cost\":").append(number(cost.doubleValue()));
        rows.append('}');
      }
      if (rows.length() > 0) json.append(",\"baseline\":[").append(rows).append(']');
    }
    // The start and finish the file gives each activity, as read from it, so that the app can say how far
    // its own dates are from them. (The XER file written above carries dates worked out by MPXJ.)
    if (to.equals("xer") && !"XER".equals(props.getFileType())) {
      StringBuilder rows = new StringBuilder();
      for (Task task : project.getTasks()) {
        String id = task.getActivityID();
        LocalDateTime start = task.getStart(), finish = task.getFinish();
        if (id == null || start == null || finish == null || task.getSummary()) continue;
        if (rows.length() > 0) rows.append(',');
        rows.append("{\"id\":").append(quote(id)).append(",\"start\":").append(quote(stamp(start))).append(",\"finish\":").append(quote(stamp(finish))).append('}');
      }
      if (rows.length() > 0) json.append(",\"dates\":[").append(rows).append(']');
    }
    json.append('}');
    return json.toString();
  }

  private static String stamp(LocalDateTime t) {
    return String.format(java.util.Locale.ROOT, "%04d-%02d-%02dT%02d:%02d", t.getYear(), t.getMonthValue(), t.getDayOfMonth(), t.getHour(), t.getMinute());
  }

  private static String number(double v) {
    if (Double.isNaN(v) || Double.isInfinite(v)) return "0";
    return String.valueOf(Math.round(v * 10000.0) / 10000.0);
  }

  private static void field(StringBuilder json, String name, String value) {
    if (value != null) json.append(",\"").append(name).append("\":").append(quote(value));
  }

  private static String quote(String s) {
    StringBuilder b = new StringBuilder(s.length() + 8).append('"');
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      if (c == '"' || c == '\\') b.append('\\').append(c);
      else if (c < 0x20 || c == 0x2028 || c == 0x2029) b.append(String.format(java.util.Locale.ROOT, "\\u%04x", (int) c));
      else b.append(c);
    }
    return b.append('"').toString();
  }
}
