import { Plus, X } from 'lucide-react-native';
import type { Ref } from 'react';
import { ScrollView, Text, TextInput, View } from 'react-native';

import { colors, gutter } from '../theme';
import { PressableFeedback } from './PressableFeedback';

/** More than this is a list to read rather than a nudge. */
const SUGGESTION_LIMIT = 12;

export interface TagFieldProps {
  tags: readonly string[];
  /** What is typed and not yet a tag. */
  entry: string;
  onEntry: (entry: string) => void;
  /**
   * The tag the entry would become, or empty when there is nothing to add. The host owns what a tag
   * is, so it says; this only draws it.
   */
  pending: string;
  /** Adds a tag: the pending one, or a suggestion. The host clears the entry. */
  onAdd: (tag: string) => void;
  onRemove: (tag: string) => void;
  /** Tags already in use elsewhere, best first. */
  suggestions?: readonly string[] | undefined;
  /** The quiet line under the field while there is nothing to offer. */
  hint: string;
  /** Spoken name of the input. */
  inputLabel: string;
  /** What removing a tag does here. */
  removeHint: string;
  /** Tags stay readable; nothing adds or removes one. */
  readOnly?: boolean | undefined;
  inputRef?: Ref<TextInput> | undefined;
  inputTestID?: string | undefined;
}

/**
 * Tags as one field: the tags sit inside it and the next one is typed after them.
 *
 * The line below holds one height whatever is in it - what the entry would add, tags to reuse, or a
 * hint - so nothing moves under a finger while someone types.
 */
export function TagField({
  tags,
  entry,
  onEntry,
  pending,
  onAdd,
  onRemove,
  suggestions = [],
  hint,
  inputLabel,
  removeHint,
  readOnly = false,
  inputRef,
  inputTestID,
}: TagFieldProps) {
  const adding = pending !== '' && !tags.includes(pending);
  const needle = pending.toLowerCase();
  const offered = suggestions
    .filter((tag) => tag !== pending && !tags.includes(tag) && tag.toLowerCase().includes(needle))
    .slice(0, SUGGESTION_LIMIT);

  return (
    <View className="gap-1">
      <View className="min-h-14 flex-row flex-wrap content-center items-center gap-2 rounded-card border border-line bg-canvas px-2.5 py-2">
        {tags.map((tag) =>
          readOnly ? (
            <View className="h-9 max-w-full justify-center rounded-full bg-wave px-3.5" key={tag}>
              <Text className="font-body-medium text-[15px] text-ink" numberOfLines={1}>
                {tag}
              </Text>
            </View>
          ) : (
            <PressableFeedback
              accessibilityHint={removeHint}
              accessibilityLabel={`Remove tag ${tag}`}
              accessibilityRole="button"
              className="h-9 flex-row items-center gap-1.5 rounded-full bg-wave pl-3.5 pr-2.5"
              hitSlop={6}
              key={tag}
              onPress={() => {
                onRemove(tag);
              }}
              style={{ maxWidth: '100%' }}
            >
              <Text className="shrink font-body-medium text-[15px] text-ink" numberOfLines={1}>
                {tag}
              </Text>
              <X color={colors.inkSoft} size={15} strokeWidth={2.25} />
            </PressableFeedback>
          ),
        )}
        {readOnly ? (
          tags.length === 0 ? (
            <Text className="h-9 px-1.5 font-body text-[16px] leading-[36px] text-ink-soft">
              No tags
            </Text>
          ) : null
        ) : (
          <TextInput
            accessibilityLabel={inputLabel}
            autoCapitalize="none"
            autoCorrect={false}
            blurOnSubmit={false}
            className="h-9 min-w-[96px] flex-1 px-1.5 py-0 font-body text-[16px] text-ink"
            onChangeText={onEntry}
            onSubmitEditing={() => {
              if (adding) onAdd(pending);
              else onEntry('');
            }}
            placeholder="Add a tag"
            placeholderTextColor={colors.inkSoft}
            ref={inputRef}
            returnKeyType="done"
            testID={inputTestID}
            value={entry}
          />
        )}
      </View>

      {readOnly ? null : (
        // Out to both screen edges, so a cut-off tag says there are more.
        <View className="h-12 justify-center" style={{ marginHorizontal: -gutter }}>
          {adding || offered.length > 0 ? (
            <ScrollView
              contentContainerStyle={{ gap: 4, paddingHorizontal: gutter, alignItems: 'center' }}
              horizontal
              keyboardShouldPersistTaps="handled"
              showsHorizontalScrollIndicator={false}
            >
              {adding ? (
                <PressableFeedback
                  accessibilityHint={`Adds ${pending}`}
                  accessibilityLabel="Add tag"
                  accessibilityRole="button"
                  className="h-12 justify-center"
                  onPress={() => {
                    onAdd(pending);
                  }}
                >
                  <View className="h-9 flex-row items-center gap-1.5 rounded-full bg-primary pl-2.5 pr-3.5">
                    <Plus color={colors.onPrimary} size={16} strokeWidth={2.5} />
                    <Text
                      className="max-w-[220px] font-body-semibold text-[15px] text-on-primary"
                      numberOfLines={1}
                    >
                      {`Add “${pending}”`}
                    </Text>
                  </View>
                </PressableFeedback>
              ) : null}
              {offered.map((tag) => (
                <PressableFeedback
                  accessibilityLabel={`Add tag ${tag}`}
                  accessibilityRole="button"
                  className="h-12 justify-center"
                  key={tag}
                  onPress={() => {
                    onAdd(tag);
                  }}
                >
                  <View className="h-9 flex-row items-center gap-1.5 rounded-full border border-line pl-2.5 pr-3.5">
                    <Plus color={colors.primary} size={16} strokeWidth={2.25} />
                    <Text
                      className="max-w-[220px] font-body-medium text-[15px] text-ink"
                      numberOfLines={1}
                    >
                      {tag}
                    </Text>
                  </View>
                </PressableFeedback>
              ))}
            </ScrollView>
          ) : (
            <Text className="px-5 font-body text-[14px] text-ink-soft" numberOfLines={1}>
              {pending === '' ? hint : 'Already added.'}
            </Text>
          )}
        </View>
      )}
    </View>
  );
}
