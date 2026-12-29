/** Shallow stub for `expo-image-picker` under `node --test`. */

let library = { canceled: true, assets: [] };

/** What the photo library answers from here on. */
export const setPickedPhotos = (assets) => {
  library = assets.length === 0 ? { canceled: true, assets: [] } : { canceled: false, assets };
};

export const requestCameraPermissionsAsync = async () => ({ granted: true });
export const launchCameraAsync = async () => ({ canceled: true, assets: [] });
export const launchImageLibraryAsync = async () => library;
