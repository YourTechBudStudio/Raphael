/** Shallow stub for `expo-image-picker` under `node --test`. */

export const requestCameraPermissionsAsync = async () => ({ granted: true });
export const launchCameraAsync = async () => ({ canceled: true, assets: [] });
export const launchImageLibraryAsync = async () => ({ canceled: true, assets: [] });
