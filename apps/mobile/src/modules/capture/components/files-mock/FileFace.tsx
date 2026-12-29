/** Temporary: files mock for story #24. What a file looks like before its name is read. */

import { Image } from 'expo-image';
import {
  File,
  FileText,
  Image as ImageIcon,
  Presentation,
  TriangleAlert,
} from 'lucide-react-native';
import { View } from 'react-native';

import { BusyRing, colors } from '../../../../ui';
import { isProblem, type MockFile } from './mock-files.ts';

const ICONS = { image: ImageIcon, pdf: FileText, slides: Presentation, other: File } as const;
const GROUND = {
  image: colors.wave,
  pdf: colors.peach,
  slides: colors.primarySoft,
  other: colors.wave,
} as const;

/** The photo itself or the type's icon on its own tint. */
export function FileFace({
  file,
  width,
  height,
  radius,
  iconSize,
}: {
  file: MockFile;
  width: number | '100%';
  height: number;
  radius: number;
  iconSize: number;
}) {
  const Icon = isProblem(file) ? TriangleAlert : ICONS[file.type];

  return (
    <View
      style={{
        width,
        height,
        borderRadius: radius,
        overflow: 'hidden',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: isProblem(file) ? colors.cardWarm : GROUND[file.type],
      }}
    >
      {file.photo !== undefined && !isProblem(file) ? (
        <Image contentFit="cover" source={file.photo} style={{ width: '100%', height: '100%' }} />
      ) : (
        <Icon
          color={isProblem(file) ? colors.danger : colors.primary}
          size={iconSize}
          strokeWidth={2}
        />
      )}
    </View>
  );
}

/** A face with the turning arc around it, while the file is moving in either direction. */
export function RingedFace({ file, busy, size }: { file: MockFile; busy: boolean; size: number }) {
  const box = size + 8;

  return (
    <View style={{ width: box, height: box, alignItems: 'center', justifyContent: 'center' }}>
      <FileFace file={file} height={size} iconSize={size * 0.56} radius={size / 2} width={size} />
      {busy ? <BusyRing size={box} /> : null}
    </View>
  );
}
