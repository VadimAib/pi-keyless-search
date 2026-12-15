/**
 * A best-effort PDF text extractor with no dependency: inflate the content
 * streams and read the text-showing operators (`Tj`, `TJ`, `'`, `"`).
 *
 * Limits, on purpose: it does not decode custom font encodings or ToUnicode
 * CMaps, so a PDF that uses a subset font can come out garbled; a scanned PDF
 * has no text layer at all and yields an empty string. The caller turns an
 * empty result into a clear error instead of returning noise.
 */

import {gunzipSync, inflateRawSync, inflateSync} from 'node:zlib';

const STREAM = /stream\r\n|stream\n|stream\r/g;

/** Extract the readable text of a PDF, or an empty string when it has none. */
export function pdfToText(bytes: Buffer): string {
	const raw = bytes.toString('latin1');
	const parts: string[] = [];
	STREAM.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = STREAM.exec(raw)) !== null) {
		const start = match.index + match[0].length;
		const dictionary = dictionaryBefore(raw, match.index);
		const end = streamEnd(raw, start, dictionary);
		if (end < 0) break;
		const decoded = decodeStream(bytes.subarray(start, end), dictionary);
		if (decoded) parts.push(extractText(decoded));
		STREAM.lastIndex = end + 'endstream'.length;
	}
	const text = normalize(parts.join('\n'));
	return looksLikeText(text) ? text : '';
}

/** Reject a stream that decoded to binary noise rather than text. */
function looksLikeText(text: string): boolean {
	if (!text) return false;
	let printable = 0;
	for (const ch of text) {
		const code = ch.codePointAt(0) ?? 0;
		if (code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127)) printable++;
	}
	return printable / text.length > 0.85;
}

/** The object dictionary that precedes a `stream` keyword. */
function dictionaryBefore(raw: string, at: number): string {
	const window = raw.slice(Math.max(0, at - 2048), at);
	const object = /\d+\s+\d+\s+obj\b/g;
	let last = 0;
	let match: RegExpExecArray | null;
	while ((match = object.exec(window)) !== null) last = match.index;
	return window.slice(last);
}

/** Prefer the declared `/Length`; fall back to scanning for `endstream`. */
function streamEnd(raw: string, start: number, dictionary: string): number {
	const declared = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dictionary)?.[1];
	if (declared !== undefined) {
		const end = start + Number(declared);
		if (end <= raw.length && /^\s*endstream/.test(raw.slice(end, end + 32))) return end;
	}
	return raw.indexOf('endstream', start);
}

function decodeStream(chunk: Buffer, dictionary: string): string | undefined {
	const filters = /\/Filter\s*(\[[^\]]*\]|\/\w+)/.exec(dictionary)?.[1] ?? '';
	if (/FlateDecode/.test(filters)) {
		for (const inflate of [inflateSync, inflateRawSync, gunzipSync]) {
			try {
				return inflate(chunk).toString('latin1');
			} catch {
				// Try the next flavour.
			}
		}
		return undefined;
	}
	if (/ASCIIHexDecode/.test(filters)) return asciiHex(chunk.toString('latin1'));
	if (filters) return undefined; // An image or font stream: not text.
	return chunk.toString('latin1');
}

function asciiHex(text: string): string {
	const hex = text.replace(/>.*$/s, '').replace(/\s+/g, '');
	let value = '';
	for (let i = 0; i + 1 < hex.length; i += 2) {
		value += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
	}
	return value;
}

/** Read one `( ... )` literal string, honouring escapes and nesting. */
function readLiteral(content: string, start: number): [string, number] {
	let i = start + 1;
	let depth = 1;
	let value = '';
	while (i < content.length && depth > 0) {
		const ch = content[i];
		if (ch === '\\') {
			const esc = content[i + 1] ?? '';
			i += 2;
			switch (esc) {
				case 'n':
					value += '\n';
					break;
				case 'r':
					value += '\r';
					break;
				case 't':
					value += '\t';
					break;
				case 'b':
					value += '\b';
					break;
				case 'f':
					value += '\f';
					break;
				case '(':
				case ')':
				case '\\':
					value += esc;
					break;
				case '\r':
					if (content[i] === '\n') i++;
					break;
				case '\n':
					break;
				default:
					if (esc >= '0' && esc <= '7') {
						let octal = esc;
						while (octal.length < 3 && content[i] >= '0' && content[i] <= '7') {
							octal += content[i++];
						}
						value += String.fromCharCode(parseInt(octal, 8));
					} else {
						value += esc;
					}
			}
			continue;
		}
		if (ch === '(') depth++;
		if (ch === ')') {
			depth--;
			if (depth === 0) {
				i++;
				break;
			}
		}
		value += ch;
		i++;
	}
	return [decodePdfString(value), i];
}

/** Read one `< ... >` hex string. */
function readHex(content: string, start: number): [string, number] {
	const end = content.indexOf('>', start + 1);
	if (end < 0) return ['', content.length];
	const hex = content.slice(start + 1, end).replace(/\s+/g, '');
	let value = '';
	for (let i = 0; i + 1 < hex.length; i += 2) {
		value += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
	}
	if (hex.length % 2) value += String.fromCharCode(parseInt(`${hex.at(-1)}0`, 16));
	return [decodePdfString(value), end + 1];
}

/** A PDF string is bytes; a UTF-16BE BOM marks the ones that are not latin1. */
function decodePdfString(value: string): string {
	if (value.charCodeAt(0) === 0xfe && value.charCodeAt(1) === 0xff) {
		const body = value.slice(2, 2 + ((value.length - 2) & ~1));
		return Buffer.from(body, 'latin1').swap16().toString('utf16le');
	}
	return value;
}

/** A `TJ` array: strings concatenate, a wide negative kern is a word gap. */
function joinTJ(items: (string | number)[]): string {
	let value = '';
	for (const item of items) {
		if (typeof item === 'string') value += item;
		else if (item < -100) value += ' ';
	}
	return value;
}

function extractText(content: string): string {
	// A content stream wraps its text in BT/ET; a font or image stream does not.
	if (!/\bBT\b/.test(content)) return '';
	const out: string[] = [];
	let pending: string[] = [];
	let i = 0;
	while (i < content.length) {
		const ch = content[i];
		if (ch === '(') {
			const [value, next] = readLiteral(content, i);
			pending.push(value);
			i = next;
			continue;
		}
		if (ch === '<' && content[i + 1] !== '<') {
			const [value, next] = readHex(content, i);
			pending.push(value);
			i = next;
			continue;
		}
		if (ch === '[') {
			i++;
			const items: (string | number)[] = [];
			while (i < content.length && content[i] !== ']') {
				if (content[i] === '(') {
					const [value, next] = readLiteral(content, i);
					items.push(value);
					i = next;
				} else if (content[i] === '<' && content[i + 1] !== '<') {
					const [value, next] = readHex(content, i);
					items.push(value);
					i = next;
				} else {
					const number = /^-?\d*\.?\d+/.exec(content.slice(i));
					if (number) {
						items.push(Number(number[0]));
						i += number[0].length;
					} else {
						i++;
					}
				}
			}
			i++; // the closing ]
			pending.push(joinTJ(items));
			continue;
		}
		if (content.startsWith('Tj', i) || content.startsWith('TJ', i)) {
			out.push(pending.join(''));
			pending = [];
			i += 2;
			continue;
		}
		if (ch === "'" || ch === '"') {
			out.push('\n', pending.join(''));
			pending = [];
			i++;
			continue;
		}
		if (
			content.startsWith('Td', i) ||
			content.startsWith('TD', i) ||
			content.startsWith('T*', i) ||
			content.startsWith('Tm', i) ||
			content.startsWith('ET', i)
		) {
			if (pending.length) {
				out.push(pending.join(''));
				pending = [];
			}
			out.push('\n');
			i += 2;
			continue;
		}
		i++;
	}
	if (pending.length) out.push(pending.join(''));
	return out.join('');
}

function normalize(text: string): string {
	return text
		.replace(/\r\n?/g, '\n')
		.replace(/[ \t]+/g, ' ')
		.replace(/ *\n */g, '\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}
