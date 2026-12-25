"""Read-only check of the frozen E-02 two-page artifact after native printing.

This does not create a PDF or claim which engine produced a supplied file.
Run only against the existing 300x200 / rotated 360x240 fixture and manifest.
"""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import unicodedata

import pdfplumber
from PIL import Image, ImageChops


ROOT = Path(__file__).resolve().parents[2]
FROZEN = ROOT / "output/2026-11-13-searchable-pdf/engine"


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def text_key(text):
    return "".join(unicodedata.normalize("NFC", text).split())


def verify(args):
    candidate = args.pdf.resolve(strict=True)
    original = args.original.resolve(strict=True)
    report_path = args.report.resolve()
    if report_path.exists():
        raise ValueError("Report exists; preserve it and choose a new report path.")
    reference = json.loads((FROZEN / "validation.json").read_text(encoding="utf-8"))
    expected = next(item for item in reference["reports"] if item["cssPageSize"])["pages"]
    report = {
        "artifact": str(candidate), "artifactSha256": sha256(candidate),
        "producerClaim": args.producer, "producerVerifiedByThisScript": False,
        "original": str(original), "originalSha256": sha256(original),
        "expectedOriginalSha256": reference["originalSha256"],
        "thresholds": {"pageSizePt": 0.5, "horizontalEndpointPt": 0.5,
                       "verticalLineHeightFraction": 0.25, "maxPixelChannelDifference": 2},
        "problems": [], "pages": [],
    }
    problems = report["problems"]
    if report["originalSha256"] != reference["originalSha256"]:
        problems.append("original-source-hash-mismatch")
    with pdfplumber.open(candidate) as pdf:
        report["pageCount"] = len(pdf.pages)
        if len(pdf.pages) != len(expected):
            problems.append("page-count-mismatch")
        for index, (page, target) in enumerate(zip(pdf.pages, expected)):
            run = target["expectedRuns"][0]
            target_width = target["view"][2] - target["view"][0]
            target_height = target["view"][3] - target["view"][1]
            # Expected source dimensions come from the original-page manifest,
            # not the browser artifact's 0.08pt paper rounding.
            summary = reference["manifest"]["pages"][index]
            size_ok = abs(page.width - summary["widthPt"]) <= 0.5 and abs(page.height - summary["heightPt"]) <= 0.5
            actual_text = page.extract_text() or ""
            text_ok = text_key(actual_text) == text_key(run["text"])
            a, b, c, d, e, f = run["matrix"]
            points = [((x - e) * a + (y - f) * b, (x - e) * c + (y - f) * d)
                      for char in page.chars if str(char.get("text", "")).strip()
                      for x in (char["x0"], char["x1"])
                      for y in (char["top"], char["bottom"])]
            bounds = [min(x for x, _ in points), min(y for _, y in points),
                      max(x for x, _ in points), max(y for _, y in points)] if points else None
            position_ok = bounds is not None and abs(bounds[0]) <= 0.5 and abs(bounds[2] - run["width"]) <= 0.5 and bounds[1] >= -run["height"] * 0.25 and bounds[3] <= run["height"] * 1.25
            result = {"page": index + 1, "displayedSizePt": [page.width, page.height],
                      "pdfRotation": page.rotation, "expectedSizePt": [summary["widthPt"], summary["heightPt"]],
                      "browserControlSizePt": [target_width, target_height],
                      "sizeOk": size_ok, "text": actual_text, "textOk": text_ok,
                      "textBoundsInOriginalRun": bounds, "positionOk": position_ok}
            report["pages"].append(result)
            for ok, label in ((size_ok, "page-size"), (text_ok, "text"), (position_ok, "text-position")):
                if not ok:
                    problems.append(f"page-{index + 1}-{label}-mismatch")
    # Fail at the first geometry discriminator before spending time rendering
    # a globally scaled fallback. Never rescale a wrong PDF to make it pass.
    if report.get("pageCount") == len(expected) and all(page["sizeOk"] for page in report["pages"]):
        executable = args.pdftoppm or shutil.which("pdftoppm")
        if not executable:
            bundled = Path(sys.executable).parents[1] / "native/poppler/Library/bin/pdftoppm.exe"
            executable = str(bundled) if bundled.is_file() else None
        if not executable:
            raise ValueError("pdftoppm unavailable; pass --pdftoppm. No complete artifact verdict was written.")
        rendered = report_path.with_name(report_path.stem + "-pages")
        if rendered.exists():
            raise ValueError("Render directory exists; preserve it and choose a new report path.")
        rendered.mkdir(parents=True)
        subprocess.run([str(executable), "-r", "144", "-png", str(candidate), str(rendered / "page")], check=True, capture_output=True)
        for index, page in enumerate(report["pages"]):
            with Image.open(rendered / f"page-{index + 1}.png") as actual, Image.open(FROZEN / f"rendered-{index + 1}.png") as control:
                actual, control = actual.convert("RGB"), control.convert("RGB")
                pixels = {"actualSize": list(actual.size), "expectedSize": list(control.size), "ok": False}
                if actual.size == control.size:
                    difference = ImageChops.difference(actual, control)
                    maximum = max(high for _, high in difference.getextrema())
                    histogram = difference.histogram()
                    pixels.update({"maxChannelDifference": maximum,
                                   "changedChannels": actual.width * actual.height * 3 - sum(histogram[start] for start in (0, 256, 512)),
                                   "ok": maximum <= 2})
                page["pixels"] = pixels
                if not pixels["ok"]:
                    problems.append(f"page-{index + 1}-appearance-mismatch")
    else:
        report["rasterComparison"] = "not-run: page count or dimensions failed; wrong pages were not rescaled"
    report["passed"] = not problems
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_bytes((json.dumps(report, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    print(json.dumps({"passed": report["passed"], "problems": problems, "report": str(report_path)}, ensure_ascii=False))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--original", type=Path, default=FROZEN / "original-two-pages.pdf")
    parser.add_argument("--producer", default="unverified; supply the actual candidate identity separately")
    parser.add_argument("--pdftoppm", type=Path)
    raise SystemExit(verify(parser.parse_args()))
