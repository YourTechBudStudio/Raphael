import { Plus } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Pressable, Text, useWindowDimensions, View } from 'react-native';
import {
  Easing,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { ContainerType } from '../../../infrastructure/api/contracts';
import {
  AnimatedSurface,
  colors,
  createShadow,
  gutter,
  KindGlyph,
  PressableFeedback,
  Snackbar,
  SNACKBAR_IN_MS,
  SNACKBAR_OUT_MS,
  useBackPress,
  useSnackbarLift,
} from '../../../ui';
import {
  ancestorsOf,
  inboxOf,
  useContainerArchived,
  useHierarchy,
} from '../../collections/hierarchy';
import { UNAVAILABLE_WHILE_ARCHIVED_HINT } from '../../lifecycle';
import { usePlace, useSheetsStore } from '../../navigation';
import { useNotice } from '../../unsent';
import { useNewNote } from '../client/new-note.ts';
import { FilesGlyph } from './FilesGlyph';

type CreateKind = 'note' | 'files' | 'project' | 'area';

const SIZE = 60;
const ITEM_HEIGHT = 54;
const OPEN_MS = 200;
const CLOSE_MS = 130;
const STEP_MS = 28;
const SHOW_MS = 180;
/** Top to bottom; what is made most is last, by the thumb. */
const KINDS: readonly CreateKind[] = ['area', 'project', 'files', 'note'];
const WORDS: Record<CreateKind, string> = {
  note: 'Note',
  files: 'Files',
  project: 'Project',
  area: 'Area',
};
const LABELS: Record<CreateKind, string> = {
  note: 'New note',
  files: 'Add files',
  project: 'New project',
  area: 'New area',
};

/** Runs a value to where it belongs, or puts it there under reduced motion. */
const useGlide = (to: number, duration: number, delay = 0) => {
  const reducedMotion = useReducedMotion();
  const value = useSharedValue(to);

  useEffect(() => {
    const run = withTiming(to, {
      duration: reducedMotion ? 0 : duration,
      easing: Easing.out(Easing.cubic),
    });

    value.value = delay === 0 || reducedMotion ? run : withDelay(delay, run);
  }, [delay, duration, reducedMotion, to, value]);

  return value;
};

/**
 * Everything that makes something, behind one button that does not move: it opens into an area, a
 * project, files and a note, in rising order of how often they are made, so a note is the filled one,
 * nearest the thumb.
 *
 * It is mounted once, above the screens. A page slides in beneath it and the button stays where it
 * was. It fades out away from the screens that list things - the composer, Settings - and while cards
 * are being selected. The one line said after something was saved is shown here too, wherever that
 * leaves someone.
 *
 * Whatever is started here starts out in the place on screen: a note or files in this area or project,
 * an area or a project in this area, or in the area this project lives in. It can be changed before
 * saving.
 */
export function CreateDock() {
  const { screen, container: here } = usePlace();
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const tree = useHierarchy();
  const standing = useContainerArchived(here);
  // Only its own page shows that it is archived. Browse opened from it is still for everything, so
  // there it is no starting place, and nothing is unavailable.
  const archived = standing === true && screen === 'container';
  const container = standing === true ? null : here;
  const newNote = useNewNote();
  const notice = useNotice();
  const lift = useSnackbarLift();
  const openNewContainer = useSheetsStore((state) => state.openNewContainer);
  const openAddFiles = useSheetsStore((state) => state.openAddFiles);
  const selecting = useSheetsStore((state) => state.selecting);
  const [asked, setAsked] = useState(false);

  const onScreen = screen !== 'other';
  const visible = onScreen && !selecting;
  const open = asked && visible && !archived;
  const shown = useGlide(visible ? 1 : 0, SHOW_MS);
  const raised = useGlide(lift, lift > 0 ? SNACKBAR_IN_MS : SNACKBAR_OUT_MS);
  const opened = useGlide(open ? 1 : 0, open ? OPEN_MS : CLOSE_MS);
  const close = () => {
    setAsked(false);
  };

  useBackPress(open, close);
  // It does not come back open with the page it was opened on.
  useEffect(() => {
    if (!visible) setAsked(false);
  }, [visible]);

  // Only a current reading may resolve a project's parent area without asking.
  const area =
    container === null || tree.isStale
      ? undefined
      : ancestorsOf(tree.hierarchy, container.id).findLast((step) => step.type === 'area');
  // Inbox cannot hold sub-areas, so starting a new area from Inbox (or a project in Inbox) targets Top level.
  const inboxId = inboxOf(tree.hierarchy)?.id;
  const areaForNewArea = area?.systemRole === 'inbox' ? undefined : area;
  // Pass the route's container unless it is known to be archived, so a slow Get never drops context to Inbox.
  const startIn = container;
  // On an area page the route already gives the area id; on a project page we need its parent area from the hierarchy.
  const projectAreaId = container?.type === 'area' ? container.id : (area?.id ?? null);
  const areaParentId =
    container?.type === 'area'
      ? container.id === inboxId
        ? null
        : container.id
      : (areaForNewArea?.id ?? null);
  const projectContextUnknown = container?.type === 'project' && area === undefined;

  const hintFor = (kind: CreateKind): string => {
    if (kind === 'note') return 'Opens a new note to write';
    if (kind === 'files') return 'Takes or chooses files, all for one place';

    const parent = kind === 'area' ? areaForNewArea : area;

    return parent === undefined ? `Opens a new ${kind}` : `Adds it inside ${parent.title}`;
  };
  const make = (kind: CreateKind) => {
    close();
    if (kind === 'note') newNote.start(startIn);
    else if (kind === 'files') openAddFiles(startIn);
    else if (kind === 'project') {
      openNewContainer(
        'project',
        projectAreaId,
        projectContextUnknown ? { defaultToInbox: false } : undefined,
      );
    } else openNewContainer('area' satisfies ContainerType, areaParentId);
  };

  const dock = useAnimatedStyle(() => ({
    opacity: shown.value,
    transform: [{ translateY: interpolate(shown.value, [0, 1], [12, 0]) - raised.value }],
  }));
  const scrim = useAnimatedStyle(() => ({ opacity: opened.value }));
  const cross = useAnimatedStyle(() => ({
    transform: [{ rotate: `${String(interpolate(opened.value, [0, 1], [0, 135]))}deg` }],
  }));

  return (
    <>
      <AnimatedSurface
        accessibilityElementsHidden={!open}
        className="absolute inset-0 bg-scrim"
        importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
        pointerEvents={open ? 'auto' : 'none'}
        style={scrim}
      >
        <Pressable
          accessibilityLabel="Close"
          accessibilityRole="button"
          onPress={close}
          style={{ flex: 1 }}
          testID="create-scrim"
        />
      </AnimatedSurface>
      <AnimatedSurface
        accessibilityElementsHidden={!visible}
        className="absolute right-0 items-end gap-3"
        importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
        pointerEvents={visible ? 'box-none' : 'none'}
        style={[{ paddingRight: gutter, bottom: insets.bottom + 16 }, dock]}
        testID="create-dock"
      >
        <View
          accessibilityElementsHidden={!open}
          className="items-end gap-2.5"
          importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
          pointerEvents={open ? 'box-none' : 'none'}
          testID="create-choices"
        >
          {KINDS.map((kind, index) => (
            <Choice
              // A draft exists before its composer opens, so a second tap must not start another.
              disabled={!open || (kind === 'note' && newNote.busy)}
              hint={hintFor(kind)}
              // Mounted for good, and iOS keeps the old text's width when the text size changes.
              key={`${kind}-${String(fontScale)}`}
              kind={kind}
              onPress={() => {
                make(kind);
              }}
              open={open}
              order={KINDS.length - 1 - index}
            />
          ))}
        </View>
        <PressableFeedback
          accessibilityHint={
            archived
              ? UNAVAILABLE_WHILE_ARCHIVED_HINT
              : open
                ? undefined
                : 'Offers a note, files, a project or an area'
          }
          accessibilityLabel={open ? 'Close' : 'Create'}
          accessibilityState={{ expanded: open }}
          className={`items-center justify-center rounded-full ${archived ? 'bg-lilac' : 'bg-primary'}`}
          disabled={archived || !visible}
          onPress={() => {
            setAsked(!open);
          }}
          stateLayerColor={colors.onPrimary}
          // Lying flat while it cannot be used.
          style={{
            borderRadius: SIZE / 2,
            boxShadow: archived ? undefined : createShadow.primary,
          }}
          testID="create"
          treatment="button"
        >
          <View
            className="items-center justify-center"
            style={{ width: SIZE, height: SIZE, opacity: archived ? 0.75 : 1 }}
          >
            <AnimatedSurface style={cross}>
              <Plus color={colors.onPrimary} size={30} strokeWidth={2.25} />
            </AnimatedSurface>
          </View>
        </PressableFeedback>
      </AnimatedSurface>
      <Snackbar message={newNote.problem} onHidden={newNote.dismiss} />
      {/* Elsewhere it waits: the editor says it for itself. */}
      <Snackbar
        message={onScreen ? notice.message : null}
        onHidden={notice.onHidden}
        testID="notice"
      />
    </>
  );
}

/** One choice, rising a few pixels into place just after the one below it. */
function Choice({
  kind,
  open,
  order,
  disabled,
  hint,
  onPress,
}: {
  kind: CreateKind;
  open: boolean;
  order: number;
  disabled: boolean;
  hint: string;
  onPress: () => void;
}) {
  const shown = useGlide(open ? 1 : 0, open ? OPEN_MS : CLOSE_MS, open ? order * STEP_MS : 0);
  const style = useAnimatedStyle(() => ({
    opacity: shown.value,
    transform: [{ translateY: interpolate(shown.value, [0, 1], [14, 0]) }],
  }));
  const filled = kind === 'note';

  return (
    <AnimatedSurface style={style}>
      <PressableFeedback
        accessibilityHint={hint}
        accessibilityLabel={LABELS[kind]}
        className={`rounded-full ${filled ? 'bg-primary' : 'border border-line bg-canvas'}`}
        disabled={disabled}
        hitSlop={0}
        onPress={onPress}
        stateLayerColor={filled ? colors.onPrimary : colors.primary}
        style={{
          borderRadius: ITEM_HEIGHT / 2,
          boxShadow: filled ? createShadow.primary : createShadow.quiet,
        }}
        testID={kind === 'files' ? 'add-files' : `new-${kind}`}
        treatment="button"
      >
        <View
          className="flex-row items-center gap-2.5 pl-4 pr-5"
          style={{ height: filled ? ITEM_HEIGHT : ITEM_HEIGHT - 2 }}
        >
          {kind === 'files' ? <FilesGlyph /> : <KindGlyph kind={kind} />}
          <Text
            className={`font-body-semibold text-[16px] ${filled ? 'text-on-primary' : 'text-ink'}`}
            maxFontSizeMultiplier={1.4}
          >
            {WORDS[kind]}
          </Text>
        </View>
      </PressableFeedback>
    </AnimatedSurface>
  );
}
