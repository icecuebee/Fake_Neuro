import sys
from docx import Document

src = sys.argv[1]
dst = sys.argv[2]
doc = Document(src)
lines = []
for p in doc.paragraphs:
    t = p.text.strip()
    if t:
        style = p.style.name if p.style is not None else ""
        lines.append(f"[{style}] {t}")
for ti, table in enumerate(doc.tables):
    lines.append(f"=== TABLE {ti+1} ===")
    for row in table.rows:
        cells = [c.text.strip().replace("\n", " / ") for c in row.cells]
        lines.append(" | ".join(cells))
with open(dst, "w", encoding="utf-8") as f:
    f.write("\n".join(lines))
print("wrote", dst, len(lines), "lines")
