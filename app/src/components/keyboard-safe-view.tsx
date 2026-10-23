import { useEffect, useRef, useState } from 'react';
import { Keyboard, Platform, StyleSheet, View, type KeyboardEvent, type ViewProps } from 'react-native';
import { ThemedText } from '@/components/themed-text';
import { HeaderAction } from '@/components/ui/header-action';
import { useTheme } from '@/hooks/use-theme';
import { keyboardOverlap } from '@/lib/keyboard-layout';

/** Measure the actual window position: native sheets and headers change the origin. */
export function KeyboardSafeView({ children, style, onLayout, ...props }: ViewProps) {
  const viewport = useRef<View>(null);
  const keyboardTop = useRef<number | null>(Platform.OS === 'ios' ? Keyboard.metrics()?.screenY ?? null : null);
  const measurement = useRef(0);
  const [bottom, setBottom] = useState(0);
  const [visible, setVisible] = useState(() => Platform.OS === 'ios' && Keyboard.isVisible());
  const theme = useTheme();

  function measureOverlap() {
    const revision = ++measurement.current;
    viewport.current?.measureInWindow((_x, y, _width, height) => {
      if (revision !== measurement.current) return;
      setBottom(keyboardTop.current === null ? 0 : keyboardOverlap(y, height, keyboardTop.current));
    });
  }

  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    function update(event: KeyboardEvent) {
      keyboardTop.current = event.endCoordinates.height > 0 ? event.endCoordinates.screenY : null;
      setVisible(keyboardTop.current !== null && keyboardTop.current > 0);
      Keyboard.scheduleLayoutAnimation(event);
      measureOverlap();
    }
    function hide(event: KeyboardEvent) {
      keyboardTop.current = null;
      measurement.current++;
      Keyboard.scheduleLayoutAnimation(event);
      setBottom(0);
      setVisible(false);
    }
    const subscriptions = [
      Keyboard.addListener('keyboardWillChangeFrame', update),
      Keyboard.addListener('keyboardWillShow', update),
      Keyboard.addListener('keyboardDidShow', update),
      Keyboard.addListener('keyboardWillHide', hide),
    ];
    function cleanup() { measurement.current++; subscriptions.forEach(subscription => subscription.remove()); }
    return cleanup;
  }, []);

  return <View {...props} ref={viewport} collapsable={false} style={style} onLayout={event => {
    onLayout?.(event);
    if (Platform.OS === 'ios') measureOverlap();
  }}>
    <View style={[styles.content, { paddingBottom: bottom }]}>
      {children}
      {visible ? <View style={[styles.dismiss, { backgroundColor: theme.surface }]}>
        <HeaderAction accessibilityLabel="Dismiss keyboard" onPress={Keyboard.dismiss}>
          <ThemedText themeColor="interactive" style={styles.done}>Done</ThemedText>
        </HeaderAction>
      </View> : null}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  content: { flex: 1 },
  dismiss: { paddingHorizontal: 24, alignItems: 'flex-end' },
  done: { fontWeight: '600' },
});
