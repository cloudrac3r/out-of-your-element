// @ts-check

const fsp = require("fs").promises
const child_process = require("child_process")
const {join} = require("path")
const util = require("util")

const passthrough = require("./passthrough")
const {sync} = passthrough

const versionFilePath = join(__dirname, "..", "version")

const version = sync.remember(async () => {
	try {
		let command = await util.promisify(child_process.execFile)("git", ["describe", "--tags", "--always"])
		let gitVersion = command.stdout.trim()
		if (gitVersion) return gitVersion
	} catch (e) {}
	try {
		let contents = await fsp.readFile(versionFilePath, "utf8")
		let fileVersion = contents.trim()
		if (fileVersion) return fileVersion
	} catch (e) {}
	return ""
})

module.exports.version = version
