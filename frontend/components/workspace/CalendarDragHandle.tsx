import { useMemo, useRef, type PointerEvent } from 'react';
import { Platform, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { GripVertical } from 'lucide-react-native';

interface CalendarDragHandleProps {
  id: string;
  name: string;
  color: string;
  onWebStart: (event: PointerEvent<HTMLElement>) => void;
  onNativeStart: (x: number, y: number) => boolean;
  onNativeMove: (x: number, y: number) => void;
  onNativeEnd: (x: number, y: number, cancelled: boolean) => void;
}

export default function CalendarDragHandle(props: CalendarDragHandleProps) {
  const callbacks = useRef(props);
  callbacks.current = props;
  const active = useRef(false);
  const pan = useMemo(() => Gesture.Pan().minDistance(2).maxPointers(1).runOnJS(true)
    .onStart(event => {
      active.current = callbacks.current.onNativeStart(event.absoluteX - event.translationX, event.absoluteY - event.translationY);
    })
    .onUpdate(event => {
      if (active.current) callbacks.current.onNativeMove(event.absoluteX, event.absoluteY);
    })
    .onFinalize((event, success) => {
      if (active.current) callbacks.current.onNativeEnd(event.absoluteX, event.absoluteY, !success);
      active.current = false;
    }), []);
  const id = 'drag-event-' + props.id;
  const label = 'Kéo đổi giờ ' + props.name;
  const position = { position: 'absolute', right: 5, bottom: 0, width: 44, height: 44,
    alignItems: 'center', justifyContent: 'center' } as const;

  if (Platform.OS === 'web') {
    return (
      <div data-testid={id} aria-label={label} onPointerDown={props.onWebStart}
        style={{ ...position, display: 'flex', touchAction: 'none', cursor: 'grab' }}>
        <GripVertical size={20} color={props.color} />
      </div>
    );
  }

  return (
    <GestureDetector gesture={pan}>
      <View testID={id} accessible accessibilityLabel={label} style={position}>
        <GripVertical size={20} color={props.color} />
      </View>
    </GestureDetector>
  );
}
