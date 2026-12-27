/** Wire protocol version for "MCP server ↔ browser bridge". Mismatched sides refuse the handshake. */
export const MCP_PROTOCOL_VERSION = 1

export const MCP_DEFAULT_HTTP_PORT = 4401
export const MCP_DEFAULT_WS_PORT = 4402

/** How long the bridge has to complete one operation before the server returns a timeout. */
export const MCP_OPERATION_TIMEOUT_MS = 30_000
/** The same for `file.upload`: on a slow line the largest file takes minutes, and a retry after a
 * timeout would leave a second copy of a file that did arrive. */
export const MCP_UPLOAD_TIMEOUT_MS = 300_000

/** What `file.read` hands over: past these an assistant gains nothing and its client may refuse. */
export const MCP_MAX_TEXT_CHARS = 100_000
export const MCP_MAX_IMAGE_BYTES = 3_500_000
/** `file.upload`: the bytes travel as base64 inside one frame. */
export const MCP_MAX_UPLOAD_BYTES = 20 * 1024 * 1024

export const MCP_ERROR_CODES = [
	'BRIDGE_UNAVAILABLE',
	'BRIDGE_BUSY',
	'PROTOCOL_MISMATCH',
	'NOT_FOUND',
	'FORBIDDEN',
	'DECRYPTION_FAILED',
	'ENCRYPTED',
	'INVALID_PARAMS',
	'TIMEOUT',
	'INTERNAL'
] as const

export type TMcpErrorCode = (typeof MCP_ERROR_CODES)[number]
