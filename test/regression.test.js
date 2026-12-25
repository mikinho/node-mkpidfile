"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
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
