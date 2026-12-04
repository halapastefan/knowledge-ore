"""Convert the formulas on selected pages of a PDF with Docling (the second, slow pass).

Usage: python formula_pages.py <file.pdf> <out.jsonl> <page> [<page> ...]

The first pass writes "<!-- formula-not-decoded -->" for formulas. This pass converts only the
pages that contain them, with formula conversion on. Pages next to each other are converted in
one call, and the models load only once.

Each finished page is appended to out.jsonl as {"page": N, "markdown": "...", "formulas": K}
(K = formulas that are still not converted), so the server can show progress, and a stopped run
continues where it stopped: pages already in out.jsonl are skipped.

Progress goes to stderr as "PAGE <n> <done>/<total>".

Environment:
  KO_DOCLING_OCR=0          turn off OCR (faster for born-digital PDFs)
  KO_DOCLING_DEVICE=mps     accelerator: auto (default), cpu, mps or cuda
"""

import json
import os
import sys

from docling.datamodel.accelerator_options import AcceleratorOptions
from docling.datamodel.base_models import InputFormat
from docling.datamodel.pipeline_options import PdfPipelineOptions
from docling.document_converter import DocumentConverter, PdfFormatOption

FORMULA = "<!-- formula-not-decoded -->"


def ranges(pages: list[int]) -> list[tuple[int, int]]:
    """Group sorted pages into runs of neighbours: [3, 4, 5, 9] -> [(3, 5), (9, 9)]."""
    out: list[tuple[int, int]] = []
    for p in pages:
        if out and p == out[-1][1] + 1:
            out[-1] = (out[-1][0], p)
        else:
            out.append((p, p))
    return out


def main(path: str, out_path: str, pages: list[int]) -> None:
    done: set[int] = set()
    if os.path.exists(out_path):
        with open(out_path, encoding="utf-8") as f:
            for line in f:
                try:
                    done.add(json.loads(line)["page"])
                except (ValueError, KeyError):
                    pass  # a line cut off by a stop
    todo = sorted(set(pages) - done)
    total = len(set(pages))

    opts = PdfPipelineOptions()
    opts.do_ocr = os.environ.get("KO_DOCLING_OCR", "1") != "0"
    opts.do_table_structure = True
    opts.do_formula_enrichment = True
    opts.accelerator_options = AcceleratorOptions(device=os.environ.get("KO_DOCLING_DEVICE", "auto"))
    converter = DocumentConverter(format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=opts)})

    with open(out_path, "a", encoding="utf-8") as out:
        for start, end in ranges(todo):
            doc = converter.convert(path, page_range=(start, end)).document
            for page_no in range(start, end + 1):
                md = doc.export_to_markdown(page_no=page_no, escape_underscores=False) if page_no in doc.pages else ""
                out.write(json.dumps({"page": page_no, "markdown": md.strip(), "formulas": md.count(FORMULA)}) + "\n")
                out.flush()
                done.add(page_no)
                print(f"PAGE {page_no} {len(done & set(pages))}/{total}", file=sys.stderr, flush=True)


if __name__ == "__main__":
    if len(sys.argv) < 4:
        sys.exit("usage: formula_pages.py <file.pdf> <out.jsonl> <page> [<page> ...]")
    main(sys.argv[1], sys.argv[2], [int(p) for p in sys.argv[3:]])
