import { afterAll, beforeAll, expect, test } from 'bun:test'

import { MCP_PROTOCOL_VERSION } from '../src/protocol'

const PORT = 4497
const ORIGIN = `http://127.0.0.1:${PORT}`
const APP = 'https://app.jemi.dev'

let server: Bun.Subprocess
let tab: WebSocket

/** Starts the real process and connects a tab that answers every operation with its own params. */
beforeAll(async () => {
	server = Bun.spawn(['bun', 'src/server/cli.ts', '--http'], {
		cwd: new URL('..', import.meta.url).pathname,
		env: { ...process.env, JEMI_MCP_PORT: String(PORT), JEMI_MCP_ALLOWED_ORIGINS: APP },
		stderr: 'ignore'
	})
	for (let i = 0; i < 100 && !(await fetch(`${ORIGIN}/health`).catch(() => null)); i++)
		await Bun.sleep(50)

	tab = new WebSocket(`ws://127.0.0.1:${PORT}/bridge`, { headers: { origin: APP } } as never)
	await new Promise<void>((resolve, reject) => {
		tab.onerror = reject
		tab.onopen = () => {
			const user = { id: 'u1', displayName: 'Ada' }
			tab.send(
				JSON.stringify({
					type: 'hello',
					protocolVersion: MCP_PROTOCOL_VERSION,
					appVersion: '1.0.0',
					user
				})
			)
		}
		tab.onmessage = ({ data }) => {
			const frame = JSON.parse(String(data))
			if (frame.type === 'hello_ack') resolve()
			if (frame.type === 'request')
				tab.send(JSON.stringify({ type: 'response', id: frame.id, ok: true, result: frame.params }))
		}
	})
})

afterAll(() => {
	tab?.close()
	server?.kill()
})

const relay = (body: string, headers: Record<string, string> = {}) =>
	fetch(`${ORIGIN}/relay`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...headers },
		body
	})

test('a long text arrives intact, whatever its alphabet', async () => {
	// One letter off the start, so that chunk borders fall inside letters
	const document = `a${'Привіт, 世界 🚀 '.repeat(20_000)}`
	const params = { channelId: 'c1', document }
	const response = await relay(JSON.stringify({ op: 'document.write', params }))
	const { result } = (await response.json()) as { result: typeof params }
	expect(result.document === document).toBe(true)
})

test('a web page cannot run operations', async () => {
	const operation = JSON.stringify({ op: 'context.projects', params: {} })
	expect((await relay(operation)).status).toBe(200)
	expect((await relay(operation, { origin: 'https://evil.example' })).status).toBe(403)
	expect((await relay(operation, { 'content-type': 'text/plain' })).status).toBe(403)
})
