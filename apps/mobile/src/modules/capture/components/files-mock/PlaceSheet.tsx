/** Temporary: files mock for story #24. The app's own tree of places. Tapping one chooses it. */

import { useState } from 'react';

import { Sheet, SheetBody, SheetHeader } from '../../../../ui';
import { SelectableTree } from '../../../browse';
import { placeById, PLACES } from './mock-home.ts';

export function PlaceSheet({
  visible,
  title,
  subtitle,
  placeId,
  onChoose,
  onClose,
}: {
  visible: boolean;
  title: string;
  subtitle: string;
  /** Checked in the tree. Null when there is no one answer. */
  placeId: number | null;
  onChoose: (placeId: number) => void;
  onClose: () => void;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set([3, 5]));
  const place = placeById(placeId);

  return (
    <Sheet className="gap-4 px-5" label="the place sheet" onClose={onClose} visible={visible}>
      <SheetHeader onClose={onClose} subtitle={subtitle} title={title} />
      <SheetBody>
        <SelectableTree
          expandedIds={expanded}
          forceExpanded={false}
          nodes={PLACES}
          onSelect={(node) => {
            onChoose(node.id);
          }}
          onToggle={(id) => {
            setExpanded((current) => {
              const next = new Set(current);
              if (!next.delete(id)) next.add(id);

              return next;
            });
          }}
          selected={place === undefined ? null : { type: place.type, id: place.id }}
        />
      </SheetBody>
    </Sheet>
  );
}
