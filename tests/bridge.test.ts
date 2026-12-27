import { beforeEach, describe, expect, spyOn, test } from 'bun:test'

import { MCP_PROTOCOL_VERSION } from '../src/protocol'
import { BridgeHub, type BridgeSocket } from '../src/server/bridge'

/** A browser tab as the hub sees it: keeps what it was sent. */
class FakeTab implements BridgeSocket {
	readonly frames: Record<string, unknown>[] = []
	closed = false

	send(data: string): void {
		this.frames.push(JSON.parse(data))
	}

	close(): void {
		this.closed = true
	}

	get last(): Record<string, unknown> {
		return this.frames.at(-1) ?? {}
	}
}

let hub: BridgeHub
let tab: FakeTab

const receive = (frame: object) => hub.handleMessage(tab, JSON.stringify(frame))
const hello = (protocolVersion = MCP_PROTOCOL_VERSION) =>
	receive({
		type: 'hello',
		protocolVersion,
		appVersion: '1.0.0',
		user: { id: 'u1', displayName: 'Ada' }
	})

beforeEach(() => {
	spyOn(console, 'error').mockImplementation(() => {})
	hub = new BridgeHub()
	tab = new FakeTab()
	hub.attach(tab)
})

describe('connecting', () => {
	test('a tab is connected once it has introduced itself', () => {
		expect(hub.connected).toBe(false)
		hello()
		expect(tab.last).toMatchObject({ type: 'hello_ack' })
		expect(hub.connected).toBe(true)
		expect(hub.user).toEqual({ id: 'u1', displayName: 'Ada' })
	})

	test('a tab that speaks another protocol version is turned away', () => {
		hello(MCP_PROTOCOL_VERSION + 1)
		expect(tab.last).toMatchObject({ type: 'bye', code: 'PROTOCOL_MISMATCH' })
		expect(tab.closed).toBe(true)
		expect(hub.connected).toBe(false)
	})

	test('only one tab holds the bridge, and another can take over after it leaves', () => {
		const second = new FakeTab()
		expect(hub.attach(second)).toBe(false)
		hub.detach(second)
		hello()
		expect(hub.connected).toBe(true)
		hub.detach(tab)
		expect(hub.attach(second)).toBe(true)
	})
})

describe('calling', () => {
	test('without a tab a call fails at once', async () => {
		await expect(hub.call('context.projects', {})).rejects.toMatchObject({
			detail: { code: 'BRIDGE_UNAVAILABLE' }
		})
	})

	test('answers find their calls in any order', async () => {
		hello()
		const first = hub.call('automation.get', { automationId: 'a1' })
		const firstId = tab.last.id
		const second = hub.call('automation.get', { automationId: 'a2' })
		receive({ type: 'response', id: tab.last.id, ok: true, result: { id: 'a2' } })
		receive({ type: 'response', id: firstId, ok: true, result: { id: 'a1' } })
		expect(await first).toMatchObject({ id: 'a1' })
		expect(await second).toMatchObject({ id: 'a2' })
	})

	test('a refusal keeps its code', async () => {
		hello()
		const call = hub.call('context.projects', {})
		const error = { code: 'FORBIDDEN', message: 'No access' }
		receive({ type: 'response', id: tab.last.id, ok: false, error })
		await expect(call).rejects.toMatchObject({ detail: error })
	})

	test('calls in flight fail when the tab goes away', async () => {
		hello()
		const call = hub.call('context.projects', {})
		hub.detach(tab)
		await expect(call).rejects.toMatchObject({ detail: { code: 'BRIDGE_UNAVAILABLE' } })
	})

	test('garbage and unknown answers are ignored', () => {
		hello()
		hub.handleMessage(tab, 'not json')
		receive({ type: 'response', id: 'unknown', ok: true, result: null })
		expect(hub.connected).toBe(true)
	})
})
