import { Path } from 'react-native-svg';

import type { Billow } from './scenery';

export function BillowShape({
  of,
  colors: [body, light],
}: {
  of: Billow;
  colors: readonly [body: string, light: string];
}) {
  return (
    <>
      <Path d={of.body} fill={body} />
      <Path d={of.light} fill={light} />
    </>
  );
}
