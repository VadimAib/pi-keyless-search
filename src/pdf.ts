/**
 * PDF text extraction via `unpdf` (a pdfjs-based extractor). It is imported
 * dynamically, only when a fetched body is classified as PDF, so a plain
 * HTML or text fetch never loads the 2.5 MB extractor.
 *
 * The hand-rolled extractor it replaced read raw content streams; it could
 * not handle encrypted files, object streams, or fonts without a ToUnicode
 * CMap. `unpdf` parses a real PDF object model, so an encrypted PDF with an
 * empty user password works, and subset fonts come out correct.
 */

export const PDF_MAX_PAGES = 20;

/** Extract the readable text of a PDF, or an empty string when it has none. */
export async function pdfToText(
	bytes: Buffer,
	options: {maxPages?: number} = {},
): Promise<string> {
	const unpdf = await import('unpdf');
	const maxPages = clampPages(options.maxPages);
	const pages = Array.from({length: maxPages}, (_, index) => index + 1);
	const bytesView = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	try {
		const {text} = await unpdf.extractText(bytesView, {pages, mergePages: true});
		return (text ?? '').trim();
	} catch (error) {
		throw new Error(`cannot extract text from the PDF: ${(error as Error).message}`);
	}
}

/** The page cap: 1..20, the cap is a hard limit, not a target. */
function clampPages(value: number | undefined): number {
	const requested = Number.isFinite(value) ? Math.trunc(value!) : PDF_MAX_PAGES;
	return Math.max(1, Math.min(PDF_MAX_PAGES, requested));
}
