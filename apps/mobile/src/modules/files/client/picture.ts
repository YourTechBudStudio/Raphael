/**
 * The picture a file is shown by: the server's small preview, or the copy on this phone until it has
 * uploaded.
 */

import { useCallback, useRef, useState } from 'react';

import { stagingDirectory } from '../../../infrastructure/files';
import { fileTypeOf } from '../file-type.ts';
import { useFilePreview } from './previews';

export interface PictureSource {
  readonly mediaType: string;
  /** Its ID on the server, once it has one. */
  readonly fileNodeId?: number | null | undefined;
  /** Its copy on this phone, until it has uploaded. */
  readonly stagingKey?: string | null | undefined;
  /** Where the picker left it, before it is copied. */
  readonly pickedUri?: string | null | undefined;
}

export interface FilePicture {
  readonly uri: string | null;
  /** The picture could not be drawn: the type's icon takes its place. */
  readonly onError: () => void;
}

/**
 * Mount it for one file and keep it mounted when that file lands. The phone's copy is deleted then, so
 * the last picture is held until the server's preview is here rather than blinking to an icon.
 */
export const useFilePicture = ({
  mediaType,
  fileNodeId = null,
  stagingKey = null,
  pickedUri = null,
}: PictureSource): FilePicture => {
  const preview = useFilePreview(fileNodeId, mediaType);
  const held = useRef<string | null>(null);
  const [broken, setBroken] = useState<string | null>(null);

  if (fileTypeOf(mediaType) === 'photo') {
    held.current =
      preview ??
      (stagingKey === null
        ? (pickedUri ?? held.current)
        : stagingDirectory.resolveStagingUri(stagingKey));
  } else {
    held.current = null;
  }

  const uri = held.current;
  const onError = useCallback(() => {
    setBroken(uri);
  }, [uri]);

  return { uri: uri === broken ? null : uri, onError };
};
