/**
 * The formatting row, in React Native rather than HTML.
 *
 * This is a deliberate accessibility decision: `UIAutomator` could not see inner editor nodes in the
 * epic's prototype, so a native control row gives TalkBack and VoiceOver real, labelled, focusable
 * targets regardless of what the WebView exposes. Commands travel over the bridge; active and
 * available state come back over it.
 *
 * Unavailable commands stay visible, disabled and labelled rather than disappearing, so "undo is
 * exhausted" and "there is nothing to outdent" are things the surface says rather than things a
 * person discovers by pressing.
 */

import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  List,
  ListIndentDecrease,
  ListIndentIncrease,
  ListOrdered,
  Minus,
  Pilcrow,
  Quote,
  Redo2,
  SquareCode,
  Strikethrough,
  Undo2,
  type LucideIcon,
} from 'lucide-react-native';
import { useState } from 'react';
import { Platform, ScrollView, View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { colors, floatingPillShadow, PressableFeedback } from '../../../ui';
import { commandForAction, type EditorActionId, type EditorCommand } from '../bridge.ts';

interface Tool {
  readonly action: EditorActionId;
  readonly icon: LucideIcon;
  readonly label: string;
}

/**
 * Seventeen controls for fifteen commands: the three heading levels are three controls, and
 * paragraph is how a block returns to ordinary text.
 *
 * In groups, the ones reached for in the middle of a sentence first.
 */
const GROUPS: readonly (readonly Tool[])[] = [
  [
    { action: 'bold', icon: Bold, label: 'Bold' },
    { action: 'italic', icon: Italic, label: 'Italic' },
    { action: 'strike', icon: Strikethrough, label: 'Strikethrough' },
    { action: 'code', icon: Code, label: 'Inline code' },
  ],
  [
    { action: 'undo', icon: Undo2, label: 'Undo' },
    { action: 'redo', icon: Redo2, label: 'Redo' },
  ],
  [
    { action: 'bulletList', icon: List, label: 'Bulleted list' },
    { action: 'orderedList', icon: ListOrdered, label: 'Numbered list' },
    { action: 'outdent', icon: ListIndentDecrease, label: 'Outdent' },
    { action: 'nest', icon: ListIndentIncrease, label: 'Nest' },
  ],
  [
    { action: 'paragraph', icon: Pilcrow, label: 'Paragraph' },
    { action: 'heading1', icon: Heading1, label: 'Heading 1' },
    { action: 'heading2', icon: Heading2, label: 'Heading 2' },
    { action: 'heading3', icon: Heading3, label: 'Heading 3' },
  ],
  [
    { action: 'blockquote', icon: Quote, label: 'Quote' },
    { action: 'codeBlock', icon: SquareCode, label: 'Code block' },
    { action: 'horizontalRule', icon: Minus, label: 'Divider' },
  ],
];

/** 44 pt on iOS, 48 dp on Android: each platform's own minimum, not one number for both. */
const TARGET = Platform.OS === 'android' ? 48 : 44;

/** This close to the end counts as the end. */
const END_SLACK = 8;
const FADE = 44;

/** Over the pill's end while there is more past it, so a cut-off row does not look like a whole one. */
function Fade() {
  return (
    <View className="absolute bottom-0 right-0 top-0" pointerEvents="none" style={{ width: FADE }}>
      <Svg height="100%" width={FADE}>
        <Defs>
          <LinearGradient id="toolbar-fade" x1="0" x2="1" y1="0" y2="0">
            <Stop offset="0" stopColor={colors.canvas} stopOpacity={0} />
            <Stop offset="0.8" stopColor={colors.canvas} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect fill="url(#toolbar-fade)" height="100%" width={FADE} />
      </Svg>
    </View>
  );
}

export interface EditorToolbarProps {
  readonly active: readonly EditorActionId[];
  readonly available: readonly EditorActionId[];
  /** True while the host has stopped sending: every control reads as disabled and busy. */
  readonly locked?: boolean | undefined;
  readonly onCommand: (command: EditorCommand) => void;
}

export function EditorToolbar({
  active,
  available,
  locked = false,
  onCommand,
}: EditorToolbarProps) {
  // Seventeen controls never fit a phone, so there is more to begin with.
  const [more, setMore] = useState(true);
  const activeSet = new Set(active);
  const availableSet = new Set(available);

  return (
    <View
      className="overflow-hidden rounded-full border border-line bg-canvas"
      style={{ boxShadow: floatingPillShadow }}
    >
      <ScrollView
        contentContainerStyle={{ alignItems: 'center', padding: 4 }}
        horizontal
        onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
          setMore(contentOffset.x + layoutMeasurement.width < contentSize.width - END_SLACK);
        }}
        scrollEventThrottle={32}
        // The body keeps focus and the keyboard stays up: a formatting tap is not a dismissal.
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
      >
        {GROUPS.map((tools, group) => (
          <View className="flex-row items-center" key={tools[0]?.action}>
            {group === 0 ? null : <View className="mx-1.5 h-5 w-px bg-line" />}
            {tools.map(({ action, icon: Icon, label }) => {
              const on = activeSet.has(action);
              const unavailable = locked || !availableSet.has(action);

              return (
                <PressableFeedback
                  accessibilityLabel={label}
                  accessibilityState={{ selected: on, disabled: unavailable, busy: locked }}
                  className={[
                    'h-full w-full items-center justify-center rounded-full',
                    on ? 'bg-primary' : '',
                  ].join(' ')}
                  disabled={unavailable}
                  key={action}
                  onPress={() => {
                    onCommand(commandForAction(action));
                  }}
                  style={{ width: TARGET, height: TARGET, opacity: unavailable ? 0.4 : 1 }}
                  treatment="icon"
                >
                  <Icon color={on ? colors.onPrimary : colors.ink} size={20} strokeWidth={2} />
                </PressableFeedback>
              );
            })}
          </View>
        ))}
      </ScrollView>
      {more ? <Fade /> : null}
    </View>
  );
}
