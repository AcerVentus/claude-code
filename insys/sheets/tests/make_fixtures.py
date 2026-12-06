"""Make tests/fixtures/from-openpyxl.xlsx: a workbook written by another program, for the reading tests.

Run: python3 tests/make_fixtures.py   (needs openpyxl). The file it makes is kept in the repository.
"""
from datetime import date, datetime
from pathlib import Path

from openpyxl import Workbook
from openpyxl.chart import BarChart, LineChart, PieChart, Reference
from openpyxl.comments import Comment
from openpyxl.formatting.rule import CellIsRule, ColorScaleRule, DataBarRule, FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.table import Table

out = Path(__file__).parent / "fixtures" / "from-openpyxl.xlsx"
wb = Workbook()
ws = wb.active
ws.title = "Sales"
ws.append(["Region", "Month", "Units", "Price", "Total"])
rows = [("North", date(2024, 1, 31), 10, 2.5), ("South", date(2024, 2, 29), 4, 3.25), ("East", date(2024, 3, 31), 7, 1.75), ("West", date(2024, 4, 30), 12, 2.0)]
for i, (region, month, units, price) in enumerate(rows, start=2):
    ws.append([region, month, units, price, f"=C{i}*D{i}"])
    ws[f"B{i}"].number_format = "mmm yyyy"
    ws[f"D{i}"].number_format = "#,##0.00"
    ws[f"E{i}"].number_format = '"$"#,##0.00'
ws["A6"] = "Total"
ws["C6"] = "=SUM(C2:C5)"
ws["E6"] = "=SUM(E2:E5)"
ws["A8"] = "A note that is long"
ws["A9"] = True
ws["B9"] = datetime(2024, 5, 6, 13, 30)
ws["B9"].number_format = "yyyy-mm-dd hh:mm"
ws["C9"] = "=1/0"
ws["D9"] = '=IF(C6>30,"many","few")'
ws["E9"] = "=_xlfn.XLOOKUP(\"East\",A2:A5,C2:C5)"
ws["A10"] = "  padded  "
ws["A11"] = "=NoSuchFunction(1)"
for cell in ws[1]:
    cell.font = Font(bold=True, color="FFFFFF", name="Arial", size=12)
    cell.fill = PatternFill("solid", fgColor="1F7A48")
    cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    cell.border = Border(bottom=Side(style="medium", color="000000"))
ws["A6"].font = Font(italic=True, underline="single", strike=True)
ws["A8"].alignment = Alignment(indent=2, text_rotation=45)
ws["A8"].fill = PatternFill("solid", fgColor="FFFF00")
ws.column_dimensions["A"].width = 20
ws.column_dimensions["F"].hidden = True
ws.row_dimensions[1].height = 30
ws.row_dimensions[12].hidden = True
ws.merge_cells("A13:C14")
ws["A13"] = "merged"
ws.freeze_panes = "B2"
ws.auto_filter.ref = "A1:E5"
ws.sheet_properties.tabColor = "3FB97A"
ws["A16"].hyperlink = "https://example.com/page?x=1&y=2"
ws["A16"].value = "a link"
ws["A17"].comment = Comment("remember", "tester")
ws.conditional_formatting.add("C2:C5", CellIsRule(operator="greaterThan", formula=["8"], font=Font(bold=True, color="990000"), fill=PatternFill(bgColor="FFE0E0", fill_type="solid")))
ws.conditional_formatting.add("D2:D5", ColorScaleRule(start_type="min", start_color="FFFFFF", mid_type="percentile", mid_value=50, mid_color="FFEB84", end_type="max", end_color="63BE7B"))
ws.conditional_formatting.add("E2:E5", DataBarRule(start_type="min", end_type="max", color="638EC6"))
ws.conditional_formatting.add("A2:A5", FormulaRule(formula=["$C2>$D2*3"], fill=PatternFill(bgColor="00FFFF", fill_type="solid")))
dv = DataValidation(type="list", formula1='"North,South,East,West"', allow_blank=True)
dv.error = "Pick a region"
dv.errorTitle = "Region"
ws.add_data_validation(dv)
dv.add("A2:A5")
dv2 = DataValidation(type="whole", operator="between", formula1="0", formula2="100")
ws.add_data_validation(dv2)
dv2.add("C2:C5")
chart = BarChart()
chart.type = "col"
chart.title = "Units by region"
chart.y_axis.title = "Units"
chart.x_axis.title = "Region"
chart.add_data(Reference(ws, min_col=3, min_row=1, max_row=5), titles_from_data=True)
chart.set_categories(Reference(ws, min_col=1, min_row=2, max_row=5))
ws.add_chart(chart, "H2")
line = LineChart()
line.add_data(Reference(ws, min_col=4, min_row=1, max_col=5, max_row=5), titles_from_data=True)
line.set_categories(Reference(ws, min_col=1, min_row=2, max_row=5))
ws.add_chart(line, "H20")
pie = PieChart()
pie.add_data(Reference(ws, min_col=5, min_row=1, max_row=5), titles_from_data=True)
pie.set_categories(Reference(ws, min_col=1, min_row=2, max_row=5))
ws.add_chart(pie, "Q2")

ws2 = wb.create_sheet("Notes & more")
ws2["A1"] = "=Sales!E6"
ws2["A2"] = "=SUM(Units)"
ws2["A3"] = "Ünïcödé ☃ <tag> & \"quotes\""
ws2["B1"] = 1
ws2["B2"] = 2
ws2["B3"] = 3
ws2.add_table(Table(displayName="T1", ref="B5:C7"))
ws2["B5"] = "k"
ws2["C5"] = "v"
ws2["B6"] = "a"
ws2["C6"] = 1
ws2["B7"] = "b"
ws2["C7"] = 2
ws2.sheet_view.showGridLines = False
ws2.sheet_view.zoomScale = 150
wb.defined_names["Units"] = DefinedName("Units", attr_text="Sales!$C$2:$C$5")
wb.active = 1
wb.save(out)
print(out)
