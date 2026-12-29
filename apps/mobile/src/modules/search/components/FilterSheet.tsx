/**
 * Type, archive and tag filters, kept off the search header and opened from one icon beside the field.
 *
 * Chip rows under the field competed with it and did not align past the back button, so the filters
 * live in a sheet and the header says only whether any of them are narrowing the search. Changes
 * apply as they are made; there is no Done, because there is nothing to commit - the search below
 * re-runs on the new descriptor either way and a Done button would only be a second way to do
 * nothing.
 *
 * The rejection sentence is shown **here as well as in the body**, and that is the point: this sheet
 * covers the body, so a person who adds an over-long tag would otherwise watch nothing happen. Both
 * places read the same `inspectTagsInput` verdict through `describeTagsRejection`, which lives in
 * `filter-copy.ts` so there is one rule, one sentence, and no second authority on what a usable tag
 * is.
 */

import { normalizeTag, type TagsRejection } from '@raphael/contracts/nodes';
import clsx from 'clsx';
import { Archive, Check, Shapes, type LucideIcon } from 'lucide-react-native';
import { useState } from 'react';
import { Text, View } from 'react-native';

import {
  Chip,
  colors,
  KIND_ICONS,
  PressableFeedback,
  SectionHeading,
  Sheet,
  SheetBody,
  SheetHeader,
  TagField,
} from '../../../ui';
import { INCLUDE_ARCHIVED_HINT, INCLUDE_ARCHIVED_LABEL } from '../../lifecycle';
import { useKnownTags } from '../../resources';
import type { SearchTypeFilter } from '../client/requests.ts';
import { describeTagsRejection } from './filter-copy';

const TYPE_CHOICES: readonly { key: SearchTypeFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'area', label: 'Areas' },
  { key: 'project', label: 'Projects' },
  { key: 'note', label: 'Notes' },
  { key: 'file', label: 'Files' },
];

const TYPE_ICONS: Record<SearchTypeFilter, LucideIcon> = { all: Shapes, ...KIND_ICONS };

/** One kind to show. The chosen one is outlined and checked, so the tint is not its only sign. */
function TypeChoice({
  type,
  label,
  selected,
  onPress,
}: {
  type: SearchTypeFilter;
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  const Icon = TYPE_ICONS[type];

  return (
    <PressableFeedback
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      className={clsx(
        'min-h-12 items-center justify-center gap-1 rounded-card border-2 px-2 py-2',
        selected ? 'border-primary bg-wave' : 'border-line bg-canvas',
      )}
      onPress={onPress}
      style={{ flexGrow: 1, minWidth: '30%' }}
    >
      <Icon color={selected ? colors.primary : colors.ink} size={24} strokeWidth={2} />
      <Text
        adjustsFontSizeToFit
        className={clsx(
          'text-[14px] leading-[20px] text-ink',
          selected ? 'font-body-semibold' : 'font-body-medium',
        )}
        numberOfLines={1}
      >
        {label}
      </Text>
      {selected ? (
        <View className="absolute right-1 top-1 rounded-full bg-primary p-0.5">
          <Check color={colors.onPrimary} size={12} strokeWidth={3} />
        </View>
      ) : null}
    </PressableFeedback>
  );
}

export interface FilterSheetProps {
  visible: boolean;
  onClose: () => void;
  /** Puts every filter back. Left out while none is on. */
  onClear?: (() => void) | undefined;
  type: SearchTypeFilter;
  onType: (type: SearchTypeFilter) => void;
  tags: readonly string[];
  onTags: (tags: readonly string[]) => void;
  /** What `inspectTagsInput` says about the tags as they stand, or nothing. */
  rejection: TagsRejection | undefined;
  /** Archived areas, projects and notes are part of the results. */
  includeArchived: boolean;
  onIncludeArchived: (includeArchived: boolean) => void;
}

export function FilterSheet({
  visible,
  onClose,
  onClear,
  type,
  onType,
  tags,
  onTags,
  rejection,
  includeArchived,
  onIncludeArchived,
}: FilterSheetProps) {
  const [entry, setEntry] = useState('');

  const suggestions = useKnownTags(visible);
  // Normalized with the contract's own `normalizeTag`, so the tag drawn here is the tag that is sent.
  const pending = normalizeTag(entry);

  const addTag = (tag: string) => {
    setEntry('');
    if (tag !== '' && !tags.includes(tag)) onTags([...tags, tag]);
  };

  // A tag typed and not yet added is one the person meant.
  const close = () => {
    addTag(pending);
    onClose();
  };

  return (
    <Sheet className="gap-5 px-5 pb-6" label="the filter sheet" onClose={close} visible={visible}>
      <SheetHeader
        onClose={close}
        title="Filters"
        trailing={
          onClear === undefined ? undefined : (
            <Chip
              accessibilityHint="Turns every filter off"
              label="Clear"
              onPress={() => {
                // Closing adds what is still in the field, and that would be a filter again.
                setEntry('');
                onClear();
              }}
            />
          )
        }
      />
      {/* The filters scroll under the pinned header, so the tag field stays reachable when the sheet
          shrinks above the keyboard, on a short screen, or at a large text size. */}
      <SheetBody className="-mx-5" contentContainerStyle={{ gap: 20, paddingHorizontal: 20 }}>
        <View className="gap-3">
          <SectionHeading>Show</SectionHeading>
          <View className="flex-row flex-wrap gap-2">
            {TYPE_CHOICES.map((choice) => (
              <TypeChoice
                key={choice.key}
                label={choice.label}
                onPress={() => {
                  onType(choice.key);
                }}
                selected={type === choice.key}
                type={choice.key}
              />
            ))}
          </View>
        </View>
        <View className="gap-3">
          <View className="flex-row flex-wrap gap-2">
            <Chip
              accessibilityHint={INCLUDE_ARCHIVED_HINT}
              icon={Archive}
              label={INCLUDE_ARCHIVED_LABEL}
              onPress={() => {
                onIncludeArchived(!includeArchived);
              }}
              selected={includeArchived}
              testID="include-archived"
              trailingIcon={includeArchived ? Check : undefined}
            />
          </View>
        </View>
        <View className="gap-3">
          <SectionHeading>Tags</SectionHeading>
          <TagField
            entry={entry}
            hint="Show only what has one of these tags."
            inputLabel="Tag to filter by"
            onAdd={addTag}
            onEntry={setEntry}
            onRemove={(tag) => {
              onTags(tags.filter((item) => item !== tag));
            }}
            pending={pending}
            removeHint="Removes this tag from the filter"
            suggestions={suggestions}
            tags={tags}
          />
          {rejection === undefined ? null : (
            <Text
              accessibilityLiveRegion="polite"
              className="font-body text-[15px] leading-[22px] text-ink-soft"
            >
              {describeTagsRejection(rejection)}
            </Text>
          )}
        </View>
      </SheetBody>
    </Sheet>
  );
}
