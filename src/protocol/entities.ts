// DTOs an operation returns to the tools. Every text field is plain: a browser bridge decrypts
// it before answering, and the Jemi server only ever answers with content stored unencrypted.
// Neither side hands the tools keys or JBCP envelopes.

export type TMcpProject = {
	id: string
	/** Empty when `readable` is false — the title is encrypted too. */
	title: string
	encryptionMode: 'NONE' | 'PROJECT' | 'CHANNEL'
	/**
	 * Whether whoever runs the operations can read this project's content. A browser tab holds
	 * the keys and always can; the Jemi server holds none and can read only `NONE`.
	 */
	readable: boolean
}

export type TMcpProjectDetail = TMcpProject & {
	createdAt: string
	memberCount: number
	owner: TMcpMember | null
	channelCount: number
}

export type TMcpChannel = {
	id: string
	projectId: string
	/** Empty when `readable` is false. */
	title: string
	encryptionMode: 'NONE' | 'PROJECT' | 'CHANNEL'
	/** See `TMcpProject.readable`. Tasks, boards and messages of an unreadable channel are off limits. */
	readable: boolean
	type: 'TEXT' | 'BOARDS' | 'VOICE' | 'MEETING' | 'DOCUMENT'
	identifier: string | null
	categoryTitle: string | null
}

export type TMcpMember = {
	id: string
	userId: string
	displayName: string
	online: boolean
}

export type TMcpProjectMember = TMcpMember & {
	/** The connected user — whom "me" and "my tasks" mean. */
	me: boolean
}

/** What a board means for its tasks. `DONE` and `NOT_PLANNED` close them, whatever the board is called. */
export type TMcpStage = 'BACKLOG' | 'TODO' | 'IN_PROGRESS' | 'IN_REVIEW' | 'DONE' | 'NOT_PLANNED'

export type TMcpBoard = {
	id: string
	channelId: string
	title: string
	stage: TMcpStage
	position: number
	taskCount: number
}

/** Shared shape for tag / priority / difficulty — they are structurally identical. */
export type TMcpDictionaryItem = {
	id: string
	channelId: string
	title: string
	description: string | null
	hex: string
	position: number | null
}

export type TMcpDictionaryKind = 'tag' | 'priority' | 'difficulty'

/**
 * What a listing returns by default. Whole channels are listed at once, so everything that is
 * not needed to pick a task out of the list is left to `full` detail — a few hundred tasks with
 * their tags and assignees inlined will not fit in an assistant's context.
 */
export type TMcpTaskBrief = {
	id: string
	/** Human-facing number, the one shown in the UI: `ALP-0254`. Null when the channel has none. */
	key: string | null
	/** The number behind `key`, unique within the channel. */
	identifier: number
	title: string
	boardId: string
	channelId: string
	position: number
}

export type TMcpTaskSummary = TMcpTaskBrief & {
	progress: number | null
	dueDate: string | null
	priority: TMcpDictionaryItem | null
	difficulty: TMcpDictionaryItem | null
	tags: TMcpDictionaryItem[]
	members: TMcpMember[]
}

/**
 * Rich text, in one currency in both directions: markdown. Everything Jemi stores has a
 * markdown spelling — including what CommonMark has no syntax for, which gets Jemi's own
 * (underline, emoji, mentions, colour, attachments) — so a body survives being read, edited
 * and written back without losing anything it started with.
 */
export type TMcpDocument = string

export type TMcpTask = TMcpTaskSummary & {
	/** Markdown. See the `jemi_document_format` tool for the Jemi-specific syntax. */
	document: TMcpDocument
	/**
	 * How many comments the task has, so the assistant can tell an empty task from one with a
	 * discussion behind it without reading the thread. Only the full task carries it: counting
	 * threads for every card of a listing is a cost the whole board would pay.
	 */
	commentCount: number
	githubLinks: TMcpGithubLink[]
	relations: TMcpTaskRelation[]
	createdAt: string
	updatedAt: string
}

/** What the other task is to this one: `BLOCKED_BY` — this task waits for the other. */
export type TMcpRelationKind = 'PARENT' | 'SUBTASK' | 'BLOCKED_BY' | 'BLOCKING' | 'RELATED'

/**
 * A relationship seen from one of its two tasks. It is stored once: the other task shows the same
 * one with the opposite kind. Tasks in channels the user cannot see are left out.
 */
export type TMcpTaskRelation = {
	id: string
	kind: TMcpRelationKind
	task: {
		id: string
		key: string | null
		/** Empty when the task is in a channel that is encrypted and out of reach. */
		title: string
		channelId: string
		boardId: string
		stage: TMcpStage
	}
}

/** A pull request, issue or branch tied to a task by the GitHub integration. */
export type TMcpGithubLink = {
	id: string
	taskId: string
	kind: 'pull_request' | 'issue' | 'branch'
	repoFullName: string
	/** Branch name; empty for a pull request or issue. */
	ref: string
	/** 0 for a branch. */
	number: number
	title: string
	url: string
	state: 'open' | 'closed' | 'merged'
	draft: boolean
	targetBranch: string | null
	authorLogin: string | null
	/** True when a person pressed "Link PR"; false when a magic word in the PR created it. */
	manual: boolean
}

export type TMcpMessage = {
	id: number
	channelId: string
	authorId: string
	authorName: string
	/** Markdown, the same dialect `content` accepts when posting. */
	content: string
	createdAt: string
	updatedAt: string
}
