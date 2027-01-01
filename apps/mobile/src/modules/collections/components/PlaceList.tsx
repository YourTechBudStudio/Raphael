import { canPlace } from '@raphael/contracts/nodes';
import { Check, Layers } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { Text, View } from 'react-native';

import type { ContainerType } from '../../../infrastructure/api/contracts';
import {
  Chip,
  colors,
  KIND_ICONS,
  NodeMark,
  PressableFeedback,
  SheetBody,
  StateLine,
  WaitingLine,
} from '../../../ui';
import { areaOptions } from '../client/hierarchy';
import { useHierarchy } from '../client/queries';
import { HierarchyError, HierarchyStale } from './HierarchyError';
import { TOP_LEVEL } from './place-copy';

export interface PlaceListProps {
  /** What is being made. Only an area can also go at the top level. */
  containerType: ContainerType;
  /** Where it goes now: an area, null for the top level, undefined while nothing is chosen. */
  selected: number | null | undefined;
  onPick: (parentAreaId: number | null) => void;
  /** Starts an area instead, for a project with none to go in. */
  onNewArea: () => void;
}

/** Every area something new could go in, flat, with what each sits under. */
export function PlaceList({ containerType, selected, onPick, onNewArea }: PlaceListProps) {
  const tree = useHierarchy();
  const options =
    tree.hierarchy === undefined
      ? undefined
      : areaOptions(tree.hierarchy).filter((area) =>
          canPlace(
            { type: 'area', kind: null, systemRole: area.systemRole ?? null },
            { type: containerType, kind: null },
          ),
        );

  return (
    <SheetBody>
      <HierarchyStale className="mb-3" tree={tree} />
      {containerType === 'area' ? (
        <Row
          detail="Beside your other areas."
          hint="Puts it at the top level"
          label={TOP_LEVEL}
          selected={selected === null}
          leading={
            <View className="w-8 items-center justify-center">
              <Layers color={colors.primary} size={24} strokeWidth={1.9} />
            </View>
          }
          onPress={() => {
            onPick(null);
          }}
        />
      ) : null}
      {options?.map((area) => (
        <Row
          detail={area.context === '' ? undefined : area.context}
          hint={`Puts it inside ${area.title}`}
          key={area.id}
          label={area.title}
          selected={selected === area.id}
          leading={<NodeMark id={area.id} kind={area.systemRole ?? 'area'} size={32} />}
          onPress={() => {
            onPick(area.id);
          }}
        />
      ))}
      {options === undefined ? (
        tree.isError ? (
          <HierarchyError title="Areas did not load." tree={tree} />
        ) : (
          <WaitingLine>Loading areas…</WaitingLine>
        )
      ) : options.length === 0 && containerType === 'project' ? (
        <View className="gap-3 pb-2">
          <StateLine>A project lives in an area, and there are none yet.</StateLine>
          <View className="flex-row">
            <Chip
              accessibilityHint="Opens a new area in place of this project"
              icon={KIND_ICONS.area}
              label="New area"
              onPress={onNewArea}
            />
          </View>
        </View>
      ) : null}
    </SheetBody>
  );
}

interface RowProps {
  leading: ReactNode;
  label: string;
  detail?: string | undefined;
  hint: string;
  selected: boolean;
  onPress: () => void;
}

function Row({ leading, label, detail, hint, selected, onPress }: RowProps) {
  return (
    <PressableFeedback
      accessibilityHint={hint}
      accessibilityLabel={detail === undefined ? label : `${label}. ${detail}`}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      className={[
        'min-h-[56px] flex-row items-center gap-3 rounded-card px-2',
        selected ? 'bg-wave' : '',
      ].join(' ')}
      onPress={onPress}
    >
      {leading}
      <View className="flex-1 py-2">
        <Text className="font-body-semibold text-[16px] leading-[22px] text-ink">{label}</Text>
        {detail === undefined ? null : (
          <Text className="font-body text-[14px] leading-[19px] text-ink-soft">{detail}</Text>
        )}
      </View>
      {selected ? <Check color={colors.primary} size={20} strokeWidth={2.4} /> : null}
    </PressableFeedback>
  );
}
