"""生成三页矢量样本。页面编号与刻度也用作裁剪方向的测试基准。"""
from math import sin, pi, exp
from pathlib import Path
from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.colors import HexColor
from pypdf import PdfReader

path = Path(__file__).resolve().parent.parent / "examples" / "media" / "pages.pdf"
canvas = Canvas(str(path), pagesize=(600, 400), invariant=1, pageCompression=1)
canvas.setTitle("Field notes | Light studies")
canvas.setAuthor("Rune Canvas")
for number, (title, hue, light, sample) in enumerate([
    ("DAWN", "#BD5236", "#FBE6CC", "06:20"),
    ("MIDDAY", "#196A60", "#DDEFE6", "12:45"),
    ("TWILIGHT", "#454C87", "#E6E5F8", "18:15")
], 1):
    def fill(color):
        canvas.setFillColor(HexColor(color))
    def label(x, y, value, size, font="Helvetica"):
        canvas.setFont(font, size)
        canvas.drawString(x, y, value)
    fill("#FFFCF6")
    canvas.rect(0, 0, 600, 400, fill=1, stroke=0)
    fill(hue)
    label(30, 365, "FIELD NOTES     /     LIGHT STUDIES", 11, "Helvetica-Bold")
    label(518, 365, f"0{number} / 03", 12, "Helvetica-Bold")
    fill("#233638")
    label(28, 301, title, 51, "Helvetica-Bold")
    fill(hue)
    label(503, 305, sample, 21, "Helvetica-Bold")
    fill(light)
    canvas.roundRect(30, 60, 540, 220, 12, stroke=0, fill=1)
    canvas.setStrokeColor(HexColor("#FFFFFF"))
    canvas.setLineWidth(1)
    for y in range(85, 266, 30):
        canvas.line(48,y,552,y)
    for x in range(60, 541, 60):
        canvas.line(x,76,x,265)
    canvas.setStrokeColor(HexColor(hue))
    canvas.setLineWidth(3)
    curve=canvas.beginPath()
    def value(x):
        return 109 + 14*sin(x/33) + 10*sin(x/22) + 115*exp(-((x-150*number)/73)**2)
    curve.moveTo(48, value(48))
    for x in range(49,553):
        curve.lineTo(x,value(x))
    canvas.drawPath(curve)
    fill(hue)
    canvas.circle(150*number, value(150*number), 7, stroke=0, fill=1)
    label(30,27,"00 h",11)
    label(290,27,"12 h",11)
    label(549,27,"24 h",11)
    canvas.showPage()
canvas.save()
doc=PdfReader(path)
assert len(doc.pages)==3
for number,page in enumerate(doc.pages,1):
    assert f"0{number} / 03" in page.extract_text()
    assert (page.mediabox.width,page.mediabox.height)==(600,400)
