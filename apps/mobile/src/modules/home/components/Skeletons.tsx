import { View } from 'react-native';

import { SkeletonBlock, SkeletonGroup } from '../../../ui';

/** Horizontal row of project mark placeholders matching ProjectBadgeCard's 104px-wide shelf items. */
export function ActiveSkeleton() {
  return (
    <SkeletonGroup label="Loading active projects">
      <View className="flex-row gap-2 px-0.5 py-1">
        {[0, 1, 2].map((slot) => (
          <View className="items-center gap-2" key={slot} style={{ width: 104 }}>
            <SkeletonBlock height={96} width={96} />
            <SkeletonBlock height={14} width={64} />
          </View>
        ))}
      </View>
    </SkeletonGroup>
  );
}
