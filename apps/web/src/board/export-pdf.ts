// A PDF of one page that is one JPEG. Our own writer: it needs no library and works offline.
// Pure.

/** PDF points per board unit: a board unit is a CSS pixel. */
const POINTS_PER_UNIT = 0.75;
/** The page sizes PDF readers accept. */
const MIN_PAGE = 3;
const MAX_PAGE = 14_400;

/** The page for a board area of this size: scaled down evenly if it is too large. */
export function pdfPageSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(POINTS_PER_UNIT, MAX_PAGE / Math.max(width, height));
  return { width: Math.max(MIN_PAGE, width * scale), height: Math.max(MIN_PAGE, height * scale) };
}

export interface PdfImage {
  jpeg: Uint8Array;
  pixelWidth: number;
  pixelHeight: number;
  /** In points. */
  pageWidth: number;
  pageHeight: number;
}

export function jpegToPdf({ jpeg, pixelWidth, pixelHeight, pageWidth, pageHeight }: PdfImage) {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (part: string | Uint8Array) => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (body: string, stream?: Uint8Array) => {
    offsets.push(length);
    push(`${offsets.length} 0 obj\n${body}\n`);
    if (stream) {
      push('stream\n');
      push(stream);
      push('\nendstream\n');
    }
    push('endobj\n');
  };
  const number = (value: number) => String(Math.round(value * 1000) / 1000);
  const width = number(pageWidth);
  const height = number(pageHeight);
  // Draws the image, which is one unit square, over the whole page.
  const content = encoder.encode(`q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`);

  push('%PDF-1.4\n');
  // Bytes above 127 tell tools that the file is binary.
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  object('<< /Type /Catalog /Pages 2 0 R >>');
  object('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] ` +
      '/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>',
  );
  object(
    `<< /Type /XObject /Subtype /Image /Width ${pixelWidth} /Height ${pixelHeight} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`,
    jpeg,
  );
  object(`<< /Length ${content.length} >>`, content);

  const xref = length;
  push(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`);
  for (const offset of offsets) push(`${String(offset).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  const file = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    file.set(part, at);
    at += part.length;
  }
  return file;
}
