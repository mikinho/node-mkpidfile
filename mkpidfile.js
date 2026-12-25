/**
 * Helper module for creating, locking, writing and closing proper pidfiles.
 *
 * @module mkpidfile
 * @author Michael Welter <michael@yammm.com>
 * @copyright Copyright (c) 2017 Michael Welter <michael@yammm.com>
 * @license MIT
 * @example
 * require("mkpidfile")("/var/run/example.pid");
*/

"use strict";

const cluster = require("cluster");
const fs = require("fs");
const os = require("os");
const path = require("path");
const util = require("util");
const debuglog = util.debuglog("mkpidfile");

/**
 * Keep the descriptor open until cleanup so a replacement at the same
 * path cannot reuse the original inode. Only unlink our own claim.
 */
function release(pidfile, fd, expected) {
    try {
        const owned = fs.fstatSync(fd, { bigint: true });
        if (expected) {
            const contents = Buffer.alloc(expected.length);
            if (owned.size !== BigInt(expected.length) ||
                fs.readSync(fd, contents, 0, contents.length, 0) !== contents.length ||
                !contents.equals(expected)) {
                return;
            }
        }

        const current = fs.lstatSync(pidfile, { bigint: true });
        if (owned.dev === current.dev && owned.ino === current.ino) {
            fs.unlinkSync(pidfile);
        }
    } catch (error) {
        debuglog(error);
    } finally {
        fs.closeSync(fd);
    }
}

/**
 * Claim a new PID file for the primary process. An existing path raises
 * EEXIST, including a stale file left behind by an unclean shutdown.
 *
 * @param {string} pidfile - Path to the pidfile.
 */
module.exports = function(pidfile) {
    if (!cluster.isMaster || !pidfile || typeof pidfile !== "string") {
        return;
    }

    const filename = path.resolve(pidfile);
    const contents = Buffer.from(process.pid + os.EOL);
    const fd = fs.openSync(filename, "wx+", 0o644);
    try {
        fs.writeFileSync(fd, contents);
        process.once("exit", () => release(filename, fd, contents));
    } catch (error) {
        release(filename, fd);
        throw error;
    }
};
