# mkpidfile

Copyright (c) 2017 Michael Welter <michael@yammm.com>

## About

Helper module for creating, locking, writing and closing proper pidfiles.
I use for [monit](https://mmonit.com/wiki/Monit/FAQ#pidfile) based monitoring
of my Node servers.

## Usage

```javascript
require("mkpidfile")("/run/myapp/myapp.pid");
```

Version 2 replaces exclusive file creation with a native lock. A successful
claim returns an idempotent release function. If startup fails, call it after
stopping any partial work and before retrying. Otherwise leave the lock held
until exit. Skipped calls return undefined.

Call once in the primary process before starting work. Cluster workers and
calls without a nonempty string skip creation. A competing call throws
`EEXIST`. Other lock or filesystem failures propagate to the caller.

## Runtime requirements

Use a trusted, service-owned directory on a local Linux or macOS filesystem
with working advisory `flock` locks. Reserve all three names for one service.

- `myapp.pid` contains the decimal PID and newline for monitoring.
- `myapp.pid.lock` is an empty private file. Never remove or replace it
  while an instance might run. Its presence alone does not indicate ownership.
- `myapp.pid.lock.tmp` stages the PID for an atomic rename.

The service needs ordinary directory access to create, read, rename and
remove its files. It needs no process inspection, signals, child processes
or elevated privileges. The PID file uses mode 0644 subject to umask.
The lock uses 0600. Two descriptors stay open for the life of the claim.
Keep other writers out of this directory. Do not share paths across services,
use network filesystems or pass the lock descriptor to child processes.

The kernel releases the lock when the last descriptor closes, including
after a crash or SIGKILL. The next owner replaces a leftover numeric or
empty PID file without probing the PID, which may already have been reused.
An interrupted staging file is recovered the same way. Unexpected contents,
links and foreign-owned files block startup for manual inspection. On normal
exit the owner removes its unchanged PID file before releasing the lock.
A monitor can still see a stale PID between a crash and a restart.

## Build and upgrade

This version requires Node.js 18+ and a native Node-API addon. A normal
`npm install` with build scripts enabled uses node-gyp, Python, make and a C
compiler. For a source checkout run `npm run build` before `npm test`.
With install scripts disabled, explicitly build this package in a trusted
build environment for the target OS, architecture and libc. Include
`build/Release/mkpidfile_lock.node` in the runtime image. The runtime needs
permission to load that addon. No runtime compiler is required. Missing
or incompatible bindings fail startup when a PID path is requested.

**Stop all old instances and automatic restarts before upgrading or rolling
back.** Verify the service is stopped and the three paths are reserved.
Earlier versions do not participate in this lock. A live legacy PID file
can be replaced by a new owner. Never mix locking protocols.

## Debugging

NODE_DEBUG=mkpidfile
