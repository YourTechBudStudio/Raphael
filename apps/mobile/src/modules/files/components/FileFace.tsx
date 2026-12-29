import { Image } from 'expo-image';
import {
  File,
  FileText,
  Image as ImageIcon,
  Presentation,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react-native';
import { View } from 'react-native';

import { BusyRing, colors } from '../../../ui';
import { useFilePicture, type PictureSource } from '../client/picture';
import { fileTypeOf, type FileType } from '../file-type.ts';

const ICONS: Record<FileType, LucideIcon> = {
  photo: ImageIcon,
  pdf: FileText,
  slides: Presentation,
  other: File,
};
const GROUND: Record<FileType, string> = {
  photo: colors.wave,
  pdf: colors.peach,
  slides: colors.primarySoft,
  other: colors.wave,
};

export interface FileFaceProps {
  file: PictureSource;
  size: number;
  radius: number;
  /** Left out, the icon grows with the face. */
  iconSize?: number | undefined;
  /** Something is wrong with it: a warning takes the picture's place, so color is not the only cue. */
  problem?: boolean | undefined;
}

/** What a file looks like before its name is read: the photo itself, or its type's icon on a tint. */
export function FileFace({
  file,
  size,
  radius,
  iconSize = size * 0.55,
  problem = false,
}: FileFaceProps) {
  const type = fileTypeOf(file.mediaType);
  const { uri, onError } = useFilePicture(file);
  const Icon = problem ? TriangleAlert : ICONS[type];

  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        overflow: 'hidden',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: problem ? colors.cardWarm : GROUND[type],
      }}
    >
      {uri !== null && !problem ? (
        <Image
          accessible={false}
          contentFit="cover"
          onError={onError}
          source={uri}
          style={{ width: '100%', height: '100%' }}
        />
      ) : (
        <Icon color={problem ? colors.danger : colors.primary} size={iconSize} strokeWidth={2} />
      )}
    </View>
  );
}

/** A round face with the turning arc around it while the file is moving in either direction. */
export function RingedFace({
  file,
  size,
  busy,
  problem,
}: Omit<FileFaceProps, 'radius'> & { busy: boolean }) {
  const box = size + 8;

  return (
    <View style={{ width: box, height: box, alignItems: 'center', justifyContent: 'center' }}>
      <FileFace file={file} problem={problem} radius={size / 2} size={size} />
      {busy ? <BusyRing size={box} /> : null}
    </View>
  );
}
