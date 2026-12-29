/**
 * Answers for the editor's page, so a whole screen can be driven: it says it is ready, and hands over
 * the document whenever the screen asks for a copy. Whether a real page would is `editor-runtime`'s.
 */

import { webViews } from './stubs/react-native-webview.mjs';

const received = (script) => {
  let raw;

  new Function('window', script)({
    __raphaelEditor: {
      receive: (value) => {
        raw = value;
      },
    },
  });

  return JSON.parse(raw);
};

/** Call after each settle; safe to repeat. `text` is what the body holds. */
export const answerEditors = (stamp, document) => {
  for (const view of webViews) {
    if (!view.mounted) continue;
    const say = (message) => {
      view.props.onMessage({ nativeEvent: { data: JSON.stringify(message) } });
    };

    if (view.live !== true) {
      view.live = true;
      say({ type: 'ready', ...stamp });
    }
    for (const script of view.injected.splice(0)) {
      const message = received(script);

      if (message.type === 'init') {
        view.sessionId = message.sessionId;
        say({ type: 'initialized', sessionId: message.sessionId });
      } else if (message.type === 'requestSnapshot') {
        say({
          type: 'snapshot',
          sessionId: message.sessionId,
          editSeq: 0,
          document,
          reason: 'requested',
          requestId: message.requestId,
        });
      }
    }
  }
};

export const mountedEditors = () => webViews.filter((view) => view.mounted);
