import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { AnimatedPressable } from '@/components/ui/animated-pressable';
import { QueryErrorCard } from '@/components/query-error-card';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatMoney } from '@/lib/format';
import type { GroupSpending as Spending } from '@/types/api';

export function GroupSpending({ spending, pending, error, refreshing, onRetry }: {
  spending?: Spending; pending: boolean; error: Error | null; refreshing: boolean; onRetry: () => void;
}) {
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  const categories = spending?.categories ?? [];
  const visibleCategories = expanded ? categories : categories.slice(0, 3);
  return <View style={styles.section}>
    <ThemedText accessibilityRole="header" style={styles.heading}>Group spending</ThemedText>
    {error ? <QueryErrorCard title="Spending couldn’t refresh" error={error} onRetry={onRetry} retrying={refreshing} /> : null}
    {!spending && !error ? <ThemedText themeColor="textSecondary">{pending ? 'Loading spending…' : 'Spending unavailable'}</ThemedText> : null}
    {spending ? <>
      <ThemedView type="surface" style={styles.summary}>
        <ThemedText themeColor="textSecondary" style={styles.meta}>All time · {spending.expense_count} {spending.expense_count === 1 ? 'expense' : 'expenses'}</ThemedText>
        <ThemedText style={styles.total} accessibilityLabel={`Total spent: ${formatMoney(spending.total_minor, spending.currency_code, 'code')}`}>
          {formatMoney(spending.total_minor, spending.currency_code, 'code')}
        </ThemedText>
        <ThemedText style={styles.share}>Your share · {formatMoney(spending.your_share_minor, spending.currency_code, 'code')}</ThemedText>
        <ThemedText themeColor="textSecondary" style={styles.meta}>Uses saved group conversion rates. Repayments excluded.</ThemedText>
        {error ? <ThemedText themeColor="warning" style={styles.meta}>Last known spending · may be out of date</ThemedText> : null}
      </ThemedView>
      {spending.expense_count === 0 ? <ThemedText themeColor="textSecondary" style={styles.empty}>Add an expense to start tracking this group’s spending.</ThemedText> : <>
        <ThemedText style={styles.subheading}>By category</ThemedText>
        {visibleCategories.map(category => {
          const percent = spending.total_minor > 0 ? category.total_minor / spending.total_minor * 100 : 0;
          const name = category.category ?? 'Uncategorized';
          return <View key={category.category ?? '__uncategorized'} style={styles.category} accessible
            accessibilityLabel={`${name}: ${formatMoney(category.total_minor, spending.currency_code, 'code')}, ${Math.round(percent)} percent, ${category.expense_count} expenses`}>
            <View style={styles.categoryHeader}>
              <ThemedText style={styles.categoryName}>{name}</ThemedText>
              <ThemedText style={styles.amount}>{formatMoney(category.total_minor, spending.currency_code)}</ThemedText>
            </View>
            <View style={[styles.track, { backgroundColor: theme.border }]}>
              <View style={[styles.bar, { width: `${Math.min(100, Math.max(0, percent))}%`, backgroundColor: theme.interactive }]} />
            </View>
            <ThemedText themeColor="textSecondary" style={styles.meta}>{Math.round(percent)}% · {category.expense_count} {category.expense_count === 1 ? 'expense' : 'expenses'}</ThemedText>
          </View>;
        })}
        {categories.length > 3 ? <AnimatedPressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(value => !value)} style={styles.expand}>
          <ThemedText themeColor="interactive">{expanded ? 'Show fewer categories' : `View all ${categories.length} categories`}</ThemedText>
        </AnimatedPressable> : null}
      </>}
    </> : null}
  </View>;
}

const styles = StyleSheet.create({
  section: { marginTop: Spacing.four, gap: Spacing.two },
  heading: { fontSize: 17, lineHeight: 25, fontWeight: '600' },
  summary: { borderRadius: Radius.card, padding: Spacing.three, gap: Spacing.two },
  total: { fontSize: 28, lineHeight: 36, fontWeight: '500', fontVariant: ['tabular-nums'] },
  share: { fontSize: 15, lineHeight: 22, fontVariant: ['tabular-nums'] },
  meta: { fontSize: 13, lineHeight: 20 },
  subheading: { fontSize: 15, lineHeight: 22, fontWeight: '600', marginTop: Spacing.two },
  category: { paddingVertical: Spacing.two, gap: 6 },
  categoryHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: Spacing.two },
  categoryName: { flexGrow: 1, flexShrink: 1, textTransform: 'capitalize', fontSize: 15, lineHeight: 22 },
  amount: { fontSize: 15, lineHeight: 22, fontWeight: '500', fontVariant: ['tabular-nums'] },
  track: { height: 6, borderRadius: Radius.pill, overflow: 'hidden' },
  bar: { height: '100%', borderRadius: Radius.pill },
  expand: { minHeight: 48, justifyContent: 'center' },
  empty: { paddingVertical: Spacing.three },
});
