"use strict";

const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mkpidfile-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return path.join(dir, "server.pid");
}

// Use a separate process so the actual exit handlers run before assertions.
function run(file, body) {
    const setup = `
        const fs = require("node:fs");
        const assert = require("node:assert/strict");
        const [entry, file] = process.argv.slice(1);
        const create = require(entry);
    `;
    const child = spawnSync(process.execPath, ["-e", setup + body, require.resolve(".."), file], {
        encoding: "utf8", timeout: 5000
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
}

test("writes the current PID and cleans up after a working directory change", t => {
    const file = fixture(t);
    run(file, `
        const path = require("node:path");
        process.chdir(path.dirname(file));
        create(path.basename(file));
        assert.equal(fs.readFileSync(file, "utf8"), process.pid + require("node:os").EOL);
        process.chdir("..");
    `);
    assert.equal(fs.existsSync(file), false);
});

test("a competing process cannot overwrite or remove the owner's file", t => {
    const file = fixture(t);
    run(file, `
        create(file);
        const before = fs.readFileSync(file, "utf8");
        const { execFileSync } = require("node:child_process");
        execFileSync(process.execPath, ["-e",
            'require("node:assert/strict").throws(() => require(process.argv[1])(process.argv[2]), { code: "EEXIST" })',
            entry, file], { timeout: 3000 });
        assert.equal(fs.readFileSync(file, "utf8"), before);
    `);
    assert.equal(fs.existsSync(file), false);
});

test("an existing file is preserved even when its contents are invalid", t => {
    const file = fixture(t);
    fs.writeFileSync(file, "stale");
    run(file, 'assert.throws(() => create(file), { code: "EEXIST" });');
    assert.equal(fs.readFileSync(file, "utf8"), "stale");
});

test("cleanup preserves a replacement after the original was renamed", t => {
    const file = fixture(t);
    run(file, `
        create(file);
        fs.renameSync(file, file + ".old");
        fs.writeFileSync(file, "replacement");
    `);
    assert.equal(fs.readFileSync(file, "utf8"), "replacement");
});

test("cleanup preserves an in-place change to the PID", t => {
    const file = fixture(t);
    run(file, 'create(file); fs.writeFileSync(file, "other");');
    assert.equal(fs.readFileSync(file, "utf8"), "other");
});

test("a write failure releases the claim and propagates the error", t => {
    const file = fixture(t);
    run(file, `
        const original = fs.writeFileSync;
        const failure = new Error("fixture write failure");
        try {
            fs.writeFileSync = () => { throw failure; };
            assert.throws(() => create(file), error => error === failure);
        } finally {
            fs.writeFileSync = original;
        }
        assert.equal(fs.existsSync(file), false);
        create(file);
    `);
    assert.equal(fs.existsSync(file), false);
});

function crash(file, beforeRename = false) {
    const child = spawnSync(process.execPath, ["-e", `
        const die = () => process.kill(process.pid, "SIGKILL");
        if (process.argv[3] === "stage") {
            require("node:fs").renameSync = die;
        }
        require(process.argv[1])(process.argv[2]);
        die();
    `, require.resolve(".."), file, beforeRename ? "stage" : "published"], { timeout: 5000 });
    assert.ifError(child.error);
    assert.equal(child.signal, "SIGKILL", String(child.stderr));
    return child.pid;
}

test("SIGKILL releases the lock and a restart replaces the orphan", t => {
    const file = fixture(t);
    const pid = crash(file);
    assert.equal(fs.readFileSync(file, "utf8"), pid + os.EOL);
    const lock = fs.statSync(file + ".lock");
    assert.equal(lock.mode & 0o777, 0o600);
    run(file, `
        create(file);
        assert.equal(fs.readFileSync(file, "utf8"), process.pid + require("node:os").EOL);
        assert.throws(() => create(file), { code: "EEXIST" });
    `);
    assert.equal(fs.existsSync(file), false);
    assert.equal(fs.statSync(file + ".lock").ino, lock.ino);
});

test("death before rename preserves the previous PID and permits retry", t => {
    const file = fixture(t);
    fs.writeFileSync(file, process.pid + os.EOL);
    const pid = crash(file, true);
    assert.equal(fs.readFileSync(file, "utf8"), process.pid + os.EOL);
    assert.equal(fs.readFileSync(file + ".lock.tmp", "utf8"), pid + os.EOL);
    run(file, 'process.kill = () => assert.fail("PID probe"); create(file);');
    assert.equal(fs.existsSync(file + ".lock.tmp"), false);
    assert.equal(fs.existsSync(file), false);
});

test("an empty interrupted claim is recoverable", t => {
    const file = fixture(t);
    fs.writeFileSync(file, "");
    run(file, "create(file);");
    assert.equal(fs.existsSync(file), false);
});

test("links at reserved paths are left alone", t => {
    for (const suffix of ["", ".lock", ".lock.tmp"]) {
        const file = fixture(t);
        const target = file + ".other";
        fs.writeFileSync(target, "");
        fs.symlinkSync(target, file + suffix);
        run(file, 'assert.throws(() => create(file));');
        assert.equal(fs.readlinkSync(file + suffix), target);
        fs.unlinkSync(file + suffix);
        fs.linkSync(target, file + suffix);
        run(file, 'assert.throws(() => create(file), { code: "EEXIST" });');
        assert.equal(fs.statSync(target).nlink, 2);
    }
});

test("only one concurrent restart can replace an orphan", async t => {
    const file = fixture(t);
    crash(file);
    const children = Array.from({ length: 6 }, () => spawn(process.execPath, ["-e", `
        process.on("message", () => {
            try {
                require(process.argv[1])(process.argv[2]);
                process.send("owner");
            } catch (error) {
                process.send(error.code);
            }
        });
    `, require.resolve(".."), file], { stdio: ["ignore", "ignore", "inherit", "ipc"], timeout: 10000 }));
    const exits = children.map(child => once(child, "exit"));
    try {
        const results = await Promise.all(children.map(child => {
            const response = Promise.race([
                once(child, "message").then(([message]) => message),
                once(child, "exit").then(() => "early exit")
            ]);
            child.send("start");
            return response;
        }));
        assert.equal(results.filter(result => result === "EEXIST").length, children.length - 1);
        const owner = children[results.indexOf("owner")];
        assert.ok(owner);
        assert.equal(fs.readFileSync(file, "utf8"), owner.pid + os.EOL);
    } finally {
        for (const child of children) {
            if (child.connected) {
                child.disconnect();
            }
        }
        await Promise.all(exits);
    }
    assert.equal(fs.existsSync(file), false);
});

test("workers and missing paths skip locking", t => {
    const file = fixture(t);
    run(file, `
        create();
        create("");
        create(42);
        require("node:cluster").isPrimary = false;
        create(file);
        assert.equal(fs.existsSync(file + ".lock"), false);
    `);
});

test("a failed startup can release and retry without leaking exit listeners", t => {
    const file = fixture(t);
    run(file, `
        const count = process.listenerCount("exit");
        const release = create(file);
        release();
        assert.equal(process.listenerCount("exit"), count);
        assert.equal(fs.existsSync(file), false);
        const retry = create(file);
        release();
        assert.throws(() => create(file), { code: "EEXIST" });
        retry();
        assert.equal(process.listenerCount("exit"), count);
    `);
});
