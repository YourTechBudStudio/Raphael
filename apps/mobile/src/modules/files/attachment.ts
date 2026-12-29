/** One of a note's files as its rows show it, on the server or still on this phone. */
export type AttachmentItem =
  | {
      readonly kind: 'server';
      readonly key: string;
      readonly fileNodeId: number;
      readonly fileName: string;
      readonly mediaType: string;
      readonly sizeBytes: number;
      readonly opening: boolean;
    }
  | {
      readonly kind: 'pending';
      readonly key: string;
      readonly fileId: string;
      readonly stagingKey: string;
      readonly fileName: string;
      readonly mediaType: string;
      readonly sizeBytes: number;
      readonly state: 'staged' | 'uploading' | 'saving' | 'failed' | 'refused';
      /** 0..1 while `state === 'uploading'`, null otherwise. */
      readonly progress: number | null;
      readonly error: string | null;
      readonly canRetry: boolean;
      readonly canRemove: boolean;
      /** Offers Keep both, Replace and Skip after a late clash. */
      readonly nameTaken: boolean;
      readonly opening: boolean;
    };
