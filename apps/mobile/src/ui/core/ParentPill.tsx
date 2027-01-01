import { Text, View } from 'react-native';

import { NodeMark } from '../marks';
import { colors } from '../theme';

/** The container something lives in. */
export interface ListRowParent {
  readonly kind: 'area' | 'project' | 'inbox';
  readonly id: number;
  readonly title: string;
}

export interface ParentPillProps {
  /** A file can also be in a note, which has a mark of its own. */
  parent: Omit<ListRowParent, 'kind'> & { readonly kind: ListRowParent['kind'] | 'note' };
  /** Sits on artwork, so it is frosted rather than tinted. */
  frosted?: boolean | undefined;
}

/** Where something lives: the container's own mark and its name. Silent; the row or card says it. */
export function ParentPill({ parent, frosted = false }: ParentPillProps) {
  return (
    <View
      className={[
        'shrink flex-row items-center gap-1 rounded-full py-0.5 pl-1 pr-2.5',
        frosted ? '' : 'bg-card',
      ].join(' ')}
      style={frosted ? { backgroundColor: colors.tagPill } : undefined}
    >
      <NodeMark id={parent.id} kind={parent.kind} size={20} />
      <Text className="shrink font-body-medium text-[13px] text-ink" numberOfLines={1}>
        {parent.title}
      </Text>
    </View>
  );
}
