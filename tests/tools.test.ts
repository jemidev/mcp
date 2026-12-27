import { describe, expect, test } from 'bun:test'

import { McpError } from '../src/tools'
import { connect } from './harness'

const GRAPH = {
	nodes: [
		{ id: 'created', type: 'jemi.task.created@1', fields: {} },
		{ id: 'log', type: 'jemi.general.log@1', fields: { message: '{{ trigger.task.title }}' } }
	],
	edges: [{ from: 'created', to: 'log' }]
}

describe('tool list', () => {
	test('every tool is named, titled and described', async () => {
		const { client } = await connect()
		const { tools } = await client.listTools()
		expect(new Set(tools.map(({ name }) => name)).size).toBe(tools.length)
		for (const { name, title, description } of tools) {
			expect(name).toMatch(/^jemi_[a-z_]+$/)
			expect(title, name).toBeTruthy()
			expect(description, name).toBeTruthy()
		}
	})

	test('descriptions refer only to tools that exist', async () => {
		const { client } = await connect()
		const { tools } = await client.listTools()
		const names = new Set(tools.map(({ name }) => name))
		const mentioned = JSON.stringify(tools).match(/jemi_[a-z_]*[a-z]/g) ?? []
		expect([...new Set(mentioned)].filter((name) => !names.has(name))).toEqual([])
	})

	test('the README states the right number of tools', async () => {
		const { client } = await connect()
		const { tools } = await client.listTools()
		const readme = await Bun.file(new URL('../README.md', import.meta.url)).text()
		expect(readme).toContain(`${tools.length} tools covering`)
	})

	test('every deletion asks for a confirmation', async () => {
		const { client } = await connect()
		const { tools } = await client.listTools()
		const deletions = tools.filter(({ name }) => name.startsWith('jemi_delete_'))
		expect(deletions.length).toBeGreaterThan(0)
		for (const { name, inputSchema } of deletions)
			expect(inputSchema.required, name).toContain('confirmation')
	})
})

describe('results', () => {
	test('a result is returned as JSON', async () => {
		const { use } = await connect(() => [{ id: 'p1' }])
		const { text, isError } = await use('jemi_list_projects')
		expect(isError).toBe(false)
		expect(JSON.parse(text)).toEqual([{ id: 'p1' }])
	})

	test('a refusal reaches the assistant with its code', async () => {
		const { use } = await connect(() => {
			throw new McpError({ code: 'ENCRYPTED', message: 'No key.' })
		})
		expect(await use('jemi_list_projects')).toEqual({ text: 'ENCRYPTED: No key.', isError: true })
	})
})

describe('messages', () => {
	test('a thread is either a channel or a task', async () => {
		const { use, calls } = await connect()
		const message = { messageId: 1, content: 'Hi' }
		expect((await use('jemi_edit_message', message)).text).toContain('either channelId or taskId')
		const both = { ...message, channelId: 'c1', taskId: 't1' }
		expect((await use('jemi_edit_message', both)).text).toContain('either channelId or taskId')
		expect(calls).toEqual([])
	})
})

describe('automations', () => {
	test('a graph is passed on as written', async () => {
		const { use, calls } = await connect()
		const params = {
			projectId: 'p1',
			title: 'Log tasks',
			timezone: 'Europe/Kyiv',
			graph: GRAPH
		}
		await use('jemi_create_automation', params)
		expect(calls).toEqual([{ op: 'automation.create', params }])
	})

	test('a graph cannot be replaced without saying which version was edited', async () => {
		const { use, calls } = await connect(() => ({ enabled: false }))
		const change = { automationId: 'a1', graph: GRAPH }
		const refused = await use('jemi_update_automation', change)
		expect(refused).toMatchObject({ isError: true, text: expect.stringContaining('updatedAt') })
		expect(calls).toEqual([])

		await use('jemi_update_automation', { ...change, updatedAt: '2026-01-01T00:00:00.000Z' })
		expect(calls.map(({ op }) => op)).toEqual(['automation.get', 'automation.update'])
	})

	test('a test is a preview unless asked otherwise', async () => {
		const { use, calls } = await connect(() => ({ runId: 'r1' }))
		await use('jemi_test_automation', { automationId: 'a1' })
		expect(calls).toMatchObject([{ op: 'automation.test', params: { mode: 'preview' } }])
	})
})

describe('confirmation', () => {
	const automationId = 'a1'
	const updatedAt = '2026-01-01T00:00:00.000Z'

	test.each([
		['jemi_enable_automation', 'automation.enable', { automationId, enabled: true }],
		['jemi_test_automation', 'automation.test', { automationId, mode: 'live' }],
		['jemi_start_automation', 'automation.start', { automationId }],
		['jemi_rerun_automation', 'automation.rerun', { automationId, runId: 'r1' }],
		['jemi_update_automation', 'automation.update', { automationId, graph: GRAPH, updatedAt }],
		['jemi_update_automation', 'automation.update', { automationId, timezone: 'Europe/Kyiv' }],
		['jemi_remove_task_relation', 'relation.remove', { taskId: 't1', relationId: 'r1' }]
	] as const)('%s acts only after the user agreed', async (name, op, args) => {
		const { use, calls } = await connect(() => ({ enabled: true }))
		const performed = () => calls.filter((call) => call.op === op)

		expect((await use(name, args)).isError).toBe(true)
		expect((await use(name, { ...args, confirmation: ' ' })).text).toContain('needs confirmation')
		expect(performed()).toEqual([])

		expect((await use(name, { ...args, confirmation: 'yes, go on' })).isError).toBe(false)
		expect(performed()).toEqual([{ op, params: args }])
	})

	test('turning an automation off and renaming it need none', async () => {
		const { use, calls } = await connect(() => ({ enabled: true }))
		await use('jemi_enable_automation', { automationId, enabled: false })
		await use('jemi_update_automation', { automationId, title: 'Renamed' })
		expect(calls.map(({ op }) => op)).toEqual(['automation.enable', 'automation.update'])
	})
})
