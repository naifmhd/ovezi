import { useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, Platform, StyleSheet, View, type KeyboardEvent, type ViewProps } from 'react-native';
import { ThemedText } from '@/components/themed-text';
import { HeaderAction } from '@/components/ui/header-action';
import { useTheme } from '@/hooks/use-theme';
import { keyboardOverlap } from '@/lib/keyboard-layout';

/** Measure the actual window position: native sheets and headers change the origin. */
export function KeyboardSafeView({ children, style, onLayout, modal = false, ...props }: ViewProps & { modal?: boolean }) {
  const viewport = useRef<View>(null);
  const keyboardTop = useRef<number | null>(Platform.OS === 'ios' ? Keyboard.metrics()?.screenY ?? null : null);
  const keyboardHeight = useRef(Platform.OS === 'ios' ? Keyboard.metrics()?.height ?? 0 : 0);
  const measurement = useRef(0);
  const [bottom, setBottom] = useState(0);
  const [visible, setVisible] = useState(() => Platform.OS === 'ios' && Keyboard.isVisible());
  const theme = useTheme();

  const measureOverlap = useCallback(() => {
    const revision = ++measurement.current;
    viewport.current?.measureInWindow((_x, y, _width, height) => {
      if (revision !== measurement.current) return;
      // RN Modal measures in its own window, while keyboard screenY uses screen coordinates.
      // Reserve the keyboard height there so stacked page sheets cannot undercount the inset.
      setBottom(keyboardTop.current === null ? 0 : modal ? keyboardHeight.current : keyboardOverlap(y, height, keyboardTop.current));
    });
  }, [modal]);

  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    function update(event: KeyboardEvent) {
      keyboardTop.current = event.endCoordinates.height > 0 ? event.endCoordinates.screenY : null;
      keyboardHeight.current = event.endCoordinates.height;
      setVisible(keyboardTop.current !== null && keyboardTop.current > 0);
      Keyboard.scheduleLayoutAnimation(event);
      measureOverlap();
    }
    function hide(event: KeyboardEvent) {
      keyboardTop.current = null;
      keyboardHeight.current = 0;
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
  }, [measureOverlap]);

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
