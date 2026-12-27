import type { IncomingHttpHeaders } from 'node:http'

const LOOPBACK = new Set(['127.0.0.1', 'localhost'])

/**
 * Whether a request comes from a program on this machine and not from a web page.
 *
 * Listening on 127.0.0.1 does not keep pages out: any site the user visits can post to a local
 * port. A page cannot hide its `Origin` when it posts, and cannot send JSON to another origin
 * without permission it never gets here. A domain that is pointed at 127.0.0.1 passes for the
 * same origin, but still gives itself away in `Host`.
 */
export function isLocalProgram(method: string | undefined, headers: IncomingHttpHeaders): boolean {
	if (!isLoopbackHost(headers.host) || headers.origin !== undefined) return false
	return method !== 'POST' || /^application\/json\s*(;|$)/i.test(headers['content-type'] ?? '')
}

export function isLoopbackHost(host: string | undefined): boolean {
	return LOOPBACK.has((host ?? '').replace(/:\d+$/, '').toLowerCase())
}
