import type { TMcpFileContent, TMcpOperationName, TMcpParams, TMcpThread } from '../protocol'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'

import { documentFormatGuide, fileReference, MCP_MAX_UPLOAD_BYTES } from '../protocol'

import { McpError, type McpHub } from './hub'

type ToolResult = {
	content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>
	isError?: boolean
}

/** What only some hosts can offer. */
export type ToolOptions = {
	/**
	 * Reads a file from the disk of the machine the tools run on. Given only by the local server,
	 * for the folders its user allowed: on the Jemi server the disk is not the user's, and nobody may read it through a tool.
	 */
	readLocalFile?: (path: string) => Promise<{ name: string; bytes: Uint8Array }>
}

const dictionaryKind = z
	.enum(['tag', 'priority', 'difficulty'])
	.describe('Which per-channel dictionary to operate on')

const channelId = z.string().describe('Channel id, from jemi_list_channels')

const stage = z
	.enum(['BACKLOG', 'TODO', 'IN_PROGRESS', 'IN_REVIEW', 'DONE', 'NOT_PLANNED'])
	.describe(
		'What the board means for its tasks. DONE and NOT_PLANNED close them. Board titles are free text, so go by the stage, not the title.'
	)

const confirmation = z
	.string()
	.min(1)
	.describe(
		'What the user said when you asked them to confirm this action. Ask first and quote them — do not fill this in yourself.'
	)

const document = z
	.string()
	.describe(
		'Markdown. CommonMark + GFM, plus Jemi syntax for what markdown lacks: ++underline++, @memberId mentions, <red>coloured</red> or <#b53636>coloured</#b53636>. Emoji are written as the character itself (🚀), never as a :shortcode:. Call jemi_document_format once for the full list.'
	)

/** Where a message is. Exactly one of the two, checked by `threadOf`. */
const thread = {
	channelId: channelId.optional().describe('For a message in a channel'),
	taskId: z.string().optional().describe('For a comment on a task')
}

const emoji = z.string().min(1).max(32).describe('The emoji character itself, e.g. 👍')
const on = z.boolean().describe('true adds the reaction of the connected user, false removes it')

const instant = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(Z|[+-]\d{2}:?\d{2})$/, 'Needs an ISO 8601 time with an offset')
	.describe("ISO 8601 with the offset of the user's time zone, e.g. 2026-01-10T15:00:00+02:00")

/** Fields shared by event create and update. */
const eventFields = {
	description: z.string().nullish().describe('Plain text'),
	kind: z.enum(['meeting', 'voice', 'other']).optional().describe('voice takes place in voiceChannelId'),
	allDay: z
		.boolean()
		.optional()
		.describe('Give startsAt as the start of the first day and endsAt as the end of the last'),
	repeat: z.enum(['none', 'daily', 'weekly', 'monthly', 'yearly']).optional(),
	repeatEvery: z.number().int().min(1).max(99).optional().describe('Every N days, weeks, …'),
	repeatUntil: instant.nullish(),
	reminders: z
		.array(z.number().int().min(0).max(10_080))
		.max(5)
		.optional()
		.describe('Minutes before the start, for everyone invited'),
	open: z.boolean().optional().describe('No invites: whoever answers takes part'),
	voiceChannelId: z.string().nullish(),
	memberIds: z.array(z.string()).optional().describe('Invited members, from jemi_list_members'),
	roleIds: z.array(z.string()).optional().describe('Roles invited as a whole')
}

const messageBody = {
	fileIds: z
		.array(z.string())
		.max(20)
		.optional()
		.describe('Attachments: files from jemi_upload_file uploaded with channelId'),
	content: document.describe(
		'The message, as markdown — **bold**, lists, quotes, @memberId mentions and emoji written as the character itself (🚀, never a :shortcode:) all work. Comments and chat take a narrower set than task bodies: no horizontal rules, no colour.'
	)
}

/** Fields shared by task create and update. */
const taskFields = {
	document: document.optional(),
	dueDate: z.string().nullish().describe('ISO 8601 date, or null to clear'),
	priorityId: z.string().nullish(),
	difficultyId: z.string().nullish(),
	memberIds: z.array(z.string()).optional().describe('Replaces the whole assignee list'),
	addMemberIds: z.array(z.string()).optional().describe('Assign, keeping existing assignees'),
	removeMemberIds: z.array(z.string()).optional(),
	tagIds: z.array(z.string()).optional().describe('Replaces the whole tag list'),
	addTagIds: z.array(z.string()).optional(),
	removeTagIds: z.array(z.string()).optional()
}

const automationId = z.string().describe('Automation id, from jemi_list_automations')

const automationGraph = z
	.object({
		nodes: z.array(
			z.object({
				id: z
					.string()
					.min(1)
					.max(128)
					.describe('Short and readable, e.g. "notify": later steps refer to it as {{ steps.notify.… }}'),
				type: z.string().describe('From jemi_list_automation_nodes, e.g. jemi.task.move@1'),
				fields: z
					.record(z.string(), z.unknown())
					.default({})
					.describe('Values by field name, see jemi_describe_automation_nodes'),
				name: z.string().optional().describe('Shown instead of the standard label'),
				disabled: z.boolean().optional().describe('Skip this step'),
				chained: z
					.boolean()
					.optional()
					.describe('Triggers only: also react to changes made by other automations'),
				onError: z
					.enum(['stop', 'continue', 'branch'])
					.optional()
					.describe('Actions only. stop is the default; branch adds the outlet "error"'),
				retries: z.number().int().min(0).max(5).optional(),
				retryDelay: z.number().int().min(1).max(3600).optional().describe('Seconds')
			})
		),
		edges: z.array(
			z.object({
				from: z.string(),
				to: z.string(),
				outlet: z
					.string()
					.optional()
					.describe('Which outlet of `from`, e.g. "true". Needed only when it has several')
			})
		)
	})
	.describe('The whole graph. Read the guide of jemi_list_automation_nodes before writing one.')

const timezone = z
	.string()
	.describe("IANA name of the user's time zone, e.g. Europe/Kyiv. Schedules and dates use it")

function ok(value: unknown): ToolResult {
	return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] }
}

/** An image goes to the assistant as an image, not as a wall of base64. */
function file({ base64, ...rest }: TMcpFileContent): ToolResult {
	const result = ok(rest)
	if (base64) result.content.push({ type: 'image', data: base64, mimeType: rest.mimeType })
	return result
}

function invalid(message: string): McpError {
	return new McpError({ code: 'INVALID_PARAMS', message })
}

function threadOf({ channelId, taskId }: TMcpThread): TMcpThread {
	if (Boolean(channelId) === Boolean(taskId)) throw invalid('Give either channelId or taskId.')
	return channelId ? { channelId } : { taskId }
}

/** For actions the host does not guard itself: they take effect outside the conversation. */
function requireConfirmation(confirmation: string | undefined, action: string): void {
	if (confirmation?.trim()) return
	throw invalid(
		`${action} needs confirmation. Ask the user, then pass what they replied as "confirmation".`
	)
}

function fail(error: unknown): ToolResult {
	const detail =
		error instanceof McpError
			? `${error.detail.code}: ${error.detail.message}`
			: error instanceof Error
				? error.message
				: String(error)
	return { content: [{ type: 'text', text: detail }], isError: true }
}

export function registerTools(server: McpServer, hub: McpHub, options: ToolOptions = {}): void {
	const run = async <K extends TMcpOperationName>(
		op: K,
		params: TMcpParams<K>
	): Promise<ToolResult> => {
		try {
			return ok(await hub.call(op, params))
		} catch (error) {
			return fail(error)
		}
	}

	/** For tools that check their arguments or shape the result themselves. */
	const guarded = async (work: () => Promise<ToolResult>): Promise<ToolResult> => {
		try {
			return await work()
		} catch (error) {
			return fail(error)
		}
	}

	// ---------------------------------------------------------------- context

	server.registerTool(
		'jemi_list_projects',
		{
			title: 'List projects',
			description:
				'List Jemi projects the connected user can access. A project with readable: false is encrypted and out of reach here.',
			inputSchema: {}
		},
		() => run('context.projects', {})
	)

	server.registerTool(
		'jemi_get_project',
		{
			title: 'Get project',
			description: 'Project details: owner, member and channel counts, encryption mode.',
			inputSchema: { projectId: z.string() }
		},
		({ projectId }) => run('context.project', { projectId })
	)

	server.registerTool(
		'jemi_list_channels',
		{
			title: 'List channels',
			description:
				'List channels in a project. BOARDS channels hold tasks, TEXT channels hold chat, DOCUMENT channels hold one shared document, see jemi_read_document. A channel with readable: false is encrypted — its tasks, boards and messages are out of reach here.',
			inputSchema: { projectId: z.string() }
		},
		({ projectId }) => run('context.channels', { projectId })
	)

	server.registerTool(
		'jemi_list_members',
		{
			title: 'List members',
			description: 'List project members. Use their ids when assigning tasks. The one with me: true is the connected user.',
			inputSchema: { projectId: z.string() }
		},
		({ projectId }) => run('context.members', { projectId })
	)

	server.registerTool(
		'jemi_create_channel',
		{
			title: 'Create channel',
			description:
				'Create a channel. Encryption defaults to the project setting; CHANNEL mode gives it a separate key.',
			inputSchema: {
				projectId: z.string(),
				title: z.string().min(1),
				type: z.enum(['TEXT', 'BOARDS', 'DOCUMENT']),
				categoryId: z.string().optional(),
				encryptionMode: z.enum(['NONE', 'PROJECT', 'CHANNEL']).optional()
			}
		},
		(params) => run('channel.create', params)
	)

	server.registerTool(
		'jemi_rename_channel',
		{
			title: 'Rename channel',
			description: 'Changes the title of a channel and nothing else.',
			inputSchema: { channelId, title: z.string().min(1) }
		},
		({ channelId, title }) => run('channel.rename', { channelId, title })
	)

	server.registerTool(
		'jemi_delete_channel',
		{
			title: 'Delete channel',
			description:
				'Deletes the channel and everything in it — tasks, boards, messages. Ask the user first.',
			inputSchema: { channelId, confirmation }
		},
		({ channelId, confirmation }) => run('channel.delete', { channelId, confirmation })
	)

	server.registerTool(
		'jemi_reorder_channels',
		{
			title: 'Reorder or group channels',
			description:
				'Puts the given channels in this order and into one category. Every channel you name ends up in that category, so pass the category they are already in to only change the order.',
			inputSchema: {
				projectId: z.string(),
				channelIds: z
					.array(z.string())
					.min(1)
					.describe('All channels the category should have, in the desired order'),
				categoryId: z
					.string()
					.nullable()
					.describe('From jemi_list_categories, or null for no category')
			}
		},
		(params) => run('channel.reorder', params)
	)

	// ------------------------------------------------------------- categories

	server.registerTool(
		'jemi_list_categories',
		{
			title: 'List categories',
			description: 'Channel categories of a project in display order, empty ones too.',
			inputSchema: { projectId: z.string() }
		},
		({ projectId }) => run('category.list', { projectId })
	)

	server.registerTool(
		'jemi_create_category',
		{
			title: 'Create category',
			description: 'Adds a channel category at the end. Fill it with jemi_reorder_channels.',
			inputSchema: { projectId: z.string(), title: z.string().min(1) }
		},
		(params) => run('category.create', params)
	)

	server.registerTool(
		'jemi_rename_category',
		{
			title: 'Rename category',
			description: 'Changes the title of a category. Its channels stay in it.',
			inputSchema: { projectId: z.string(), categoryId: z.string(), title: z.string().min(1) }
		},
		(params) => run('category.rename', params)
	)

	server.registerTool(
		'jemi_reorder_categories',
		{
			title: 'Reorder categories',
			description: 'Sets the order of the categories in the project sidebar.',
			inputSchema: {
				projectId: z.string(),
				categoryIds: z.array(z.string()).min(1).describe('All category ids, in the desired order')
			}
		},
		(params) => run('category.reorder', params)
	)

	server.registerTool(
		'jemi_delete_category',
		{
			title: 'Delete category',
			description:
				'Deletes the category only: its channels stay, without a category. Ask the user first.',
			inputSchema: { projectId: z.string(), categoryId: z.string(), confirmation }
		},
		(params) => run('category.delete', params)
	)

	// -------------------------------------------------------------- documents

	server.registerTool(
		'jemi_read_document',
		{
			title: 'Read a channel document',
			description: 'The document of a DOCUMENT channel, as markdown.',
			inputSchema: { channelId }
		},
		({ channelId }) => run('document.get', { channelId })
	)

	server.registerTool(
		'jemi_write_document',
		{
			title: 'Write a channel document',
			description:
				'Replaces the whole document of a DOCUMENT channel. Read it first and send it back with your changes, or everything you leave out is gone.',
			inputSchema: { channelId, document }
		},
		({ channelId, document }) => run('document.write', { channelId, document })
	)

	server.registerTool(
		'jemi_list_history',
		{
			title: 'List saved versions',
			description:
				'Saved versions of a task body (taskId) or of a channel document (channelId), newest first.',
			inputSchema: {
				taskId: z.string().optional(),
				channelId: channelId.optional().describe('A DOCUMENT channel')
			}
		},
		(params) => guarded(async () => ok(await hub.call('history.list', threadOf(params))))
	)

	server.registerTool(
		'jemi_read_history',
		{
			title: 'Read a saved version',
			description:
				'One saved version as markdown. To restore it, write it back with jemi_update_task or jemi_write_document.',
			inputSchema: {
				taskId: z.string().optional(),
				channelId: channelId.optional().describe('A DOCUMENT channel'),
				snapshotId: z.string().describe('From jemi_list_history')
			}
		},
		({ snapshotId, ...params }) =>
			guarded(async () => ok(await hub.call('history.get', { ...threadOf(params), snapshotId })))
	)

	// ----------------------------------------------------------------- boards

	server.registerTool(
		'jemi_list_boards',
		{
			title: 'List boards',
			description: 'List boards (columns) of a BOARDS channel, in display order, each with its stage.',
			inputSchema: { channelId }
		},
		({ channelId }) => run('board.list', { channelId })
	)

	server.registerTool(
		'jemi_create_board',
		{
			title: 'Create board',
			description: 'Adds a board at the end of the channel. Without a stage it is TODO.',
			inputSchema: { channelId, title: z.string().min(1), stage: stage.optional() }
		},
		(params) => run('board.create', params)
	)

	server.registerTool(
		'jemi_rename_board',
		{
			title: 'Rename board',
			description: 'Changes the title of a board. Its tasks and stage stay as they are.',
			inputSchema: { boardId: z.string(), channelId, title: z.string().min(1) }
		},
		({ boardId, channelId, title }) => run('board.rename', { boardId, channelId, title })
	)

	server.registerTool(
		'jemi_set_board_stage',
		{
			title: 'Set board stage',
			description:
				'Change what a board means for its tasks. Moving a board to or from DONE or NOT_PLANNED closes or reopens every task on it.',
			inputSchema: { boardId: z.string(), channelId, stage }
		},
		({ boardId, channelId, stage }) => run('board.stage', { boardId, channelId, stage })
	)

	server.registerTool(
		'jemi_reorder_boards',
		{
			title: 'Reorder boards',
			description: 'Sets the order of the boards in a channel.',
			inputSchema: {
				channelId,
				boardIds: z.array(z.string()).min(1).describe('Every board of the channel, in the desired order')
			}
		},
		({ channelId, boardIds }) => run('board.reorder', { channelId, boardIds })
	)

	server.registerTool(
		'jemi_delete_board',
		{
			title: 'Delete board',
			description: 'Deletes the board and every task on it. Ask the user first.',
			inputSchema: { boardId: z.string(), confirmation }
		},
		({ boardId, confirmation }) => run('board.delete', { boardId, confirmation })
	)

	// ------------------------------------------------------------------ tasks

	server.registerTool(
		'jemi_list_tasks',
		{
			title: 'List tasks',
			description:
				'List or search tasks. Give channelId for one channel, or projectId to search every board channel of a project. Filter instead of reading everything: a busy channel holds hundreds of tasks. Returns { total, tasks } — if total exceeds the number returned, narrow the filter or page with offset.',
			inputSchema: {
				channelId: channelId.optional(),
				projectId: z.string().optional().describe('Search across the whole project instead'),
				boardId: z.string().optional(),
				search: z.string().optional().describe('Case-insensitive substring of the title'),
				tagIds: z.array(z.string()).optional().describe('Keep tasks carrying any of these tags'),
				priorityIds: z.array(z.string()).optional(),
				difficultyIds: z.array(z.string()).optional(),
				memberIds: z.array(z.string()).optional().describe('Keep tasks assigned to any of these'),
				missing: z
					.array(z.enum(['priority', 'difficulty', 'dueDate', 'tags', 'members']))
					.optional()
					.describe('Keep only tasks where these are unset, e.g. ["priority"]'),
				stages: z
					.array(stage)
					.optional()
					.describe('Keep tasks on boards of these stages. Leave out DONE and NOT_PLANNED for open tasks.'),
				mine: z.boolean().optional().describe('Keep tasks assigned to the connected user'),
				dueBefore: z.string().optional().describe('Keep tasks due before this ISO 8601 date'),
				detail: z
					.enum(['brief', 'full'])
					.optional()
					.describe('brief (default) omits tags, assignees, priority and difficulty'),
				limit: z.number().int().min(1).max(500).optional(),
				offset: z.number().int().min(0).optional()
			}
		},
		(params) => run('task.list', params)
	)

	server.registerTool(
		'jemi_my_tasks',
		{
			title: 'My tasks',
			description:
				'Tasks assigned to the connected user in all projects at once, most recently changed first. Closed ones are left out unless asked for.',
			inputSchema: {
				projectId: z.string().optional().describe('Only this project'),
				includeClosed: z.boolean().optional()
			}
		},
		(params) => run('task.mine', params)
	)

	server.registerTool(
		'jemi_get_task',
		{
			title: 'Get task',
			description:
				'Full task including its body, its linked pull requests, its relationships to other tasks (parent, sub-tasks, blockers) and how many comments it has. The body comes back as markdown. When commentCount is above zero, read the thread with jemi_read_task_comments before changing anything — the discussion usually says why the task is the way it is.',
			inputSchema: { taskId: z.string() }
		},
		({ taskId }) => run('task.get', { taskId })
	)

	server.registerTool(
		'jemi_find_task_by_key',
		{
			title: 'Find task by its number',
			description:
				'Look a task up by the number the user sees in the UI, like "ALP-0254". Use this whenever they name a task that way — do not list a whole channel to search for it.',
			inputSchema: {
				key: z.string().describe('Task number as shown in Jemi, e.g. ALP-0254'),
				projectId: z.string().optional().describe('Narrows the search; otherwise every project is checked')
			}
		},
		(params) => run('task.by_key', params)
	)

	server.registerTool(
		'jemi_create_task',
		{
			title: 'Create task',
			description:
				'Create a task on a board. Priority, difficulty and tag ids must come from jemi_list_dictionary for the same channel.',
			inputSchema: { channelId, boardId: z.string(), title: z.string().min(1), ...taskFields }
		},
		(params) => run('task.create', params)
	)

	server.registerTool(
		'jemi_create_tasks',
		{
			title: 'Create several tasks',
			description: 'Create many tasks on one board in a single call.',
			inputSchema: {
				channelId,
				boardId: z.string(),
				tasks: z.array(z.object({ title: z.string().min(1), ...taskFields })).min(1)
			}
		},
		({ channelId, boardId, tasks }) => run('task.create_many', { channelId, boardId, tasks })
	)

	server.registerTool(
		'jemi_update_task',
		{
			title: 'Update task',
			description:
				'Update task fields. Omitted fields are left untouched. Setting the document replaces the whole body.',
			inputSchema: { taskId: z.string(), title: z.string().min(1).optional(), ...taskFields }
		},
		(params) => run('task.update', params)
	)

	server.registerTool(
		'jemi_update_tasks',
		{
			title: 'Update several tasks',
			description:
				'Update many tasks in one call, each with its own fields. Use this instead of a run of jemi_update_task — setting a priority on twenty tasks is one call, not twenty.',
			inputSchema: {
				updates: z
					.array(z.object({ taskId: z.string(), title: z.string().min(1).optional(), ...taskFields }))
					.min(1)
			}
		},
		({ updates }) => run('task.update_many', { updates })
	)

	server.registerTool(
		'jemi_duplicate_task',
		{
			title: 'Duplicate task',
			description:
				'Copies a task: title, body, due date, assignees, tags, priority and difficulty. In another channel the copy has no tags, priority and difficulty, for they belong to the channel. Comments and relationships are not copied. Attachments still belong to the original: deleting it breaks them in the copy, so never delete the original of a task whose body has jemi: attachments. To move a task, use jemi_move_task_to_channel.',
			inputSchema: {
				taskId: z.string(),
				boardId: z
					.string()
					.optional()
					.describe('Where the copy goes, from jemi_list_boards. The board of the original by default.')
			}
		},
		(params) => run('task.duplicate', params)
	)

	server.registerTool(
		'jemi_vote_task',
		{
			title: 'Vote for a task',
			description:
				'Sets the vote of the connected user. Works only in channels where tasks are rated by votes.',
			inputSchema: {
				taskId: z.string(),
				vote: z.enum(['up', 'down', 'none']).describe('none takes the vote back')
			}
		},
		({ taskId, vote }) =>
			run('task.vote', { taskId, value: vote === 'up' ? 1 : vote === 'down' ? -1 : 0 })
	)

	server.registerTool(
		'jemi_react_to_task',
		{
			title: 'React to a task',
			description:
				'Adds or removes an emoji reaction on the task itself. Works only in channels where tasks take reactions; a channel may allow only some emoji.',
			inputSchema: { taskId: z.string(), emoji, on }
		},
		(params) => run('task.react', params)
	)

	server.registerTool(
		'jemi_move_task',
		{
			title: 'Move task to another board',
			description: 'Move a task to another board within the same channel.',
			inputSchema: { taskId: z.string(), boardId: z.string() }
		},
		({ taskId, boardId }) => run('task.move', { taskId, boardId })
	)

	server.registerTool(
		'jemi_reorder_tasks',
		{
			title: 'Reorder tasks on a board',
			description: 'Set the order of tasks within one board.',
			inputSchema: {
				boardId: z.string(),
				taskIds: z.array(z.string()).describe('All task ids of that board, in the desired order')
			}
		},
		({ boardId, taskIds }) => run('task.reorder', { boardId, taskIds })
	)

	server.registerTool(
		'jemi_move_task_to_channel',
		{
			title: 'Move task to another channel',
			description:
				'Move a task across channels. Its title and body are re-encrypted with the target key, and tags, priority and difficulty are dropped unless you supply ids from the target channel.',
			inputSchema: {
				taskId: z.string(),
				channelId: channelId.describe('Target channel id'),
				boardId: z.string().describe('Target board id, from jemi_list_boards on that channel'),
				priorityId: z.string().nullish(),
				difficultyId: z.string().nullish(),
				tagIds: z.array(z.string()).optional()
			}
		},
		(params) => run('task.move_channel', params)
	)

	server.registerTool(
		'jemi_delete_task',
		{
			title: 'Delete task',
			description: 'Deletes a task permanently. Ask the user first.',
			inputSchema: { taskId: z.string(), confirmation }
		},
		({ taskId, confirmation }) => run('task.delete', { taskId, confirmation })
	)

	server.registerTool(
		'jemi_delete_tasks',
		{
			title: 'Delete several tasks',
			description: 'Deletes tasks permanently. Ask the user first and list what will go.',
			inputSchema: { taskIds: z.array(z.string()).min(1), confirmation }
		},
		({ taskIds, confirmation }) => run('task.delete_many', { taskIds, confirmation })
	)

	// -------------------------------------------------------------- relations

	server.registerTool(
		'jemi_add_task_relations',
		{
			title: 'Relate tasks',
			description:
				'Set how tasks relate: parent and sub-tasks, blockers, or simply related. The tasks may be in different channels of one project. Rules: a task has one parent, and a new PARENT replaces the old one; a sub-task cannot have sub-tasks of its own; two tasks cannot block each other. Existing relationships are in jemi_get_task. Returns every relationship of the task.',
			inputSchema: {
				taskId: z.string().describe('The task to describe'),
				kind: z
					.enum(['PARENT', 'SUBTASK', 'BLOCKED_BY', 'BLOCKING', 'RELATED'])
					.describe(
						'What taskIds are to taskId. SUBTASK: they become its sub-tasks. PARENT: the one id given becomes its parent. BLOCKED_BY: taskId waits for them. BLOCKING: they wait for taskId.'
					),
				taskIds: z
					.array(z.string())
					.min(1)
					.max(100)
					.describe('Ids of the other tasks, not their numbers. Exactly one for PARENT.')
			}
		},
		({ taskId, kind, taskIds }) => run('relation.add', { taskId, kind, taskIds })
	)

	server.registerTool(
		'jemi_remove_task_relation',
		{
			title: 'Remove a task relationship',
			description:
				'Removes one relationship from both tasks; the tasks themselves stay. Returns the relationships that are left. Ask the user first.',
			inputSchema: {
				taskId: z.string(),
				relationId: z.string().describe('Relationship id, from the relations of jemi_get_task'),
				confirmation
			}
		},
		({ taskId, relationId, confirmation }) =>
			guarded(async () => {
				requireConfirmation(confirmation, 'Removing a relationship')
				return ok(await hub.call('relation.remove', { taskId, relationId }))
			})
	)

	// ----------------------------------------------------------------- github

	server.registerTool(
		'jemi_list_github_links',
		{
			title: 'List linked pull requests',
			description:
				'The pull requests and issues linked to a task. jemi_get_task returns the same list, so call this only to re-check state after linking.',
			inputSchema: { taskId: z.string() }
		},
		({ taskId }) => run('github.links', { taskId })
	)

	server.registerTool(
		'jemi_link_github_pr',
		{
			title: 'Link a pull request to a task',
			description:
				'Ties an existing pull request or issue to a task, the same as the "Link PR" button. The repository must already be connected to the project in Jemi.',
			inputSchema: {
				taskId: z.string(),
				repoFullName: z.string().describe('owner/repo, exactly as GitHub spells it'),
				number: z.number().int().min(1).describe('Pull request or issue number'),
				kind: z.enum(['pull_request', 'issue']).optional().describe('Defaults to pull_request')
			}
		},
		(params) => run('github.link', params)
	)

	server.registerTool(
		'jemi_link_github_branch',
		{
			title: 'Link a branch to a task',
			description:
				'Ties a branch to a task. With base, the branch is first created on GitHub from that one — do this only when the user asked for a new branch.',
			inputSchema: {
				taskId: z.string(),
				repoFullName: z.string().describe('owner/repo, exactly as GitHub spells it'),
				branch: z.string().min(1),
				base: z.string().optional().describe('Create the branch from this one')
			}
		},
		(params) => run('github.link_branch', params)
	)

	server.registerTool(
		'jemi_list_github_branches',
		{
			title: 'List branches',
			description: 'Branches of a repository connected to the project of the task.',
			inputSchema: { taskId: z.string(), repoFullName: z.string() }
		},
		(params) => run('github.branches', params)
	)

	server.registerTool(
		'jemi_list_github_linkables',
		{
			title: 'List pull requests and issues to link',
			description:
				'Open pull requests and issues in all repositories connected to the project of the task.',
			inputSchema: { taskId: z.string() }
		},
		({ taskId }) => run('github.linkables', { taskId })
	)

	server.registerTool(
		'jemi_list_github_repositories',
		{
			title: 'List repositories of a project',
			description:
				'Repositories connected to a project. Only those who manage the GitHub integration see the list: with canManage false it is empty even when there are some.',
			inputSchema: { projectId: z.string() }
		},
		({ projectId }) => run('github.repositories', { projectId })
	)

	server.registerTool(
		'jemi_my_pull_requests',
		{
			title: 'My pull requests',
			description:
				'Pull requests linked to tasks that wait for the connected user: a review is requested from them, changes are requested on theirs, or theirs was closed unmerged.',
			inputSchema: { projectId: z.string().optional().describe('Only this project') }
		},
		(params) => run('github.my_pulls', params)
	)

	server.registerTool(
		'jemi_unlink_github',
		{
			title: 'Unlink a pull request',
			description:
				'Removes a link between a task and a pull request or issue. Ask the user first — links drive the "all PRs merged" automation.',
			inputSchema: {
				linkId: z.string().describe('Link id, from jemi_get_task or jemi_list_github_links'),
				confirmation
			}
		},
		({ linkId, confirmation }) => run('github.unlink', { linkId, confirmation })
	)

	// --------------------------------------------------------------- comments

	server.registerTool(
		'jemi_read_task_comments',
		{
			title: 'Read task comments',
			description:
				'Read the comment thread of a task. Comments are separate from the task body — a task tells you what to do, its thread tells you what was decided since. Returns the most recent messages in chronological order; raise the limit only when the tail is not enough.',
			inputSchema: {
				taskId: z.string(),
				limit: z
					.number()
					.int()
					.min(1)
					.max(200)
					.optional()
					.describe('How many of the latest comments to read. Defaults to 30.')
			}
		},
		({ taskId, limit }) => run('comment.list', { taskId, limit })
	)

	server.registerTool(
		'jemi_add_task_comment',
		{
			title: 'Comment on a task',
			description:
				'Post a comment on a task as the connected user. Use this to say something about a task — editing the task body would overwrite its description.',
			inputSchema: { taskId: z.string(), ...messageBody }
		},
		(params) => run('comment.add', params)
	)

	// ------------------------------------------------------------------- chat

	server.registerTool(
		'jemi_read_messages',
		{
			title: 'Read messages',
			description: 'Read the most recent messages of a channel, oldest first.',
			inputSchema: { channelId, limit: z.number().int().min(1).max(200).optional() }
		},
		({ channelId, limit }) => run('chat.messages', { channelId, limit })
	)

	server.registerTool(
		'jemi_send_message',
		{
			title: 'Send message',
			description:
				'Post a message to a channel as the connected user.',
			inputSchema: { channelId, ...messageBody }
		},
		(params) => run('chat.send', params)
	)

	server.registerTool(
		'jemi_search_messages',
		{
			title: 'Search messages',
			description:
				'Finds messages by words in a channel or in the comments of a task. complete: false means there may be more matches: raise the limit or narrow the query.',
			inputSchema: {
				...thread,
				query: z.string().min(1).max(200).describe('Every word must occur; word beginnings match'),
				limit: z.number().int().min(1).max(100).optional().describe('Defaults to 30')
			}
		},
		({ query, limit, ...params }) =>
			guarded(async () => ok(await hub.call('message.search', { ...threadOf(params), query, limit })))
	)

	server.registerTool(
		'jemi_list_pinned_messages',
		{
			title: 'List pinned messages',
			description: 'Pinned messages of a channel.',
			inputSchema: { channelId }
		},
		({ channelId }) => run('message.pinned', { channelId })
	)

	server.registerTool(
		'jemi_edit_message',
		{
			title: 'Edit a message or comment',
			description:
				'Replaces the text of a message the connected user wrote. Attachments stay as they are.',
			inputSchema: { ...thread, messageId: z.number().int(), content: messageBody.content }
		},
		({ messageId, content, ...params }) =>
			guarded(async () =>
				ok(await hub.call('message.edit', { ...threadOf(params), messageId, content }))
			)
	)

	server.registerTool(
		'jemi_delete_message',
		{
			title: 'Delete a message or comment',
			description: 'Deletes a message for everyone, with its attachments. Ask the user first.',
			inputSchema: { ...thread, messageId: z.number().int(), confirmation }
		},
		({ messageId, confirmation, ...params }) =>
			guarded(async () =>
				ok(await hub.call('message.delete', { ...threadOf(params), messageId, confirmation }))
			)
	)

	server.registerTool(
		'jemi_pin_message',
		{
			title: 'Pin or unpin a message',
			description: 'For messages of a channel; task comments cannot be pinned.',
			inputSchema: { channelId, messageId: z.number().int(), pinned: z.boolean() }
		},
		(params) => run('message.pin', params)
	)

	server.registerTool(
		'jemi_react_to_message',
		{
			title: 'React to a message or comment',
			description: "Adds or removes the connected user's emoji reaction.",
			inputSchema: { ...thread, messageId: z.number().int(), emoji, on }
		},
		({ messageId, emoji, on, ...params }) =>
			guarded(async () =>
				ok(await hub.call('message.react', { ...threadOf(params), messageId, emoji, on }))
			)
	)

	// ------------------------------------------------------------------ files

	server.registerTool(
		'jemi_read_file',
		{
			title: 'Read a file',
			description:
				'An attachment by its id: from jemi:image/ID and the like in a body, or from the files of a message. Images come back as images and text files as text. For other kinds you get the name, type and size, and a short-lived download url when there is one.',
			inputSchema: { fileId: z.string() }
		},
		({ fileId }) => guarded(async () => file(await hub.call('file.read', { fileId })))
	)

	const { readLocalFile } = options
	server.registerTool(
		'jemi_upload_file',
		{
			title: 'Upload a file',
			description: `Uploads a file, up to ${MCP_MAX_UPLOAD_BYTES / 1024 / 1024} MB. With taskId it is for the body of that task: put the returned reference into the body with jemi_update_task. With channelId it is for a message: pass the returned id in fileIds; for a comment give the channel of the task. With a DOCUMENT channel put the reference into its document.`,
			inputSchema: {
				taskId: z.string().optional(),
				channelId: channelId.optional(),
				name: z.string().min(1).max(255).optional().describe('File name with its extension'),
				mimeType: z.string().optional().describe('Guessed from the name when omitted'),
				text: z.string().optional().describe('Content of a text file'),
				base64: z.string().optional().describe('Content of any other file'),
				...(readLocalFile
					? {
							path: z
								.string()
								.optional()
								.describe(
									"Absolute path of a file on the user's computer, instead of text or base64. Only a file the user asked to upload: everyone in the project will be able to open it."
								)
						}
					: {})
			}
		},
		({ name, mimeType, text, base64, ...params }) =>
			guarded(async () => {
				const target = threadOf(params)
				const path = 'path' in params ? (params.path as string | undefined) : undefined
				if ([text, base64, path].filter((value) => value !== undefined).length !== 1)
					throw invalid(`Give exactly one of text, base64${readLocalFile ? ' or path' : ''}.`)
				const local = path !== undefined && readLocalFile ? await readLocalFile(path) : null
				const bytes = local
					? Buffer.from(local.bytes)
					: text !== undefined
						? Buffer.from(text, 'utf8')
						: Buffer.from(base64!, 'base64')
				if (!bytes.length) throw invalid('The file is empty.')
				if (bytes.length > MCP_MAX_UPLOAD_BYTES) throw invalid('The file is too large.')
				const fileName = name ?? local?.name
				if (!fileName) throw invalid('Give the file a name.')
				const uploaded = await hub.call('file.upload', {
					...target,
					name: fileName,
					mimeType,
					base64: bytes.toString('base64')
				})
				return ok({ ...uploaded, reference: fileReference(uploaded) })
			})
	)

	server.registerTool(
		'jemi_delete_file',
		{
			title: 'Delete a file',
			description:
				'Deletes an attachment for good; where it was shown it no longer opens. Ask the user first.',
			inputSchema: { fileId: z.string(), confirmation }
		},
		({ fileId, confirmation }) => run('file.delete', { fileId, confirmation })
	)

	// --------------------------------------------------------------- calendar

	server.registerTool(
		'jemi_list_events',
		{
			title: 'List calendar events',
			description:
				'Events of a project that overlap the range. Needs the Calendar extension. A repeating event comes once, with the time of its first occurrence and its repeat rule: work out the dates in the range yourself.',
			inputSchema: {
				projectId: z.string(),
				from: instant,
				to: instant,
				mine: z.boolean().optional().describe('Only events the connected user is invited to or joined')
			}
		},
		(params) => run('event.list', params)
	)

	server.registerTool(
		'jemi_create_event',
		{
			title: 'Create a calendar event',
			description: 'Everyone invited is reminded, so invite only whom the user named.',
			inputSchema: {
				projectId: z.string(),
				title: z.string().min(1),
				startsAt: instant,
				endsAt: instant,
				...eventFields
			}
		},
		(params) => run('event.create', params)
	)

	server.registerTool(
		'jemi_update_event',
		{
			title: 'Update a calendar event',
			description:
				'Omitted fields are left untouched; memberIds and roleIds replace the whole list. Changes every occurrence of a repeating event.',
			inputSchema: {
				projectId: z.string(),
				eventId: z.string(),
				title: z.string().min(1).optional(),
				startsAt: instant.optional(),
				endsAt: instant.optional(),
				...eventFields
			}
		},
		(params) => run('event.update', params)
	)

	server.registerTool(
		'jemi_answer_event',
		{
			title: 'Answer a calendar event',
			description: 'Sets whether the connected user takes part.',
			inputSchema: {
				projectId: z.string(),
				eventId: z.string(),
				answer: z.enum(['going', 'maybe', 'declined'])
			}
		},
		(params) => run('event.answer', params)
	)

	server.registerTool(
		'jemi_set_event_reminder',
		{
			title: 'Set a personal reminder',
			description:
				'One extra reminder for the connected user only, on top of the reminders of the event.',
			inputSchema: {
				projectId: z.string(),
				eventId: z.string(),
				minutes: z
					.number()
					.int()
					.min(0)
					.max(10_080)
					.nullable()
					.describe('Minutes before the start, or null to remove it')
			}
		},
		(params) => run('event.remind', params)
	)

	server.registerTool(
		'jemi_delete_event',
		{
			title: 'Delete a calendar event',
			description: 'Deletes the event with every occurrence of it. Ask the user first.',
			inputSchema: { projectId: z.string(), eventId: z.string(), confirmation }
		},
		(params) => run('event.delete', params)
	)

	server.registerTool(
		'jemi_document_format',
		{
			title: 'Rich text format reference',
			description:
				'The markdown each surface accepts, with the Jemi syntax for mentions, colour and attachments. Read this once before writing formatted text.',
			inputSchema: {
				surface: z
					.enum(['task', 'comment', 'message'])
					.optional()
					.describe('Which surface the document is for. Task bodies accept a few extra nodes.')
			}
		},
		({ surface }) => ({ content: [{ type: 'text' as const, text: documentFormatGuide(surface) }] })
	)

	// ------------------------------------------------------------ automations

	server.registerTool(
		'jemi_list_automations',
		{
			title: 'List automations',
			description:
				'Automations of a project with their last run, without the graphs. Only project administrators can use the automation tools, and the Automations extension must be on.',
			inputSchema: { projectId: z.string() }
		},
		({ projectId }) => run('automation.list', { projectId })
	)

	server.registerTool(
		'jemi_get_automation',
		{
			title: 'Get automation',
			description: 'An automation with its graph and warnings about what would not work in it.',
			inputSchema: { automationId }
		},
		({ automationId }) => run('automation.get', { automationId })
	)

	server.registerTool(
		'jemi_list_automation_templates',
		{
			title: 'List automation templates',
			description:
				'Ready graphs for common cases. When one is close to what the user wants, start from it: fill in its empty fields and pass it to jemi_create_automation.',
			inputSchema: { projectId: z.string() }
		},
		({ projectId }) => run('automation.templates', { projectId })
	)

	server.registerTool(
		'jemi_list_automation_nodes',
		{
			title: 'List automation nodes',
			description:
				'What an automation can be built from. Call it without filters first: that returns the guide to writing a graph and the categories. Then narrow it down to find node types.',
			inputSchema: {
				projectId: z.string(),
				category: z.string().optional(),
				kind: z.enum(['trigger', 'condition', 'action', 'logic', 'note']).optional(),
				search: z.string().optional().describe('Words from the label or description, e.g. "due"')
			}
		},
		(params) => run('automation.nodes', params)
	)

	server.registerTool(
		'jemi_describe_automation_nodes',
		{
			title: 'Describe automation nodes',
			description:
				'Fields, outlets and data of node types. Look up every type you use: names of fields and data are checked when the graph is saved.',
			inputSchema: {
				projectId: z.string(),
				types: z.array(z.string()).min(1).max(20).describe('From jemi_list_automation_nodes')
			}
		},
		(params) => run('automation.describe_nodes', params)
	)

	server.registerTool(
		'jemi_list_automation_options',
		{
			title: 'List options of an automation field',
			description:
				'The ids a field with a `resource` accepts: channels, boards, members, roles, repositories, secrets and others. Secrets come as names only; the user adds them in Jemi.',
			inputSchema: {
				projectId: z.string(),
				resource: z.string().describe('The `resource` of the field, e.g. board'),
				parentId: z
					.string()
					.optional()
					.describe('Value of the field named in `dependsOn`, e.g. the channel id for a board')
			}
		},
		(params) => run('automation.options', params)
	)

	server.registerTool(
		'jemi_create_automation',
		{
			title: 'Create automation',
			description:
				'Creates an automation that is turned off. Check the warnings, try it with jemi_test_automation, then tell the user what it does and turn it on with jemi_enable_automation once they agree. A wrong graph is refused with everything that is wrong in it.',
			inputSchema: {
				projectId: z.string(),
				title: z.string().min(1),
				description: z.string().optional(),
				timezone,
				graph: automationGraph
			}
		},
		(params) => run('automation.create', params)
	)

	server.registerTool(
		'jemi_update_automation',
		{
			title: 'Update automation',
			description:
				'Changes only what you pass. `graph` replaces the whole graph, so take it from jemi_get_automation, edit it and send all of it back, with the ids of the nodes you keep unchanged. If the automation is on, a new graph or time zone applies at once: ask the user first and pass `confirmation`. If the user has it open in the editor, ask them to reload that page: otherwise their next edit there overwrites yours.',
			inputSchema: {
				automationId,
				title: z.string().min(1).optional(),
				timezone: timezone.optional(),
				description: z.string().nullable().optional().describe('null clears it'),
				graph: automationGraph.optional(),
				updatedAt: z
					.string()
					.optional()
					.describe(
						'Required with `graph`: updatedAt of the automation you edited. Refused if it has changed since'
					),
				confirmation: confirmation
					.optional()
					.describe('What the user replied. Only to change the graph or time zone of an automation that is on')
			}
		},
		({ confirmation, ...params }) =>
			guarded(async () => {
				if (params.graph && !params.updatedAt)
					throw invalid('Pass updatedAt from jemi_get_automation together with the graph.')
				if (params.graph || params.timezone) {
					// Turning it on later changes updatedAt, so for a graph the host notices a stale answer
					const { enabled } = await hub.call('automation.get', { automationId: params.automationId })
					if (enabled) requireConfirmation(confirmation, 'Changing an automation that is on')
				}
				return ok(await hub.call('automation.update', params))
			})
	)

	server.registerTool(
		'jemi_enable_automation',
		{
			title: 'Turn an automation on or off',
			description:
				'Once on, it acts by itself with the rights of the project owner, so ask the user first and pass `confirmation`. Turning it off cancels its unfinished runs.',
			inputSchema: {
				automationId,
				enabled: z.boolean(),
				confirmation: confirmation
					.optional()
					.describe('What the user replied. Required to turn it on')
			}
		},
		({ confirmation, ...params }) =>
			guarded(async () => {
				if (params.enabled) requireConfirmation(confirmation, 'Turning an automation on')
				return ok(await hub.call('automation.enable', params))
			})
	)

	server.registerTool(
		'jemi_delete_automation',
		{
			title: 'Delete automation',
			description: 'Deletes the automation and its run history. Ask the user first.',
			inputSchema: { automationId, confirmation }
		},
		(params) => run('automation.delete', params)
	)

	server.registerTool(
		'jemi_test_automation',
		{
			title: 'Test automation',
			description:
				'Starts a test run on the data of the last real event, or on example data if there was none. In preview, actions only show what they would do. A live test really performs them: ask the user first and pass `confirmation`. Returns the run id at once, see jemi_get_automation_run.',
			inputSchema: {
				automationId,
				triggerId: z
					.string()
					.optional()
					.describe('Node id of the trigger to start from; the first one by default'),
				mode: z.enum(['preview', 'live']).default('preview'),
				confirmation: confirmation
					.optional()
					.describe('What the user replied. Required for a live test')
			}
		},
		({ confirmation, ...params }) =>
			guarded(async () => {
				if (params.mode === 'live') requireConfirmation(confirmation, 'A live test')
				return ok(await hub.call('automation.test', params))
			})
	)

	server.registerTool(
		'jemi_start_automation',
		{
			title: 'Start automation',
			description:
				'Presses the button of an automation with a "Manual run" trigger. It must be on. Its actions are really performed, so ask the user first. Returns the run id at once, see jemi_get_automation_run.',
			inputSchema: {
				automationId,
				triggerId: z
					.string()
					.optional()
					.describe('Node id of the manual trigger, needed when there are several'),
				taskId: z.string().optional().describe('For a button in the menu of a task'),
				input: z
					.record(z.string(), z.string())
					.optional()
					.describe('Values of the inputs the trigger asks for, by name'),
				confirmation
			}
		},
		({ confirmation, ...params }) =>
			guarded(async () => {
				requireConfirmation(confirmation, 'Starting an automation')
				return ok(await hub.call('automation.start', params))
			})
	)

	server.registerTool(
		'jemi_list_automation_runs',
		{
			title: 'List automation runs',
			description: 'Run history, newest first, 30 at a time.',
			inputSchema: {
				automationId,
				beforeRunId: z.string().optional().describe('Last run id of the previous page')
			}
		},
		(params) => run('automation.runs', params)
	)

	server.registerTool(
		'jemi_get_automation_run',
		{
			title: 'Get automation run',
			description:
				'What every step of a run did: its input, output and why it failed or was skipped. A run that is QUEUED or RUNNING has more to come, ask again in a few seconds.',
			inputSchema: { automationId, runId: z.string() }
		},
		(params) => run('automation.run', params)
	)

	server.registerTool(
		'jemi_rerun_automation',
		{
			title: 'Repeat an automation run',
			description:
				'Runs the current graph again on the data of an earlier run. Unless that run was a preview, actions are really performed. Ask the user first.',
			inputSchema: { automationId, runId: z.string(), confirmation }
		},
		({ confirmation, ...params }) =>
			guarded(async () => {
				requireConfirmation(confirmation, 'Repeating a run')
				return ok(await hub.call('automation.rerun', params))
			})
	)

	server.registerTool(
		'jemi_cancel_automation_run',
		{
			title: 'Cancel an automation run',
			description: 'Stops a run that waits or is still going. What it has already done stays.',
			inputSchema: { automationId, runId: z.string() }
		},
		(params) => run('automation.cancel_run', params)
	)

	server.registerTool(
		'jemi_create_automation_webhook',
		{
			title: 'Create a webhook address',
			description:
				'Creates the address that starts an automation with an "Incoming webhook" trigger. It is shown only this once: give it to the user, and treat it as a password. If the trigger already has an address, that one stops working, so ask the user first and pass what they said as `confirmation`.',
			inputSchema: {
				automationId,
				triggerId: z.string().describe('Node id of the webhook trigger'),
				confirmation: confirmation.optional().describe('Only to replace an existing address')
			}
		},
		(params) => run('automation.create_webhook', params)
	)

	// ------------------------------------------------------------ dictionaries

	server.registerTool(
		'jemi_list_dictionary',
		{
			title: 'List tags / priorities / difficulties',
			description: 'List a channel dictionary. These are per-channel, not per-project.',
			inputSchema: { kind: dictionaryKind, channelId }
		},
		({ kind, channelId }) => run('dictionary.list', { kind, channelId })
	)

	server.registerTool(
		'jemi_create_dictionary_item',
		{
			title: 'Create tag / priority / difficulty',
			description:
				'Adds one entry to a dictionary of a channel. Look at jemi_list_dictionary first, it may already exist.',
			inputSchema: {
				kind: dictionaryKind,
				channelId,
				title: z.string().min(1),
				hex: z.string().describe('Colour as #rrggbb'),
				description: z.string().optional()
			}
		},
		(params) => run('dictionary.create', params)
	)

	server.registerTool(
		'jemi_update_dictionary_item',
		{
			title: 'Update tag / priority / difficulty',
			description:
				'Changes the title, colour or description of one entry. For several, use jemi_update_dictionary_items.',
			inputSchema: {
				kind: dictionaryKind,
				channelId,
				id: z.string(),
				title: z.string().min(1),
				hex: z.string().describe('Colour as #rrggbb'),
				description: z.string().optional()
			}
		},
		(params) => run('dictionary.update', params)
	)

	server.registerTool(
		'jemi_update_dictionary_items',
		{
			title: 'Update several tags / priorities / difficulties',
			description: 'Rewrite many dictionary entries of one channel in a single call.',
			inputSchema: {
				kind: dictionaryKind,
				channelId,
				items: z
					.array(
						z.object({
							id: z.string(),
							title: z.string().min(1),
							hex: z.string().describe('Colour as #rrggbb'),
							description: z.string().optional()
						})
					)
					.min(1)
			}
		},
		(params) => run('dictionary.update_many', params)
	)

	server.registerTool(
		'jemi_delete_dictionary_item',
		{
			title: 'Delete tag / priority / difficulty',
			description: 'Detaches the item from every task that used it. Ask the user first.',
			inputSchema: { kind: dictionaryKind, channelId: z.string(), id: z.string(), confirmation }
		},
		({ kind, channelId, id, confirmation }) =>
			run('dictionary.delete', { kind, channelId, id, confirmation })
	)

	server.registerTool(
		'jemi_reorder_dictionary',
		{
			title: 'Reorder priorities / difficulties',
			description: 'Set display order. Tags are unordered and not accepted here.',
			inputSchema: {
				kind: z.enum(['priority', 'difficulty']),
				channelId,
				ids: z.array(z.string()).describe('All item ids in the desired order')
			}
		},
		({ kind, channelId, ids }) => run('dictionary.reorder', { kind, channelId, ids })
	)
}
