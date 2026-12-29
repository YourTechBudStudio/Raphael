/** What the notes and files grid draws, whether or not the server has it yet. */

import type { FileSummaryItem, NoteSummaryItem } from './client/summary';
import type { FileCardState } from './components/FileCard';

interface FileFacts {
  readonly key: string;
  readonly parentId: number;
  readonly fileName: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
}

/** One card. `key` stays the same when a pending file lands, so its card is not drawn anew. */
export type ResourceCell =
  | {
      readonly kind: 'note';
      readonly key: string;
      readonly parentId: number;
      readonly note: NoteSummaryItem;
      /** This phone still has changes to it to send. */
      readonly unsent: boolean;
    }
  /** On the server. `file` is null until a list has answered with it, so nothing can act on it yet. */
  | (FileFacts & {
      readonly kind: 'file';
      readonly id: number;
      readonly title: string;
      readonly file: FileSummaryItem | null;
    })
  | (FileFacts & {
      readonly kind: 'pending';
      readonly id: string;
      readonly stagingKey: string;
      readonly state: FileCardState;
      readonly canRemove: boolean;
    });

/** Only what the server is known to hold, with nothing still to be sent to it, can be moved or archived. */
export const isSelectable = (cell: ResourceCell): boolean =>
  (cell.kind === 'note' && !cell.unsent) || (cell.kind === 'file' && cell.file !== null);
