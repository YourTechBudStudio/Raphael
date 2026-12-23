import { useEffect, useRef } from 'react';
import { Animated, Easing, Text, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import type { ContainerType } from '../../../infrastructure/api/contracts';
import {
  colors,
  createShadow,
  gutter,
  KindGlyph,
  type KindGlyphProps,
  PressableFeedback,
  Snackbar,
  SNACKBAR_IN_MS,
  SNACKBAR_OUT_MS,
  useSnackbarLift,
} from '../../../ui';
import { ancestorsOf, useContainerArchived, useHierarchy } from '../../collections/hierarchy';
import { UNAVAILABLE_WHILE_ARCHIVED_HINT } from '../../lifecycle';
import { usePlace, useSheetsStore } from '../../navigation';
import { useNewNote } from '../client/new-note.ts';

const HEIGHT = 54;
/** The row fills a phone from gutter to gutter, and stops here on anything wider. */
const MAX_WIDTH = 400;
const SHOW_MS = 180;

/** Slides a value to where it belongs, or puts it there under reduced motion. */
const useGlide = (to: number, duration: number): Animated.Value => {
  const value = useRef(new Animated.Value(to)).current;
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    Animated.timing(value, {
      toValue: to,
      duration: reducedMotion ? 0 : duration,
      easing: Easing.out(Easing.ease),
      useNativeDriver: true,
    }).start();
  }, [value, to, duration, reducedMotion]);

  return value;
};

/**
 * Everything that makes something, in one place that does not move: an area, a project, a note, in
 * rising order of how often they are made, so a note is the filled one, nearest the thumb.
 *
 * It is mounted once, above the screens. A page slides in beneath it and the buttons stay where they
 * were, in the same order. They are three pills, not one bar, and each says what it makes in a word
 * as well as an icon.
 *
 * Whatever is started here starts out in the place on screen: a note in this area or project, an area
 * or a project in this area, or in the area this project lives in. It can be changed before saving.
 * Away from the screens that list things - the composer, Settings - it fades out.
 */
export function CreateDock() {
  const { screen, container: here } = usePlace();
  const insets = useSafeAreaInsets();
  const tree = useHierarchy();
  const standing = useContainerArchived(here);
  // Only its own page shows that it is archived. Browse opened from it is still for everything, so
  // there it is no starting place, and nothing is unavailable.
  const archived = standing === true && screen === 'container';
  const container = standing === true ? null : here;
  const newNote = useNewNote();
  const lift = useSnackbarLift();
  const openNewContainer = useSheetsStore((state) => state.openNewContainer);

  const visible = screen !== 'other';
  const shown = useGlide(visible ? 1 : 0, SHOW_MS);
  const raised = useGlide(lift, lift > 0 ? SNACKBAR_IN_MS : SNACKBAR_OUT_MS);

  // Only a current reading may decide this without asking.
  const area =
    container === null || tree.isStale
      ? undefined
      : ancestorsOf(tree.hierarchy, container.id).findLast((step) => step.type === 'area');

  const add = (type: ContainerType) => {
    openNewContainer(type, area?.id ?? null);
  };

  const hintFor = (type: ContainerType) =>
    archived
      ? UNAVAILABLE_WHILE_ARCHIVED_HINT
      : area === undefined
        ? `Opens a new ${type}`
        : `Adds it inside ${area.title}`;

  return (
    <>
      <Animated.View
        accessibilityElementsHidden={!visible}
        className="absolute inset-x-0 bottom-0 items-end"
        importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
        pointerEvents={visible ? 'box-none' : 'none'}
        style={{
          paddingHorizontal: gutter,
          paddingBottom: insets.bottom + 16,
          opacity: shown,
          transform: [
            { translateY: Animated.multiply(raised, -1) },
            { translateY: shown.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) },
          ],
        }}
        testID="create-dock"
      >
        <View className="w-full flex-row gap-2.5" style={{ maxWidth: MAX_WIDTH }}>
          <CreateButton
            disabled={archived}
            hint={hintFor('area')}
            kind="area"
            label="New area"
            onPress={() => {
              add('area');
            }}
            testID="new-area"
            word="Area"
          />
          <CreateButton
            disabled={archived}
            hint={hintFor('project')}
            kind="project"
            label="New project"
            onPress={() => {
              add('project');
            }}
            testID="new-project"
            word="Project"
          />
          <CreateButton
            // A draft exists before its composer opens, so a second tap must not start another.
            disabled={newNote.busy || archived}
            hint={archived ? UNAVAILABLE_WHILE_ARCHIVED_HINT : 'Opens a new note to write'}
            kind="note"
            label="New note"
            onPress={() => {
              // Only a place the server has just confirmed is there and open to new things.
              newNote.start(standing === false ? container : null);
            }}
            testID="new-note"
            word="Note"
          />
        </View>
      </Animated.View>
      <Snackbar message={newNote.problem} onHidden={newNote.dismiss} />
    </>
  );
}

interface CreateButtonProps {
  disabled: boolean;
  hint: string;
  /** What it makes. A note is made most, so its button is the filled one. */
  kind: KindGlyphProps['kind'];
  /** Spoken, and says that it makes one. */
  label: string;
  onPress: () => void;
  testID: string;
  word: string;
}

function CreateButton({ disabled, hint, kind, label, onPress, testID, word }: CreateButtonProps) {
  const primary = kind === 'note';

  return (
    <PressableFeedback
      accessibilityHint={hint}
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      className={[
        'rounded-full',
        primary ? (disabled ? 'bg-lilac' : 'bg-primary') : 'border border-line bg-canvas',
      ].join(' ')}
      disabled={disabled}
      onPress={onPress}
      stateLayerColor={primary ? colors.onPrimary : colors.primary}
      style={{
        // The words set the widths, and most of what is spare goes to the note.
        flexGrow: primary ? 4 : 1,
        flexShrink: 1,
        borderRadius: HEIGHT / 2,
        // Faded and lying flat while it cannot be used.
        boxShadow: disabled ? undefined : primary ? createShadow.primary : createShadow.quiet,
      }}
      testID={testID}
      treatment="button"
    >
      {primary && !disabled ? <Sheen /> : null}
      <View
        className="flex-row items-center justify-center gap-2 px-3"
        style={{
          height: primary ? HEIGHT : HEIGHT - 2,
          opacity: !disabled ? 1 : primary ? 0.75 : 0.5,
        }}
      >
        <KindGlyph kind={kind} />
        <Text
          adjustsFontSizeToFit
          className={[
            'shrink font-body-semibold text-[16px]',
            primary ? 'text-on-primary' : 'text-ink',
          ].join(' ')}
          maxFontSizeMultiplier={1.2}
          numberOfLines={1}
        >
          {word}
        </Text>
      </View>
    </PressableFeedback>
  );
}

/** Light from above, faint enough that the button still reads as one violet. */
function Sheen() {
  return (
    <View className="absolute inset-0" pointerEvents="none">
      <Svg height="100%" width="100%">
        <Defs>
          <LinearGradient id="create-sheen" x1="0" x2="0" y1="0" y2="1">
            <Stop offset="0" stopColor={colors.lilacDeep} stopOpacity={0.7} />
            <Stop offset="1" stopColor={colors.primary} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect fill="url(#create-sheen)" height="100%" width="100%" />
      </Svg>
    </View>
  );
}
