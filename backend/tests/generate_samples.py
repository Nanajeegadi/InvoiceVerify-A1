"""
Generates 5 realistic supplier invoice test files (plus 1 corrupted PDF) inside
backend/tests/sample_invoices/ to test real PDF parsing, scanned-PDF OCR fallback,
messy-image OCR, duplicate detection, validation, and error handling.
"""

import os
import random
from PIL import Image, ImageDraw, ImageFont, ImageFilter

OUT_DIR = os.path.join(os.path.dirname(__file__), "sample_invoices")
os.makedirs(OUT_DIR, exist_ok=True)


def pdf_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def write_digital_pdf(path: str, lines: list[str]) -> None:
    """Creates a standards-compliant PDF 1.4 text document with valid xref table."""
    content_ops = ["BT", "/F1 11 Tf", "50 760 Td", "16 TL"]
    for i, line in enumerate(lines):
        if i == 0:
            content_ops.append(f"({pdf_escape(line)}) Tj")
        else:
            content_ops.append(f"T* ({pdf_escape(line)}) Tj")
    content_ops.append("ET")
    stream_bytes = "\n".join(content_ops).encode("latin-1", errors="replace")

    objects = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        f"5 0 obj\n<< /Length {len(stream_bytes)} >>\nstream\n".encode("ascii")
        + stream_bytes
        + b"\nendstream\nendobj\n",
    ]

    buf = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objects:
        offsets.append(len(buf))
        buf.extend(obj)

    xref_pos = len(buf)
    buf.extend(f"xref\n0 {len(offsets)}\n".encode("ascii"))
    buf.extend(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        buf.extend(f"{off:010d} 00000 n \n".encode("ascii"))

    buf.extend(
        f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode(
            "ascii"
        )
    )
    with open(path, "wb") as f:
        f.write(buf)


def load_font(size: int):
    candidates = [
        r"C:\Windows\Fonts\arial.ttf",
        r"C:\Windows\Fonts\consola.ttf",
        r"C:\Windows\Fonts\cour.ttf",
    ]
    for c in candidates:
        if os.path.exists(c):
            return ImageFont.truetype(c, size)
    return ImageFont.load_default()


def render_invoice_image(lines: list[str], messy: bool = False) -> Image.Image:
    width, height = 1200, 1500
    bg = (242, 240, 232) if messy else (255, 255, 255)
    img = Image.new("RGB", (width, height), bg)
    draw = ImageDraw.Draw(img)

    title_font = load_font(38)
    body_font = load_font(26)

    y = 80
    for idx, line in enumerate(lines):
        font = title_font if idx == 0 else body_font
        color = (45, 45, 48) if messy else (15, 23, 42)
        draw.text((80, y), line, fill=color, font=font)
        y += 58 if idx == 0 else 44

    if messy:
        # Simulate paper scanner noise, faint speckles, and slight tilt
        rng = random.Random(42)
        pixels = img.load()
        for _ in range(9000):
            x = rng.randint(0, width - 1)
            yy = rng.randint(0, height - 1)
            shade = rng.randint(150, 225)
            pixels[x, yy] = (shade, shade - 2, shade - 4)
        img = img.rotate(-2.2, resample=Image.BICUBIC, fillcolor=(238, 236, 228))
        img = img.filter(ImageFilter.GaussianBlur(radius=0.6))

    return img


def main():
    # 1. Clean digital PDF
    write_digital_pdf(
        os.path.join(OUT_DIR, "01_clean_digital_acme.pdf"),
        [
            "SUPPLIER INVOICE",
            "Vendor: Acme Supplies Ltd",
            "Address: 14 High Street, Bristol BS1 2AB, UK",
            "Invoice Number: INV-2026-1001",
            "Invoice Date: 2026-12-01",
            "Due Date: 2026-12-31",
            "Currency: GBP",
            "Bill To: Bristol City Council - Accounts Payable",
            "------------------------------------------------------------",
            "Description                      Qty   Unit Price    Amount",
            "Road safety cones (pack of 10)     5        50.00    250.00",
            "High-visibility barrier tape      10        10.00    100.00",
            "------------------------------------------------------------",
            "Subtotal: 350.00",
            "VAT (20%): 70.00",
            "Grand Total: GBP 420.00",
        ],
    )

    # 2. Fuzzy duplicate digital PDF (minor vendor spelling variation + invoice formatting)
    write_digital_pdf(
        os.path.join(OUT_DIR, "02_fuzzy_duplicate_acme.pdf"),
        [
            "INVOICE COPY",
            "Vendor: Acme Supply, Limited",
            "Address: 14 High St, Bristol BS1 2AB",
            "Invoice Number: INV 2026 / 1001",
            "Invoice Date: 2026-12-01",
            "Due Date: 2026-12-31",
            "Currency: GBP",
            "Road safety cones (pack of 10)     5        50.00    250.00",
            "High-visibility barrier tape      10        10.00    100.00",
            "Subtotal: 350.00",
            "VAT (20%): 70.00",
            "Total Due: GBP 420.00",
        ],
    )

    # 3. Digital PDF with supplier arithmetic mismatch (600 + 120 = 720, printed 750)
    write_digital_pdf(
        os.path.join(OUT_DIR, "03_math_mismatch_paving.pdf"),
        [
            "TAX INVOICE",
            "Vendor: Bristol Paving Co",
            "Address: 99 Dock Road, Bristol BS3 1PQ",
            "Invoice Number: BP-2026-088",
            "Invoice Date: 2026-12-10",
            "Due Date: 2027-01-09",
            "Currency: GBP",
            "Asphalt cold-patch repair bags    12        50.00    600.00",
            "Subtotal: 600.00",
            "VAT (20%): 120.00",
            "Grand Total: GBP 750.00",
        ],
    )

    # 4. Scanned image-only PDF (0 embedded text -> exercises OCR fallback)
    scanned_img = render_invoice_image(
        [
            "THAMES WATER SERVICES LTD",
            "Unit 4, Rivergate Park, Reading RG1 8AB",
            "Invoice Number: TWS-2026-4410",
            "Invoice Date: 2026-12-12",
            "Due Date: 2027-01-11",
            "Currency: GBP",
            "",
            "Description: Drain jetting & CCTV inspection",
            "Quantity: 2   Unit Price: 180.00   Amount: 360.00",
            "",
            "Subtotal: 360.00",
            "VAT (20%): 72.00",
            "Grand Total: GBP 432.00",
        ],
        messy=False,
    )
    scanned_img.save(os.path.join(OUT_DIR, "04_scanned_image_only.pdf"), "PDF", resolution=150.0)

    # 5. Messy tilted noisy PNG scan (missing due date, slight skew & blur)
    messy_img = render_invoice_image(
        [
            "METRO LIGHTING CORP",
            "18 Industrial Way, Manchester M1 4BT",
            "Invoice No: INV-2026-0099",
            "Date: 2026-12-14",
            "Currency: GBP",
            "",
            "LED Street Lamp Replacement       4   125.00   500.00",
            "Subtotal: 500.00",
            "VAT: 100.00",
            "TOTAL: GBP 600.00",
        ],
        messy=True,
    )
    messy_img.save(os.path.join(OUT_DIR, "05_messy_skewed_scan.png"), "PNG")

    # 6. Corrupted PDF (negative test to confirm meaningful INVALID_PDF error)
    with open(os.path.join(OUT_DIR, "06_corrupted_header_only.pdf"), "wb") as f:
        f.write(b"%PDF-1.4\n% Truncated invalid test file\n")

    print("Generated sample invoices in:", OUT_DIR)
    for name in sorted(os.listdir(OUT_DIR)):
        size = os.path.getsize(os.path.join(OUT_DIR, name))
        print(f"  {name} ({size} bytes)")


if __name__ == "__main__":
    main()
