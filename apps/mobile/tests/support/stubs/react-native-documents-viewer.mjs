/** Shallow stub for `@react-native-documents/viewer` under `node --test`. */

export let viewDocumentHandler = async () => undefined;

export const setViewDocumentHandler = (handler) => {
  viewDocumentHandler = handler;
};

export const resetViewDocumentHandler = () => {
  viewDocumentHandler = async () => undefined;
};

export const viewDocument = (options) => viewDocumentHandler(options);
