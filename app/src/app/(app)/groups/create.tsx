import { FormScreen } from '@/components/form-screen';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { FormField } from '@/components/auth/form-field';
import { FormMessage } from '@/components/auth/form-message';
import { PrimaryButton } from '@/components/auth/primary-button';
import { CurrencyPicker } from '@/components/currency-picker';
import { ThemedText } from '@/components/themed-text';
import { DEFAULT_CURRENCY_CODE } from '@/constants/currencies';
import { Spacing } from '@/constants/theme';
import { errorMessage } from '@/lib/api-client';
import { createGroup } from '@/lib/groups-api';
import { useAuthStore } from '@/stores/auth-store';

export default function CreateGroupScreen() {
  const queryClient = useQueryClient();
  const token = useAuthStore((state) => state.token)!;
  const user = useAuthStore((state) => state.user)!;
  const params = useLocalSearchParams<{ name?: string }>();
  const [name, setName] = useState(params.name ?? '');
  const [currency, setCurrency] = useState(user.default_currency_code ?? DEFAULT_CURRENCY_CODE);
  const currencyValue = currency ?? DEFAULT_CURRENCY_CODE;
  const mutation = useMutation({
    mutationFn: () =>
      createGroup(token, { name, reportingCurrencyCode: currencyValue.trim().toUpperCase() }),
    onSuccess: async (group) => {
      await queryClient.invalidateQueries({ queryKey: ['groups'] });
      router.replace({ pathname: '/(app)/groups/[id]', params: { id: group.id.toString() } });
    },
  });

  return <FormScreen title="New group" fallback="/(app)/(tabs)/groups" footer={<>
    {mutation.error ? <FormMessage>{errorMessage(mutation.error)}</FormMessage> : null}
    <PrimaryButton disabled={!name.trim() || currencyValue.trim().length !== 3} label="Create group"
      loadingLabel="Creating group…" loading={mutation.isPending} onPress={() => mutation.mutate()} />
  </>}>
    <View style={styles.heading}>
      <ThemedText style={styles.title}>What are you splitting?</ThemedText>
      <ThemedText themeColor="textSecondary">You can invite people and add placeholders after creating the group.</ThemedText>
    </View>
    <FormField autoCapitalize="words" autoFocus label="Group name" onChangeText={setName} placeholder="Malé weekend" value={name} />
    <CurrencyPicker label="Group currency" onChange={setCurrency} value={currencyValue} />
    <ThemedText style={styles.hint} themeColor="textSecondary">
      Balances are reported in this currency. The group owner can configure conversion rates.
    </ThemedText>
  </FormScreen>;
}

const styles = StyleSheet.create({
  heading: { gap: 8, marginBottom: Spacing.three },
  title: { fontSize: 29, lineHeight: 37, fontWeight: '600', letterSpacing: -0.7 },
  hint: { fontSize: 13, lineHeight: 19 },
});
