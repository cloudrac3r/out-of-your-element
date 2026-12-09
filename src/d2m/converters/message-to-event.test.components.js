const {test} = require("supertape")
const {messageToEvent} = require("./message-to-event")
const data = require("../../../test/data")
const {mockGetEffectivePower} = require("../../matrix/utils.test")

test("message2event url preview components: wikipedia", async t => {
	const events = await messageToEvent(data.message_with_components.wikipedia_component_url_preview, data.guild.general, {})
	t.deepEqual(events, [
		{
		  $type: "m.room.message",
		  body: "https://en.wikipedia.org/wiki/HTTP/2",
		  format: "org.matrix.custom.html",
		  formatted_body: "<a href=\"https://en.wikipedia.org/wiki/HTTP/2\">https://en.wikipedia.org/wiki/HTTP/2</a>",
		  "m.url_previews": [],
		  "m.mentions": {},
		  msgtype: "m.text"
		},
		{
		  body: "| ### [HTTP/2](https://en.wikipedia.org/wiki/HTTP/2?wprov=diim1)"
			+ "\n| "
			+ "\n| HTTP/2 (originally named HTTP/2.0) is a major revision of the HTTP network protocol used by the World Wide Web. It was derived from the earlier experimental SPDY protocol, originally developed by Google. HTTP/2 was developed by the HTTP Working Group (also called httpbis, where \"bis\" means \"twice\" in Latin) of the Internet Engineering Task Force (…",
		  format: "org.matrix.custom.html",
		  formatted_body: "<blockquote><h3><a href=\"https://en.wikipedia.org/wiki/HTTP/2?wprov=diim1\">HTTP/2</a></h3>HTTP/2 (originally named HTTP/2.0) is a major revision of the HTTP network protocol used by the World Wide Web. It was derived from the earlier experimental SPDY protocol, originally developed by Google. HTTP/2 was developed by the HTTP Working Group (also called httpbis, where \"bis\" means \"twice\" in Latin) of the Internet Engineering Task Force (…</blockquote>",
		  msgtype: "m.notice",
		  "m.url_previews": [],
		  "m.mentions": {}
		}
	])
})

test("message2event components: pk question mark output", async t => {
	const events = await messageToEvent(data.message_with_components.pk_question_mark_response, data.guild.general, {})
	t.deepEqual(events, [{
		$type: "m.room.message",
		body:
			"| ### Lillith (INX)"
			+ "\n| "
			+ "\n| **Display name:** Lillith (she/her)"
			+ "\n| **Pronouns:** She/Her"
			+ "\n| **Message count:** 3091"
			+ "\n| 🖼️ https://files.inx.moe/p/cdn/lillith.webp"
			+ "\n| "
			+ "\n| ----"
			+ "\n| "
			+ "\n| **Proxy tags:**"
			+ "\n| ``l;text``"
			+ "\n| ``l:text``"
			+ "\n| ``l.text``"
			+ "\n| ``textl.``"
			+ "\n| ``textl;``"
			+ "\n| ``textl:``"
			+ "\n"
			+ "\n-# System ID: `xffgnx` ∙ Member ID: `pphhoh`"
			+ "\n-# Created: 2025-12-31 03:16:45 UTC"
			+ "\n[View on dashboard https://dash.pluralkit.me/profile/m/pphhoh] "
			+ "\n"
			+ "\n----"
			+ "\n"
			+ "\n| **System:** INX (`xffgnx`)"
			+ "\n| **Member:** Lillith (`pphhoh`)"
			+ "\n| **Sent by:** infinidoge1337 (@infinidoge1337:)"
			+ "\n| "
			+ "\n| **Account Roles (7)**"
			+ "\n| §b, !, ‼, Ears Port Ping, Ears Update Ping, Yttr Ping, unsup Ping"
			+ "\n| 🖼️ https://files.inx.moe/p/cdn/lillith.webp"
			+ "\n| "
			+ "\n| ----"
			+ "\n| "
			+ "\n| Same hat"
			+ "\n| 🖼️ Image: https://bridge.example.org/download/discordcdn/934955898965729280/1466556006527012987/image.png"
			+ "\n"
			+ "\n-# Original Message ID: 1466556003645657118 · 29 January 2026 at 10:09 pm (UTC)",
		format: "org.matrix.custom.html",
		formatted_body: "<blockquote>"
			+ "<h3>Lillith (INX)</h3>"
			+ "<p><strong>Display name:</strong> Lillith (she/her)"
			+ "<br><strong>Pronouns:</strong> She/Her"
			+ "<br><strong>Message count:</strong> 3091</p>"
			+ `🖼️ <a href="https://files.inx.moe/p/cdn/lillith.webp">https://files.inx.moe/p/cdn/lillith.webp</a>`
			+ "<hr>"
			+ "<p><strong>Proxy tags:</strong>"
			+ "<br><code>l;text</code>"
			+ "<br><code>l:text</code>"
			+ "<br><code>l.text</code>"
			+ "<br><code>textl.</code>"
			+ "<br><code>textl;</code>"
			+ "<br><code>textl:</code></p></blockquote>"
			+ "<p><sub>System ID: <code>xffgnx</code> ∙ Member ID: <code>pphhoh</code></sub><br>"
			+ "<sub>Created: 2025-12-31 03:16:45 UTC</sub></p>"
			+ `<a href="https://dash.pluralkit.me/profile/m/pphhoh">View on dashboard</a> `
			+ "<hr>"
			+ "<blockquote><p><strong>System:</strong> INX (<code>xffgnx</code>)"
			+ "<br><strong>Member:</strong> Lillith (<code>pphhoh</code>)"
			+ "<br><strong>Sent by:</strong> infinidoge1337 (<a href=\"https://matrix.to/#/@_ooye_infinidoge1337:cadence.moe\">@infinidoge1337</a>)"
			+ "<br><br><strong>Account Roles (7)</strong>"
			+ "<br>§b, !, ‼, Ears Port Ping, Ears Update Ping, Yttr Ping, unsup Ping</p>"
			+ `🖼️ <a href="https://files.inx.moe/p/cdn/lillith.webp">https://files.inx.moe/p/cdn/lillith.webp</a>`
			+ "<hr>"
			+ "<p>Same hat</p>"
			+ `🖼️ Image: <a href="https://bridge.example.org/download/discordcdn/934955898965729280/1466556006527012987/image.png">image.png</a></blockquote>`
			+ "<p><sub>Original Message ID: 1466556003645657118 · <a href=\"https://bridge.example.org/time/1769724599/f\"><time data-style=\"f\" datetime=\"2026-01-29T22:09:59.000Z\">29 January 2026 at 10:09 pm (UTC)</time></a></sub></p>",
		"m.url_previews": [],
		"m.mentions": {},
		msgtype: "m.text",
	}])
})

test("message2event components: pk ping message legacy components", async t => {
	const events = await messageToEvent(data.message_with_components.pk_ping_components_v1, data.guild.general, {}, {
		api: {
			async getJoinedMembers() {
				return {joined: {}}
			},
			getEffectivePower: mockGetEffectivePower()
		}
	})
	t.deepEqual(events, [{
		$type: "m.room.message",
		msgtype: "m.text",
		body: "❭ cadence used `/🔔 Ping author`"
			+ "\nPsst, **Red** (@cadence.worm:), you have been pinged by @cadence.worm:."
			+ "\n[Jump https://matrix.to/#/!TqlyQmifxGUggEmdBN:cadence.moe/$l9FMmsEbh9K0NUReeEpWOMZYGRlUOE8yLcm6P-TYHSM?via=cadence.moe] ",
		format: "org.matrix.custom.html",
		formatted_body: "<blockquote><sub>❭ <a href=\"https://matrix.to/#/@_ooye_cadence:cadence.moe\">cadence</a> used <code>/🔔 Ping author</code></sub></blockquote>Psst, <strong>Red</strong> (<a href=\"https://matrix.to/#/@_ooye_cadence:cadence.moe\">@cadence.worm</a>), you have been pinged by <a href=\"https://matrix.to/#/@_ooye_cadence:cadence.moe\">@cadence.worm</a>.<br><a href=\"https://matrix.to/#/!TqlyQmifxGUggEmdBN:cadence.moe/$l9FMmsEbh9K0NUReeEpWOMZYGRlUOE8yLcm6P-TYHSM?via=cadence.moe\">Jump</a> ",
		"m.url_previews": [],
		"m.mentions": {}
	}])
})

test("message2event components: legacy components with embed", async t => {
	const events = await messageToEvent(data.message_with_components.legacy_components_with_embed, data.guild.general, {}, {
		api: {
		}
	})
	t.deepEqual(events, [{
		$type: "m.room.message",
		msgtype: "m.notice",
		body: "| ## Help Menu"
			+ "\n| "
			+ "\n| __**Prefix:**__ `&`"
			+ "\n| __**Commands:**__ `&help list` or on the **[website](https://melijn.com/commands)**"
			+ "\n| __**Invite:**__ **[link](https://melijn.com/invite)**"
			+ "\n| "
			+ "\n| **Command Help:** `&help <command*>` -> `&help play`"
			+ "\n| — @Melijn#0111 is always a valid prefix"
			+ "\n[Privacy Policy https://melijn.com/legal] ",
		format: "org.matrix.custom.html",
		formatted_body: "<blockquote><p><strong>Help Menu</strong></p><p><u><strong>Prefix:</strong></u> <code>&amp;</code><br><u><strong>Commands:</strong></u> <code>&amp;help list</code> or on the <strong><a href=\"https://melijn.com/commands\">website</a></strong><br><u><strong>Invite:</strong></u> <strong><a href=\"https://melijn.com/invite\">link</a></strong><br><br><strong>Command Help:</strong> <code>&amp;help &lt;command*&gt;</code> -&gt; <code>&amp;help play</code></p>— @Melijn#0111 is always a valid prefix</blockquote><a href=\"https://melijn.com/legal\">Privacy Policy</a> ",
		"m.url_previews": [],
		"m.mentions": {},
		"m.url_previews": [],
	}])
})
