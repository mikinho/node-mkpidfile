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

const { O_CREAT, O_NOFOLLOW, O_NONBLOCK, O_WRONLY } = fs.constants;

function conflict(file) {
    return Object.assign(new Error("PID path in use or unsafe: " + file), {
        code: "EEXIST", path: file
    });
}

function checkFile(file, stat) {
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.geteuid()) {
        throw conflict(file);
    }
}

// Only recover files matching the format we write, including an interrupted write.
function recoverable(file) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) {
        return false;
    }
    checkFile(file, stat);
    if (stat.size > 12 || !/^(?:[1-9][0-9]{0,9}\r?\n?)?$/.test(fs.readFileSync(file, "latin1"))) {
        throw conflict(file);
    }
    return true;
}

function acquire(filename) {
    const tryLock = require("./build/Release/mkpidfile_lock.node");
    const lock = filename + ".lock";
    const fd = fs.openSync(lock, O_WRONLY | O_CREAT | O_NOFOLLOW | O_NONBLOCK, 0o600);
    try {
        const stat = fs.fstatSync(fd);
        checkFile(lock, stat);
        if (stat.size !== 0 || (stat.mode & 0o077)) {
            throw conflict(lock);
        }
        const error = tryLock(fd);
        if (error === os.constants.errno.EWOULDBLOCK || error === os.constants.errno.EAGAIN) {
            throw conflict(filename);
        }
        if (error) {
            const code = util.getSystemErrorName(-error);
            throw Object.assign(new Error(code + ": flock " + lock), { code, path: lock });
        }
        return fd;
    } catch (error) {
        fs.closeSync(fd);
        throw error;
    }
}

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

module.exports = function(pidfile) {
    if (!(cluster.isPrimary ?? cluster.isMaster) || !pidfile || typeof pidfile !== "string") {
        return;
    }

    const filename = path.resolve(pidfile);
    const stage = filename + ".lock.tmp";
    const contents = Buffer.from(process.pid + os.EOL);
    const lock = acquire(filename);
    let fd;
    let published = false;

    let released = false;

    function cleanup() {
        if (released) {
            return;
        }
        released = true;
        process.removeListener("exit", cleanup);
        try {
            if (fd !== undefined) {
                release(published ? filename : stage, fd, published ? contents : undefined);
            }
        } finally {
            // Unlinking the lock could split contenders across two inodes.
            fs.closeSync(lock);
        }
    }

    try {
        recoverable(filename);
        if (recoverable(stage)) {
            fs.unlinkSync(stage);
        }
        fd = fs.openSync(stage, "wx+", 0o644);
        fs.writeFileSync(fd, contents);
        fs.renameSync(stage, filename);
        published = true;
        process.once("exit", cleanup);
        return cleanup;
    } catch (error) {
        cleanup();
        throw error;
    }
};
