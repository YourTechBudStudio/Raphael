import { useLocalSearchParams } from 'expo-router';

import { CaptureScreen } from '../../modules/capture';

/** The composer, over one draft kept on this phone. */
export default function Capture() {
  const { draftId } = useLocalSearchParams<{ draftId: string }>();

  return <CaptureScreen draftId={draftId} />;
}
