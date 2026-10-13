const COMMON =
	'Results are JSON. Always resolve ids via jemi_list_projects → jemi_list_channels before acting, except when the user names a task by its number (ALP-0254) — then use jemi_find_task_by_key directly. Prefer the filters on jemi_list_tasks and the bulk tools over repeating a single-item call.'

/** What the assistant is told about the server, depending on where operations run. */
export const MCP_INSTRUCTIONS = {
	/** Operations run in the user's own browser tab, which holds the encryption keys. */
	local: `Jemi project management. Every call is executed inside the user's browser tab, so encrypted content is readable only while that tab is open. ${COMMON}`,

	/** Operations run on the Jemi server, which never holds encryption keys. */
	remote: `Jemi project management. Jemi encrypts content end to end, and this server never holds the keys: it can read and write only projects and channels whose encryptionMode is NONE. jemi_list_projects and jemi_list_channels mark everything else with readable: false and give no title. Any call that touches such a resource fails with ENCRYPTED — do not retry it and never guess what it contains. Tell the user instead: they can switch that channel's encryption to None in Jemi, or use the local Jemi MCP (bunx @jemidev/mcp), which works through their browser tab and can read encrypted content. ${COMMON}`
} as const
