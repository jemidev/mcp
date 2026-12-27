import type {
	TMcpAutomation,
	TMcpAutomationBrief,
	TMcpAutomationCatalogue,
	TMcpAutomationGraph,
	TMcpAutomationNodeDetail,
	TMcpAutomationNodeKind,
	TMcpAutomationOption,
	TMcpAutomationRun,
	TMcpAutomationRunBrief,
	TMcpAutomationTemplate,
	TMcpBoard,
	TMcpCategory,
	TMcpChannel,
	TMcpDictionaryItem,
	TMcpDictionaryKind,
	TMcpDocument,
	TMcpEvent,
	TMcpEventAnswer,
	TMcpEventKind,
	TMcpEventRepeat,
	TMcpFile,
	TMcpFileContent,
	TMcpGithubLink,
	TMcpGithubLinkable,
	TMcpGithubRepositories,
	TMcpMessage,
	TMcpMyPull,
	TMcpMyTask,
	TMcpProject,
	TMcpProjectDetail,
	TMcpProjectMember,
	TMcpRelationKind,
	TMcpSnapshot,
	TMcpStage,
	TMcpTask,
	TMcpTaskBrief,
	TMcpTaskRelation,
	TMcpTaskSummary
} from './entities'

// Single source of truth for what the bridge can do. The server derives its tool surface from
// this map; the bridge derives its handler table. Adding an operation in one place breaks the
// other side's exhaustiveness check until it is implemented.

/**
 * Destructive operations carry the user's own words back to the bridge. The assistant cannot
 * invent one without having asked — that is the entire point, so the bridge only checks that
 * something is there, not what it says.
 */
type Confirmed<T> = T & { confirmation: string }

/** Assignment and tag edits: replace the whole set, or nudge it without reading it first. */
type SetEdit = {
	memberIds?: string[]
	addMemberIds?: string[]
	removeMemberIds?: string[]
	tagIds?: string[]
	addTagIds?: string[]
	removeTagIds?: string[]
}

type TaskFields = SetEdit & {
	title?: string
	document?: TMcpDocument
	dueDate?: string | null
	priorityId?: string | null
	difficultyId?: string | null
}

/**
 * Listing a channel means listing every task in it, which is far too much to read through. The
 * filters are applied where the operation runs, so narrowing here costs nothing and is the difference
 * between a usable answer and a truncated dump.
 */
export type TMcpTaskFilter = {
	/** One channel, or every BOARDS channel of `projectId` when omitted. */
	channelId?: string
	projectId?: string
	boardId?: string
	/** Case-insensitive substring of the title. */
	search?: string
	tagIds?: string[]
	priorityIds?: string[]
	difficultyIds?: string[]
	memberIds?: string[]
	/** Keep only tasks where these fields are unset — "everything without a priority". */
	missing?: Array<'priority' | 'difficulty' | 'dueDate' | 'tags' | 'members'>
	/** Keep tasks on boards of these stages — "everything still open". */
	stages?: TMcpStage[]
	/** Keep tasks assigned to the connected user. */
	mine?: boolean
	/** Keep tasks due before this ISO 8601 date. */
	dueBefore?: string
	/** `brief` (default) omits tags, assignees, priority and difficulty. */
	detail?: 'brief' | 'full'
	limit?: number
	offset?: number
}

export type TMcpTaskPage = {
	/** How many tasks matched, before limit/offset — so a truncated page is visible as one. */
	total: number
	tasks: TMcpTaskBrief[]
}

/** Comments and chat messages are markdown too. `fileIds` are files uploaded for messages. */
type MessageBody = { content: TMcpDocument; fileIds?: string[] }

/** Where a message is: the chat of a channel or the comments of a task. Exactly one of the two. */
export type TMcpThread = { channelId?: string; taskId?: string }

export type TMcpEventFields = {
	title: string
	description?: string | null
	kind?: TMcpEventKind
	/** ISO 8601 with an offset: whoever runs the operation does not know the user's time zone. */
	startsAt: string
	endsAt: string
	allDay?: boolean
	repeat?: TMcpEventRepeat
	repeatEvery?: number
	repeatUntil?: string | null
	reminders?: number[]
	open?: boolean
	voiceChannelId?: string | null
	memberIds?: string[]
	roleIds?: string[]
}

export type TMcpOperations = {
	'context.projects': { params: Record<string, never>; result: TMcpProject[] }
	'context.project': { params: { projectId: string }; result: TMcpProjectDetail }
	'context.channels': { params: { projectId: string }; result: TMcpChannel[] }
	'context.members': { params: { projectId: string }; result: TMcpProjectMember[] }

	'board.list': { params: { channelId: string }; result: TMcpBoard[] }
	'board.create': { params: { channelId: string; title: string; stage?: TMcpStage }; result: TMcpBoard }
	'board.rename': { params: { boardId: string; channelId: string; title: string }; result: TMcpBoard }
	'board.stage': {
		params: { boardId: string; channelId: string; stage: TMcpStage }
		result: TMcpBoard
	}
	/** Every board of the channel, in the new order. */
	'board.reorder': { params: { channelId: string; boardIds: string[] }; result: TMcpBoard[] }
	'board.delete': { params: Confirmed<{ boardId: string }>; result: { id: string } }

	'channel.create': {
		params: {
			projectId: string
			title: string
			type: 'TEXT' | 'BOARDS' | 'DOCUMENT'
			categoryId?: string
			encryptionMode?: 'NONE' | 'PROJECT' | 'CHANNEL'
		}
		result: TMcpChannel
	}
	'channel.rename': { params: { channelId: string; title: string }; result: TMcpChannel }
	'channel.delete': { params: Confirmed<{ channelId: string }>; result: { id: string } }
	/** Puts the channels in this order and in this category; `null` — outside of any. */
	'channel.reorder': {
		params: { projectId: string; channelIds: string[]; categoryId: string | null }
		result: TMcpChannel[]
	}

	'category.list': { params: { projectId: string }; result: TMcpCategory[] }
	'category.create': { params: { projectId: string; title: string }; result: TMcpCategory[] }
	'category.rename': {
		params: { projectId: string; categoryId: string; title: string }
		result: TMcpCategory[]
	}
	'category.reorder': {
		params: { projectId: string; categoryIds: string[] }
		result: TMcpCategory[]
	}
	'category.delete': {
		params: Confirmed<{ projectId: string; categoryId: string }>
		result: { id: string }
	}

	'document.get': {
		params: { channelId: string }
		result: { channelId: string; document: TMcpDocument }
	}
	'document.write': {
		params: { channelId: string; document: TMcpDocument }
		result: { channelId: string; document: TMcpDocument }
	}
	/** Versions of a task body or of a channel document, newest first. */
	'history.list': { params: TMcpThread; result: TMcpSnapshot[] }
	'history.get': {
		params: TMcpThread & { snapshotId: string }
		result: TMcpSnapshot & { document: TMcpDocument }
	}

	'task.list': { params: TMcpTaskFilter; result: TMcpTaskPage }
	'task.get': { params: { taskId: string }; result: TMcpTask }
	'task.by_key': { params: { key: string; projectId?: string }; result: TMcpTask }
	'task.create': {
		params: { channelId: string; boardId: string } & TaskFields & { title: string }
		result: TMcpTask
	}
	'task.create_many': {
		params: {
			channelId: string
			boardId: string
			tasks: Array<TaskFields & { title: string }>
		}
		result: TMcpTaskSummary[]
	}
	'task.update': { params: { taskId: string } & TaskFields; result: TMcpTask }
	'task.update_many': {
		params: { updates: Array<{ taskId: string } & TaskFields> }
		result: TMcpTaskBrief[]
	}
	'task.mine': {
		params: { projectId?: string; includeClosed?: boolean }
		/** `hidden` — how many more there are in channels that are out of reach. */
		result: { tasks: TMcpMyTask[]; hidden: number }
	}
	/** Without a board the copy goes to the board of the original. */
	'task.duplicate': { params: { taskId: string; boardId?: string }; result: TMcpTask }
	'task.vote': { params: { taskId: string; value: 1 | -1 | 0 }; result: TMcpTask }
	'task.react': { params: { taskId: string; emoji: string; on: boolean }; result: TMcpTask }
	'task.move': { params: { taskId: string; boardId: string }; result: TMcpTask }
	'task.reorder': { params: { boardId: string; taskIds: string[] }; result: TMcpTaskSummary[] }
	'task.move_channel': {
		params: {
			taskId: string
			channelId: string
			boardId: string
			priorityId?: string | null
			difficultyId?: string | null
			tagIds?: string[]
		}
		result: TMcpTask
	}
	'task.delete': { params: Confirmed<{ taskId: string }>; result: { id: string } }
	'task.delete_many': { params: Confirmed<{ taskIds: string[] }>; result: { ids: string[] } }

	/** `taskIds` become `kind` of `taskId`. Both return every relationship of `taskId`. */
	'relation.add': {
		params: { taskId: string; kind: TMcpRelationKind; taskIds: string[] }
		result: TMcpTaskRelation[]
	}
	'relation.remove': {
		params: { taskId: string; relationId: string }
		result: TMcpTaskRelation[]
	}

	'github.links': { params: { taskId: string }; result: TMcpGithubLink[] }
	'github.link': {
		params: {
			taskId: string
			repoFullName: string
			number: number
			kind?: 'pull_request' | 'issue'
		}
		result: TMcpGithubLink
	}
	'github.link_branch': {
		/** With `base` the branch is first created on GitHub from that one. */
		params: { taskId: string; repoFullName: string; branch: string; base?: string }
		result: TMcpGithubLink
	}
	'github.branches': { params: { taskId: string; repoFullName: string }; result: string[] }
	'github.linkables': { params: { taskId: string }; result: TMcpGithubLinkable[] }
	'github.repositories': { params: { projectId: string }; result: TMcpGithubRepositories }
	'github.my_pulls': { params: { projectId?: string }; result: TMcpMyPull[] }
	'github.unlink': { params: Confirmed<{ linkId: string }>; result: { id: string } }

	'comment.list': { params: { taskId: string; limit?: number }; result: TMcpMessage[] }
	'comment.add': { params: { taskId: string } & MessageBody; result: TMcpMessage }

	'chat.messages': { params: { channelId: string; limit?: number }; result: TMcpMessage[] }
	'chat.send': { params: { channelId: string } & MessageBody; result: TMcpMessage }

	'message.search': {
		params: TMcpThread & { query: string; limit?: number }
		/** `complete` is false when there may be more matches than returned. */
		result: { messages: TMcpMessage[]; complete: boolean }
	}
	'message.pinned': { params: { channelId: string }; result: TMcpMessage[] }
	'message.edit': {
		params: TMcpThread & { messageId: number; content: TMcpDocument }
		result: TMcpMessage
	}
	'message.delete': {
		params: Confirmed<TMcpThread & { messageId: number }>
		result: { id: number }
	}
	'message.pin': {
		params: { channelId: string; messageId: number; pinned: boolean }
		result: TMcpMessage
	}
	'message.react': {
		params: TMcpThread & { messageId: number; emoji: string; on: boolean }
		result: TMcpMessage
	}

	/** Events that overlap the range. A repeating one comes once, with its rule. */
	'event.list': {
		params: { projectId: string; from: string; to: string; mine?: boolean }
		result: TMcpEvent[]
	}
	'event.create': { params: { projectId: string } & TMcpEventFields; result: TMcpEvent }
	'event.update': {
		params: { projectId: string; eventId: string } & Partial<TMcpEventFields>
		result: TMcpEvent
	}
	'event.answer': {
		params: { projectId: string; eventId: string; answer: TMcpEventAnswer }
		result: TMcpEvent
	}
	/** One personal reminder on top of the event's own; `null` removes it. */
	'event.remind': {
		params: { projectId: string; eventId: string; minutes: number | null }
		result: { minutes: number | null }
	}
	'event.delete': {
		params: Confirmed<{ projectId: string; eventId: string }>
		result: { id: string }
	}

	'automation.list': { params: { projectId: string }; result: TMcpAutomationBrief[] }
	'automation.get': { params: { automationId: string }; result: TMcpAutomation }
	'automation.templates': { params: { projectId: string }; result: TMcpAutomationTemplate[] }
	/** Without a filter — the guide and the categories only: the whole list is too long to read. */
	'automation.nodes': {
		params: {
			projectId: string
			category?: string
			kind?: TMcpAutomationNodeKind
			search?: string
		}
		result: TMcpAutomationCatalogue
	}
	'automation.describe_nodes': {
		params: { projectId: string; types: string[] }
		result: TMcpAutomationNodeDetail[]
	}
	/** What a field of the kind `resource` can be set to. `parentId` is the value of its `dependsOn`. */
	'automation.options': {
		params: { projectId: string; resource: string; parentId?: string }
		result: TMcpAutomationOption[]
	}
	/** Off until `automation.enable`. */
	'automation.create': {
		params: {
			projectId: string
			title: string
			description?: string
			timezone: string
			graph: TMcpAutomationGraph
		}
		result: TMcpAutomation
	}
	/** `graph` replaces the whole graph, so it needs the `updatedAt` of the one it was made from. */
	'automation.update': {
		params: {
			automationId: string
			title?: string
			description?: string | null
			timezone?: string
			graph?: TMcpAutomationGraph
			updatedAt?: string
		}
		result: TMcpAutomation
	}
	'automation.enable': {
		params: { automationId: string; enabled: boolean }
		result: TMcpAutomation
	}
	'automation.delete': { params: Confirmed<{ automationId: string }>; result: { id: string } }
	/** The operations that start a run return at once, before the run ends. */
	'automation.test': {
		params: { automationId: string; triggerId?: string; mode: 'preview' | 'live' }
		result: { runId: string }
	}
	'automation.start': {
		params: {
			automationId: string
			triggerId?: string
			taskId?: string
			input?: Record<string, string>
		}
		result: { runId: string }
	}
	'automation.runs': {
		params: { automationId: string; beforeRunId?: string }
		result: TMcpAutomationRunBrief[]
	}
	'automation.run': {
		params: { automationId: string; runId: string }
		result: TMcpAutomationRun
	}
	'automation.rerun': {
		params: { automationId: string; runId: string }
		result: { runId: string }
	}
	'automation.cancel_run': {
		params: { automationId: string; runId: string }
		result: { cancelled: boolean }
	}
	/** Replacing an address that exists needs a confirmation: the old one stops working. */
	'automation.create_webhook': {
		params: { automationId: string; triggerId: string; confirmation?: string }
		result: { url: string }
	}

	'file.read': { params: { fileId: string }; result: TMcpFileContent }
	/** `taskId` — for a task body; `channelId` — for a message there, or the document of the channel. */
	'file.upload': {
		params: TMcpThread & { name: string; mimeType?: string; base64: string }
		result: TMcpFile
	}
	'file.delete': { params: Confirmed<{ fileId: string }>; result: { id: string } }

	'dictionary.list': {
		params: { kind: TMcpDictionaryKind; channelId: string }
		result: TMcpDictionaryItem[]
	}
	'dictionary.create': {
		params: {
			kind: TMcpDictionaryKind
			channelId: string
			title: string
			hex: string
			description?: string
		}
		result: TMcpDictionaryItem
	}
	'dictionary.update': {
		params: {
			kind: TMcpDictionaryKind
			channelId: string
			id: string
			title: string
			hex: string
			description?: string
		}
		result: TMcpDictionaryItem
	}
	'dictionary.update_many': {
		params: {
			kind: TMcpDictionaryKind
			channelId: string
			items: Array<{ id: string; title: string; hex: string; description?: string }>
		}
		result: TMcpDictionaryItem[]
	}
	'dictionary.delete': {
		params: Confirmed<{ kind: TMcpDictionaryKind; channelId: string; id: string }>
		result: { id: string }
	}
	'dictionary.reorder': {
		params: { kind: 'priority' | 'difficulty'; channelId: string; ids: string[] }
		result: TMcpDictionaryItem[]
	}
}

export type TMcpOperationName = keyof TMcpOperations

export type TMcpParams<K extends TMcpOperationName> = TMcpOperations[K]['params']
export type TMcpResult<K extends TMcpOperationName> = TMcpOperations[K]['result']
