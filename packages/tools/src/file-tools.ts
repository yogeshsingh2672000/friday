import { existsSync } from 'node:fs';
import { nanoid } from 'nanoid';
import { strToU8, zipSync } from 'fflate';
import { defineTool, z, type AnyToolDefinition } from '@friday/llm';
import type { EventBus } from '@friday/shared';
import type { UIEventMap } from './ui-tools.js';

const cell = z.union([z.string().max(2000), z.number()]);
const section = z.object({
  heading: z.string().max(200).optional(),
  text: z.string().max(12_000).optional().describe('Plain paragraphs separated by blank lines'),
  bullets: z.array(z.string().max(800)).max(40).optional(),
  table: z.object({ columns: z.array(z.string().max(200)).min(1).max(12), rows: z.array(z.array(cell)).max(200) }).optional(),
});
const sheet = z.object({
  name: z.string().min(1).max(31),
  rows: z.array(z.array(cell)).max(2000).describe('First row is the header. A cell starting with = is a formula, e.g. "=SUM(B2:B9)"'),
});
export type Section = z.infer<typeof section>;
export type Sheet = z.infer<typeof sheet>;

const MIME = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
  csv: 'text/csv',
} as const;
export type FileKind = keyof typeof MIME;

const paragraphs = (text = '') => text.split(/\n+/).map((p) => p.trim()).filter(Boolean);

export async function makeDocx(title: string, sections: Section[]): Promise<Buffer> {
  const d = await import('docx');
  const border = { style: d.BorderStyle.SINGLE, size: 4, color: 'BFC7D1' };
  const row = (cells: Array<string | number>, bold: boolean) =>
    new d.TableRow({
      tableHeader: bold,
      children: cells.map((c) => new d.TableCell({
        margins: { top: 60, bottom: 60, left: 100, right: 100 },
        borders: { top: border, bottom: border, left: border, right: border },
        ...(bold && { shading: { fill: 'E8EEF6' } }),
        children: [new d.Paragraph({ children: [new d.TextRun({ text: String(c), bold })] })],
      })),
    });
  const children = [
    new d.Paragraph({ text: title, heading: d.HeadingLevel.TITLE, spacing: { after: 240 } }),
    ...sections.flatMap((s) => [
      ...(s.heading ? [new d.Paragraph({ text: s.heading, heading: d.HeadingLevel.HEADING_1, spacing: { before: 280, after: 120 } })] : []),
      ...paragraphs(s.text).map((text) => new d.Paragraph({ text, spacing: { after: 140 } })),
      ...(s.bullets ?? []).map((text) => new d.Paragraph({ text, bullet: { level: 0 }, spacing: { after: 60 } })),
      ...(s.table ? [new d.Table({ width: { size: 100, type: d.WidthType.PERCENTAGE }, rows: [row(s.table.columns, true), ...s.table.rows.map((r) => row(s.table!.columns.map((_, i) => r[i] ?? ''), false))] }), new d.Paragraph('')] : []),
    ]),
  ];
  const doc = new d.Document({ styles: { default: { document: { run: { font: 'Calibri', size: 23 } } } }, sections: [{ children }] });
  return Buffer.from(await d.Packer.toBuffer(doc));
}

export async function makePptx(title: string, sections: Section[]): Promise<Buffer> {
  const mod: any = await import('pptxgenjs');
  const Pptx = mod.default?.default ?? mod.default ?? mod;
  const p = new Pptx();
  p.layout = 'LAYOUT_WIDE';
  const font = { fontFace: 'Calibri', color: '1B2738' };
  const cover = p.addSlide();
  cover.background = { color: '101C2C' };
  cover.addText(title, { x: 0.9, y: 2.4, w: 11.5, h: 2.2, fontFace: 'Calibri', fontSize: 44, bold: true, color: 'FFFFFF', fit: 'shrink' });
  for (const s of sections) {
    const slide = p.addSlide();
    slide.addText(s.heading ?? '', { ...font, x: 0.7, y: 0.4, w: 11.9, h: 0.9, fontSize: 30, bold: true, fit: 'shrink' });
    const lines = [
      ...paragraphs(s.text).map((text) => ({ text, options: { breakLine: true, paraSpaceAfter: 8 } })),
      ...(s.bullets ?? []).map((text) => ({ text, options: { bullet: true, breakLine: true, paraSpaceAfter: 8 } })),
    ];
    const chars = lines.reduce((n, l) => n + l.text.length, 0);
    if (lines.length) {
      slide.addText(lines, { ...font, x: 0.7, y: 1.5, w: 11.9, h: s.table ? 2.2 : 5.3, valign: 'top', fontSize: chars > 900 ? 14 : chars > 500 ? 17 : 21, fit: 'shrink' });
    }
    if (s.table) {
      const head = s.table.columns.map((text) => ({ text, options: { bold: true, fill: { color: 'E8EEF6' } } }));
      slide.addTable([head, ...s.table.rows.map((r) => s.table!.columns.map((_, i) => ({ text: String(r[i] ?? '') })))], {
        ...font, x: 0.7, y: lines.length ? 3.9 : 1.5, w: 11.9, fontSize: 14, border: { type: 'solid', pt: 0.5, color: 'BFC7D1' }, autoPage: true,
      });
    }
  }
  return Buffer.from(await p.write({ outputType: 'nodebuffer' }));
}

/** The built-in PDF fonts have no ₹ and no Indian scripts. */
const FONTS = {
  latin: [['C:/Windows/Fonts/segoeui.ttf'], ['/Library/Fonts/Arial Unicode.ttf'], ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf']],
  bold: [['C:/Windows/Fonts/segoeuib.ttf'], ['/Library/Fonts/Arial Unicode.ttf'], ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf']],
  indic: [['C:/Windows/Fonts/Nirmala.ttc', 'NirmalaUI'], ['C:/Windows/Fonts/Nirmala.ttf'], ['/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf']],
};

export async function makePdf(title: string, sections: Section[]): Promise<Buffer> {
  const { default: PDFDocument } = await import('pdfkit');
  const doc = new PDFDocument({ size: 'A4', margins: { top: 60, bottom: 60, left: 60, right: 60 }, info: { Title: title } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  for (const [name, places] of Object.entries(FONTS)) {
    const found = places.find(([file]) => existsSync(file!));
    if (found) doc.registerFont(name, found[0]!, found[1]);
    else doc.registerFont(name, name === 'bold' ? 'Helvetica-Bold' : 'Helvetica');
  }
  const use = (text: string, bold = false) => doc.font(/[\u0900-\u0dff]/.test(text) ? 'indic' : bold ? 'bold' : 'latin');
  use(title, true).fontSize(24).fillColor('#101C2C').text(title);
  doc.moveDown(0.8);
  for (const s of sections) {
    if (s.heading) {
      if (doc.y > doc.page.height - 130) doc.addPage();
      doc.moveDown(0.5);
      use(s.heading, true).fontSize(15).fillColor('#101C2C').text(s.heading);
      doc.moveDown(0.3);
    }
    doc.fillColor('#222222').fontSize(11);
    for (const p of paragraphs(s.text)) {
      use(p).text(p, { lineGap: 3 });
      doc.moveDown(0.5);
    }
    for (const b of s.bullets ?? []) use(b).text(`•  ${b}`, { indent: 8, lineGap: 3 });
    if (s.table) {
      doc.moveDown(0.4);
      const n = s.table.columns.length;
      const width = (doc.page.width - 120) / n;
      const draw = (cells: string[], bold: boolean) => {
        const h = Math.max(...cells.map((c) => use(c, bold).fontSize(9.5).heightOfString(c, { width: width - 10 }))) + 9;
        if (doc.y + h > doc.page.height - 60) doc.addPage();
        const y = doc.y;
        cells.forEach((c, i) => {
          const x = 60 + i * width;
          doc.rect(x, y, width, h).fillAndStroke(bold ? '#E8EEF6' : '#FFFFFF', '#BFC7D1');
          use(c, bold).fillColor('#222222').text(c, x + 5, y + 4, { width: width - 10 });
        });
        doc.x = 60;
        doc.y = y + h;
      };
      draw(s.table.columns, true);
      for (const r of s.table.rows) draw(s.table.columns.map((_, i) => String(r[i] ?? '')), false);
      doc.moveDown(0.6).fontSize(11);
    }
  }
  doc.end();
  return done;
}

const xml = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const column = (i: number): string => (i >= 26 ? column(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));
/** Formulas that reach the internet or other programs stay plain text. */
const UNSAFE_FORMULA = /WEBSERVICE|FILTERXML|HYPERLINK|IMPORT|RTD\s*\(|\||\[|:\/\//i;

export function makeXlsx(sheets: Sheet[]): Buffer {
  const names = new Set<string>();
  const clean = sheets.map((s, i) => {
    let name = s.name.replace(/[\\/?*[\]:']/g, ' ').trim().slice(0, 31) || `Sheet${i + 1}`;
    if (names.has(name.toLowerCase())) name = `${name.slice(0, 27)} ${i + 1}`;
    names.add(name.toLowerCase());
    return { name, rows: s.rows };
  });
  const body = (rows: Sheet['rows']) => {
    const widths = Array.from({ length: Math.max(1, ...rows.map((r) => r.length)) }, (_, c) =>
      Math.min(60, Math.max(9, ...rows.slice(0, 200).map((r) => (String(r[c] ?? '').startsWith('=') ? 10 : String(r[c] ?? '').length + 2)))));
    const cells = rows.map((r, y) => `<row r="${y + 1}">${r.map((v, x) => {
      const at = `r="${column(x)}${y + 1}"${y === 0 ? ' s="1"' : ''}`;
      if (typeof v === 'number') return Number.isFinite(v) ? `<c ${at}><v>${v}</v></c>` : '';
      if (v.startsWith('=') && v.length > 1 && !UNSAFE_FORMULA.test(v)) return `<c ${at}><f>${xml(v.slice(1))}</f></c>`;
      return v === '' ? '' : `<c ${at} t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
    }).join('')}</row>`).join('');
    return `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${cells}</sheetData></worksheet>`;
  };
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const types = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const head = '<?xml version="1.0" encoding="UTF-8"?>';
  const files: Record<string, string> = {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${types}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${types}.styles+xml"/>${clean.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${types}.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${head}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${rel}"><sheets>${clean.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr fullCalcOnLoad="1"/></workbook>`,
    'xl/_rels/workbook.xml.rels': `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${clean.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${clean.length + 1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `${head}<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF6"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf xfId="0"/><xf xfId="0" fontId="1" fillId="2" applyFont="1" applyFill="1"/></cellXfs></styleSheet>`,
  };
  clean.forEach((s, i) => (files[`xl/worksheets/sheet${i + 1}.xml`] = body(s.rows)));
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))));
}

function makeCsv(rows: Sheet['rows']): Buffer {
  const quoted = (v: string | number) => {
    const s = typeof v === 'string' && /^[=+\-@]/.test(v) && !Number.isFinite(Number(v)) ? `'${v}` : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return Buffer.from('\ufeff' + rows.map((r) => r.map(quoted).join(',')).join('\r\n'), 'utf8');
}

export async function makeFile(kind: FileKind, title: string, sections: Section[] = [], sheets: Sheet[] = []): Promise<Buffer> {
  if (kind === 'xlsx' || kind === 'csv') {
    const tables = sheets.length ? sheets : sections.flatMap((s, i) => (s.table ? [{ name: s.heading ?? `Sheet ${i + 1}`, rows: [s.table.columns, ...s.table.rows] }] : []));
    if (tables.length === 0) throw new Error('Give the data in `sheets`.');
    return kind === 'xlsx' ? makeXlsx(tables) : makeCsv(tables[0]!.rows);
  }
  if (sections.length === 0) throw new Error('Give the content in `sections`.');
  return kind === 'docx' ? makeDocx(title, sections) : kind === 'pptx' ? makePptx(title, sections) : makePdf(title, sections);
}

export function buildFileTools(bus: EventBus<UIEventMap>): AnyToolDefinition[] {
  return [
    defineTool({
      name: 'file_make',
      description: 'Make a Word, PowerPoint, Excel, PDF or CSV file with complete content, which the user can then download. For PowerPoint each section is one slide: a few short bullets each. Excel and CSV use `sheets`.',
      tags: ['ui', 'files'],
      effect: 'friday',
      input: z.object({
        kind: z.enum(['docx', 'pptx', 'xlsx', 'pdf', 'csv']),
        title: z.string().min(1).max(120),
        sections: z.array(section).max(40).optional(),
        sheets: z.array(sheet).max(10).optional(),
      }),
      run: async ({ kind, title, sections, sheets }, ctx) => {
        const data = await makeFile(kind, title, sections, sheets);
        const name = `${title.replace(/[^\p{L}\p{M}\p{N} _-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Friday'}.${kind}`;
        await bus.emit('ui.show_file', { id: `${ctx.turnId}:file:${nanoid(4)}`, name, mime: MIME[kind], base64: data.toString('base64'), bytes: data.length });
        return { ready: true, name, note: 'It is on the display with a Download button.' };
      },
    }),
  ];
}
