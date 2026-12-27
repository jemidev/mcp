import { describe, expect, test } from 'bun:test'

import { isLocalProgram, isLoopbackHost } from '../src/server/local-request'

const program = { host: '127.0.0.1:4401', 'content-type': 'application/json' }

describe('requests to the local port', () => {
	test('a program on this machine is let in', () => {
		expect(isLocalProgram('POST', program)).toBe(true)
		const charset = { ...program, 'content-type': 'application/json; charset=utf-8' }
		expect(isLocalProgram('POST', { ...charset, host: 'localhost:4401' })).toBe(true)
		expect(isLocalProgram('GET', { host: 'localhost:4401' })).toBe(true)
	})

	test.each([
		['a page posting from its own origin', { ...program, origin: 'https://evil.example' }],
		['a sandboxed page', { ...program, origin: 'null' }],
		['a form, which needs no permission to post', { ...program, 'content-type': 'text/plain' }],
		['text that only mentions JSON', { ...program, 'content-type': 'text/plain; application/json' }],
		['a post without a type', { host: program.host }],
		['a domain pointed at this machine', { ...program, host: 'evil.example:4401' }]
	])('%s is not', (_, headers) => {
		expect(isLocalProgram('POST', headers)).toBe(false)
	})

	test('a lookalike host is not this machine', () => {
		expect(isLoopbackHost('127.0.0.1.evil.example:4401')).toBe(false)
		expect(isLoopbackHost(undefined)).toBe(false)
	})
})
