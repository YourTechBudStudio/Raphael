# Raphael mobile

From the repository root:

```sh
pnpm install
pnpm --filter @raphael/mobile start
```

To build, install, and run the development app:

```sh
pnpm --filter @raphael/mobile ios
pnpm --filter @raphael/mobile android
pnpm --filter @raphael/mobile dev:android
```

`dev:android` is `android` on a new emulator that stops when the command does. It needs the `android-emulator` command, which is on the Linux development server.
