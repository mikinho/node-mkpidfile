# mkpidfile

Copyright (c) 2017 Michael Welter <michael@yammm.com>

## About

Helper module for creating, locking, writing and closing proper pidfiles.
I use for [monit](https://mmonit.com/wiki/Monit/FAQ#pidfile) based monitoring
of my Node servers.

The primary process creates the PID file exclusively in a trusted directory
on a local filesystem. If the path already exists, the call throws with
code `EEXIST` and leaves the file alone. This also applies to repeat calls
in the same process. Cluster workers skip creation.

On normal exit the process checks that the path and PID still belong to
it before removing the file. Keep other writers from changing the directory
during cleanup. This is an exclusive file claim, not an OS advisory lock.

A crash or `SIGKILL` can leave a stale file. Stop automatic restarts, verify
that no instance still owns the file, then remove the stale file before
restarting. Do not remove it solely because a startup attempt failed.

## Install

    $ npm install --save mkpidfile

## Usage

```javascript

// Setup signal handlers so process exit event can be triggered
[ "SIGINT", "SIGTERM" ].forEach(signal => process.on(signal, process.exit));

require("mkpidfile")("/var/run/example.pid");
```

## Debugging

NODE_DEBUG=mkpidfile