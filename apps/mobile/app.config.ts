/**
 * `app.json`, with the development identity while `expo start` looks for an app to open.
 *
 * Expo otherwise reads the identifier from the native projects, where it finds the release one, and
 * `start` only ever opens a development build. The `start` script sets the switch, which also makes
 * Expo take the identifier from here. Prebuild and builds do not set it, so they see `app.json`
 * unchanged and `dev-variant` goes on deciding what each build type is called.
 */

import type { ConfigContext, ExpoConfig } from 'expo/config';

import { DEV_ID_SUFFIX } from './plugins/dev-variant.ts';

export default ({ config }: ConfigContext): Partial<ExpoConfig> => {
  if (process.env['EXPO_RUN_PREFER_APP_CONFIG_ID'] !== '1') return config;

  const { ios, android } = config;

  if (ios?.bundleIdentifier === undefined || android?.package === undefined) {
    throw new Error('app.config: app.json must set ios.bundleIdentifier and android.package');
  }

  return {
    ...config,
    ios: { ...ios, bundleIdentifier: `${ios.bundleIdentifier}${DEV_ID_SUFFIX}` },
    android: { ...android, package: `${android.package}${DEV_ID_SUFFIX}` },
  };
};
