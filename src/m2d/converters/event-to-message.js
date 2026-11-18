// @ts-check
/// <reference lib="dom" />

const Ty = require("../../types")
const DiscordTypes = require("discord-api-types/v10")
const chunk = require("chunk-text")
const TurndownService = require("@cloudrac3r/turndown")
const domino = require("domino")
const assert = require("assert").strict
const entities = require("entities")
const pb = require("prettier-bytes")
const mimeTypes = require("mime-types")
const {tag} = require("@cloudrac3r/html-template-tag")

const passthrough = require("../../passthrough")
const {sync, db, discord, select, from} = passthrough
const {reg} = require("../../matrix/read-registration")
/** @type {import("../../matrix/utils")} */
const mxUtils = sync.require("../../matrix/utils")
/** @type {import("../../discord/utils")} */
const dUtils = sync.require("../../discord/utils")
/** @type {import("../../matrix/file")} */
const file = sync.require("../../matrix/file")
/** @type {import("./emoji-sheet")} */
const emojiSheet = sync.require("./emoji-sheet")
/** @type {import("./poll-components")} */
const pollComponents = sync.require("./poll-components")
/** @type {import("../actions/setup-emojis")} */
const setupEmojis = sync.require("../actions/setup-emojis")
/** @type {import("../../d2m/converters/user-to-mxid")} */
const userToMxid = sync.require("../../d2m/converters/user-to-mxid")
/** @type {import("../../web/routes/letter-avatar")} */
const letterAvatar = sync.require("../../web/routes/letter-avatar")
/** @type {import("../../d2m/actions/retrigger")} */
const retrigger = sync.require("../../d2m/actions/retrigger")

/** @type {[RegExp, string][]} */
const markdownEscapes = [
	[/\\/g, '\\\\'],
	[/\*/g, '\\*'],
	[/^-/g, '\\-'],
	[/^\+ /g, '\\+ '],
	[/^(=+)/g, '\\$1'],
	[/^(#{1,6}) /g, '\\$1 '],
	[/`/g, '\\`'],
	[/^~~~/g, '\\~~~'],
	[/\[/g, '\\['],
	[/\]/g, '\\]'],
	[/^>/g, '\\>'],
	[/_/g, '\\_'],
	[/^(\d+)\. /g, '$1\\. ']
	/*
		Strikethrough is deliberately not escaped. Usually when Matrix users type ~~ it's not because they wanted to send ~~,
		it's because they wanted strikethrough and it didn't work because their client doesn't support it.
		As bridge developers, we can choose between "messages should look as similar as possible" vs "it was most likely intended to be strikethrough".
		I went with the latter. Even though the appearance doesn't match, I'd rather it displayed as originally intended for 80% of the readers than for 0%.
	*/
]

const turndownService = new TurndownService({
	hr: "----",
	headingStyle: "atx",
	preformattedCode: true,
	codeBlockStyle: "fenced"
})

/**
 * Markdown characters in the HTML content need to be escaped, though take care not to escape the middle of bare links
 * @param {string} string
 */
// @ts-ignore bad type from turndown
turndownService.escape = function (string) {
	return string.replace(/\s+|\S+/g, part => { // match chunks of spaces or non-spaces
		if (part.match(/\s/)) return part // don't process spaces

		if (part.match(/^<?https?:\/\//)) {
			return part
		} else {
			return markdownEscapes.reduce(function (accumulator, escape) {
				return accumulator.replace(escape[0], escape[1])
			}, part)
		}
	})
}

turndownService.remove("mx-reply")

turndownService.addRule("strikethrough", {
	filter: ["del", "s"],
	replacement: function (content) {
		return "~~" + content + "~~"
	}
})

turndownService.addRule("underline", {
	filter: ["u"],
	replacement: function (content) {
		return "__" + content + "__"
	}
})

turndownService.addRule("spoiler", {
	filter: function (node, options) {
		return node.tagName === "SPAN" && node.hasAttribute("data-mx-spoiler")
	},

	replacement: function (content, node) {
		if (node.getAttribute("data-mx-spoiler")) {
			// escape parentheses so it can't become a link
			return `\\(${node.getAttribute("data-mx-spoiler")}\\) ||${content}||`
		}
		return `||${content}||`
	}
})

turndownService.addRule("inlineLink", {
	filter: function (node, options) {
		return (
			node.nodeName === "A" &&
			node.getAttribute("href")
		)
	},

	replacement: function (content, node) {
		if (node.getAttribute("data-user-id")) {
			const user_id = node.getAttribute("data-user-id")
			const row = select("sim_proxy", ["displayname", "proxy_owner_id"], {user_id}).get()
			if (row) {
				return `**@${row.displayname}** (<@${row.proxy_owner_id}>)`
			} else {
				return `<@${user_id}>`
			}
		}
		if (node.getAttribute("data-message-id")) return `https://discord.com/channels/${node.getAttribute("data-guild-id")}/${node.getAttribute("data-channel-id")}/${node.getAttribute("data-message-id")}`
		if (node.getAttribute("data-channel-id")) return `<#${node.getAttribute("data-channel-id")}>`
		const href = node.getAttribute("href")
		let shouldSuppress = node.hasAttribute("data-suppress")
		if (href.match(/^https?:\/\/matrix.to\//)) shouldSuppress = false // avoid double-escaping
		const suppressedHref = shouldSuppress ? "<" + href + ">" : href
		content = content.replace(/ @.*/, "")
		if (href === content) return suppressedHref
		if (decodeURIComponent(href).startsWith("https://matrix.to/#/@") && content[0] !== "@") content = "@" + content
		return "[" + content + "](" + suppressedHref + ")"
	}
})

turndownService.addRule("listItem", {
	filter: "li",
	replacement: function (content, node, options) {
		content = content
		.replace(/^\n+/, "") // remove leading newlines
		.replace(/([^\n])\n+$/, "$1\n") // replace trailing newlines with just a single one
		.replace(/\n/gm, "\n  ") // indent
		var prefix = options.bulletListMarker + " "
		var parent = node.parentNode
		if (parent.nodeName === "OL") {
			var start = parent.getAttribute("start")
			var index = Array.prototype.indexOf.call(parent.children, node)
			prefix = (start ? Number(start) + index : index + 1) + ". "
		}
		return prefix + content + (node.nextSibling && !/\n$/.test(content) ? "\n" : "")
	}
})

turndownService.addRule("table", {
	filter: "table",
	replacement: function (content, node, options) {
		const trs = node.querySelectorAll("tr").cache
		/** @type {{text: string, tag: string}[][]} */
		const tableText = trs.map(tr => [...tr.querySelectorAll("th, td")].map(cell => ({text: cell.textContent, tag: cell.tagName})))
		const tableTextByColumn = tableText[0].map((col, i) => tableText.map(row => row[i]))
		const columnWidths = tableTextByColumn.map(col => Math.max(...col.map(cell => cell.text.length)))
		const resultRows = tableText.map((row, rowIndex) =>
			row.map((cell, colIndex) =>
				cell.text.padEnd(columnWidths[colIndex])
			).join("  ")
		)
		const tableHasHeader = tableText[0].slice(1).some(cell => cell.tag === "TH")
		if (tableHasHeader) {
			resultRows.splice(1, 0, "-".repeat(columnWidths.reduce((a, c) => a + c + 2)))
		}
		return "```\n" + resultRows.join("\n") + "```"
	}
})

/** @type {string[]} SPRITE SHEET EMOJIS FEATURE: mxc urls for the currently processing message */
let endOfMessageEmojis = []
turndownService.addRule("emoji", {
	filter: function (node, options) {
		if (node.nodeName !== "IMG" || !node.hasAttribute("data-mx-emoticon") || !node.getAttribute("src") || !node.getAttribute("title")) return false
		return true
	},

	replacement: function (content, node) {
		const mxcUrl = node.getAttribute("src")
		const guessedName = node.getAttribute("title")
		return convertEmoji(mxcUrl, guessedName, true, true)
	}
})

turndownService.addRule("fencedCodeBlock", {
	filter: function (node, options) {
		return (
			options.codeBlockStyle === "fenced" &&
			node.nodeName === "PRE" &&
			node.firstChild &&
			node.firstChild.nodeName === "CODE"
		)
	},
	replacement: function (content, node, options) {
		const className = node.firstChild.getAttribute("class") || ""
		const language = (className.match(/language-(\S+)/) || [null, ""])[1]
		const code = node.firstChild
		const visibleCode = getCodeContent(code)

		var fence = "```"

		return (
			fence + language + "\n" +
			visibleCode +
			"\n" + fence
		)
	}
})

/** @param {{ childNodes: Node[]; }} preCode the <code> directly inside the <pre> */
function getCodeContent(preCode) {
	return preCode.childNodes.map(c => c.nodeName === "BR" ? "\n" : c.textContent).join("").replace(/([^\n])\n+$/g, "$1")
}

/**
 * @param {string | null} mxcUrl
 * @param {string | null} nameForGuess without colons
 * @param {boolean} allowSpriteSheetIndicator
 * @param {boolean} allowLink
 * @returns {string} discord markdown that represents the custom emoji in some form
 */
function convertEmoji(mxcUrl, nameForGuess, allowSpriteSheetIndicator, allowLink) {
	nameForGuess = nameForGuess?.replace(/^:|:$/g, "") || null
	// Get the known emoji from the database.
	if (mxcUrl) var row = select("emoji", ["emoji_id", "name", "animated"], {mxc_url: mxcUrl}).get()
	// Now we have to search all servers to see if we're able to send this emoji.
	if (row) {
		const found = [...discord.guilds.values()].find(g => g.emojis.find(e => e.id === row?.emoji_id))
		if (!found) row = null
	}
	// Or, if we don't have an emoji right now, we search for the name instead.
	const isLocalMxc = mxUtils.parseMxc(mxcUrl)?.serverName === reg.ooye.server_name
	if (!row && nameForGuess && isLocalMxc) {
		const nameForGuessLower = nameForGuess.toLowerCase()
		for (const guild of discord.guilds.values()) {
			/** @type {{name: string, id: string, animated: number}[]} */
			// @ts-ignore
			const emojis = guild.emojis
			const found = emojis.find(e => e.name?.toLowerCase() === nameForGuessLower)
			if (found) {
				row = {
					animated: found.animated,
					emoji_id: found.id,
					name: found.name
				}
				break
			}
		}
	}
	if (row) {
		// We know an emoji, and we can use it
		const animatedChar = row.animated ? "a" : ""
		return `<${animatedChar}:${row.name}:${row.emoji_id}>`
	} else if (allowSpriteSheetIndicator && mxcUrl && endOfMessageEmojis.includes(mxcUrl)) {
		// We can't locate or use a suitable emoji. After control returns, it will rewind over this, delete this section, and upload the emojis as a sprite sheet.
		return `<::>`
	} else if (allowLink && mxcUrl && nameForGuess) {
		// We prefer not to upload this as a sprite sheet because the emoji is not at the end of the message, it is in the middle.
		return `[:${nameForGuess}:](${mxUtils.getPublicUrlForMxc(mxcUrl)})`
	} else if (nameForGuess) {
		return `:${nameForGuess}:`
	} else {
		return ""
	}
}

/**
 * @param {string} roomID
 * @param {string} mxid
 * @returns {Promise<{displayname?: string?, avatar_url?: string?}>}
 */
async function getMemberFromCacheOrHomeserver(roomID, mxid, api) {
	const row = select("member_cache", ["displayname", "avatar_url", "missing_profile"], {room_id: roomID, mxid}).get()
	if (row && !row.missing_profile) return row
	return api.getStateEvent(roomID, "m.room.member", mxid).then(event => {
		const room = select("channel_room", "room_id", {room_id: roomID}).get()
		if (room) {
			// save the member to the cache so we don't have to check with the homeserver next time
			// the cache will be kept in sync by the `m.room.member` event listener
			const displayname = event?.displayname || null
			const avatar_url = event?.avatar_url || null
			db.prepare("INSERT INTO member_cache (room_id, mxid, displayname, avatar_url) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET displayname = ?, avatar_url = ?, missing_profile = NULL").run(
				roomID, mxid,
				displayname, avatar_url,
				displayname, avatar_url
			)
		}
		return event
	}).catch(() => {
		return {displayname: null, avatar_url: null}
	})
}

/**
 * Splits a display name into one chunk containing <=80 characters (80 being how many characters Discord allows for the name of a webhook),
 * and another chunk containing the rest of the characters. Splits on whitespace if possible.
 * These chunks, respectively, go in the display name, and at the top of the message.
 * If the second part isn't empty, it'll also contain boldening markdown and a line break at the end, so that regardless of its value it
 * can be prepended to the message content as-is.
 * @summary Splits too-long Matrix names into a display name chunk and a message content chunk.
 * @param  {string} displayName - The Matrix side display name to chop up.
 * @returns {[string, string]} [shortened display name, display name runoff]
 */
function splitDisplayName(displayName) {
	/** @type {string[]} */
	let displayNameChunks = chunk(displayName, 80)

	if (displayNameChunks.length === 1) {
		return [displayName, ""]
	} else {
		const displayNamePreRunoff = displayNameChunks[0]
		// displayNameRunoff is a slice of the original rather than a concatenation of the rest of the chunks in order to preserve whatever whitespace it was broken on.
		const displayNameRunoff = `**${displayName.slice(displayNamePreRunoff.length + 1)}**\n`

		return [displayNamePreRunoff, displayNameRunoff]
	}
}

/**
 * Convert a Matrix user ID into a Discord user ID for mentioning, where if the user is a PK proxy, it will mention the proxy owner.
 * @param {string} mxid
 */
function getUserOrProxyOwnerMention(mxid) {
	const row = from("sim").join("sim_proxy", "user_id", "left").select("user_id", "username", "proxy_owner_id").where({mxid}).get()
	if (!row) return null
	if (userToMxid.isWebhookUserID(row.user_id)) return `**@${row.username}**`
	return `<@${row.proxy_owner_id || row.user_id}>`
}

/**
 * At the time of this executing, we know what the end of message emojis are, and we know that at least one of them is unknown.
 * This function will strip them from the content and add a link that Discord will preview with a sprite sheet of emojis.
 * @param {string} content
 * @returns {string} new content with emoji sheet link
 */
function linkEndOfMessageSpriteSheet(content) {
	if (!content.includes("<::>")) return content // No unknown emojis, nothing to do
	// Remove known and unknown emojis from the end of the message
	const r = /<a?:[a-zA-Z0-9_]*:[0-9]*>\s*$/

	while (content.match(r)) {
		content = content.replace(r, "")
	}

	// Use a markdown link to hide the URL. If this is the only thing in the message, Discord will hide it entirely, same as lone URLs. Good for us.
	content = content.trimEnd()
	content += " [\u2800](" // U+2800 Braille Pattern Blank is invisible on all known platforms but is digitally not a whitespace character
	const afterLink = ")"

	// Make emojis URL params
	const params = new URLSearchParams()
	for (const mxc of endOfMessageEmojis) {
		// We can do up to 2000 chars max. (In this maximal case it will get chunked to a separate message.) Ignore additional emojis.
		const withoutMxc = mxUtils.makeMxcPublic(mxc)
		assert(withoutMxc)
		const emojisLength = params.toString().length + encodeURIComponent(withoutMxc).length + 2
		if (content.length + emojisLength + afterLink.length > 2000) {
			break
		}
		params.append("e", withoutMxc)
	}

	const url = `${reg.ooye.bridge_origin}/download/sheet?${params.toString()}`
	return content + url + afterLink
}

/**
 * @param {string} input
 * @param {{api: import("../../matrix/api")}} di simple-as-nails dependency injection for the matrix API
 */
async function handleRoomOrMessageLinks(input, di) {
	let offset = 0
	for (const match of [...input.matchAll(/("?https:\/\/matrix.to\/#\/((?:#|%23|!|%21)[^"/, ?)]+)(?:\/((?:\$|%24)[^"/ ?)]+))?(?:\?[^",:!? )]*?)?)(">|[,<\n )]|$)/g)]) {
		assert(typeof match.index === "number")
		let [_, attributeValue, roomID, eventID, endMarker] = match
		let result

		const resultType = endMarker === '">' ? "html" : "plain"
		const MAKE_RESULT = {
			ROOM_LINK: {
				html: channelID => `${attributeValue}" data-channel-id="${channelID}">`,
				plain: channelID => `<#${channelID}>${endMarker}`
			},
			MESSAGE_LINK: {
				html: (guildID, channelID, messageID) => `${attributeValue}" data-channel-id="${channelID}" data-guild-id="${guildID}" data-message-id="${messageID}">`,
				plain: (guildID, channelID, messageID) => `https://discord.com/channels/${guildID}/${channelID}/${messageID}${endMarker}`
			}
		}

		// Don't process links that are part of the reply fallback, they'll be removed entirely by turndown
		if (input.slice(match.index + match[0].length + offset).startsWith("In reply to")) continue

		// Resolve room alias to room ID if needed
		roomID = decodeURIComponent(roomID)
		if (roomID[0] === "#") {
			try {
				roomID = await di.api.getAlias(roomID)
			} catch (e) {
				continue // Room alias is unresolvable, so it can't be converted
			}
		}

		const channelID = select("historical_channel_room", "reference_channel_id", {room_id: roomID}).pluck().get()
		if (!channelID) continue
		if (!eventID) {
			// 1: It's a room link, so <#link> to the channel
			result = MAKE_RESULT.ROOM_LINK[resultType](channelID)
		} else {
			// Linking to a particular event with a discord.com/channels/guildID/channelID/messageID link
			// Need to know the guildID and messageID
			const guildID = discord.channels.get(channelID)?.["guild_id"]
			if (!guildID) continue
			const messageID = select("event_message", "message_id", {event_id: eventID}).pluck().get()
			if (messageID) {
				// 2: Linking to a known event
				result = MAKE_RESULT.MESSAGE_LINK[resultType](guildID, channelID, messageID)
			} else {
				// 3: Linking to an unknown event that OOYE didn't originally bridge - we can guess messageID from the timestamp
				let originalEvent
				try {
					originalEvent = await di.api.getEvent(roomID, eventID)
				} catch (e) {
					continue // Our homeserver doesn't know about the event, so can't resolve it to a Discord link
				}
				const guessedMessageID = dUtils.timestampToSnowflakeInexact(originalEvent.origin_server_ts)
				result = MAKE_RESULT.MESSAGE_LINK[resultType](guildID, channelID, guessedMessageID)
			}
		}

		input = input.slice(0, match.index + offset) + result + input.slice(match.index + match[0].length + offset)
		offset += result.length - match[0].length
	}

	return input
}

/**
 * @param {string} content
 * @param {{content: any, room_id: string, sender: string}} event
 * @param {DiscordTypes.APIGuild} guild
 * @param {{api: import("../../matrix/api"), snow: import("snowtransfer").SnowTransfer}} di
 */
async function checkWrittenMentions(content, event, guild, di) {
	let writtenMentionMatch = content.match(/(?:^|[^"[<>/A-Za-z0-9])@([A-Za-z][A-Za-z0-9._\[\]\(\)-]+):?/d) // /d flag for indices requires node.js 16+
	if (writtenMentionMatch) {
		if (writtenMentionMatch[1] === "room") { // convert @room to discord
			if (("m.mentions" in event.content) && !event.content["m.mentions"].room) return // check it's allowed by m.mentions if present
			const {powers: {[event.sender]: userPower}, powerLevels} = await mxUtils.getEffectivePower(event.room_id, [event.sender], di.api)
			if (userPower >= (powerLevels.notifications?.room ?? 50)) {
				const roleID = select("channel_room", "room_mention_role", {room_id: event.room_id}).pluck().get()
				return {
					// @ts-ignore - typescript doesn't know about indices yet
					content: content.slice(0, writtenMentionMatch.indices[1][0]-1) + (roleID ? `<@&${roleID}>` : "@everyone") + content.slice(writtenMentionMatch.indices[1][1]),
					ensureJoined: [],
					allowedMentionsParse: roleID ? [] : ["everyone"],
					allowedMentionsUsers: []
				}
			}
		} else if (writtenMentionMatch[1].length < 40) { // the API supports up to 100 characters, but really if you're searching more than 40, something messed up
			const results = await di.snow.guild.searchGuildMembers(guild.id, {query: writtenMentionMatch[1]})
			if (results[0]) {
				assert(results[0].user)
				return {
					// @ts-ignore - typescript doesn't know about indices yet
					content: content.slice(0, writtenMentionMatch.indices[1][0]-1) + `<@${results[0].user.id}>` + content.slice(writtenMentionMatch.indices[1][1]),
					ensureJoined: [results[0].user],
					allowedMentionsParse: [],
					allowedMentionsUsers: [results[0].user.id]
				}
			}
		}
	}
}

/**
 * @param {Element} node
 * @param {string[]} tagNames allcaps tag names
 * @returns {any | undefined} the node you were checking for, or undefined
 */
function nodeIsChildOf(node, tagNames) {
	// @ts-ignore
	for (; node; node = node.parentNode) if (tagNames.includes(node.tagName)) return node
}

const attachmentEmojis = new Map([
	["m.image", "🖼️"],
	["m.video", "🎞️"],
	["m.audio", "🎶"],
	["m.file", "📄"]
])

/** @param {DiscordTypes.APIGuild} guild */
function getFileSizeForGuild(guild) {
	// guild.features may include strings such as MAX_FILE_SIZE_50_MB and MAX_FILE_SIZE_100_MB, which are the current server boost amounts
	const fileSizeFeature = guild?.features.map(f => Number(f.match(/^MAX_FILE_SIZE_([0-9]+)_MB$/)?.[1])).filter(f => f).sort()[0]
	if (fileSizeFeature) {
		return fileSizeFeature * 1024 * 1024 // discord uses big megabytes
	} else {
		return 20 * 1024 * 1024 // default file size is 20 MB
	}
}

async function getL1L2ReplyLine(called = false) {
	// @ts-ignore
	const autoEmoji = new Map(select("auto_emoji", ["name", "emoji_id"], {}, "WHERE name = 'L1' OR name = 'L2'").raw().all())
	if (autoEmoji.size === 2) {
		return `<:L1:${autoEmoji.get("L1")}><:L2:${autoEmoji.get("L2")}>`
	}
	/* c8 ignore start */
	if (called) {
		// Don't know how this could happen, but just making sure we don't enter an infinite loop.
		console.warn("Warning: OOYE is missing data to format replies. To fix this: `npm run setup`")
		return ""
	}
	await setupEmojis.setupEmojis()
	return getL1L2ReplyLine(true)
	/* c8 ignore stop */
}

function serialiseReplyContent(doc) {
	/** @type {HTMLElement} */ // @ts-ignore
	const body = doc.getElementById("reply-root")
	body.querySelectorAll("mx-reply").forEach(e => e.remove())
	if (body.lastChild?.["tagName"] !== "BLOCKQUOTE") {
		while (body.firstElementChild?.tagName === "BLOCKQUOTE") body.firstElementChild.remove()
	}
	body.querySelectorAll("span[data-mx-spoiler]").forEach(e => e.textContent = "[spoiler]")
	// @ts-ignore - domino FilteredElementList does not implement NodeList
	for (const img of body.querySelectorAll("img").cache) {
		const mxcUrl = img.getAttribute("src")
		const titleTextMatch = img.getAttribute("title")?.match(/:?([^:"]+)/)
		if (mxcUrl && mxUtils.parseMxc(mxcUrl) && titleTextMatch) {
			img.replaceWith(convertEmoji(mxcUrl, titleTextMatch[1], false, false))
		}
	}
	// convert <br> to \n since domino does not support innerText
	// @ts-ignore - domino FilteredElementList does not implement NodeList
	for (const br of body.querySelectorAll("br").cache) {
		br.replaceWith("\n")
	}
	return body.textContent
}

/**
 * Replace all matrix: uris in the input string with matrix.to links
 *
 * @param {string} input
 * @returns {string}
 */
function convertMatrixUris(input) {
	// this regex is kinda broad, but i'm not really sure how to reasonably make it stricter
	// we run the match through the url parser anyway, so if we get a bad match, it should just fail? hopefully?
	return input.replace(/(^|\s|")(matrix:[^\s"]+)/gi, (match, before, uri) => {
		// technically the url might be html-encoded, but since we're gonna splice the url back together,
		// and none of the characters that might get html-encoded are actually important to us, it doesn't really matter
		// (most of the case it's the query string, and we just copy it over anyway)
		//
		// try to parse the uri, if we fail just bail
		let parsed;
		try {
			parsed = new URL(uri)
		} catch {
			return match
		}
		// the spec permits the url to contain an authority segment, even though it is currently unused
		// in the case where someone does include the authority segment, the pathname will start with a /
		// otherwise there will be no leading /
		// if there is a leading /, remove it
		const path = parsed.pathname.slice(parsed.pathname[0] === "/" ? 1 : 0)
		
		// the path is expected to contain an even number of segments
		// if it doesn't, bail
		const segments = path.split("/")
		if (segments.length % 2 !== 0) {
			return match
		}

		// we can actually convert matrix: uris to matrix.to links in quite a straight forward way:
		// - take pairs of path segments, the first one is the type, the other is an identifier without the sigil
		// - map type to an appropriate sigil
		// - concatenate with the identifier
		// - and that's your new matrix.to path segment
		// after transcribing the entire path, add the query at the end of the url
		const resultSegments = []

		while (segments.length > 0) {
			const type = segments.shift()
			const id = segments.shift()
			let sigil

			switch(type) {
				case "r":
				case "room":
					sigil = "#"
					break
				case "roomid":
					sigil = "!"
					break
				case "e":
				case "event":
					sigil = "$"
					break
				case "u":
				case "user":
					sigil = "@"
					break
				default:
					// unknown type! bail
					return match
			}

			resultSegments.push(`${encodeURIComponent(sigil)}${id}`)
		}

		// now splice the path back together, add the query, and we're done!
		// (and don't forget to add the character before the url that we might've matched)
		return `${before}https://matrix.to/#/${resultSegments.join("/")}${parsed.search}`
	})
}

/**
 * @param {Ty.Event.Outer_M_Room_Message | Ty.Event.Outer_M_Room_Message_File | Ty.Event.Outer_M_Sticker | Ty.Event.Outer_M_Room_Message_Encrypted_File | Ty.Event.Outer_Org_Matrix_Msc3381_Poll_Start | Ty.Event.Outer_Org_Matrix_Msc3381_Poll_End} event
 * @param {DiscordTypes.APIGuild} guild
 * @param {DiscordTypes.APIGuildTextChannel} channel
 * @param {{api: import("../../matrix/api"), snow: import("snowtransfer").SnowTransfer, pollEnd?: {messageID: string}, noRunoff: boolean}} di simple-as-nails dependency injection for the matrix API
 */
async function eventToMessage(event, guild, channel, di) {
	let displayName = event.sender
	let avatarURL = undefined
	const allowedMentionsParse = ["users", "roles"]
	const allowedMentionsUsers = []
	/** @type {string[]} */
	let messageIDsToEdit = []
	let replyLine = ""

	// Extract a basic display name from the sender
	const localpart = mxUtils.parseMxid(event.sender)?.localpart
	if (localpart) displayName = localpart

	// Try to extract an accurate display name and avatar URL from the member event
	const member = await getMemberFromCacheOrHomeserver(event.room_id, event.sender, di?.api)
	if (member.displayname) displayName = member.displayname
	if (member.avatar_url) avatarURL = mxUtils.getPublicUrlForMxc(member.avatar_url)

	// MSC4144: Override display name and avatar from per-message profile if present
	const perMessageProfile = event.content["com.beeper.per_message_profile"]
	if (perMessageProfile?.displayname) {
		// TODO: Ideally this should filter on the "language" key, rather than just picking the first, once we're aware of the guild's preferred locale.
		// Regardless, these are intended to be in preference order, and the PMP user could always choose to reorder them if the wrong choice is made here.
		const pronouns = perMessageProfile["io.fsky.nyx.pronouns"]?.[0]?.summary
		let pronounsSuffix = ""
		if (pronouns) {
			pronounsSuffix = ` (${pronouns})`
		}
		displayName = `${perMessageProfile.displayname}${pronounsSuffix} | ${displayName}`
	}
	if (perMessageProfile && "avatar_url" in perMessageProfile) {
		if (perMessageProfile.avatar_url) {
			// use provided avatar_url
			avatarURL = mxUtils.getPublicUrlForMxc(perMessageProfile.avatar_url)
		} else if (perMessageProfile.avatar_url === "") {
			// empty string avatar_url clears the avatar
			avatarURL = undefined
		}
		// else, omitted/null falls back to member avatar
	}

	// If the display name is too long to be put into the webhook (80 characters is the maximum),
	// put the excess characters into displayNameRunoff, later to be put at the top of the message
	let [displayNameShortened, displayNameRunoff] = splitDisplayName(displayName)
	// If the message type is m.emote, the full name is already included at the start of the message, so remove any runoff
	if (di?.noRunoff || (event.type === "m.room.message" && event.content.msgtype === "m.emote")) {
		displayNameRunoff = ""
	}

	// Avatar post-processing. Use a thumbnail for media, or generate letter avatar if none present.
	if (avatarURL) {
		avatarURL = avatarURL + "?preset=avatar"
	} else {
		avatarURL = letterAvatar.getLetterAvatarURL(event.sender, displayNameShortened)
	}

	let content = event.content["body"] || "" // ultimate fallback
	/** @type {{id: string, filename: string}[]} */
	const attachments = []
	/** @type {({name: string, mxc: string} | {name: string, mxc: string, key: string, iv: string} | {name: string, buffer: Buffer})[]} */
	const pendingFiles = []
	/** @type {DiscordTypes.APIUser[]} */
	const ensureJoined = []
	/** @type {DiscordTypes.RESTPostAPIWebhookWithTokenJSONBody[]} */
	const pollMessages = []

	// Convert content depending on what the message is
	// Handle images first - might need to handle their `body`/`formatted_body` as well, which will fall through to the text processor
	let shouldProcessTextEvent = event.type === "m.room.message" && (event.content.msgtype === "m.text" || event.content.msgtype === "m.emote")
	if (event.type === "m.room.message" && (event.content.msgtype === "m.file" || event.content.msgtype === "m.video" || event.content.msgtype === "m.audio" || event.content.msgtype === "m.image")) {
		// Build message content in addition to the uploaded file
		const fileIsSpoiler = event.content["page.codeberg.everypizza.msc4193.spoiler"] || event.content["town.robin.msc3725.content_warning"]
		const fileSpoilerReason = event.content["page.codeberg.everypizza.msc4193.spoiler.reason"] || event.content["town.robin.msc3725.content_warning"]?.description
		content = ""
		const captionContent = new mxUtils.MatrixStringBuilder()

		// Caption from Matrix message
		const fileHasCaption = (event.content.body && event.content.filename && event.content.body !== event.content.filename) || event.content.formatted_body
		if (fileHasCaption) {
			captionContent.addLine(event.content.body || "", event.content.formatted_body || tag`${event.content.body || ""}`)
		}

		// Spoiler message
		if (fileIsSpoiler && typeof fileSpoilerReason === "string") {
			captionContent.addLine(`(Spoiler: ${fileSpoilerReason})`)
		}

		// If filename is not specified, create one from mimetype
		let filename = event.content.filename || event.content.body
		if (!filename) {
			const extension = mimeTypes.extension(event.content.info?.mimetype)
			assert(extension, "Filename and mimetype missing. Please report this bug to your client.")
			filename = `file.${extension}`
		}

		// File link as alternative to uploading
		if (!("file" in event.content) && event.content.info?.size > getFileSizeForGuild(guild)) {
			// Upload (unencrypted) file as link, because it's too large for Discord
			// Do this by constructing a sample Matrix message with the link and then use the text processor to convert that + the original caption.
			const url = mxUtils.getPublicUrlForMxc(event.content.url)
			assert(url)
			const emoji = attachmentEmojis.has(event.content.msgtype) ? attachmentEmojis.get(event.content.msgtype) + " " : ""
			if (fileIsSpoiler) {
				captionContent.addLine(`${emoji}Uploaded SPOILER file: <${url}> (${pb(event.content.info.size)})`, tag`${emoji}<em>Uploaded <strong>SPOILER</strong> file: <span data-mx-spoiler><a href="${url} ">${filename}</a></span> (${pb(event.content.info.size)})</em>`) // the space is necessary to work around a bug in Discord's URL previewer. the preview still gets blurred in the client.
			} else {
				captionContent.addLine(`${emoji}Uploaded file: ${url} (${pb(event.content.info.size)})`, tag`${emoji}<em>Uploaded file: <a href="${url}">${filename}</a> (${pb(event.content.info.size)})</em>`)
			}
		} else {
			// Upload file as file
			if (fileIsSpoiler) filename = "SPOILER_" + filename
			if ("file" in event.content) {
				// Encrypted
				assert.equal(event.content.file.key.alg, "A256CTR")
				attachments.push({id: "0", filename})
				pendingFiles.push({name: filename, mxc: event.content.file.url, key: event.content.file.key.k, iv: event.content.file.iv})
			} else {
				// Unencrypted
				attachments.push({id: "0", filename})
				pendingFiles.push({name: filename, mxc: event.content.url})
			}
		}

		// Add result to content
		const result = captionContent.get()
		if (result.body) {
			Object.assign(event.content, {body: result.body, format: result.format, formatted_body: result.formatted_body})
			shouldProcessTextEvent = true
		}
	}

	if (event.type === "m.sticker") {
		const withoutMxc = mxUtils.makeMxcPublic(event.content.url)
		assert(withoutMxc)
		const url = `${reg.ooye.bridge_origin}/download/sticker/${withoutMxc}/_.webp`
		content = `[${event.content.body || "\u2800"}](${url})`

	} else if (event.type === "org.matrix.msc3381.poll.start") {
		const pollContent = event.content["org.matrix.msc3381.poll.start"] // just for convenience
		const isClosed = false;
		const maxSelections = pollContent.max_selections || 1
		const questionText = pollContent.question["org.matrix.msc1767.text"]
		const pollOptions = pollContent.answers.map(answer => ({
			matrix_option: answer.id,
			option_text: answer["org.matrix.msc1767.text"],
			count: 0 // no votes initially
		}))
		content = ""
		pollMessages.push(pollComponents.getPollComponents(isClosed, maxSelections, questionText, pollOptions))

	} else if (event.type === "org.matrix.msc3381.poll.end") {
		assert(di.pollEnd)
		content = ""
		messageIDsToEdit.push(di.pollEnd.messageID)
		pollMessages.push(pollComponents.getPollComponentsFromDatabase(di.pollEnd.messageID))
		pollMessages.push({
			...await pollComponents.getPollEndMessageFromDatabase(channel.id, di.pollEnd.messageID),
			avatar_url: `${reg.ooye.bridge_origin}/download/file/poll-star-avatar.png`
		})

	} else {
		// Handling edits. If the edit was an edit of a reply, edits do not include the reply reference, so we need to fetch up to 2 more events.
		// this event ---is an edit of--> original event ---is a reply to--> past event
		await (async () => {
			// Check if there is an edit
			const relatesTo = event.content["m.relates_to"]
			if (!event.content["m.new_content"] || !relatesTo || relatesTo.rel_type !== "m.replace") return
			// Check if we have a pointer to what was edited
			const originalEventId = relatesTo.event_id
			if (!originalEventId) return

			// Ensure edit is by same sender as original
			const originalEvent = await di.api.getEvent(event.room_id, originalEventId)
			if (originalEvent.sender !== event.sender) throw new Error("You tampered with that event to try to edit somebody else's message. Stop it!")

			// Figure out which messages to edit
			if (!await retrigger.waitForEvent(originalEventId)) return
			messageIDsToEdit = select("event_message", "message_id", {event_id: originalEventId}, "ORDER BY part").pluck().all()
			if (!messageIDsToEdit.length) return

			// Ok, it's an edit.
			event = {...event, content: event.content["m.new_content"]}

			// Is it editing a reply? We need special handling if it is.
			const repliedToEventId = originalEvent?.content?.["m.relates_to"]?.["m.in_reply_to"]?.event_id
			if (!repliedToEventId) return

			// After all that, it's an edit of a reply.
			// We'll be sneaky and prepare the message data so that the next steps can handle it just like original messages.
			Object.assign(event.content, {
				"m.relates_to": {
					"m.in_reply_to": {
						event_id: repliedToEventId
					}
				}
			})
		})()

		// Handling replies. We'll look up the data of the replied-to event from the Matrix homeserver.
		// Note that an <mx-reply> element is not guaranteed because this might be m.new_content.
		await (async () => {
			let repliedToEventId = event.content["m.relates_to"]?.["m.in_reply_to"]?.event_id
			if (!repliedToEventId) return
			let repliedToEvent
			try {
				repliedToEvent = await di.api.getEvent(event.room_id, repliedToEventId)
			} catch (e) {
				// Original event isn't on our homeserver, so we'll *partially* trust the client's reply fallback.
				// We'll trust the fallback's quoted content and put it in the reply preview, but we won't trust the authorship info on it.

				// (But if the fallback's quoted content doesn't exist, we give up. There's nothing for us to quote.)
				if (event.content["format"] !== "org.matrix.custom.html" || typeof event.content["formatted_body"] !== "string") {
					const lines = event.content.body.split("\n")
					let stage = 0
					for (let i = 0; i < lines.length; i++) {
						if (stage >= 0 && lines[i][0] === ">") stage = 1
						if (stage >= 1 && lines[i].trim() === "") stage = 2
						if (stage === 2 && lines[i].trim() !== "") {
							event.content.body = lines.slice(i).join("\n")
							break
						}
					}
					return
				}
				const doc = domino.createDocument(
					// DOM parsers arrange elements in the <head> and <body>. Wrapping in a custom element ensures elements are reliably arranged in a single element.
					'<x-quoted id="quoted-root">' + event.content["formatted_body"].trim() + '</x-quoted>'
					+ '<x-body id="reply-root"></x-body>'
				)
				/** @type {HTMLElement} */ // @ts-ignore
				const body = doc.getElementById("reply-root")
				const quoted = doc.querySelector("#quoted-root > mx-reply > blockquote")
				if (!quoted) return
				// Strip "In reply to [] []<br>"
				let foundBr = false
				while (quoted.firstChild && !foundBr) {
					foundBr = quoted.firstChild["tagName"] === "BR"
					quoted.firstChild.remove()
				}
				// Transfer the remainder to replyRoot
				while (quoted.firstChild) body.appendChild(quoted.firstChild)
				// Strip reply HTML into something usable
				const contentPreviewChunks = chunk(serialiseReplyContent(doc).replace(/\s+/g, " "), 50)
				replyLine = "-# > " + contentPreviewChunks[0]
				if (contentPreviewChunks.length > 1) replyLine = replyLine.replace(/[,.']$/, "") + "..."
				replyLine += "\n"
				return
			}

			// If the event has been edited, the homeserver will include the relation in `unsigned`.
			if (repliedToEvent.unsigned?.["m.relations"]?.["m.replace"]?.content?.["m.new_content"]) {
				repliedToEvent = repliedToEvent.unsigned["m.relations"]["m.replace"] // Note: this changes which event_id is in repliedToEvent.
				repliedToEvent.content = repliedToEvent.content["m.new_content"]
			}
			/** @type {string} */
			let originalRepliedToContent = repliedToEvent.content.formatted_body || repliedToEvent.content.body
			const fileReplyContentAlternative = attachmentEmojis.get(repliedToEvent.content.msgtype)
			let contentPreview
			if (fileReplyContentAlternative) {
				contentPreview = " " + fileReplyContentAlternative
			}
			else if (repliedToEvent.unsigned?.redacted_because) {
				contentPreview = " (in reply to a deleted message)"
			}
			else if (repliedToEvent.type === "m.reaction") {
				if (repliedToEvent.content?.["m.relates_to"]?.event_id) {
					// let the reply link be for the reacted-to message
					repliedToEventId = repliedToEvent.content["m.relates_to"].event_id
				}
				contentPreview = "'s reaction"
				if (mxUtils.parseMxc(repliedToEvent.content?.["m.relates_to"]?.key)) {
					// reaction is a custom emoji
					contentPreview += convertEmoji(repliedToEvent.content["m.relates_to"].key, repliedToEvent.content.shortcode, false, false) || "an unknown emoji"
				} else {
					// reaction is a unicode emoji or text
					const contentPreviewChunks = chunk(repliedToEvent.content["m.relates_to"].key, 50)
					if (contentPreviewChunks.length) {
						contentPreview = `: ${contentPreviewChunks[0]}`
						if (contentPreviewChunks.length > 1) contentPreview = contentPreview.replace(/[,.']$/, "") + "..."
					}
				}
			}
			else if (typeof originalRepliedToContent !== "string") {
				// in reply to a weird metadata event like m.room.name, m.room.member...
				// I'm not implementing text fallbacks for arbitrary room events. this should cover most cases
				// this has never ever happened in the wild anyway
				repliedToEvent.sender = ""
				if ("state_key" in repliedToEvent) {
					contentPreview = " (channel details edited)"
				} else {
					contentPreview = " (unrepresentable event)"
				}
			}
			else {
				// Generate a reply preview for a standard message
				let repliedToContent = repliedToEvent.content.body
				if (repliedToEvent.content.formatted_body) {
					const doc = domino.createDocument(
						// DOM parsers arrange elements in the <head> and <body>. Wrapping in a custom element ensures elements are reliably arranged in a single element.
						'<x-body id="reply-root">' + repliedToEvent.content.formatted_body.trim() + '</x-body>'
					)
					repliedToContent = serialiseReplyContent(doc)
				}
				repliedToContent = repliedToContent.replace(/\s+/g, " ")
				const contentPreviewChunks = chunk(repliedToContent, 50)
				if (contentPreviewChunks.length) {
					contentPreview = ": " + contentPreviewChunks[0]
					contentPreview = contentPreview.replace(/\bhttps?:\/\/[^ )]*/g, url => {
						const originalUrlIndex = originalRepliedToContent.indexOf(url)
						if (originalUrlIndex !== -1 && originalRepliedToContent[originalUrlIndex + url.length]?.match(/[^ )>"'`]/)) { // URL was truncated by chunking, replace it
							try {
								const u = new URL(url)
								return `<via ${u.hostname}>`
							} catch (e) {
								return `<url>`
							}
						}
						return `<${url}>` // Full URL is present, escape it
					})
					if (contentPreviewChunks.length > 1) contentPreview = contentPreview.replace(/[,.']$/, "") + "..."
				} else {
					contentPreview = ""
				}
			}

			replyLine = await getL1L2ReplyLine()
			const row = from("event_message").join("message_room", "message_id").join("historical_channel_room", "historical_room_index")
				.select("reference_channel_id", "message_id").where({event_id: repliedToEventId}).and("ORDER BY part").get()
			if (row) {
				replyLine += `https://discord.com/channels/${guild.id}/${row.reference_channel_id}/${row.message_id} `
			}

			const sender = repliedToEvent.sender
			const authorMention = getUserOrProxyOwnerMention(sender)
			if (authorMention) {
				replyLine += authorMention
			} else {
				let senderName = select("member_cache", "displayname", {mxid: sender}).pluck().get()
				if (!senderName) senderName = mxUtils.parseMxid(sender)?.localpart
				if (senderName) replyLine += `**Ⓜ${senderName}**`
			}
			replyLine = `-# > ${replyLine}${contentPreview}\n`
		})()

		if (shouldProcessTextEvent) {
			if (event.content.format === "org.matrix.custom.html" && event.content.formatted_body) {
				let input = event.content.formatted_body
				if (event.content.msgtype === "m.emote") {
					input = `* ${displayName} ${input}`
				}

				// convert matrix: schema uris to "legacy" matrix.to links (thanks, sable)
				input = convertMatrixUris(input)

				// Handling mentions of Discord users
				input = input.replace(/("https:\/\/matrix.to\/#\/((?:@|%40)[^"]+)")/g, (whole, attributeValue, mxid) => {
					mxid = decodeURIComponent(mxid)
					if (mxUtils.eventSenderIsFromDiscord(mxid)) {
						// Handle mention of an OOYE sim user by their mxid
						const id = select("sim", "user_id", {mxid}).pluck().get()
						if (!id) return whole
						return `${attributeValue} data-user-id="${id}">`
					} else {
						// Handle mention of a Matrix user by their mxid
						// Check if this Matrix user is actually the sim user from another old bridge in the room?
						const match = mxUtils.parseMxid(mxid)?.localpart.match(/discord.*_([0-9]{6,})$/) // try to match @_discord_123456, @_discordpuppet_123456, etc.
						if (match) return `${attributeValue} data-user-id="${match[1]}">`
						// Nope, just a real Matrix user.
						return whole
					}
				})

				// Handling mentions of rooms and room-messages
				input = await handleRoomOrMessageLinks(input, di)

				// Element adds a bunch of <br> before </blockquote> but doesn't render them. I can't figure out how this even works in the browser, so let's just delete those.
				//input = input.replace(/(?:[ \t\n]|<br ?\/?>)*<\/blockquote>(?:[ \t]|\n|<br ?\/?>)*/g, "</blockquote>")

				// The matrix spec hasn't decided whether \n counts as a newline or not, but I'm going to count it, because if it's in the data it's there for a reason.
				// But I should not count it if it's between block elements.
				input = input.replace(/(<([^<>]+)>)?\n(<([^<>]+)>)?/g, (whole, beforeContext, beforeTag, afterContext, afterTag) => {
					if (typeof beforeTag !== "string" && typeof afterTag !== "string") {
						return "<br>"
					}
					beforeContext = beforeContext || ""
					beforeTag = beforeTag?.match(/^\/?([^ ]+)/)?.[1] || ""
					afterContext = afterContext || ""
					afterTag = afterTag?.match(/^\/?([^ ]+)/)?.[1] || ""
					if (!mxUtils.BLOCK_ELEMENTS.includes(beforeTag.toUpperCase()) && !mxUtils.BLOCK_ELEMENTS.includes(afterTag.toUpperCase())) {
						return beforeContext + "<br>" + afterContext
					} else {
						return whole
					}
				})

				// Note: Element's renderers on Web and Android currently collapse whitespace, like the browser does. Turndown also collapses whitespace which is good for me.
				// If later I'm using a client that doesn't collapse whitespace and I want turndown to follow suit, uncomment the following line of code, and it Just Works:
				// input = input.replace(/ /g, "&nbsp;")
				// There is also a corresponding test to uncomment, named "event2message: whitespace is retained"

				// Handling written @mentions: we need to look for candidate Discord members to join to the room
				// This shouldn't apply to code blocks, links, or inside attributes. So editing the HTML tree instead of regular expressions is a sensible choice here.
				// We're using the domino parser because Turndown uses the same and can reuse this tree.
				const doc = domino.createDocument(
					// DOM parsers arrange elements in the <head> and <body>. Wrapping in a custom element ensures elements are reliably arranged in a single element.
					'<x-turndown id="turndown-root">' + input + '</x-turndown>'
				)
				const root = doc.getElementById("turndown-root")
				assert(root)
				async function forEachNode(event, node) {
					let i = 0
					while (node) {
						// Emergency escape
						if (++i > 100_000) {
							throw new Error(`Stuck iterating through nodes. Current node: ${node.innerHTML}`)
						}

						// Don't process mx-reply further
						if (node.nodeType === 1 && node.tagName === "MX-REPLY") {
							const toRemove = node
							node = node.nextSibling
							toRemove.remove()
							continue
						}

						// Remove colons after mentions
						if (node.nodeType === 1 && node.tagName === "A" && node.nextSibling?.textContent.startsWith(":") && (node.hasAttribute("data-user-id") || node.getAttribute("href")?.match(/^https:\/\/matrix\.to\//))) {
							// Dig into nextSibling to find the next
							let next = node.nextSibling
							while (next.nodeType !== 3) next = next.firstChild
							if (next?.nodeValue.startsWith(":")) {
								next.nodeValue = next.nodeValue.slice(1)
							}
						}

						// Remove weird room mention wrapper around @room from some clients
						if (node.nodeType === 1 && node.tagName === "A" && node.textContent === "@room") {
							const newNode = doc.createTextNode("@room")
							node.replaceWith(newNode)
							node = newNode
						}

						// Check written mentions
						if (node.nodeType === 3 && node.nodeValue.includes("@") && !nodeIsChildOf(node, ["A", "CODE", "PRE"])) {
							const result = await checkWrittenMentions(node.nodeValue, event, guild, di)
							if (result) {
								node.nodeValue = result.content
								ensureJoined.push(...result.ensureJoined)
								allowedMentionsParse.push(...result.allowedMentionsParse)
							}
						}

						// Remove <br> tags before </blockquote> from Element
						while (node.nodeType === 1 && node.tagName === "BLOCKQUOTE" && node.lastChild.nodeType === 1 && node.lastChild.tagName === "BR") {
							node.lastChild.remove()
						}

						// Remove <br> tags after </blockquote> from Element
						if (node.nodeType === 1 && node.tagName === "BR" && node.previousSibling?.nodeType === 1 && node.previousSibling?.tagName === "BLOCKQUOTE") {
							const toRemove = node
							node = node.nextSibling
							toRemove.remove()
							continue
						}

						// Check for incompatible backticks in code blocks
						let preNode
						let isBackticksTextInPre = node.nodeType === 3 && node.nodeValue.includes("```") && (preNode = nodeIsChildOf(node, ["PRE"]))
						let isLongPre = node.tagName === "PRE" && node.textContent.length > 1800 && (preNode = node)
						if (isBackticksTextInPre || isLongPre) {
							if (preNode.firstChild?.nodeName === "CODE") {
								let ext = preNode.firstChild.className.match(/language-(\S+)/)?.[1]
								if (!dUtils.supportedPlaintextPreviewExtensions.has(ext)) ext = "txt"
								const filename = `inline_code.${ext}`
								// Build the replacement <code> node
								const replacementCode = doc.createElement("code")
								replacementCode.textContent = `[${filename}]`
								// Build its containing <span> node
								const replacement = doc.createElement("span")
								replacement.appendChild(doc.createTextNode(" "))
								replacement.appendChild(replacementCode)
								replacement.appendChild(doc.createTextNode(" "))
								// Replace the code block with the <span>
								preNode.replaceWith(replacement)
								// Upload the code as an attachment
								const content = getCodeContent(preNode.firstChild)
								attachments.push({id: String(attachments.length), filename})
								pendingFiles.push({name: filename, buffer: Buffer.from(content, "utf8")})
							}
						}
						// Suppress link embeds
						if (node.nodeType === 1 && node.tagName === "A") {
							// Suppress if sender tried to add angle brackets
							const inBody = event.content.body.indexOf(node.getAttribute("href"))
							let shouldSuppress = inBody !== -1 && event.content.body[inBody-1] === "<"
							if (!shouldSuppress && guild?.roles) {
								// Suppress if regular users don't have permission
								const permissions = dUtils.getDefaultPermissions(guild, channel?.permission_overwrites)
								const canEmbedLinks = dUtils.hasPermission(permissions, DiscordTypes.PermissionFlagsBits.EmbedLinks)
								shouldSuppress = !canEmbedLinks
							}
							if (shouldSuppress) {
								node.setAttribute("data-suppress", "")
							}
						}

						// Iterate through children
						await forEachNode(event, node.firstChild)

						// Iterate through remaining siblings
						node = node.nextSibling
					}
				}
				await forEachNode(event, root)
				if (perMessageProfile?.has_fallback) root.querySelectorAll("[data-mx-profile-fallback]").forEach(x => x.remove())

				// SPRITE SHEET EMOJIS FEATURE: Emojis at the end of the message that we don't know about will be reuploaded as a sprite sheet.
				// First we need to determine which emojis are at the end.
				endOfMessageEmojis = []
				let match
				let last = input.length
				while ((match = input.slice(0, last).match(/<img [^<>]*>\s*$/))) {
					if (!match[0].includes("data-mx-emoticon")) break
					const mxcUrl = match[0].match(/\bsrc="(mxc:\/\/[^"]+)"/)
					if (mxcUrl) endOfMessageEmojis.unshift(mxcUrl[1])
					assert(typeof match.index === "number", "Your JavaScript implementation does not comply with TC39: https://tc39.es/ecma262/multipage/text-processing.html#sec-regexpbuiltinexec")
					last = match.index
				}

				// @ts-ignore bad type from turndown
				content = turndownService.turndown(root)

				// Put < > around any surviving matrix.to links to hide the URL previews
				content = content.replace(/\bhttps?:\/\/matrix\.to\/[^<>\n )]*/g, "<$&>")

				// It's designed for commonmark, we need to replace the space-space-newline with just newline
				content = content.replace(/  \n/g, "\n")

				// If there's a blockquote at the start of the message body and this message is a reply, they should be visually separated
				if (replyLine && content.startsWith("> ")) content = "\n" + content

				// SPRITE SHEET EMOJIS FEATURE:
				content = await linkEndOfMessageSpriteSheet(content)
			} else {
				// Looks like we're using the plaintext body!
				content = event.content.body
				if (perMessageProfile?.has_fallback && perMessageProfile.displayname && content.startsWith(perMessageProfile.displayname + ": ")) {
					// Strip the display name prefix fallback added for clients that don't support per-message profiles
					content = content.slice(perMessageProfile.displayname.length + 2)
				}

				if (event.content.msgtype === "m.emote") {
					content = `* ${displayName} ${content}`
				}

				content = convertMatrixUris(content) // convert matrix: schema uris to "legacy" matrix.to links (thanks, sable)
				content = await handleRoomOrMessageLinks(content, di) // Replace matrix.to links with discord.com equivalents where possible

				let offset = 0
				for (const match of [...content.matchAll(/\bhttps?:\/\/[^ )>\n]+/g)]) {
					assert(typeof match.index === "number")

					// Respect sender's angle brackets
					const alreadySuppressed = content[match.index-1+offset] === "<" && content[match.index+match.length+offset] === ">"
					if (alreadySuppressed) continue

					// Suppress matrix.to links always
					let shouldSuppress = !!match[0].match(/^https?:\/\/matrix\.to\//)

					// Suppress if regular users don't have permission
					if (!shouldSuppress && guild?.roles) {
						const permissions = dUtils.getDefaultPermissions(guild, channel.permission_overwrites)
						const canEmbedLinks = dUtils.hasPermission(permissions, DiscordTypes.PermissionFlagsBits.EmbedLinks)
						shouldSuppress = !canEmbedLinks
					}

					if (shouldSuppress) {
						content = content.slice(0, match.index + offset) + "<" + match[0] + ">" + content.slice(match.index + match[0].length + offset)
						offset += 2
					}
				}

				const result = await checkWrittenMentions(content, event, guild, di)
				if (result) {
					content = result.content
					ensureJoined.push(...result.ensureJoined)
					allowedMentionsParse.push(...result.allowedMentionsParse)
				}

				// Markdown needs to be escaped, though take care not to escape the middle of links
				// @ts-ignore bad type from turndown
				content = turndownService.escape(content)
			}
		}
	}

	// Complete content
	content = displayNameRunoff + replyLine + content
	// Split into 2000 character chunks
	const chunks = chunk(content, 2000)

	// If m.mentions is specified and valid, overwrite allowedMentionsParse with a converted m.mentions
	let allowed_mentions = {parse: allowedMentionsParse}
	if (event.content["m.mentions"]) {
		// Combine requested mentions with detected written mentions to get the full list
		if (Array.isArray(event.content["m.mentions"].user_ids)) {
			for (const mxid of event.content["m.mentions"].user_ids) {
				let user_id = select("sim", "user_id", {mxid}).pluck().get()
				if (!user_id) continue // only for discord users
				user_id = select("sim_proxy", "proxy_owner_id", {user_id}).pluck().get() || user_id // convert to sim proxy owner's ID
				if (!user_id.match(/^[0-9]+$/)) continue // mentioned sim does not have a real discord user ID (i.e. it's a webhook)
				allowedMentionsUsers.push(user_id)
			}
		}
		// Specific mentions were requested, so do not parse users
		allowed_mentions.parse = allowed_mentions.parse.filter(x => x !== "users")
		allowed_mentions.users = allowedMentionsUsers
	}

	// Assemble chunks into Discord messages content
	/** @type {(DiscordTypes.RESTPostAPIWebhookWithTokenJSONBody & {files?: {name: string, file: Buffer | Blob}[]})[]} */
	const messages = chunks.map(content => ({
		content,
		allowed_mentions,
		username: displayNameShortened,
		avatar_url: avatarURL
	}))

	if (attachments.length) {
		// If content is empty (should be the case when uploading a file) then chunk-text will create 0 messages.
		// There needs to be a message to add attachments to.
		if (!messages.length) messages.push({
			content,
			username: displayNameShortened,
			avatar_url: avatarURL
		})
		messages[0].attachments = attachments
		// @ts-ignore these will be converted to real files when the message is about to be sent
		messages[0].pendingFiles = pendingFiles
	}

	if (pollMessages.length) {
		for (const pollMessage of pollMessages) {
			messages.push({
				username: displayNameShortened,
				avatar_url: avatarURL,
				...pollMessage,
			})
		}
	}

	const messagesToEdit = []
	const messagesToSend = []
	for (let i = 0; i < messages.length; i++) {
		const next = messageIDsToEdit[0]
		if (next) {
			messagesToEdit.push({id: next, message: messages[i]})
			messageIDsToEdit.shift()
		} else {
			messagesToSend.push(messages[i])
		}
	}

	// Ensure there is code coverage for adding, editing, and deleting
	if (messagesToSend.length) void 0
	if (messagesToEdit.length) void 0
	if (messageIDsToEdit.length) void 0

	return {
		messagesToEdit,
		messagesToSend,
		messagesToDelete: messageIDsToEdit,
		ensureJoined
	}
}

module.exports.eventToMessage = eventToMessage
