/**
 * Temporary: files mock for story #24. Home and a project's page with notes and files in one grid, the
 * create button that opens out, adding several files at once, and selecting cards to move or archive.
 * Invented data throughout.
 */

import { Ellipsis } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { BackHandler, ScrollView, Text, View } from 'react-native';

import {
  gutter,
  IconButton,
  NodeMark,
  PressableFeedback,
  projectInk,
  Screen,
  ScenePage,
  SectionHeading,
  Snackbar,
  type ListRowParent,
} from '../../../../ui';
import { Campsite } from '../../../collections';
import { goBack, HomeTopBar, LocationTopBar } from '../../../navigation';
import { NoteCard } from '../../../resources';
import { AddFilesPage } from './AddFilesPage';
import { CreateFab } from './CreateFab';
import { FileCard } from './FileCard';
import { clashesIn, takenIn } from './mock-clashes.ts';
import type { MockFile } from './mock-files.ts';
import {
  everyPlace,
  keyOf,
  placeById,
  placeIdOf,
  useMockHome,
  type Contents,
  type HomeItem,
} from './mock-home.ts';
import { MockControls } from './MockControls';
import { NameTakenSheet } from './NameTakenSheet';
import { PlaceSheet } from './PlaceSheet';
import { SelectionBar, SelectionMark, type SelectionState } from './Selection';

type Page = 'home' | 'project';

const CONTENTS = [
  { key: 'mixed', label: 'Settled' },
  { key: 'uploading', label: 'Uploading' },
  { key: 'problems', label: 'Problems' },
] as const;
const PROJECT_ID = 7;
const NOWHERE = () => {};

const counted = (count: number, noun: string) =>
  `${String(count)} ${noun}${count === 1 ? '' : 's'}`;
/** Only what the server holds can be moved or archived there. */
const isSettled = (item: HomeItem) => item.kind === 'note' || item.file.state === 'saved';

export function HomeFilesMock() {
  const [page, setPage] = useState<Page>('home');
  const [contents, setContents] = useState<Contents>('mixed');

  return (
    <View className="flex-1 bg-canvas">
      <MockPages key={contents} contents={contents} onPage={setPage} page={page} />
      <MockControls
        corner="left"
        groups={[
          {
            title: 'Files',
            options: CONTENTS,
            value: contents,
            onChange: (key) => {
              setContents(key as Contents);
            },
          },
        ]}
      />
    </View>
  );
}

function MockPages({
  page,
  onPage,
  contents,
}: {
  page: Page;
  onPage: (page: Page) => void;
  contents: Contents;
}) {
  const home = useMockHome(contents);
  const [adding, setAdding] = useState(false);
  // Kept while its sheet slides away.
  const [late, setLate] = useState<{ file: MockFile; placeId: number } | null>(null);
  const [settling, setSettling] = useState(false);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [moving, setMoving] = useState(false);
  // Unselecting the last one ends it, so there is never an empty selection to act on.
  const selecting = chosen.size > 0;
  const clear = () => {
    setChosen(new Set());
  };
  const toggle = (item: HomeItem) => {
    setChosen((now) => {
      const next = new Set(now);
      if (!next.delete(keyOf(item))) next.add(keyOf(item));

      return next;
    });
  };

  useEffect(() => {
    if (!selecting) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setChosen(new Set());

      return true;
    });

    return () => {
      subscription.remove();
    };
  }, [selecting]);

  const inProject = page === 'project';
  const project = placeById(PROJECT_ID);
  const tones = projectInk(PROJECT_ID);
  const shown = home.items.filter((item) => !inProject || placeIdOf(item) === PROJECT_ID);
  const chosenPlaces = new Set(
    home.items.filter((item) => chosen.has(keyOf(item))).map((item) => placeIdOf(item)),
  );
  const sharedPlace = chosenPlaces.size === 1 ? ([...chosenPlaces][0] ?? null) : null;

  const archiveChosen = () => {
    home.remove(chosen);
    home.say(`Archived ${counted(chosen.size, 'item')}.`);
    clear();
  };
  const stateOf = (item: HomeItem): SelectionState =>
    chosen.has(keyOf(item)) ? 'chosen' : selecting && !isSettled(item) ? 'barred' : 'plain';
  const selectionBar = selecting ? (
    <SelectionBar
      count={chosen.size}
      onClear={clear}
      onArchive={archiveChosen}
      onMove={() => {
        setMoving(true);
      }}
    />
  ) : null;

  const draw = (item: HomeItem) => {
    const place = placeById(placeIdOf(item));
    const press = {
      onLongPress: isSettled(item)
        ? () => {
            toggle(item);
          }
        : undefined,
      selected: selecting ? chosen.has(keyOf(item)) : undefined,
    };
    const at = inProject || place === undefined ? undefined : { id: place.id, title: place.title };

    if (item.kind === 'note') {
      return (
        <NoteCard
          {...press}
          attachments={item.attachments}
          location={
            at === undefined || place === undefined ? undefined : { ...at, type: place.type }
          }
          note={item.note}
          onOpen={() => {
            if (selecting) toggle(item);
            else home.say('Mock: the note opens here.');
          }}
        />
      );
    }

    const parent: ListRowParent | undefined =
      at === undefined || place === undefined ? undefined : { ...at, kind: place.type };

    return (
      <FileCard
        {...press}
        file={item.file}
        onOpen={() => {
          if (selecting) toggle(item);
          else if (item.file.state === 'taken') {
            setLate({ file: item.file, placeId: item.parentId });
            setSettling(true);
          } else home.open(item.file);
        }}
        onRemove={() => {
          home.remove(new Set([keyOf(item)]));
        }}
        onRetry={() => {
          home.retry(item.file);
        }}
        opening={home.openingId === item.file.id}
        parent={parent}
      />
    );
  };

  const grid = (
    <View className="gap-3">
      <SectionHeading>Notes and files</SectionHeading>
      <View className="flex-row gap-4">
        {dealt(shown).map((column, index) => (
          <View className="flex-1 gap-4" key={index === 0 ? 'left' : 'right'}>
            {column.map((item) => (
              <SelectionMark key={keyOf(item)} state={stateOf(item)}>
                {draw(item)}
              </SelectionMark>
            ))}
          </View>
        ))}
      </View>
    </View>
  );

  return (
    <View className="flex-1">
      {inProject ? (
        <ScenePage
          header={(scrolledTitle) =>
            selectionBar ?? (
              <LocationTopBar
                onBack={() => {
                  onPage('home');
                }}
                onOpenBrowse={NOWHERE}
                onSearch={NOWHERE}
                parent={{ kind: 'area', id: 3 }}
                path={['Home life']}
                title={scrolledTitle}
                trailing={<IconButton icon={Ellipsis} label="More" onPress={NOWHERE} />}
              />
            )
          }
          scene={{ art: <Campsite clear tones={tones} />, ground: tones.mid }}
          title={project?.title ?? ''}
        >
          {grid}
        </ScenePage>
      ) : (
        <Screen
          header={
            selectionBar ?? <HomeTopBar onBrowse={NOWHERE} onSearch={NOWHERE} onSettings={goBack} />
          }
        >
          <View className="gap-7">
            <View className="gap-3">
              <SectionHeading>Active projects</SectionHeading>
              <ScrollView
                contentContainerStyle={{ gap: 8, paddingHorizontal: gutter - 4 }}
                horizontal
                showsHorizontalScrollIndicator={false}
                style={{ marginHorizontal: -gutter }}
              >
                {everyPlace()
                  .filter((place) => place.type === 'project')
                  .map((place) => (
                    <PressableFeedback
                      accessibilityLabel={place.title}
                      className="items-center gap-2 rounded-[20px] py-1"
                      key={place.id}
                      onPress={() => {
                        if (place.id === PROJECT_ID) onPage('project');
                      }}
                      style={{ width: 104 }}
                      treatment="icon"
                    >
                      <NodeMark id={place.id} kind="project" size={96} />
                      <Text
                        className="text-center font-body-semibold text-[14px] leading-[18px] text-ink"
                        numberOfLines={2}
                      >
                        {place.title}
                      </Text>
                    </PressableFeedback>
                  ))}
              </ScrollView>
            </View>
            {grid}
          </View>
        </Screen>
      )}

      {selecting ? null : (
        <CreateFab
          onCreate={(kind) => {
            if (kind === 'file') setAdding(true);
            else home.say(`Mock: a new ${kind} starts here.`);
          }}
        />
      )}
      <PlaceSheet
        onChoose={(placeId) => {
          setMoving(false);
          if (placeId === sharedPlace) return;
          home.move(chosen, placeId);
          home.say(`Moved ${counted(chosen.size, 'item')} to ${placeById(placeId)?.title ?? ''}.`);
          clear();
        }}
        onClose={() => {
          setMoving(false);
        }}
        placeId={sharedPlace}
        subtitle={`${counted(chosen.size, 'item')}. Tap a place to move ${chosen.size === 1 ? 'it' : 'them'} there.`}
        title="Move to"
        visible={moving}
      />
      <Snackbar
        message={home.message}
        onHidden={() => {
          home.say(null);
        }}
      />
      <AddFilesPage
        items={home.items}
        onAdd={home.add}
        onDone={(count, placeId) => {
          setAdding(false);
          if (count === 0) return;
          home.say(`Adding ${counted(count, 'file')} to ${placeById(placeId)?.title ?? ''}.`);
        }}
        onClose={() => {
          setAdding(false);
        }}
        startIn={inProject ? PROJECT_ID : null}
        visible={adding}
      />
      <NameTakenSheet
        clashes={late === null ? [] : clashesIn([late.file], home.items, late.placeId)}
        onClose={() => {
          setSettling(false);
        }}
        onDone={(files, replaced) => {
          setSettling(false);
          if (late === null) return;
          if (files.length === 0) home.remove(new Set([`file-${late.file.id}`]));
          else home.add(files, late.placeId, replaced);
        }}
        subtitle={`Something in ${placeById(late?.placeId ?? null)?.title ?? ''} took it while this file was uploading.`}
        taken={late === null ? new Set() : takenIn(home.items, late.placeId)}
        visible={settling}
      />
    </View>
  );
}

/** Each card joins the shorter column, as the real grid deals them. */
const dealt = (items: readonly HomeItem[]): readonly [readonly HomeItem[], readonly HomeItem[]] => {
  const columns: [HomeItem[], HomeItem[]] = [[], []];
  const heights = [0, 0];

  for (const item of items) {
    const side = (heights[0] ?? 0) <= (heights[1] ?? 0) ? 0 : 1;

    columns[side].push(item);
    heights[side] =
      (heights[side] ?? 0) + (item.kind === 'file' && item.file.photo !== undefined ? 0.85 : 0.95);
  }

  return columns;
};
