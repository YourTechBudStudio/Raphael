import { useState } from 'react';

import { ScenePage, SearchField, useBackPress } from '../../../ui';
import { violet } from '../../../ui/illustration';
import type { HierarchyNode } from '../../collections';
import { BackTopBar } from '../../navigation';
import { Overlook } from '../components/Overlook';
import { TreeRows } from '../components/TreeRows';

const nothing = () => undefined;

export interface BrowseMockProps {
  roots: readonly HierarchyNode[];
  onBack: () => void;
  onInbox: () => void;
}

/** Temporary, for the Inbox mock: Browse's tree with Inbox pinned first. Only Inbox opens. */
export function BrowseMock({ roots, onBack, onInbox }: BrowseMockProps) {
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());

  useBackPress(true, onBack);

  return (
    <ScenePage
      header={(scrolledTitle) => (
        <BackTopBar onBack={onBack} onSearch={nothing} title={scrolledTitle} />
      )}
      scene={{ art: <Overlook />, ground: violet.mid }}
      title="Browse"
    >
      <SearchField
        accessibilityLabel="Filter areas and projects"
        onChangeText={nothing}
        onClear={nothing}
        placeholder="Find an area or project"
        value=""
      />
      <TreeRows
        expandedIds={expanded}
        forceExpanded={false}
        nodes={roots}
        onSelect={(node) => {
          if (node.systemRole === 'inbox') onInbox();
        }}
        onToggle={(id) => {
          setExpanded((now) => {
            const next = new Set(now);
            if (!next.delete(id)) next.add(id);

            return next;
          });
        }}
        stateFor={(node) => ({
          selected: false,
          label: node.title,
        })}
      />
    </ScenePage>
  );
}
