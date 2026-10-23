import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Linking, Share, View } from 'react-native';
import { Image } from 'expo-image';
import { PrimaryButton } from '@/components/auth/primary-button';
import { ThemedText } from '@/components/themed-text';
import { Disclosure } from '@/components/ui/disclosure';
import { HeaderAction } from '@/components/ui/header-action';
import { ApiError, errorMessage } from '@/lib/api-client';
import type { ItemSplit } from '@/lib/expense-documents-api';
import { calculateItemSplit } from '@/lib/item-split';
import { closeClaimSession, createClaimSession, fetchClaimSession, matchesClaimSnapshot, resetClaimParticipant, revokeClaimSession, type ClaimContext, type ClaimSession } from '@/lib/receipt-claims-api';
import { receiptQrDataUrl } from '@/lib/receipt-qr';
import { useAuthStore } from '@/stores/auth-store';

export function ReceiptClaimSharing({ split, total, context, participantKeys, onImport }: {
  split: ItemSplit; total: number; context: ClaimContext; participantKeys: string[]; onImport: (split: ItemSplit) => void;
}) {
  const token = useAuthStore(state => state.token)!;
  const [session, setSession] = useState<ClaimSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [resetId, setResetId] = useState<string | null>(null);
  const inFlight = useRef(false);
  const polling = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const sessionId = session?.id;
  const sessionStatus = session?.status;
  const shareUrl = sessionStatus === 'open' ? session?.url : undefined;
  const qr = useMemo(() => shareUrl ? receiptQrDataUrl(shareUrl) : null, [shareUrl]);
  const matches = !session || matchesClaimSnapshot(session, split, total, context, participantKeys);
  const assigned = session?.item_split.items.filter(item => item.weights.length > 0).length ?? 0;
  async function run(action: () => Promise<ClaimSession>, success?: (value: ClaimSession) => void) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(null);
    try { const value = await action(); if (mounted.current) { setSession(value); success?.(value); } }
    catch (e) { if (mounted.current) setError(errorMessage(e)); }
    finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  }
  // Poll only while foregrounded. Explicit close checks the revision again on the server.
  useEffect(() => {
    if (!sessionId || sessionStatus !== 'open') return;
    let cancelled = false;
    const timer = setInterval(async () => {
      if (inFlight.current || polling.current || AppState.currentState === 'background') return;
      polling.current = true;
      try { const value = await fetchClaimSession(token, sessionId); if (!cancelled && !inFlight.current) { setSession(current => current && current.revision > value.revision ? current : value); } }
      catch (e) { if (!cancelled && !inFlight.current) setError(errorMessage(e)); }
      finally { polling.current = false; }
    }, 5000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [sessionId, sessionStatus, token]);
  function create() {
    try {
      calculateItemSplit({ ...split, items: split.items.map(item => ({ ...item, weights: item.weights.length ? item.weights : [{ key: participantKeys[0], weight: 1 }] })) }, total, participantKeys);
    } catch (e) { setError(errorMessage(e)); return; }
    setNotice(null);
    void run(() => createClaimSession(token, split, total, context, participantKeys));
  }
  async function importClaims() {
    if (!session || !matches) return;
    await run(async () => {
      try { return await closeClaimSession(token, session); }
      catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          const latest = await fetchClaimSession(token, session.id);
          if (mounted.current) setSession(latest);
        }
        throw e;
      }
    }, value => { onImport(value.item_split); setNotice('Claims imported. Review everyone’s total below, then use the item split and save the expense.'); });
  }
  return <Disclosure title="Let people claim their items">
    <ThemedText themeColor="textSecondary">Share a link or QR code. Each person chooses their name and selects what they had, without an account. Shared items can have more than one owner.</ThemedText>
    {!session || session.status !== 'open' ? <>
      {notice ? <ThemedText accessibilityLiveRegion="polite">{notice}</ThemedText> : null}
      {session ? <ThemedText themeColor="textSecondary">This link is {session.status}.</ThemedText> : null}
      {session?.status === 'closed' && matches ? <HeaderAction disabled={busy} onPress={() => { onImport(session.item_split); setNotice('Closed claims imported. Review the totals, then use the item split and save the expense.'); }}><ThemedText themeColor="interactive">Import closed claims for review</ThemedText></HeaderAction> : null}
      <ThemedText themeColor="textSecondary">Anyone with the link can see the receipt items, total and participant names. The receipt photo and group balances stay private. Links expire after 24 hours.</ThemedText>
      <PrimaryButton label={session ? 'Create a new claiming link' : 'Create claiming link'} disabled={participantKeys.length < 2} loading={busy} onPress={create} />
    </> : <>
      {qr ? <View style={{ alignItems: 'center', paddingVertical: 8 }}><Image accessible source={{ uri: qr }} accessibilityLabel="QR code for receipt item claiming" style={{ width: 216, height: 216, backgroundColor: '#fff', maxWidth: '100%' }} contentFit="contain" /></View> : null}
      <ThemedText selectable style={{ fontSize: 13, lineHeight: 20 }} themeColor="textSecondary">{session.url}</ThemedText>
      <PrimaryButton label="Share claiming link" disabled={busy} onPress={() => { void Share.share({ message: `Choose your items for ${session.label}: ${session.url}` }).catch(e => setError(errorMessage(e))); }} />
      <HeaderAction onPress={() => { void Linking.openURL(session.url).catch(e => setError(errorMessage(e))); }}><ThemedText themeColor="interactive">Open my claiming page</ThemedText></HeaderAction>
      <ThemedText accessibilityLiveRegion="polite">{session.participants.filter(p => p.submitted).length} of {session.participants.length} people submitted · {assigned} of {session.item_split.items.length} items assigned</ThemedText>
      <ThemedText themeColor="textSecondary">Expires {new Date(session.expires_at).toLocaleString()}. Claims refresh every few seconds.</ThemedText>
      <Disclosure title="People and name recovery">
        <ThemedText themeColor="textSecondary">Names are reserved to one browser. Reset a name if someone chose incorrectly or lost access. This removes that person’s claims and lets them join again.</ThemedText>
        {session.participants.map(person => <View key={person.id} style={{ gap: 4 }}>
          <ThemedText>{person.name} · {person.submitted ? 'Submitted' : person.joined ? 'Choosing items' : 'Not joined'}</ThemedText>
          {person.joined ? resetId === person.id ? <>
            <ThemedText themeColor="warning">Remove {person.name}’s selections and release their name?</ThemedText>
            <HeaderAction disabled={busy} onPress={() => { void run(() => resetClaimParticipant(token, session.id, person.id), () => setResetId(null)); }}><ThemedText themeColor="danger">Reset {person.name}</ThemedText></HeaderAction>
            <HeaderAction onPress={() => setResetId(null)}><ThemedText themeColor="interactive">Keep selections</ThemedText></HeaderAction>
          </> : <HeaderAction disabled={busy} onPress={() => setResetId(person.id)}><ThemedText themeColor="interactive">Release {person.name}’s name</ThemedText></HeaderAction> : null}
        </View>)}
      </Disclosure>
      {!matches ? <ThemedText themeColor="warning">The receipt details or participants changed. Close this link and create a new one before importing.</ThemedText> : <ThemedText themeColor="textSecondary">Close and import replaces the assignments in this editor with the latest claims. You can finish unclaimed items yourself. Your expense is saved only after your final review.</ThemedText>}
      <HeaderAction disabled={busy} onPress={() => { void run(() => fetchClaimSession(token, session.id)); }}><ThemedText themeColor="interactive">{busy ? 'Updating claims…' : 'Refresh claims'}</ThemedText></HeaderAction>
      <HeaderAction disabled={busy || !matches} onPress={() => { void importClaims(); }}><ThemedText themeColor="interactive">Close link and import claims</ThemedText></HeaderAction>
      <HeaderAction disabled={busy} onPress={() => { void run(() => revokeClaimSession(token, session.id), () => setNotice('Link closed. Your current assignments have been kept.')); }}><ThemedText themeColor="danger">Close link without importing</ThemedText></HeaderAction>
    </>}
    {error ? <ThemedText accessibilityRole="alert" themeColor="danger">{error}</ThemedText> : null}
  </Disclosure>;
}
