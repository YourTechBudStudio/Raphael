import { View } from 'react-native';

import type { MarkKind } from '../../../ui';
import { Screen, ScenePage, Snackbar } from '../../../ui';
import { periwinkle } from '../../../ui/illustration';
import { TOP_LEVEL } from '../../collections/hierarchy';
import { NameTakenSheet } from '../../files';
import { goBack, openCapture, openEditor, BackTopBar, useSheetsStore } from '../../navigation';
import { discardUnsent, saveDraft, titleFor, useUnfinished, type UnsentRow } from '../../unsent';
import { useDestinationName } from '../client/destinations.ts';
import { useFilesToFix } from '../client/unfinished-files.ts';
import type { UnfinishedStanding } from '../copy.ts';
import { SafeHarbor } from './SafeHarbor';
import { UnfinishedFiles } from './UnfinishedFiles';
import { UnfinishedEmpty, UnfinishedList, type UnfinishedItem } from './UnfinishedList';

const standingOf = (row: UnsentRow): UnfinishedStanding => {
  if (row.cancel === 'edit') return 'stopping';
  if (row.failed) return 'stopped';
  // Handed over with its files. One without files is only ever waiting to be sent again.
  if (
    row.jobId !== null ||
    (row.status === 'pending' && row.op === 'create' && row.error === null)
  ) {
    return 'uploading';
  }
  if (row.status === 'pending') return 'waiting';

  return row.status;
};

const markOf = (row: UnsentRow): MarkKind => (row.nodeType === 'resource' ? 'note' : row.nodeType);

/** A mark needs a number to pick its tilt; a draft has no server id yet, so one comes from its own. */
const markIdOf = (row: UnsentRow): number =>
  row.nodeId ?? [...row.id].reduce((sum, char) => sum + char.charCodeAt(0), 0);

/**
 * Unfinished: writing that has not reached the server and needs the person, or is stuck. Rows that
 * are syncing normally are not here. Opening a row is how to resolve it.
 */
export function UnfinishedScreen() {
  const rows = useUnfinished();
  const toFix = useFilesToFix();
  const nameOf = useDestinationName();
  const openContainerDraft = useSheetsStore((state) => state.openContainerDraft);

  const placeOf = (row: UnsentRow): string | undefined => {
    if (row.destination === null) return undefined;
    if ('root' in row.destination) return TOP_LEVEL;

    return nameOf(row.destination).leaf ?? undefined;
  };

  const items = rows.map((row): UnfinishedItem => ({
    key: row.id,
    mark: { kind: markOf(row), id: markIdOf(row) },
    title: titleFor(row) ?? 'Untitled',
    standing: standingOf(row),
    detail: row.status === 'refused' ? (row.error ?? undefined) : placeOf(row),
  }));

  return (
    <View className="flex-1">
      {items.length === 0 && toFix.files.length === 0 ? (
        <Screen
          backdrop={<SafeHarbor />}
          contentContainerStyle={{ flexGrow: 1 }}
          header={<BackTopBar onBack={goBack} />}
        >
          <UnfinishedEmpty />
        </Screen>
      ) : (
        <ScenePage
          header={(scrolledTitle) => <BackTopBar onBack={goBack} title={scrolledTitle} />}
          scene={{ art: <SafeHarbor fit="slot" />, ground: periwinkle.mid }}
          title="Unfinished"
        >
          <View className="gap-6">
            <UnfinishedList
              items={items}
              onDiscard={(item) => {
                void discardUnsent(item.key);
              }}
              onOpen={(item) => {
                const row = rows.find((candidate) => candidate.id === item.key);

                if (row === undefined) return;
                if (row.op === 'edit' && row.nodeId !== null) openEditor(row.nodeId);
                else if (row.nodeType === 'resource') openCapture(row.id);
                else openContainerDraft(row.nodeType, row.id);
              }}
              onRetry={(item) => {
                void saveDraft(item.key);
              }}
            />
            <UnfinishedFiles toFix={toFix} />
          </View>
        </ScenePage>
      )}
      <NameTakenSheet {...toFix.names} />
      <Snackbar {...toFix.notice} />
    </View>
  );
}
