import { Circle, Defs, G, Path, Rect } from 'react-native-svg';

import { firs, once, type PlateProps, Wash } from '../../../../ui/illustration';

const geometry = once(() => ({ back: firs(174, 24, 2), front: firs(194, 34, 7) }));

/** An alpine range at first light, fading into mist above two ranks of firs. */
export function Mountains({ tones, id }: PlateProps) {
  const { back, front } = geometry();

  return (
    <G>
      <Defs>
        <Wash
          id={`${id}-sky`}
          stops={[
            [0, tones.paper],
            [0.4, tones.haze],
            [0.9, tones.glow],
          ]}
        />
        <Wash
          id={`${id}-mist`}
          stops={[
            [0, tones.paper, 0],
            [1, tones.paper, 0.9],
          ]}
        />
      </Defs>
      <Rect fill={`url(#${id}-sky)`} height={204} width={420} />
      <Circle cx={262} cy={66} fill="#ffffff" opacity={0.85} r={15} />
      <Path
        d="M-4 128L34 100L74 126L132 86L186 128L232 92L286 124L330 98L392 72L424 92V204H-4Z"
        fill={tones.haze}
      />
      <Path
        d="M-4 152L62 90L112 140L172 78L236 142L262 122L334 48L390 112L408 98L424 110V204H-4Z"
        fill={tones.light}
      />
      <Path
        d="M62 90L112 140L140 172H84L74 134L60 112ZM172 78L236 142L262 172H196L188 130L168 104ZM334 48L390 112L424 156V172H362L352 124L330 86Z"
        fill={tones.mid}
        opacity={0.7}
      />
      <Path
        d="M62 90L82 110L70 106L60 114L52 107L44 107ZM172 78L195 101L181 98L170 107L161 99L151 100ZM334 48L359 77L345 73L333 86L321 74L306 77Z"
        fill="#ffffff"
      />
      <Rect fill={`url(#${id}-mist)`} height={62} width={420} y={110} />
      <Path d={back} fill={tones.mid} />
      <Path d={front} fill={tones.deep} />
    </G>
  );
}
