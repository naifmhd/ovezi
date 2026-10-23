const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const ts = require('typescript');

function load(name, mocks = {}, globals = {}) {
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/lib', name + '.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, require: (id) => {
    if (id in mocks) return mocks[id];
    throw new Error('Unexpected import: ' + id);
  }, Error, URL, Headers, AbortController, setTimeout, clearTimeout, process: { env: { EXPO_PUBLIC_API_URL: 'https://api.example.test/api/v1' } }, ...globals });
  return module.exports;
}

function incomingLinkParams(path, initial) {
  const { redirectSystemPath } = load('../app/+native-intent');
  const { extractExpoPathFromURL } = require('expo-router/build/fork/extractPathFromURL');
  const { parseQueryParams } = require('expo-router/build/fork/getStateFromPath-forks');
  return parseQueryParams(extractExpoPathFromURL([], redirectSystemPath({ path, initial })), { name: 'auth' });
}

test('group initials distinguish names and keep Unicode characters intact', () => {
  const { groupInitials } = load('group-identity');
  assert.equal(groupInitials('  Friday   Coffee Club '), 'FC');
  assert.equal(groupInitials('Bali'), 'B');
  assert.equal(groupInitials('މާލެ ދަތުރު'), 'މދ');
  assert.equal(groupInitials(''), 'G');
});

test('search and paginated group requests preserve cancellation and encoded filters', async () => {
  const calls = [];
  const api = { apiRequest: async (url, options) => { calls.push({ url, options }); return { data: {} }; } };
  const controller = new AbortController();
  await load('search-api', { '@/lib/api-client': api }).searchOvezi('session', 'coffee & dinner', controller.signal);
  await load('groups-api', { '@/lib/api-client': api, '@/lib/upload-file': {} }, { URLSearchParams }).fetchGroupsPage('session', 'archived', 'home & food', 3, controller.signal);
  assert.equal(calls[0].url, '/search?q=coffee%20%26%20dinner');
  const params = new URL(calls[1].url, 'https://example.test').searchParams;
  assert.equal(params.get('status'), 'archived');
  assert.equal(params.get('q'), 'home & food');
  assert.equal(params.get('page'), '3');
  assert.equal(params.get('per_page'), '30');
  for (const call of calls) assert.equal(call.options.signal, controller.signal);
});

function loadAuthApi(api) {
  return load('auth-api', {
    '@/lib/api-client': api,
    'expo-device': {},
    'react-native': { Platform: { OS: 'ios' } },
    '@/stores/expense-draft-store': {},
  });
}

function pushDeviceHarness() {
  const saved = new Map();
  const calls = { registered: 0, revoked: 0, prompted: 0 };
  const steps = [];
  let permission = { status: 'granted', granted: true, canAskAgain: true };
  let register = async () => { calls.registered++; };
  let revoke = async () => { calls.revoked++; };
  const mocks = {
    'expo-constants': { expoConfig: { extra: { eas: { projectId: 'test-project' } } } },
    'expo-device': { modelName: 'test-phone' },
    'react-native': { Platform: { OS: 'ios' } },
    'expo-secure-store': {
      getItemAsync: async key => saved.get(key) ?? null,
      setItemAsync: async (key, value) => { saved.set(key, value); },
      deleteItemAsync: async key => { saved.delete(key); },
    },
    'expo-notifications': {
      setNotificationHandler: () => {},
      IosAuthorizationStatus: { PROVISIONAL: 3 },
      AndroidImportance: { DEFAULT: 3 },
      setNotificationChannelAsync: async () => { steps.push('channel'); },
      getPermissionsAsync: async () => permission,
      requestPermissionsAsync: async () => {
        steps.push('permission');
        calls.prompted++;
        permission = { status: 'granted', granted: true, canAskAgain: true };
        return permission;
      },
      getExpoPushTokenAsync: async () => ({ data: 'ExponentPushToken[test-device]' }),
    },
    '@/lib/notifications-api': {
      registerPushToken: (...args) => register(...args),
      revokePushToken: (...args) => revoke(...args),
    },
  };
  return {
    calls, steps,
    platform: value => { mocks['react-native'].Platform.OS = value; },
    pushToken: value => { mocks['expo-notifications'].getExpoPushTokenAsync = value; },
    restart: () => load('push-notifications', mocks),
    permission: value => { permission = value; },
    register: value => { register = value; },
    revoke: value => { revoke = value; },
  };
}

test('disabling push persists across restart and only explicit enabling registers again', async () => {
  const h = pushDeviceHarness();
  let push = h.restart();
  await push.syncPushToken('session');
  await push.disablePushDevice('session');
  push = h.restart();
  assert.equal(await push.syncPushToken('session'), null);
  assert.equal(await push.hasRegisteredPushDevice(), false);
  assert.equal(h.calls.registered, 1);
  assert.equal(h.calls.revoked, 1);
  await push.syncPushToken('session', true);
  assert.equal(await push.hasRegisteredPushDevice(), true);
  assert.equal(h.calls.registered, 2);
});

test('push only prompts on explicit enable and respects blocked phone permission', async () => {
  const h = pushDeviceHarness();
  const push = h.restart();
  h.permission({ status: 'undetermined', granted: false, canAskAgain: true });
  assert.equal(await push.syncPushToken('session'), null);
  assert.equal(h.calls.prompted, 0);
  await push.syncPushToken('session', true);
  assert.equal(h.calls.prompted, 1);
  h.permission({ status: 'denied', granted: false, canAskAgain: false });
  assert.equal(await push.syncPushToken('session', true), null);
  assert.equal(await push.hasRegisteredPushDevice(), false);
  assert.equal(h.calls.revoked, 1);
  assert.equal(h.calls.prompted, 1);
});

test('iOS provisional permission can register for quiet notifications', async () => {
  const h = pushDeviceHarness();
  h.permission({ status: 'undetermined', granted: false, canAskAgain: true, ios: { status: 3 } });
  const push = h.restart();
  await push.syncPushToken('session');
  assert.equal((await push.notificationPermissionState()).status, 'granted');
  assert.equal(await push.hasRegisteredPushDevice(), true);
  assert.equal(h.calls.prompted, 0);
});

test('failed push registration or revocation never reports a completed setting change', async () => {
  const h = pushDeviceHarness();
  const push = h.restart();
  h.register(async () => { throw new Error('Registration unavailable'); });
  await assert.rejects(push.syncPushToken('session', true), /Registration unavailable/);
  assert.equal(await push.hasRegisteredPushDevice(), false);
  h.register(async () => {});
  await push.syncPushToken('session', true);
  h.revoke(async () => { throw new Error('Revocation unavailable'); });
  await assert.rejects(push.disablePushDevice('session'), /Revocation unavailable/);
  assert.equal(await push.hasRegisteredPushDevice(), true);
});

test('turning push off wins over an in-flight automatic device registration', async () => {
  const h = pushDeviceHarness();
  let finishRegistration;
  h.register(() => new Promise(resolve => { finishRegistration = resolve; }));
  const push = h.restart();
  const syncing = push.syncPushToken('session');
  const disabling = push.disablePushDevice('session');
  await new Promise(resolve => setImmediate(resolve));
  finishRegistration();
  await Promise.all([syncing, disabling]);
  assert.equal(await push.hasRegisteredPushDevice(), false);
  assert.equal(await push.syncPushToken('session'), null);
  assert.equal(h.calls.revoked, 1);
});

test('verification links keep their complete signature through native routing and the API request', async () => {
  const signed = 'https://api.example.test/api/v1/auth/email/verify/1/' + 'a'.repeat(40)
    + '?expires=1900000000&signature=' + 'b'.repeat(64);
  const requests = [];
  const api = load('api-client', {}, { fetch: async (url) => {
    requests.push(url);
    return { ok: true, status: 204 };
  } });
  const { verifyEmail } = loadAuthApi(api);

  for (const initial of [true, false]) {
    for (const prefix of ['ovezi://', 'https://api.example.test/', '/']) {
      const params = incomingLinkParams(prefix + 'auth/verify-email?verification_url=' + encodeURIComponent(signed), initial);
      assert.equal(params.verification_url, signed);
      assert.equal(params.signature, undefined);
      await verifyEmail(params.verification_url);
    }
  }
  assert.equal(requests.length, 6);
  requests.forEach((url) => assert.equal(url, signed));
});

test('native password reset and invitation links preserve encoded values', () => {
  const email = 'person+travel@example.test';
  const token = 'a'.repeat(64);
  const params = incomingLinkParams('ovezi://auth/reset-password?token=' + token + '&email=' + encodeURIComponent(email), false);
  assert.equal(params.token, token);
  assert.equal(params.email, email);
  assert.equal(incomingLinkParams('ovezi://group-invites/accept?token=' + token, true).token, token);
});

test('native link normalization leaves unrelated and malformed paths unchanged', () => {
  const { redirectSystemPath } = load('../app/+native-intent');
  for (const path of ['/profile', 'ovezi://groups/42', 'thirdparty://callback?code=123', 'ovezi://[invalid', '']) {
    assert.equal(redirectSystemPath({ path, initial: true }), path);
  }
});

test('verification links still reject an external API origin after native routing', async () => {
  const api = load('api-client', {}, { fetch: async () => assert.fail('Must not request another origin') });
  const { verifyEmail } = loadAuthApi(api);
  const params = incomingLinkParams('ovezi://auth/verify-email?verification_url=' + encodeURIComponent('https://external.example/verify?signature=123'), true);
  await assert.rejects(verifyEmail(params.verification_url), /does not belong to Ovezi/);
});

test('appearance Auto follows the device and explicit choices override it', () => {
  const applied = [];
  const appearance = load('appearance', {
    'expo-secure-store': {},
    'react-native': { Platform: { OS: 'ios' }, Appearance: { setColorScheme: (value) => applied.push(value) } },
  });
  assert.equal(appearance.resolveColorScheme('auto', 'dark'), 'dark');
  assert.equal(appearance.resolveColorScheme('auto', 'light'), 'light');
  assert.equal(appearance.resolveColorScheme('auto', 'unspecified'), 'light');
  assert.equal(appearance.resolveColorScheme('light', 'dark'), 'light');
  assert.equal(appearance.resolveColorScheme('dark', 'light'), 'dark');
  ['dark', 'light', 'auto'].forEach(appearance.applyNativeAppearance);
  assert.deepEqual(applied, ['dark', 'light', 'unspecified']);
});

test('appearance preference restores from storage and rejects invalid saved values', async () => {
  let saved = null;
  const appearance = load('appearance', {
    'expo-secure-store': { getItemAsync: async () => saved, setItemAsync: async (_key, value) => { saved = value; } },
    'react-native': { Platform: { OS: 'android' } },
  });
  assert.equal(await appearance.readAppearance(), 'auto');
  await appearance.writeAppearance('dark');
  assert.equal(await appearance.readAppearance(), 'dark');
  await appearance.writeAppearance('auto');
  assert.equal(await appearance.readAppearance(), 'auto');
  saved = 'invalid';
  assert.equal(await appearance.readAppearance(), 'auto');
});

test('unavailable appearance storage does not block startup or an immediate theme change', async () => {
  const applied = [];
  const { useAppearanceStore: store } = load('../stores/appearance-store', {
    zustand: require('zustand'),
    '@/lib/appearance': {
      readAppearance: async () => { throw Error('storage unavailable'); },
      writeAppearance: async () => { throw Error('storage unavailable'); },
      applyNativeAppearance: (value) => applied.push(value),
    },
  });
  await store.getState().hydrate();
  assert.equal(store.getState().hydrated, true);
  assert.equal(store.getState().preference, 'auto');
  const save = store.getState().setPreference('dark');
  assert.equal(store.getState().preference, 'dark');
  await save;
  assert.equal(store.getState().saving, false);
  assert.match(store.getState().error, /could not be saved/);
  assert.deepEqual(applied, ['auto', 'dark']);
});

test('live updates resolve the installed native Pusher bundle through Metro interop', () => {
  const nativeModule = { exports: {} };
  const nativeBundle = fs.readFileSync(require.resolve('pusher-js/dist/react-native/pusher.js'), 'utf8');
  vm.runInNewContext(nativeBundle, {
    module: nativeModule,
    require: (name) => {
      assert.equal(name, '@react-native-community/netinfo');
      return { fetch: async () => ({ type: 'wifi' }), addEventListener: () => () => {} };
    },
    setTimeout, clearTimeout, setInterval, clearInterval,
  });
  const { resolvePusherConstructor } = load('pusher-client');
  const nativePusher = nativeModule.exports.Pusher;
  assert.equal(typeof nativePusher, 'function');
  assert.equal(resolvePusherConstructor(nativeModule.exports), nativePusher);
  assert.equal(resolvePusherConstructor({ default: nativeModule.exports }), nativePusher);
  assert.equal(typeof nativePusher.prototype.connect, 'function');
});

test('live updates retain the installed web client export and reject invalid modules', () => {
  const { resolvePusherConstructor } = load('pusher-client');
  const webModule = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('pusher-js/dist/web/pusher.js'), 'utf8'), {
    module: webModule, exports: webModule.exports, self: {},
    setTimeout, clearTimeout, setInterval, clearInterval,
  });
  const WebPusher = webModule.exports;
  assert.equal(typeof WebPusher, 'function');
  assert.equal(resolvePusherConstructor({ default: WebPusher }), WebPusher);
  assert.equal(resolvePusherConstructor(WebPusher), WebPusher);
  assert.throws(() => resolvePusherConstructor({ default: {} }), /Pusher constructor/);
});

test('native sockets use the API website origin while retaining the Reverb destination', () => {
  const calls = [];
  class NativeWebSocket {
    constructor(...args) { calls.push(args); }
  }
  const { configureNativePusherOrigin } = load('pusher-client', {}, { WebSocket: NativeWebSocket });
  const client = { Runtime: {} };
  configureNativePusherOrigin(client, 'https://ovezi.ninesixty.mv/api/v1');
  const socket = client.Runtime.createWebSocket('wss://reverb.example.test/app/public-key');
  assert(socket instanceof NativeWebSocket);
  assert.equal(calls[0][0], 'wss://reverb.example.test/app/public-key');
  assert.equal(calls[0][1], undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0][2])), {
    headers: { Origin: 'https://ovezi.ninesixty.mv' },
  });
});

test('request timeout covers a response whose body stalls', async () => {
  const api = load('api-client', {}, {
    setTimeout: (fn) => setTimeout(fn, 5),
    fetch: async (_url, { signal }) => ({ ok: true, status: 200, json: () => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))) }),
  });
  await assert.rejects(api.apiRequest('/expenses'), /connection took too long/);
});

test('credentials are never sent to a different origin', async () => {
  let calls = 0;
  const api = load('api-client', {}, { fetch: async () => { calls++; } });
  await assert.rejects(api.apiRequest('https://evil.example/me', { token: 'secret' }), /does not belong/);
  assert.equal(calls, 0);
});

test('caller cancellation is propagated without calling it a timeout', async () => {
  const controller = new AbortController();
  const api = load('api-client', {}, { fetch: (_url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('cancelled')))) });
  const pending = api.apiRequest('/expenses', { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, /cancelled/);
});

function financialHarness() {
  const storage = new Map();
  const session = { user: { id: 12 }, token: 'session-a' };
  const calls = [];
  let fail = true;
  class ApiError extends Error { constructor(status) { super('API error'); this.status = status; } }
  const mocks = {
    'expo-crypto': { CryptoDigestAlgorithm: { SHA256: 'sha256' }, digestStringAsync: async (_algorithm, value) => crypto.createHash('sha256').update(value).digest('hex'), randomUUID: crypto.randomUUID },
    '@/lib/draft-storage': { draftStorage: { getItem: async (key) => storage.get(key), setItem: async (key, value) => storage.set(key, value), removeItem: async (key) => storage.delete(key) } },
    '@/stores/auth-store': { useAuthStore: { getState: () => session } },
    '@/lib/api-client': { ApiError, apiRequest: async (_path, options) => { calls.push(options); if (fail) throw new Error('connection lost'); return { id: 9 }; } },
  };
  return { storage, calls, session, mocks, succeed: () => { fail = false; }, api: () => load('financial-request', mocks) };
}

test('a restart and renewed session safely retry the same account submission', async () => {
  const h = financialHarness();
  await assert.rejects(h.api().financialRequest('/expenses', 'session-a', { amount_minor: 1250 }), /connection lost/);
  assert.equal(h.storage.size, 1);
  h.session.token = 'session-b';
  h.succeed();
  await h.api().financialRequest('/expenses', 'session-b', { amount_minor: 1250 });
  assert.equal(h.calls[0].headers['Idempotency-Key'], h.calls[1].headers['Idempotency-Key']);
  assert.equal(h.storage.size, 0);
  for (const value of h.storage.values()) assert(!value.includes('session'));
});

test('a new successful intent gets a new key and concurrent taps share one request', async () => {
  const h = financialHarness(); h.succeed(); const api = h.api();
  await Promise.all([api.financialRequest('/expenses', 'session-a', { amount_minor: 1250 }), api.financialRequest('/expenses', 'session-a', { amount_minor: 1250 })]);
  assert.equal(h.calls.length, 1);
  await api.financialRequest('/expenses', 'session-a', { amount_minor: 1250 });
  assert.notEqual(h.calls[0].headers['Idempotency-Key'], h.calls[1].headers['Idempotency-Key']);
});

test('financial saves refuse a stale account session', async () => {
  const h = financialHarness();
  await assert.rejects(h.api().financialRequest('/expenses', 'other-session', {}), /Sign in again/);
  assert.equal(h.calls.length, 0);
});


test('patched URI decoding stays compatible with Expo routing and handles hostile input', () => {
  const query = require('query-string');
  assert.equal(query.parse('name=Ahmed%20Umar&currency=MVR').name, 'Ahmed Umar');
  assert.equal(query.stringify({name:'Ahmed Umar'}), 'name=Ahmed%20Umar');
  const started = performance.now();
  query.parse('value=' + '%E0%A4%A'.repeat(10000));
  assert(performance.now() - started < 1000, 'Malformed URI decoding must remain bounded');
  const xcode = require('xcode');
  const project = xcode.project('/tmp/unused.xcodeproj');
  project.hash = { project: { objects: {} } };
  assert.match(project.generateUuid(), /^[A-F0-9]{24}$/);
});


test('expired replay receipts remain protected from another submission', async () => {
  const h = financialHarness();
  h.mocks['@/lib/api-client'].apiRequest = async () => { throw new h.mocks['@/lib/api-client'].ApiError(410); };
  await assert.rejects(h.api().financialRequest('/settlements', 'session-a', { amount_minor: 1250 }));
  const original = [...h.storage.values()][0];
  await assert.rejects(h.api().financialRequest('/settlements', 'session-a', { amount_minor: 1250 }));
  assert.equal([...h.storage.values()][0], original);
});

test('signup always explains missing fields and mismatched passwords before submission', () => {
  const { registrationValidationMessage: validate } = load('registration-validation');
  assert.match(validate(' ', '', '', ''), /name/);
  assert.match(validate('Naif', 'bad', '', ''), /valid email/);
  assert.match(validate('Naif', 'naif@example.test', '123', '123'), /8 characters/);
  assert.match(validate('Naif', 'naif@example.test', 'password123', ''), /Repeat your password/);
  assert.match(validate('Naif', 'naif@example.test', 'password123', 'different'), /do not match/);
  assert.equal(validate(' Naif ', 'naif@example.test', 'password123', 'password123'), null);
});

test('an embedded release manifest does not hide native Google sign-in', () => {
  const constants = { executionEnvironment: 'standalone', expoGoConfig: { name: 'Ovezi' }, expoConfig: { extra: { googleWebClientId: 'public-web-id' } } };
  const config = load('social-auth-config', { 'expo-constants': { __esModule: true, default: constants, ExecutionEnvironment: { StoreClient: 'storeClient' } } });
  assert.equal(config.isExpoGo, false);
  assert.equal(config.googleWebClientId, 'public-web-id');
  constants.executionEnvironment = 'storeClient';
  assert.equal(load('social-auth-config', { 'expo-constants': { __esModule: true, default: constants, ExecutionEnvironment: { StoreClient: 'storeClient' } } }).isExpoGo, true);
});

function googleSignInHarness(response = { type: 'success', data: { idToken: 'google-id-token' } }) {
  const calls = [];
  const sdk = {
    ...load('../../node_modules/react-native-nitro-google-signin/src/types'),
    GoogleOneTapSignIn: {
      checkPlayServices: async () => { calls.push('play-services'); },
      presentExplicitSignIn: async () => { calls.push('account-picker'); return response; },
      signIn: async () => { throw new Error('Button must not use the suppressible bottom sheet'); },
      createAccount: async () => { throw new Error('Button must not use the suppressible bottom sheet'); },
    },
  };
  return { sdk, calls, request: (platform = 'android') => load('google-sign-in').requestGoogleIdToken(sdk, platform) };
}

test('Google button checks Android services then opens the explicit account picker', async () => {
  const h = googleSignInHarness();
  assert.equal(await h.request(), 'google-id-token');
  assert.deepEqual(h.calls, ['play-services', 'account-picker']);
});

test('Google button opens interactive iOS sign-in without checking Android services', async () => {
  const h = googleSignInHarness();
  assert.equal(await h.request('ios'), 'google-id-token');
  assert.deepEqual(h.calls, ['account-picker']);
});

test('Google cancellation provides feedback and does not reopen a dismissed picker', async () => {
  const h = googleSignInHarness({ type: 'cancelled', data: null });
  await assert.rejects(h.request(), /closed before it completed/);
  assert.deepEqual(h.calls, ['play-services', 'account-picker']);
  h.sdk.GoogleOneTapSignIn.presentExplicitSignIn = async () => {
    throw { code: 'SIGN_IN_CANCELLED', message: 'cancelled' };
  };
  await assert.rejects(h.request(), /closed before it completed/);
});

test('Google missing accounts and incomplete responses never silently succeed', async () => {
  await assert.rejects(googleSignInHarness({ type: 'noSavedCredentialFound', data: null }).request(), /Add a Google account/);
  for (const response of [
    { type: 'success', data: null },
    { type: 'success', data: { idToken: null } },
    { type: 'success', data: { idToken: '  ' } },
    { type: 'unexpected', data: null },
  ]) {
    await assert.rejects(googleSignInHarness(response).request(), /did not complete sign-in/);
  }
});

test('Google configuration errors offer email sign-in instead of a silent reset', async () => {
  const h = googleSignInHarness();
  h.sdk.GoogleOneTapSignIn.presentExplicitSignIn = async () => {
    throw { code: 'DEVELOPER_ERROR', message: 'OAuth configuration mismatch' };
  };
  await assert.rejects(h.request(), /not configured correctly.*sign in with email/);
});

test('unavailable Play services stops before the picker and provides recovery', async () => {
  const h = googleSignInHarness();
  h.sdk.GoogleOneTapSignIn.checkPlayServices = async () => {
    throw { code: 'PLAY_SERVICES_NOT_AVAILABLE', message: 'unavailable' };
  };
  await assert.rejects(h.request(), /Update it, then try again/);
  assert.deepEqual(h.calls, []);
});

test('Google unexpected native errors remain available to the form error handler', async () => {
  const h = googleSignInHarness();
  const failure = new Error('Network unavailable');
  h.sdk.GoogleOneTapSignIn.presentExplicitSignIn = async () => { throw failure; };
  await assert.rejects(h.request(), error => error === failure);
});

function splitHelpers() {
  return load('expense-split', { '@/lib/format': load('format') });
}

test('exact split helpers preserve entered values and distribute only unassigned amounts', () => {
  const { remainingAllocation, distributeUnassigned } = splitHelpers();
  assert.equal(remainingAllocation(10001, ['40.00', '', ''], 2), 6001);
  assert.equal(JSON.stringify(distributeUnassigned(10001, ['40.00', '', ''], 2)), JSON.stringify([4000, 3001, 3000]));
  assert.equal(remainingAllocation(100, ['2.00', ''], 2), -100);
  assert.equal(distributeUnassigned(100, ['2.00', ''], 2), null);
  assert.equal(remainingAllocation(100, ['invalid'], 2), null);
  assert.equal(distributeUnassigned(100, ['1.00'], 2), null);
  assert.equal(JSON.stringify(distributeUnassigned(101, ['50', '', ''], 0)), JSON.stringify([50, 26, 25]));
  assert.equal(JSON.stringify(distributeUnassigned(1000, ['0.125', ''], 3)), JSON.stringify([125, 875]));
});

test('a payer can be excluded from the preview and rounding stays with a beneficiary', () => {
  const { splitAllocationPreview } = splitHelpers();
  const participants = [{ key: 'user:2', value: '60', selected: true }, { key: 'user:3', value: '40', selected: true }];
  const equal = splitAllocationPreview(101, 'equal', participants, 'user:1', 2);
  assert.equal(equal.get('user:2'), 51);
  assert.equal(equal.get('user:3'), 50);
  assert.equal(equal.has('user:1'), false);
  const percentage = splitAllocationPreview(101, 'percentage', participants, 'user:1', 2);
  assert.equal(percentage.get('user:2'), 61);
  assert.equal(percentage.get('user:3'), 40);
});

test('expense summaries use contributions and preserve older sole-payer expenses', () => {
  const { expenseNetForUser, directExpenseSummary } = load('expense-impact', { '@/lib/format': load('format') });
  const expense = { expense_type: 'direct', currency_code: 'MVR', amount_minor: 10000, payer: { user_id: 1, name: 'You' }, splits: [
    { user_id: 1, name: 'You', amount_paid_minor: 7000, amount_owed_minor: 5000 },
    { user_id: 2, name: 'Friend', amount_paid_minor: 3000, amount_owed_minor: 5000 },
  ] };
  assert.equal(expenseNetForUser(expense, 1), 2000);
  assert.equal(expenseNetForUser(expense, 2), -2000);
  assert.match(directExpenseSummary(expense, 1), /Friend owes you/);
  expense.splits.forEach(s => { delete s.amount_paid_minor; });
  assert.equal(expenseNetForUser(expense, 1), 5000);
  expense.splits = [expense.splits[1]];
  expense.splits[0].amount_owed_minor = 10000;
  assert.equal(expenseNetForUser(expense, 1), 10000);
});

test('Android build requires Firebase configuration and embeds public OAuth IDs', () => {
  const env = {
    EAS_BUILD_PROFILE: 'production', EAS_BUILD_PLATFORM: 'android',
    EXPO_PUBLIC_API_URL: 'https://example.test/api/v1', EXPO_PUBLIC_EAS_PROJECT_ID: 'project-id',
    EXPO_IOS_BUNDLE_IDENTIFIER: 'com.ovezi.app', EXPO_ANDROID_PACKAGE: 'com.ovezi.app',
    EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID: 'test-ios.apps.googleusercontent.com', EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID: 'test-web.apps.googleusercontent.com',
    EXPO_PUBLIC_REVERB_APP_KEY: 'public', EXPO_PUBLIC_REVERB_HOST: 'example.test', EXPO_PUBLIC_SENTRY_DSN: 'test-dsn', SENTRY_ORG: 'test', SENTRY_PROJECT: 'test',
  };
  function config(extra, firebase) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../app.config.js'), 'utf8'), {
      module, __dirname: path.join(__dirname, '..'), process: { env: { ...env, ...extra } },
      require: (id) => id === 'node:fs' ? { existsSync: () => Boolean(firebase), readFileSync: () => JSON.stringify(firebase) }
        : id === './app.json' ? require('../app.json') : require(id),
      URL,
    });
    return module.exports();
  }
  assert.throws(() => config({}), /GOOGLE_SERVICES_JSON/);
  const firebase = { client: [{ client_info: { android_client_info: { package_name: 'com.ovezi.app' } } }] };
  const built = config({ GOOGLE_SERVICES_JSON: '/tmp/firebase-test.json' }, firebase);
  assert.equal(built.android.googleServicesFile, '/tmp/firebase-test.json');
  assert.equal(built.extra.googleWebClientId, env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID);
  assert.throws(() => config({ GOOGLE_SERVICES_JSON: '/tmp/firebase-test.json' }, { client: [] }), /does not contain/);
  assert.doesNotThrow(() => config({ EAS_BUILD_PLATFORM: 'ios' }));
});


test('Android creates a channel before asking permission and explains missing Firebase', async () => {
  const h = pushDeviceHarness();
  h.platform('android');
  h.permission({ status: 'undetermined', granted: false, canAskAgain: true });
  h.pushToken(async () => { throw new Error('Unable to get Firebase messaging instance. Did you configure googleServicesFile?'); });
  const push = h.restart();
  await assert.rejects(push.syncPushToken('session', true), /Notifications are unavailable in this Android version/);
  assert.deepEqual(h.steps, ['channel', 'permission']);
  assert.equal(await push.hasRegisteredPushDevice(), false);
  assert.equal(h.calls.registered, 0);
});

test('connecting a provider uses the authenticated linking endpoint with password confirmation', async () => {
  let sent;
  const user = { id: 7, connected_providers: ['google'] };
  const api = loadAuthApi({ apiRequest: async (...args) => { sent = args; return { data: user }; } });
  assert.equal(await api.connectSocialAccount('existing-session', { provider: 'google', id_token: 'provider-proof' }, 'password'), user);
  assert.equal(sent[0], '/auth/social-accounts');
  assert.equal(sent[1].token, 'existing-session');
  assert.equal(sent[1].method, 'POST');
  assert.deepEqual(JSON.parse(JSON.stringify(sent[1].body)), { provider: 'google', id_token: 'provider-proof', current_password: 'password' });
});

function connectionHarness(request) {
  let state = { token: 'original-token', user: { id: 7 }, sessionVersion: 1 };
  const module = load('connect-social-account', {
    '@/lib/auth-api': { connectSocialAccount: request },
    '@/stores/auth-store': { useAuthStore: {
      getState: () => state,
      setState: update => { state = { ...state, ...update }; },
    } },
  });
  return {
    connect: () => module.connectCurrentSocialAccount({ token: 'original-token', userId: 7, sessionVersion: 1 }, { provider: 'apple', id_token: 'proof', nonce: 'nonce', authorization_code: 'code' }),
    change: update => { state = { ...state, ...update }; },
    state: () => state,
  };
}

test('connecting updates the current profile without replacing its session', async () => {
  const linkedUser = { id: 7, connected_providers: ['apple'] };
  const h = connectionHarness(async () => linkedUser);
  assert.equal(await h.connect(), true);
  assert.equal(h.state().user, linkedUser);
  assert.equal(h.state().token, 'original-token');
  assert.equal(h.state().sessionVersion, 1);
});

test('provider proof is never submitted after the originating session changes', async () => {
  let calls = 0;
  const h = connectionHarness(async () => { calls++; });
  h.change({ sessionVersion: 2 });
  await assert.rejects(h.connect(), /session changed/);
  assert.equal(calls, 0);
});

test('a delayed linking response cannot overwrite a newly signed-in account', async () => {
  let resolve;
  const h = connectionHarness(() => new Promise(done => { resolve = done; }));
  const pending = h.connect();
  const newUser = { id: 8 };
  h.change({ token: 'new-token', user: newUser, sessionVersion: 2 });
  resolve({ id: 7, connected_providers: ['apple'] });
  assert.equal(await pending, false);
  assert.equal(h.state().user, newUser);
  assert.equal(h.state().token, 'new-token');
});

test('a failed provider connection leaves the existing account unchanged', async () => {
  const h = connectionHarness(async () => { throw new Error('Already connected elsewhere'); });
  const original = h.state();
  await assert.rejects(h.connect(), /Already connected elsewhere/);
  assert.equal(h.state(), original);
});

test('activity filters encode search and local date boundaries with cancellation', async () => {
  const calls = [];
  const api = load('activity-api', { '@/lib/api-client': { apiRequest: (...args) => calls.push(args) } }, { URLSearchParams });
  const signal = new AbortController().signal;
  await api.fetchActivity('token', undefined, 30, 2, 'lending', signal, { q: 'Trip & lunch', from: '2026-10-15', to: '2026-10-15' });
  const url = new URL(calls[0][0], 'https://example.test');
  assert.equal(url.searchParams.get('q'), 'Trip & lunch');
  assert.equal(url.searchParams.get('after'), new Date(2026, 9, 15).toISOString());
  assert.equal(url.searchParams.get('before'), new Date(2026, 9, 16).toISOString());
  assert.equal(url.searchParams.get('source'), 'lending');
  assert.equal(calls[0][1].signal, signal);
});

function loanDraftHarness() {
  const values = new Map();
  let write = async (key, value) => values.set(key, value);
  const api = load('loan-draft', { '@/lib/draft-storage': { draftStorage: {
    getItem: async key => values.get(key) ?? null,
    setItem: (...args) => write(...args),
    removeItem: async key => values.delete(key),
  } } });
  return { ...api, values, setWrite: fn => { write = fn; } };
}
const draftFixture = { contactId: '11', newPerson: null, direction: 'lent', currency: 'USD', amount: '125.50', description: 'Deposit', note: 'Private note', date: '2026-10-15', due: '', shared: false };

test('loan drafts restore form values only for their own account and ignore invalid storage', async () => {
  const h = loanDraftHarness();
  await h.saveLoanDraft(1, draftFixture);
  assert.equal(JSON.stringify(await h.readLoanDraft(1)), JSON.stringify(draftFixture));
  assert.equal(await h.readLoanDraft(2), null);
  h.values.set('loan-draft-2', '{invalid');
  assert.equal(await h.readLoanDraft(2), null);
  h.values.set('loan-draft-2', JSON.stringify({ ...draftFixture, newPerson: { email: 3 } }));
  assert.equal(await h.readLoanDraft(2), null);
});

test('discard waits for slow draft writes so an old save cannot resurrect it', async () => {
  const h = loanDraftHarness();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  h.setWrite(async (key, value) => { await gate; h.values.set(key, value); });
  const saving = h.saveLoanDraft(1, draftFixture);
  const clearing = h.clearLoanDraft(1);
  release(); await Promise.all([saving, clearing]);
  assert.equal(await h.readLoanDraft(1), null);
});

test('failed draft writes report failure without blocking later recovery', async () => {
  const h = loanDraftHarness();
  h.setWrite(async () => { throw new Error('Storage full'); });
  await assert.rejects(h.saveLoanDraft(1, draftFixture), /Storage full/);
  h.setWrite(async (key, value) => h.values.set(key, value));
  await h.saveLoanDraft(1, { ...draftFixture, amount: '' });
  assert.equal((await h.readLoanDraft(1)).amount, '');
  await h.clearLoanDraft(1);
  assert.equal(await h.readLoanDraft(1), null);
});

test('release introduction dismissal survives restart and is scoped to the account', async () => {
  const saved = new Map();
  const mocks = { 'react-native': { Platform: { OS: 'web' } }, 'expo-secure-store': {} };
  const globals = { localStorage: { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) } };
  const first = load('release-guide', mocks, globals);
  assert.equal(await first.isReleaseGuideDismissed(1), false);
  await first.dismissReleaseGuide(1);
  const restarted = load('release-guide', mocks, globals);
  assert.equal(await restarted.isReleaseGuideDismissed(1), true);
  assert.equal(await restarted.isReleaseGuideDismissed(2), false);
});

test('release introduction respects dismissal even during a delayed native read or failed write', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const guide = load('release-guide', {
    'react-native': { Platform: { OS: 'ios' } },
    'expo-secure-store': { getItemAsync: async () => { await gate; return null; }, setItemAsync: async () => { throw new Error('Unavailable'); } },
  });
  const reading = guide.isReleaseGuideDismissed(1);
  await guide.dismissReleaseGuide(1);
  release();
  assert.equal(await reading, true);
  assert.equal(await guide.isReleaseGuideDismissed(1), true);
});

test('group completion requires known zero balances for every member, not just an empty settlement suggestion', () => {
  const { isGroupSettled } = load('group-completion');
  assert.equal(isGroupSettled(undefined), false);
  assert.equal(isGroupSettled({ members: [], suggested_settlements: [] }), false);
  assert.equal(isGroupSettled({ members: [{ balance_minor: 0 }, { balance_minor: 100 }, { balance_minor: -100 }], suggested_settlements: [] }), false);
  assert.equal(isGroupSettled({ members: [{ balance_minor: 0 }], suggested_settlements: [{ amount_minor: 100 }] }), false);
  assert.equal(isGroupSettled({ members: [{ balance_minor: 0 }, { balance_minor: 0 }], suggested_settlements: [] }), true);
});

test('native person statements keep date filters and PDF sharing metadata without exposing the token in filenames', async () => {
  const calls = [];
  const sharing = { isAvailableAsync: async () => true, shareAsync: async (...args) => calls.push(['share', ...args]) };
  const files = { cacheDirectory: '/cache/', downloadAsync: async (...args) => { calls.push(['download', ...args]); return { status: 200, uri: args[1] }; } };
  const api = load('share-text-file', { 'expo-file-system/legacy': files, 'expo-sharing': sharing, 'react-native': { Platform: { OS: 'ios' } }, '@/lib/api-client': { apiBaseUrl: 'https://api.example.test/api/v1' } }, { URLSearchParams });
  await api.shareLendingStatement('private-session', '12', 'Test person', 'pdf', '2026-10-01', '2026-10-16');
  assert.equal(calls[0][1], 'https://api.example.test/api/v1/lending/contacts/12/statement?format=pdf&from=2026-10-01&to=2026-10-16');
  assert.equal(calls[0][2], '/cache/test-person-statement.pdf');
  assert.equal(calls[0][3].headers.Authorization, 'Bearer private-session');
  assert.equal(calls[1][2].mimeType, 'application/pdf');
});

test('failed native statement downloads never open sharing and explain API or proxy failures', async () => {
  let shares = 0, body = JSON.stringify({ errors: { from: ['Choose a shorter date range.'] } });
  const api = load('share-text-file', {
    'expo-file-system/legacy': { cacheDirectory: '/cache/', downloadAsync: async () => ({ status: 422 }), readAsStringAsync: async () => body },
    'expo-sharing': { isAvailableAsync: async () => true, shareAsync: async () => { shares++; } },
    'react-native': { Platform: { OS: 'ios' } }, '@/lib/api-client': { apiBaseUrl: 'https://api.example.test/api/v1' },
  }, { URLSearchParams });
  await assert.rejects(api.shareLendingStatement('session', '12', 'Test', 'csv', '', ''), /Choose a shorter date range/);
  body = '<html>Unavailable</html>';
  await assert.rejects(api.shareLendingStatement('session', '12', 'Test', 'pdf', '', ''), /Couldn’t prepare the export/);
  assert.equal(shares, 0);
});


test('keyboard clearance includes the screen origin of sheets and nested headers', () => {
  const { keyboardOverlap } = load('keyboard-layout');
  assert.equal(keyboardOverlap(160, 650, 500), 310);
  assert.equal(keyboardOverlap(0, 810, 500), 310);
  assert.equal(keyboardOverlap(160, 340, 500), 0);
  assert.equal(keyboardOverlap(160, 650, 900), 0);
  assert.equal(keyboardOverlap(160, 650, 0), 0);
  assert.equal(keyboardOverlap(400, 300, 350), 300);
});


test('item splits reconcile charges, discounts and deterministic weighted rounding', () => {
  const { calculateItemSplit } = load('item-split');
  const split = { currency_code: 'MVR', items: [
    { label: 'Dinner', amount_minor: 6000, weights: [{ key: 'a', weight: 1 }] },
    { label: 'Lunch', amount_minor: 4000, weights: [{ key: 'b', weight: 1 }] },
  ], adjustments: [{ label: 'Tax', amount_minor: 1000 }, { label: 'Discount', amount_minor: -500 }, { label: 'Service', amount_minor: 500 }], adjustment_split: 'proportional' };
  assert.equal(JSON.stringify(calculateItemSplit(split, 11000, ['a', 'b', 'payer'])), JSON.stringify({ a: 6600, b: 4400, payer: 0 }));
  const shared = { ...split, items: [{ label: 'Shared', amount_minor: 101, weights: [{ key: 'a', weight: 1 }, { key: 'b', weight: 2 }] }], adjustments: [{ label: 'Tip', amount_minor: 3 }], adjustment_split: 'equal' };
  assert.equal(JSON.stringify(calculateItemSplit(shared, 104, ['a', 'b'])), JSON.stringify({ a: 36, b: 68 }));
  assert.throws(() => calculateItemSplit(split, 10999, ['a', 'b']), /match the expense total/);
  assert.throws(() => calculateItemSplit(split, 11000, ['a']), /no longer/);
  assert.throws(() => calculateItemSplit({ ...split, items: [{ ...split.items[0], weights: [] }] }, 6000, ['a']), /Assign each item/);
});


test('multipart uploads pass native File objects to Expo fetch and preserve browser files', () => {
  const parts = [];
  class NativeFile {
    constructor(uri) { this.uri = uri; }
    bytes() { return new Uint8Array([1, 2, 3]); }
  }
  const { appendUploadFile } = load('upload-file', { 'expo-file-system': { File: NativeFile } });
  const body = { append: (...part) => parts.push(part) };
  appendUploadFile(body, 'document', { uri: 'file:///receipt.pdf', name: 'invoice.pdf' }, 'receipt.jpg');
  assert(parts[0][1] instanceof NativeFile);
  assert.equal(parts[0][1].uri, 'file:///receipt.pdf');
  assert.equal(parts[0][1].name, 'invoice.pdf');
  assert.equal(parts[0][2], 'invoice.pdf');
  const browserFile = { name: 'photo.png', bytes: () => new Uint8Array([4]) };
  appendUploadFile(body, 'photo', { uri: 'blob:photo', file: browserFile }, 'photo.jpg');
  assert.equal(parts[1][1], browserFile);
  assert.equal(parts[1][2], 'photo.png');
});

test('receipt claim imports reject changed receipt details while allowing assignment changes', () => {
  const { matchesClaimSnapshot } = load('receipt-claims-api', { '@/lib/api-client': {} });
  const split = { currency_code: 'MVR', items: [{ label: 'Dinner', quantity: '1', amount_minor: 6000, weights: [] }], adjustments: [], adjustment_split: 'proportional' };
  const context = { groupId: 1, expenseId: 12, label: 'Dinner receipt' }, keys = ['user:1', 'user:2'];
  const session = { group_id: 1, expense_id: 12, label: 'Dinner receipt', total_minor: 6000, participants: keys.map(key => ({ key })), item_split: split };
  assert(matchesClaimSnapshot(session, { ...split, items: [{ ...split.items[0], weights: [{ key: keys[1], weight: 1 }] }] }, 6000, context, keys));
  assert(!matchesClaimSnapshot(session, split, 6100, context, keys));
  assert(!matchesClaimSnapshot(session, split, 6000, { ...context, groupId: 2 }, keys));
  assert(!matchesClaimSnapshot(session, split, 6000, context, [...keys].reverse()));
  assert(!matchesClaimSnapshot(session, { ...split, items: [{ ...split.items[0], label: 'Lunch' }] }, 6000, context, keys));
  assert(!matchesClaimSnapshot(session, { ...split, adjustment_split: 'equal' }, 6000, context, keys));
});

test('receipt QR is generated locally with a quiet zone and no network request', () => {
  const { receiptQrDataUrl } = load('receipt-qr', { 'qrcode-generator': require('qrcode-generator') });
  const result = receiptQrDataUrl('https://example.test/receipt-claims/' + 'a'.repeat(64));
  assert.match(result, /^data:image\/gif;base64,/);
  assert(result.length > 1000);
});
