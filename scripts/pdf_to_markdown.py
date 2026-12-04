"""Convert a PDF to Markdown with Docling, one "[Page N]" marker per page.

Usage: python pdf_to_markdown.py <file.pdf> [figure_dir]
Writes Markdown to stdout. Docling's own logs go to stderr.

With figure_dir, each picture is saved as figure_dir/fig-<n>.png and written into the Markdown as
![Figure 1.3](fig-<n>.png) in place of "<!-- image -->". figure_dir/figures.json lists them with
their page and caption.

Environment:
  KO_DOCLING_OCR=0       turn off OCR (faster for born-digital PDFs)
  KO_DOCLING_FORMULAS=1  convert formulas to LaTeX (slower, loads an extra model)
"""

import json
import os
import re
import sys

from docling.datamodel.base_models import InputFormat
from docling.datamodel.pipeline_options import PdfPipelineOptions
from docling.document_converter import DocumentConverter, PdfFormatOption
from docling_core.types.doc import PictureItem

PLACEHOLDER = "<!-- image -->"
LABEL = re.compile(r"^((?:Figure|Fig\.|Table|Algorithm|Plate)\s*[\dA-Z]+(?:[.\-]\d+)*)", re.I)


def save_figures(doc, page_no: int, md: str, figure_dir: str, figures: list) -> str:
    """Save the pictures of one page and replace its placeholders, in document order."""
    for item, _ in doc.iterate_items(page_no=page_no):
        if not isinstance(item, PictureItem) or PLACEHOLDER not in md:
            continue
        image = item.get_image(doc)
        if image is None:
            md = md.replace(PLACEHOLDER, "<!-- image not saved -->", 1)
            continue
        name = f"fig-{len(figures) + 1}.png"
        image.save(os.path.join(figure_dir, name))
        caption = " ".join(item.caption_text(doc).split())
        m = LABEL.match(caption)
        label = m.group(1).rstrip(".:") if m else ""
        figures.append(
            {"file": name, "page": page_no, "label": label, "caption": caption, "width": image.width, "height": image.height}
        )
        md = md.replace(PLACEHOLDER, f"![{label}]({name})", 1)
    return md


def main(path: str, figure_dir: str | None) -> None:
    opts = PdfPipelineOptions()
    opts.do_ocr = os.environ.get("KO_DOCLING_OCR", "1") != "0"
    opts.do_table_structure = True
    opts.do_formula_enrichment = os.environ.get("KO_DOCLING_FORMULAS") == "1"
    if figure_dir:
        opts.generate_picture_images = True
        opts.images_scale = 2.0  # about 144 dpi: diagram labels stay readable
        os.makedirs(figure_dir, exist_ok=True)
        for old in os.listdir(figure_dir):
            if old.startswith("fig-") or old == "figures.json":
                os.remove(os.path.join(figure_dir, old))

    converter = DocumentConverter(format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=opts)})
    doc = converter.convert(path).document

    parts = []
    figures: list = []
    for page_no in sorted(doc.pages.keys()):
        md = doc.export_to_markdown(page_no=page_no, escape_underscores=False, image_placeholder=PLACEHOLDER)
        if figure_dir:
            md = save_figures(doc, page_no, md, figure_dir, figures)
        parts.append(f"[Page {page_no}]\n{md.strip()}")

    if figure_dir:
        with open(os.path.join(figure_dir, "figures.json"), "w", encoding="utf-8") as f:
            json.dump(figures, f, ensure_ascii=False, indent=1)

    sys.stdout.reconfigure(encoding="utf-8")
    sys.stdout.write("\n\n".join(parts))


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3):
        sys.exit("usage: pdf_to_markdown.py <file.pdf> [figure_dir]")
    main(sys.argv[1], sys.argv[2] if len(sys.argv) == 3 else None)
