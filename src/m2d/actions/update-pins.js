// @ts-check

const {sync, from, discord} = require("../../passthrough")

/** @type {import("../converters/diff-pins")} */
const diffPins = sync.require("../converters/diff-pins")

/**
 * @param {string} channelID
 * @param {string[]} pins
 * @param {string[]} prev
 */
async function updatePins(channelID, pins, prev) {
	const diff = diffPins.diffPins(pins, prev)
	for (const [event_id, added] of diff) {
		const row = from("event_message").join("message_room", "message_id").join("historical_channel_room", "historical_room_index")
			.select("reference_channel_id", "message_id").where({event_id, reference_channel_id: channelID}).and("ORDER BY part ASC").get()
		if (!row) continue
		if (added) {
			await discord.snow.channel.createChannelPinnedMessage(row.reference_channel_id, row.message_id, "Message pinned on Matrix")
		} else {
			await discord.snow.channel.deleteChannelPinnedMessage(row.reference_channel_id, row.message_id, "Message unpinned on Matrix")
		}
	}
}

module.exports.updatePins = updatePins
