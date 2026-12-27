import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'

import type { TMcpOperationName } from '../src/protocol'
import { type McpHub, registerTools, type ToolOptions } from '../src/tools'

export type RecordedCall = { op: TMcpOperationName; params: Record<string, unknown> }

/**
 * A real MCP client talking to the real tools over an in-memory transport. Only the hub is fake:
 * it records every operation and answers with whatever `answer` returns.
 */
export async function connect(answer: (call: RecordedCall) => unknown = () => ({}), options?: ToolOptions) {
	const calls: RecordedCall[] = []
	const hub = {
		call: async (op: TMcpOperationName, params: Record<string, unknown>) => {
			const call = { op, params }
			calls.push(call)
			return answer(call)
		}
	} as McpHub

	const server = new McpServer({ name: 'test', version: '0.0.0' })
	registerTools(server, hub, options)
	const client = new Client({ name: 'test', version: '0.0.0' })
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
	await Promise.all([server.connect(serverSide), client.connect(clientSide)])

	return {
		client,
		calls,
		/** Calls a tool and returns its text, the way an assistant sees it. */
		async use(name: string, args: Record<string, unknown> = {}) {
			const result = await client.callTool({ name, arguments: args })
			const [first] = result.content as { type: string; text: string }[]
			return { text: first?.text ?? '', isError: result.isError === true }
		}
	}
}
