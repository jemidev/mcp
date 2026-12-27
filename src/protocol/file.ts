import { MCP_MAX_IMAGE_BYTES, MCP_MAX_TEXT_CHARS } from './constants'

// Both sides that run operations decide here what of a file an assistant gets, so that the same
// attachment does not read differently in the browser tab and on the Jemi server.

const IMAGES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_TEXT_BYTES = 5_000_000

function toBase64(bytes: Uint8Array): string {
	const CHUNK = 0x8000
	let binary = ''
	for (let i = 0; i < bytes.length; i += CHUNK)
		binary += String.fromCharCode(...Array.from(bytes.subarray(i, i + CHUNK)))
	return btoa(binary)
}

/** Whether the content is worth fetching at all: the rest is only described. */
export function isReadableFile(mimeType: string, size: number): boolean {
	if (IMAGES.has(mimeType)) return size <= MCP_MAX_IMAGE_BYTES
	return !/^(image|video|audio)\/(?!svg)/.test(mimeType) && size <= MAX_TEXT_BYTES
}

/**
 * An image as base64, a text file as text. Text is recognised by the bytes: browsers give source
 * files, logs and markdown an empty or a made-up type.
 */
export function fileContent(
	mimeType: string,
	bytes: Uint8Array
): { text: string | null; truncated: boolean; base64: string | null } {
	const none = { text: null, truncated: false, base64: null }
	if (IMAGES.has(mimeType)) return { ...none, base64: toBase64(bytes) }
	if (bytes.includes(0)) return none
	try {
		const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
		return { ...none, text: text.slice(0, MCP_MAX_TEXT_CHARS), truncated: text.length > MCP_MAX_TEXT_CHARS }
	} catch {
		return none
	}
}
