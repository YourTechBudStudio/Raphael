/**
 * The router, recording rather than navigating.
 *
 * Route helpers are product code and are tested through what they ask the router for. Nothing here
 * renders a route.
 */

export const navigations = [];

export const resetNavigations = () => {
  navigations.length = 0;
  params = {};
  pathname = '/';
};

const record = (method) => (target) => {
  navigations.push({ method, target });
};

export const router = {
  push: record('push'),
  replace: record('replace'),
  back: record('back'),
  dismissTo: record('dismissTo'),
  dismissAll: record('dismissAll'),
  canGoBack: () => false,
  canDismiss: () => false,
};

let params = {};

/** What the route being rendered was opened with. Reset with `resetNavigations`. */
export const setLocalSearchParams = (next) => {
  params = next;
};

let pathname = '/';

/** Which screen is in front, for what lives above the screens. Reset with `resetNavigations`. */
export const setPathname = (next) => {
  pathname = next;
};

export const usePathname = () => pathname;

export const useLocalSearchParams = () => params;
export const useGlobalSearchParams = () => params;

/** Whatever a test renders is the screen in front. */
export const useIsFocused = () => true;

/** Nothing underneath, which is what a test that mounts one screen has. */
const navigation = { getState: () => ({ index: 0, routes: [{ name: 'index' }] }) };
export const useNavigation = () => navigation;
