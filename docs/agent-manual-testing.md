# Agent manual testing

Use this to check a mobile change in the running app, driving it with `agent-device`. Test Android on the Linux server and iOS on a Mac. Run everything from the worktree root.

## 1. Start a temporary backend

Always test against this backend, because the other Raphael servers hold real notes. Replace `a1b2` with your own suffix throughout.

```sh
mkdir /tmp/raphael-test-a1b2
cp data/.env /tmp/raphael-test-a1b2/
printf 'database:\n  path: ./raphael.sqlite\n' > /tmp/raphael-test-a1b2/raphael.yaml
isagi commands spawn test-backend-a1b2 --json --config '{
  "command": "pnpm build:libs && node apps/cli/src/main.ts server serve --config /tmp/raphael-test-a1b2/raphael.yaml --port $BACKEND_PORT",
  "ports": [{ "envVar": "BACKEND_PORT" }],
  "lifecycle": { "deactivate": { "stop": false } }
}'
isagi commands logs test-backend-a1b2 --json
```

It is ready once the log shows `Raphael is running at`. Keep this minimal config rather than copying `data/raphael.yaml`, which may point at a real database or storage bucket.

## 2. Start the app

```sh
isagi commands list --json
isagi commands run "mobile android" --json   # "mobile ios" on a Mac
isagi commands logs "mobile android" --tail 2000 --json
```

This starts a device, installs the development build, and runs Metro. The app is ready to drive once `Bundled` appears in the log, which also names the device. If the list shows the command already running, it belongs to the user, so ask before using or restarting it.

## 3. Connect

Use the key from the copied `.env` and the backend port from `isagi commands list --json`. The Android emulator reaches the backend at `http://10.0.2.2:<port>`, and the iOS simulator at `http://localhost:<port>`. If the app is still connected to an earlier test backend, change the server in the app.

Emulator rendering is slower than a real phone, so report animation smoothness as unverified.

## 4. Clean up

Stop only what you started. Stopping the app command also stops the Android emulator. On a Mac, shut down the simulator yourself if it was not already open.

```sh
isagi commands stop "mobile android" --json
isagi commands stop test-backend-a1b2 --json
rm -r /tmp/raphael-test-a1b2
```
