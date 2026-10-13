import type { TMcpError, TMcpOperationName, TMcpParams, TMcpResult } from '../protocol'

/**
 * Everything the tools need: a way to run one operation. Where it runs is the hub's business —
 * a browser tab over the local bridge, another process holding that bridge, or the Jemi server
 * itself. The tools neither know nor care which.
 */
export interface McpHub {
	call<K extends TMcpOperationName>(op: K, params: TMcpParams<K>): Promise<TMcpResult<K>>
}

/** An operation that failed in a way the assistant should hear about, with a code it can act on. */
export class McpError extends Error {
	constructor(readonly detail: TMcpError) {
		super(detail.message)
		this.name = detail.code
	}
}
