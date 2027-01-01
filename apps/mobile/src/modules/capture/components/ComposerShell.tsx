import { ChevronDown, MapPin, X } from 'lucide-react-native';
import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { ScrollView, TextInput, useWindowDimensions, View } from 'react-native';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import {
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  AnimatedSurface,
  Chip,
  colors,
  COMPOSER_HEADER_HEIGHT,
  ComposerFrame,
  ComposerStatus,
  IconButton,
  radii,
  useSettledFocus,
} from '../../../ui';
import {
  EditorHost,
  EditorToolbar,
  type EditorCommand,
  type EditorPort,
  type EditorProblem,
  type EditorSelectionState,
  type EditorSnapshot,
} from '../../editor';
import type { StatusLine } from '../copy.ts';
import { singleLineTitle, titleMaxHeight } from '../title.ts';
import { WritingScene, type WritingSubject } from './WritingScene';

/** The place row and the air under it, in the scene above the page. */
const PLACE_ROOM = 64;
/** What is left of it while the body is being written with the keyboard up. */
const PLACE_ROOM_WRITING = 8;
/** The container a location ends in, for the mark drawn beside its name. */
export interface ComposerPlace {
  readonly kind: 'area' | 'project' | 'inbox';
  readonly id: number;
}

/**
 * The row above the title, in its three forms.
 *
 * `absent` is not "blank": a phone that could not establish where something lives must say nothing
 * rather than imply it lives at the root. `label` and `button` differ in whether pressing it can
 * achieve anything, which is a fact about the record and never about layout.
 */
export type ComposerEyebrow =
  | { readonly kind: 'absent' }
  | {
      readonly kind: 'label';
      readonly label: string;
      readonly spoken: string;
      /** Left out where the place has no mark, such as the top level. */
      readonly mark?: ComposerPlace | undefined;
    }
  | {
      readonly kind: 'button';
      readonly label: string;
      readonly spoken: string;
      readonly hint: string;
      /** Nothing is chosen yet: the label is a question. */
      readonly asking?: boolean | undefined;
      readonly mark?: ComposerPlace | undefined;
      /** Temporarily unavailable. A disabled control promises it comes back, so this must be true. */
      readonly disabled: boolean;
      readonly onPress: () => void;
    };

export interface ComposerShellProps {
  /** Prefixes the shell's testIDs: `<ns>-title`, `-status`, `-bar`, `-close`. */
  namespace: string;
  /** What a screen reader calls the title field. A new note is "Note title"; an entity is "Title". */
  titleLabel: string;
  title: string;
  eyebrow: ComposerEyebrow;
  /** What is being written, for the landscape over it. */
  subject: WritingSubject;
  /** Start in the title when it is empty: a new note opens ready to type. */
  focusTitle?: boolean | undefined;
  /** Identity of the document under edit. Changing it replaces the renderer. */
  documentId: string;
  document: unknown;
  status: StatusLine;
  /** A save is in flight: every field and the toolbar are disabled. */
  locked: boolean;
  /**
   * Nothing here can change: the entity is archived. The same layout, with the fields and the
   * renderer not accepting writing. Separate from `locked`, which is a barrier that ends: the renderer
   * reads this once, when it is created, so a screen that flips it remounts the shell.
   */
  readOnly?: boolean | undefined;
  /** Close is unavailable, and visibly so. */
  closeDisabled: boolean;
  closeHint?: string | undefined;
  /** Above the formatting controls. The conflict band, or nothing. */
  barAbove?: ReactNode | undefined;
  /** The chips beside the place: tags and the ID, and a note's files. */
  details: ReactNode;
  /** Beside the formatting controls, whenever they are there. */
  attachTrigger?: ReactNode | undefined;
  /**
   * The control at the end of the top bar, after the status line that speaks about it: Save for a new
   * note, the Archive toggle for something that saves itself.
   */
  statusTrailing?: ReactNode | undefined;
  editorRef?: Ref<EditorPort> | undefined;
  /** Sends one formatting command to the renderer. The screen above holds the port. */
  onCommand: (command: EditorCommand) => void;
  /** Which commands apply and which are available. */
  selection: EditorSelectionState;
  onSelectionChange: (state: EditorSelectionState) => void;
  onTitleChange: (value: string) => void;
  onSnapshot: (snapshot: EditorSnapshot) => void;
  onProblem?: ((problem: EditorProblem) => void) | undefined;
  onLinkPress?: ((href: string) => void) | undefined;
  onClose: () => void;
  testID?: string | undefined;
}

/**
 * Writing, whether or not the server already holds it: one shape for the composer and the editor.
 *
 * Where it goes sits in the landscape, and the writing on a plain sheet below it, the way every other
 * page is laid out. Nothing is drawn behind the words. While the body is being written the sheet
 * rises over the landscape with the keyboard, because that is when the room is worth more.
 *
 * Presentation only. Every sentence and every enabled control is passed in. The place row is one
 * height on both screens, so the title never sits at a different height depending on the screen.
 */
export function ComposerShell({
  namespace,
  titleLabel,
  title,
  eyebrow,
  subject,
  focusTitle = false,
  documentId,
  document,
  status,
  locked,
  readOnly = false,
  closeDisabled,
  closeHint,
  barAbove,
  details,
  attachTrigger,
  statusTrailing,
  editorRef,
  onCommand,
  selection,
  onSelectionChange,
  onTitleChange,
  onSnapshot,
  onProblem,
  onLinkPress,
  onClose,
  testID,
}: ComposerShellProps) {
  /**
   * Whether the body is where writing is going.
   *
   * The body lives in a WebView, so its focus is not a native fact this screen can read. What it can
   * read is that the editor reported a selection and that neither native field has taken focus
   * since - which is the same thing from the person's side, and is what decides whether the
   * formatting row is there.
   */
  const [bodyActive, setBodyActive] = useState(false);
  // Two lines of the title, at whatever size this person reads at. A fixed cap is two lines only at
  // the default scale, and clips the second line for exactly those who asked for larger text.
  const { fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const titleInput = useRef<TextInput>(null);
  const [startsEmpty] = useState(focusTitle && title === '');

  useSettledFocus(titleInput, startsEmpty);

  const keyboard = useReanimatedKeyboardAnimation();
  const reducedMotion = useReducedMotion();
  const inBody = useSharedValue(0);

  useEffect(() => {
    inBody.value = withTiming(bodyActive ? 1 : 0, { duration: reducedMotion ? 0 : 200 });
  }, [bodyActive, inBody, reducedMotion]);

  const placeStyle = useAnimatedStyle(() => {
    const tucked = keyboard.progress.value * inBody.value;

    return {
      height: interpolate(tucked, [0, 1], [PLACE_ROOM, PLACE_ROOM_WRITING]),
      opacity: 1 - tucked,
    };
  });

  const toolbar =
    bodyActive && !locked && !readOnly ? (
      <EditorToolbar
        active={selection.active}
        available={selection.available}
        locked={locked}
        onCommand={onCommand}
      />
    ) : null;

  return (
    <ComposerFrame
      backdrop={
        <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0 }}>
          <WritingScene
            height={insets.top + COMPOSER_HEADER_HEIGHT + PLACE_ROOM + radii.sheet}
            subject={subject}
          />
        </View>
      }
      bar={
        <View className="gap-2 px-3" testID={`${namespace}-bar`}>
          {barAbove}
          {toolbar === null || attachTrigger === undefined ? (
            toolbar
          ) : (
            <View className="flex-row items-center gap-2">
              {attachTrigger}
              <View className="flex-1">{toolbar}</View>
            </View>
          )}
        </View>
      }
      leading={
        <IconButton
          accessibilityHint={closeHint}
          disabled={closeDisabled}
          icon={X}
          label="Close"
          onPress={onClose}
          testID={`${namespace}-close`}
        />
      }
      status={
        <View className="flex-row items-center">
          <View className="flex-1">
            <ComposerStatus testID={`${namespace}-status`} tone={status.tone}>
              {status.text}
            </ComposerStatus>
          </View>
          {statusTrailing}
        </View>
      }
      testID={testID}
    >
      <AnimatedSurface className="overflow-hidden px-5 pt-1" style={placeStyle}>
        {/* One line: the place gives up width, so the chips after it never do. */}
        <View className="flex-row items-center gap-2">
          <PlaceChip eyebrow={eyebrow} namespace={namespace} />
          {details}
        </View>
      </AnimatedSurface>
      <View
        className="flex-1 overflow-hidden bg-canvas"
        style={{ borderTopLeftRadius: radii.sheet, borderTopRightRadius: radii.sheet }}
      >
        <ScrollView
          className="flex-none"
          contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 20 }}
          keyboardShouldPersistTaps="handled"
        >
          <TextInput
            accessibilityLabel={titleLabel}
            className="font-heading text-[26px] leading-[32px] text-ink"
            editable={!locked && !readOnly}
            multiline
            // Return already moves on rather than inserting a break; this is the other way one
            // arrives. A pasted break becomes a space here, where it is still visible and
            // changeable, rather than at the freeze boundary, where it is refused instead.
            onChangeText={(value) => {
              onTitleChange(singleLineTitle(value));
            }}
            onFocus={() => {
              setBodyActive(false);
            }}
            placeholder="Title"
            ref={titleInput}
            placeholderTextColor={colors.inkSoft}
            returnKeyType="done"
            // Return dismisses the keyboard rather than inserting a line break: a title is one
            // line of text that happens to wrap, not a place to write paragraphs.
            submitBehavior="blurAndSubmit"
            style={{ maxHeight: titleMaxHeight(fontScale) }}
            testID={`${namespace}-title`}
            value={title}
          />
        </ScrollView>

        <EditorHost
          document={document}
          documentId={documentId}
          // Read once, when the host is created, and `false` is permanent for that host. A live lock
          // goes through the lock protocol instead; only read-only decides what a host is born as.
          editable={!readOnly}
          onLinkPress={onLinkPress}
          onProblem={onProblem}
          onSelectionChange={(state) => {
            onSelectionChange(state);
            setBodyActive(true);
          }}
          onSnapshot={onSnapshot}
          ref={editorRef}
          style={{ flex: 1, marginTop: 16 }}
        />
      </View>
    </ComposerFrame>
  );
}

/**
 * Where it is filed, as the same pill wherever it is offered: the place's own mark and its name, or
 * the question while nothing is chosen.
 */
function PlaceChip({ eyebrow, namespace }: { eyebrow: ComposerEyebrow; namespace: string }) {
  if (eyebrow.kind === 'absent') return null;

  const shared = {
    accessibilityLabel: eyebrow.spoken,
    icon: eyebrow.mark !== undefined ? undefined : MapPin,
    label: eyebrow.label,
    mark: eyebrow.mark,
    style: { flexShrink: 1 },
    testID: `${namespace}-eyebrow`,
  } as const;

  return eyebrow.kind === 'label' ? (
    <Chip {...shared} />
  ) : (
    <Chip
      {...shared}
      accessibilityHint={eyebrow.hint}
      disabled={eyebrow.disabled}
      onPress={eyebrow.onPress}
      trailingIcon={ChevronDown}
    />
  );
}
