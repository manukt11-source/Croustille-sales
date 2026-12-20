(() => {
  'use strict';

  const LOCAL_STORAGE_KEY = 'croustille_accounting_v1';
  const LOCAL_AUTH_KEY = 'croustille_auth_v1';
  const SESSION_TOKEN_KEY = 'croustille_session_token';
  const SUPABASE_CONFIG_KEY = 'croustille_supabase_cfg_v1';
  const COMPUTER_BACKUP_DB = 'croustille_computer_backups_v1';
  const COMPUTER_BACKUP_STORE = 'handles';
  const COMPUTER_BACKUP_HANDLE_KEY = 'backup-directory';

  const CURRENCY_CONFIG = {
    INR: { symbol: '₹', locale: 'en-IN' },
    USD: { symbol: '$', locale: 'en-US' },
    EUR: { symbol: '€', locale: 'en-IE' },
    GBP: { symbol: '£', locale: 'en-GB' }
  };

  const KIND_LABELS = {
    sale: 'Sale / Payment',
    cash_expense: 'Cash Expense',
    cash_to_bank: 'Cash → Account',
    bank_expense: 'Account Expense',
    adjustment: 'Adjustment'
  };

  const EXPENSE_PRESETS = {
    cash_expense: ['Milk & Dairy', 'Bakery Ingredients', 'Packaging / Cups', 'Staff Advance / Wages', 'Transport / Gas', 'Misc Shop Expense'],
    bank_expense: ['Shop Rent', 'Electricity / Water', 'Supplier Payment', 'Staff Salary', 'Bank Withdrawal'],
    cash_to_bank: ['Bank Deposit', 'Evening Cash Deposit']
  };

  let state = createDefaultState();
  let activeDate = todayIso();
  let storageMode = 'checking'; // 'supabase' | 'server' | 'local'
  let sbClient = null;
  let authToken = sessionStorage.getItem(SESSION_TOKEN_KEY) || localStorage.getItem(SESSION_TOKEN_KEY) || '';
  let currentUser = null;
  let hasAdminAccount = false;
  let presetAdminInfo = { username: 'manukt11@gmail.com', displayName: 'manukt11@gmail.com' };
  let pendingReconcileDiff = 0;
  let deferredInstallPrompt = null;
  let pwaInstalled = Boolean(window.navigator.standalone) || Boolean(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    pwaInstalled = true;
    refreshPwaInstallButtons();
  });

  function refreshPwaInstallButtons() {
    if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) pwaInstalled = true;
    document.querySelectorAll('.install-app-btn').forEach((button) => {
      button.textContent = pwaInstalled ? 'App installed' : 'Install app';
      button.disabled = pwaInstalled;
      button.setAttribute('aria-label', pwaInstalled ? 'Croustille is installed' : 'Install Croustille app');
    });
  }

  function showPwaInstallHelp(button, message) {
    const help = button.closest('.install-option')?.querySelector('.install-app-help');
    if (!help) return;
    help.textContent = message;
    help.classList.add('is-visible');
  }

  async function installPwaApp(button) {
    if (pwaInstalled) {
      showPwaInstallHelp(button, 'Croustille is already installed on this device.');
      return;
    }

    if (!deferredInstallPrompt) {
      const isAppleMobile = /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
      showPwaInstallHelp(button, isAppleMobile
        ? 'To install on iPhone or iPad, tap Share, then Add to Home Screen.'
        : 'Open the browser menu and choose Install app or Add to Home Screen.');
      return;
    }

    const promptEvent = deferredInstallPrompt;
    deferredInstallPrompt = null;
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    showPwaInstallHelp(button, choice.outcome === 'accepted'
      ? 'Croustille is being installed.'
      : 'No problem. You can install Croustille later from the browser menu.');
  }

  function isAdmin() {
    return Boolean(currentUser && currentUser.role === 'admin');
  }

  function todayIso() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function createDefaultState() {
    return {
      version: 1,
      cafeName: 'Croustille',
      currency: 'INR',
      openingBalances: {
        cash: 0,
        bank: 0,
        asOfDate: todayIso()
      },
      transactions: [],
      updatedAt: new Date().toISOString()
    };
  }

  function normalizeState(raw) {
    const def = createDefaultState();
    if (!raw || typeof raw !== 'object') return def;
    return {
      version: 1,
      cafeName: typeof raw.cafeName === 'string' && raw.cafeName.trim() ? raw.cafeName.trim() : def.cafeName,
      currency: CURRENCY_CONFIG[raw.currency] ? raw.currency : 'INR',
      openingBalances: {
        cash: toNum(raw.openingBalances && raw.openingBalances.cash),
        bank: toNum(raw.openingBalances && raw.openingBalances.bank),
        asOfDate: (raw.openingBalances && raw.openingBalances.asOfDate) || def.openingBalances.asOfDate
      },
      transactions: Array.isArray(raw.transactions) ? raw.transactions.map(normalizeTx).filter(Boolean) : [],
      updatedAt: raw.updatedAt || new Date().toISOString()
    };
  }

  function normalizeTx(tx) {
    if (!tx || typeof tx !== 'object') return null;
    const validKinds = ['sale', 'cash_expense', 'cash_to_bank', 'bank_expense', 'adjustment'];
    const kind = validKinds.includes(tx.kind) ? tx.kind : 'sale';
    return {
      id: String(tx.id || `tx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
      date: /^\d{4}-\d{2}-\d{2}$/.test(String(tx.date || '')) ? tx.date : todayIso(),
      createdAt: tx.createdAt || new Date().toISOString(),
      kind,
      cashAmount: toNum(tx.cashAmount),
      bankAmount: toNum(tx.bankAmount),
      bankMethod: String(tx.bankMethod || ''),
      category: String(tx.category || KIND_LABELS[kind]),
      note: String(tx.note || '')
    };
  }

  function toNum(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
  }

  function formatMoney(amount) {
    const cfg = CURRENCY_CONFIG[state.currency] || CURRENCY_CONFIG.INR;
    const n = toNum(amount);
    const sign = n < 0 ? '-' : '';
    const formatted = Math.abs(n).toLocaleString(cfg.locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    return `${sign}${cfg.symbol}${formatted}`;
  }

  function formatDateNice(iso) {
    if (!iso) return '';
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  function sha256Hex(str) {
    const utf8 = unescape(encodeURIComponent(str));
    const K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const bytes = [];
    for (let i = 0; i < utf8.length; i++) bytes.push(utf8.charCodeAt(i));
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while ((bytes.length % 64) !== 56) bytes.push(0);
    for (let i = 7; i >= 0; i--) bytes.push((bitLen / Math.pow(2, i * 8)) & 0xff);

    const rrot = (v, n) => (v >>> n) | (v << (32 - n));
    for (let i = 0; i < bytes.length; i += 64) {
      const W = new Array(64);
      for (let t = 0; t < 16; t++) {
        W[t] = (bytes[i + t * 4] << 24) | (bytes[i + t * 4 + 1] << 16) | (bytes[i + t * 4 + 2] << 8) | bytes[i + t * 4 + 3];
      }
      for (let t = 16; t < 64; t++) {
        const s0 = rrot(W[t - 15], 7) ^ rrot(W[t - 15], 18) ^ (W[t - 15] >>> 3);
        const s1 = rrot(W[t - 2], 17) ^ rrot(W[t - 2], 19) ^ (W[t - 2] >>> 10);
        W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let t = 0; t < 64; t++) {
        const S1 = rrot(e, 6) ^ rrot(e, 11) ^ rrot(e, 25);
        const ch = (e & f) ^ ((~e) & g);
        const temp1 = (h + S1 + ch + K[t] + W[t]) | 0;
        const S0 = rrot(a, 2) ^ rrot(a, 13) ^ rrot(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + temp1) | 0;
        d = c; c = b; b = a; a = (temp1 + temp2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    return H.map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
  }

  function randomHex(len = 16) {
    const arr = [];
    for (let i = 0; i < len; i++) arr.push(Math.floor(Math.random() * 256).toString(16).padStart(2, '0'));
    return arr.join('');
  }

  function getSupabaseConfig() {
    const fileCfg = window.CROUSTILLE_SUPABASE || {};
    if (fileCfg.url && fileCfg.anonKey) {
      return { url: fileCfg.url.trim(), anonKey: fileCfg.anonKey.trim() };
    }
    try {
      const saved = JSON.parse(localStorage.getItem(SUPABASE_CONFIG_KEY) || '{}');
      if (saved.url && saved.anonKey) {
        return { url: saved.url.trim(), anonKey: saved.anonKey.trim() };
      }
    } catch {}
    return { url: '', anonKey: '' };
  }

  function getLocalAuth() {
    try {
      const raw = JSON.parse(localStorage.getItem(LOCAL_AUTH_KEY) || '{}');
      const users = Array.isArray(raw.users) ? raw.users : [];
      if (users.length === 0) {
        users.push({
          id: 'usr_admin_manukt11',
          username: 'manukt11@gmail.com',
          displayName: 'manukt11@gmail.com',
          role: 'admin',
          status: 'approved',
          needsPasswordSetup: true,
          note: 'Primary Admin',
          salt: '',
          passwordHash: '',
          createdAt: new Date().toISOString()
        });
      }
      return { users, sessions: Array.isArray(raw.sessions) ? raw.sessions : [] };
    } catch {
      return { users: [], sessions: [] };
    }
  }

  function saveLocalAuth(auth) {
    localStorage.setItem(LOCAL_AUTH_KEY, JSON.stringify(auth));
  }

  async function apiFetch(url, options = {}) {
    const headers = Object.assign({}, options.headers || {});
    if (authToken) headers['X-Auth-Token'] = authToken;
    const res = await fetch(url, Object.assign({}, options, { headers, cache: 'no-store' }));
    let data = {};
    try { data = await res.json(); } catch {}
    return { ok: res.ok, status: res.status, data };
  }

  function setStoredToken(token) {
    authToken = token || '';
    if (authToken) {
      localStorage.setItem(SESSION_TOKEN_KEY, authToken);
      sessionStorage.setItem(SESSION_TOKEN_KEY, authToken);
    } else {
      localStorage.removeItem(SESSION_TOKEN_KEY);
      sessionStorage.removeItem(SESSION_TOKEN_KEY);
    }
  }

  async function fetchSupabaseProfile(userId) {
    const { data, error } = await sbClient
      .from('profiles')
      .select('id, email, display_name, role, status, note, created_at')
      .eq('id', userId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    return {
      id: data.id,
      username: data.email,
      displayName: data.display_name,
      role: data.role,
      status: data.status,
      note: data.note
    };
  }

  async function detectStorageAndAuth() {
    const pill = document.getElementById('storagePill');
    const pillText = document.getElementById('storageText');
    const serverBackupRow = document.getElementById('serverBackupRow');

    // 1. Prefer Supabase if configured and SDK loaded
    const sbCfg = getSupabaseConfig();
    if (sbCfg.url && sbCfg.anonKey) {
      try {
        if (!window.supabase || typeof window.supabase.createClient !== 'function') {
          throw new Error('Supabase client library failed to load.');
        }
        sbClient = window.supabase.createClient(sbCfg.url, sbCfg.anonKey);
        storageMode = 'supabase';
        hasAdminAccount = true; // Supabase Auth handles signup + login directly
        pill.className = 'storage-pill connected';
        pillText.textContent = 'Supabase Cloud';
        serverBackupRow.classList.add('hidden');

        const { data: sessData } = await sbClient.auth.getSession();
        if (sessData && sessData.session && sessData.session.user) {
          const prof = await fetchSupabaseProfile(sessData.session.user.id);
          if (prof && prof.status === 'approved') {
            currentUser = prof;
          } else {
            await sbClient.auth.signOut();
            currentUser = null;
          }
        } else {
          currentUser = null;
        }
        return;
      } catch (err) {
        console.warn('Supabase initialization failed:', err);
        storageMode = 'supabase';
        currentUser = null;
        pill.className = 'storage-pill local';
        pillText.textContent = 'Supabase setup error';
        serverBackupRow.classList.add('hidden');
        return;
      }
    }

    sbClient = null;

    // 2. Local server.ps1 mode
    if (window.location.protocol.startsWith('http')) {
      try {
        const res = await apiFetch('/api/auth/status');
        if (res.ok) {
          storageMode = 'server';
          hasAdminAccount = Boolean(res.data.hasAdmin);
          if (res.data.presetAdmin) presetAdminInfo = res.data.presetAdmin;
          currentUser = res.data.user || null;
          pill.className = 'storage-pill connected';
          pillText.textContent = 'Folder saved';
          serverBackupRow.classList.remove('hidden');
          return;
        }
      } catch {}
    }

    // 3. Browser localStorage fallback
    storageMode = 'local';
    pill.className = 'storage-pill local';
    pillText.textContent = 'Browser storage';
    serverBackupRow.classList.add('hidden');

    const auth = getLocalAuth();
    hasAdminAccount = auth.users.some((u) => u.role === 'admin' && !u.needsPasswordSetup && u.passwordHash);
    const preset = auth.users.find((u) => u.role === 'admin');
    if (preset) presetAdminInfo = { username: preset.username, displayName: preset.displayName };
    const now = Date.now();
    const sess = auth.sessions.find((s) => s.token === authToken && s.expiresAt > now);
    if (sess) {
      const usr = auth.users.find((u) => u.id === sess.userId && u.status === 'approved');
      currentUser = usr ? { id: usr.id, username: usr.username, displayName: usr.displayName, role: usr.role, status: usr.status } : null;
    } else {
      currentUser = null;
    }
  }

  async function authSetupAdmin(username, displayName, password) {
    if (storageMode === 'server') {
      const res = await apiFetch('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, displayName, password })
      });
      if (!res.ok) throw new Error(res.data.error || 'Setup failed');
      setStoredToken(res.data.token);
      currentUser = res.data.user;
      hasAdminAccount = true;
      return;
    }

    const auth = getLocalAuth();
    if (auth.users.some((u) => u.role === 'admin' && !u.needsPasswordSetup && u.passwordHash)) {
      throw new Error('Admin already exists.');
    }
    const uname = username.trim().toLowerCase();
    const dname = displayName.trim() || uname;
    const salt = randomHex(16);
    const pwHash = sha256Hex(`${salt}:${password}`);
    let usr = auth.users.find((u) => u.username === uname);
    if (usr) {
      usr.displayName = dname;
      usr.role = 'admin';
      usr.status = 'approved';
      usr.needsPasswordSetup = false;
      usr.salt = salt;
      usr.passwordHash = pwHash;
    } else {
      auth.users = auth.users.filter((u) => !u.needsPasswordSetup);
      usr = {
        id: `usr_${randomHex(6)}`,
        username: uname,
        displayName: dname,
        role: 'admin',
        status: 'approved',
        needsPasswordSetup: false,
        note: 'Primary Admin',
        salt,
        passwordHash: pwHash,
        createdAt: new Date().toISOString()
      };
      auth.users.push(usr);
    }
    const tok = randomHex(20);
    auth.sessions.push({ token: tok, userId: usr.id, expiresAt: Date.now() + 7 * 86400 * 1000 });
    saveLocalAuth(auth);
    setStoredToken(tok);
    currentUser = { id: usr.id, username: usr.username, displayName: usr.displayName, role: usr.role, status: usr.status };
    hasAdminAccount = true;
  }

  async function authLogin(username, password) {
    if (storageMode === 'supabase') {
      const email = username.trim().toLowerCase();
      const { data, error } = await sbClient.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message);
      const prof = await fetchSupabaseProfile(data.user.id);
      if (!prof) {
        await sbClient.auth.signOut();
        throw new Error('Profile not found. Make sure supabase/schema.sql was run.');
      }
      if (prof.status === 'pending') {
        await sbClient.auth.signOut();
        throw new Error('Your account is waiting for Admin approval before you can log in.');
      }
      if (prof.status !== 'approved') {
        await sbClient.auth.signOut();
        throw new Error('Your login access was denied or revoked by Admin.');
      }
      currentUser = prof;
      return;
    }

    if (storageMode === 'server') {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      if (!res.ok) throw new Error(res.data.error || 'Login failed');
      setStoredToken(res.data.token);
      currentUser = res.data.user;
      return;
    }

    const auth = getLocalAuth();
    const uname = username.trim().toLowerCase();
    const usr = auth.users.find((u) => u.username === uname);
    if (!usr) throw new Error('Invalid email/username or password.');
    if (usr.needsPasswordSetup || !usr.passwordHash) throw new Error('Password is not set up yet for this account.');
    if (sha256Hex(`${usr.salt}:${password}`) !== usr.passwordHash) throw new Error('Invalid email/username or password.');
    if (usr.status === 'pending') throw new Error('Your account is waiting for Admin approval before you can log in.');
    if (usr.status !== 'approved') throw new Error('Your login access was denied or revoked by Admin.');
    const tok = randomHex(20);
    auth.sessions.push({ token: tok, userId: usr.id, expiresAt: Date.now() + 7 * 86400 * 1000 });
    saveLocalAuth(auth);
    setStoredToken(tok);
    currentUser = { id: usr.id, username: usr.username, displayName: usr.displayName, role: usr.role, status: usr.status };
  }

  async function authRequestAccess(displayName, username, password, note) {
    if (storageMode === 'supabase') {
      const email = username.trim().toLowerCase();
      if (!email.includes('@')) throw new Error('Please enter a valid email address.');
      if (password.length < 6) throw new Error('Supabase passwords must be at least 6 characters.');

      const { data, error } = await sbClient.auth.signUp({
        email,
        password,
        options: {
          data: {
            display_name: displayName.trim() || email,
            note: note.trim()
          }
        }
      });
      if (error) throw new Error(error.message);

      if (email === 'manukt11@gmail.com') {
        if (data.session) {
          const prof = await fetchSupabaseProfile(data.user.id);
          currentUser = prof;
          return { autoSignedIn: true, message: 'Admin account registered and signed in!' };
        }
        return { autoSignedIn: false, message: 'Admin account created! Check your email to confirm (if enabled), then Sign In.' };
      }

      if (data.session) {
        await sbClient.auth.signOut();
      }
      return {
        autoSignedIn: false,
        message: 'Access request submitted! Ask Admin (manukt11@gmail.com) to approve your account so you can log in.'
      };
    }

    if (storageMode === 'server') {
      const res = await apiFetch('/api/auth/request-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName, username, password, note })
      });
      if (!res.ok) throw new Error(res.data.error || 'Request failed');
      return { autoSignedIn: false, message: res.data.message };
    }

    const auth = getLocalAuth();
    const uname = username.trim().toLowerCase();
    if (auth.users.some((u) => u.username === uname)) throw new Error('That email/username is already registered.');
    const salt = randomHex(16);
    auth.users.push({
      id: `usr_${randomHex(6)}`,
      username: uname,
      displayName: displayName.trim() || uname,
      role: 'viewer',
      status: 'pending',
      needsPasswordSetup: false,
      note: note.trim(),
      salt,
      passwordHash: sha256Hex(`${salt}:${password}`),
      createdAt: new Date().toISOString()
    });
    saveLocalAuth(auth);
    return {
      autoSignedIn: false,
      message: 'Access request submitted. Please ask Admin to approve your account so you can log in.'
    };
  }

  async function authLogout() {
    if (storageMode === 'supabase') {
      await sbClient.auth.signOut();
    } else if (storageMode === 'server' && authToken) {
      try { await apiFetch('/api/auth/logout', { method: 'POST' }); } catch {}
    } else if (authToken) {
      const auth = getLocalAuth();
      auth.sessions = auth.sessions.filter((s) => s.token !== authToken);
      saveLocalAuth(auth);
    }
    setStoredToken('');
    currentUser = null;
    renderAuthScreen();
  }

  async function fetchUsersList() {
    if (!isAdmin()) return [];
    if (storageMode === 'supabase') {
      const { data, error } = await sbClient
        .from('profiles')
        .select('id, email, display_name, role, status, note, created_at')
        .order('created_at', { ascending: false });
      if (error) throw new Error(error.message);
      return (data || []).map((u) => ({
        id: u.id,
        username: u.email,
        displayName: u.display_name,
        role: u.role,
        status: u.status,
        note: u.note,
        createdAt: u.created_at
      }));
    }
    if (storageMode === 'server') {
      const res = await apiFetch('/api/auth/users');
      if (!res.ok) throw new Error(res.data.error || 'Failed to load users');
      return res.data.users || [];
    }
    return getLocalAuth().users.map((u) => ({
      id: u.id, username: u.username, displayName: u.displayName, role: u.role, status: u.status, note: u.note, createdAt: u.createdAt
    }));
  }

  async function adminUserAction(action, payload) {
    if (!isAdmin()) return;

    if (storageMode === 'supabase') {
      if (action === 'approve') {
        const { error } = await sbClient.from('profiles').update({ status: 'approved' }).eq('id', payload.userId);
        if (error) throw new Error(error.message);
      } else if (action === 'reject') {
        const { error } = await sbClient.from('profiles').update({ status: 'rejected' }).eq('id', payload.userId);
        if (error) throw new Error(error.message);
      } else if (action === 'set-role') {
        const role = payload.role === 'admin' ? 'admin' : 'viewer';
        const { error } = await sbClient.from('profiles').update({ role, status: 'approved' }).eq('id', payload.userId);
        if (error) throw new Error(error.message);
      } else if (action === 'delete') {
        const { error } = await sbClient.from('profiles').delete().eq('id', payload.userId);
        if (error) throw new Error(error.message);
      } else if (action === 'reset-password' && payload.userId === currentUser.id) {
        const { error } = await sbClient.auth.updateUser({ password: payload.newPassword });
        if (error) throw new Error(error.message);
      }
      return;
    }

    if (storageMode === 'server') {
      const res = await apiFetch(`/api/auth/users/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error(res.data.error || 'Action failed');
      return;
    }

    const auth = getLocalAuth();
    if (action === 'approve') {
      const u = auth.users.find((x) => x.id === payload.userId);
      if (u) u.status = 'approved';
    } else if (action === 'reject') {
      const u = auth.users.find((x) => x.id === payload.userId);
      if (u && u.id !== currentUser.id) {
        u.status = 'rejected';
        auth.sessions = auth.sessions.filter((s) => s.userId !== u.id);
      }
    } else if (action === 'set-role') {
      const u = auth.users.find((x) => x.id === payload.userId);
      if (u && u.id !== currentUser.id) {
        u.role = payload.role === 'admin' ? 'admin' : 'viewer';
        u.status = 'approved';
      }
    } else if (action === 'delete') {
      const u = auth.users.find((x) => x.id === payload.userId);
      if (u && u.id !== currentUser.id) {
        auth.users = auth.users.filter((x) => x.id !== u.id);
        auth.sessions = auth.sessions.filter((s) => s.userId !== u.id);
      }
    } else if (action === 'create') {
      const uname = payload.username.trim().toLowerCase();
      if (auth.users.some((x) => x.username === uname)) throw new Error('Email/Username already exists.');
      const salt = randomHex(16);
      auth.users.push({
        id: `usr_${randomHex(6)}`,
        username: uname,
        displayName: payload.displayName.trim() || uname,
        role: payload.role === 'admin' ? 'admin' : 'viewer',
        status: 'approved',
        needsPasswordSetup: false,
        note: payload.note || '',
        salt,
        passwordHash: sha256Hex(`${salt}:${payload.password}`),
        createdAt: new Date().toISOString()
      });
    } else if (action === 'reset-password') {
      const u = auth.users.find((x) => x.id === payload.userId);
      if (!u) throw new Error('User not found.');
      const salt = randomHex(16);
      u.salt = salt;
      u.passwordHash = sha256Hex(`${salt}:${payload.newPassword}`);
    }
    saveLocalAuth(auth);
  }

  // Accounting Load / Save / CRUD
  async function loadData() {
    if (storageMode === 'supabase') {
      const { data: settingsRow, error: sErr } = await sbClient
        .from('croustille_settings')
        .select('*')
        .eq('id', 1)
        .maybeSingle();
      if (sErr) throw new Error(sErr.message);

      const { data: txRows, error: tErr } = await sbClient
        .from('transactions')
        .select('id, tx_date, kind, cash_amount, bank_amount, bank_method, category, note, created_at')
        .order('tx_date', { ascending: false })
        .order('created_at', { ascending: false });
      if (tErr) throw new Error(tErr.message);

      state = normalizeState({
        version: 1,
        cafeName: settingsRow ? settingsRow.cafe_name : 'Croustille',
        currency: settingsRow ? settingsRow.currency : 'INR',
        openingBalances: {
          cash: settingsRow ? settingsRow.opening_cash : 0,
          bank: settingsRow ? settingsRow.opening_bank : 0,
          asOfDate: todayIso()
        },
        transactions: (txRows || []).map((r) => ({
          id: r.id,
          date: r.tx_date,
          kind: r.kind,
          cashAmount: r.cash_amount,
          bankAmount: r.bank_amount,
          bankMethod: r.bank_method,
          category: r.category,
          note: r.note,
          createdAt: r.created_at
        }))
      });
      return true;
    }

    if (storageMode === 'server') {
      const res = await apiFetch('/api/data');
      if (res.status === 401) {
        currentUser = null;
        setStoredToken('');
        return false;
      }
      if (res.ok) {
        state = normalizeState(res.data);
        return true;
      }
    }

    try {
      const saved = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (saved) state = normalizeState(JSON.parse(saved));
      else state = createDefaultState();
    } catch {
      state = createDefaultState();
    }
    return true;
  }

  async function saveLocalOrServerData() {
    state.updatedAt = new Date().toISOString();
    try { localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(state)); } catch {}
    if (storageMode === 'server') {
      const res = await apiFetch('/api/data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state, null, 2)
      });
      if (!res.ok) {
        showFeedback('saleFeedback', res.data.error || 'Could not save to server.', true);
        return false;
      }
    }
    return true;
  }

  async function createTransaction(txInput) {
    if (!isAdmin()) return false;
    if (storageMode === 'supabase') {
      const { data, error } = await sbClient
        .from('transactions')
        .insert({
          tx_date: txInput.date,
          kind: txInput.kind,
          cash_amount: txInput.cashAmount,
          bank_amount: txInput.bankAmount,
          bank_method: txInput.bankMethod,
          category: txInput.category,
          note: txInput.note,
          created_by: currentUser.id
        })
        .select('id, tx_date, kind, cash_amount, bank_amount, bank_method, category, note, created_at')
        .single();
      if (error) throw new Error(error.message);
      state.transactions.push({
        id: data.id,
        date: data.tx_date,
        kind: data.kind,
        cashAmount: toNum(data.cash_amount),
        bankAmount: toNum(data.bank_amount),
        bankMethod: data.bank_method || '',
        category: data.category || '',
        note: data.note || '',
        createdAt: data.created_at
      });
      return true;
    }

    state.transactions.push(txInput);
    const ok = await saveLocalOrServerData();
    if (!ok) state.transactions.pop();
    return ok;
  }

  async function updateTransaction(tx) {
    if (!isAdmin()) return false;
    if (storageMode === 'supabase') {
      const { error } = await sbClient
        .from('transactions')
        .update({
          tx_date: tx.date,
          kind: tx.kind,
          cash_amount: tx.cashAmount,
          bank_amount: tx.bankAmount,
          bank_method: tx.bankMethod,
          category: tx.category,
          note: tx.note
        })
        .eq('id', tx.id);
      if (error) throw new Error(error.message);
      return true;
    }
    return await saveLocalOrServerData();
  }

  async function deleteTransactionById(id) {
    if (!isAdmin()) return false;
    if (storageMode === 'supabase') {
      const { error } = await sbClient.from('transactions').delete().eq('id', id);
      if (error) throw new Error(error.message);
      state.transactions = state.transactions.filter((t) => t.id !== id);
      return true;
    }
    state.transactions = state.transactions.filter((t) => t.id !== id);
    return await saveLocalOrServerData();
  }

  async function saveSettingsToBackend() {
    if (!isAdmin()) return false;
    if (storageMode === 'supabase') {
      const { error } = await sbClient.from('croustille_settings').upsert({
        id: 1,
        cafe_name: state.cafeName,
        currency: state.currency,
        opening_cash: state.openingBalances.cash,
        opening_bank: state.openingBalances.bank,
        updated_at: new Date().toISOString()
      });
      if (error) throw new Error(error.message);
      return true;
    }
    return await saveLocalOrServerData();
  }

  function getTxImpacts(tx) {
    const cash = toNum(tx.cashAmount);
    const bank = toNum(tx.bankAmount);
    switch (tx.kind) {
      case 'sale':
        return { cashDelta: cash, bankDelta: bank, cashSale: cash, bankSale: bank, totalSale: cash + bank, cashOut: 0, bankDeposit: 0, bankOut: 0 };
      case 'cash_expense':
        return { cashDelta: -cash, bankDelta: 0, cashSale: 0, bankSale: 0, totalSale: 0, cashOut: cash, bankDeposit: 0, bankOut: 0 };
      case 'cash_to_bank': {
        const amt = cash || bank;
        return { cashDelta: -amt, bankDelta: amt, cashSale: 0, bankSale: 0, totalSale: 0, cashOut: 0, bankDeposit: amt, bankOut: 0 };
      }
      case 'bank_expense':
        return { cashDelta: 0, bankDelta: -bank, cashSale: 0, bankSale: 0, totalSale: 0, cashOut: 0, bankDeposit: 0, bankOut: bank };
      case 'adjustment':
        return { cashDelta: cash, bankDelta: bank, cashSale: 0, bankSale: 0, totalSale: 0, cashOut: 0, bankDeposit: 0, bankOut: 0 };
      default:
        return { cashDelta: 0, bankDelta: 0, cashSale: 0, bankSale: 0, totalSale: 0, cashOut: 0, bankDeposit: 0, bankOut: 0 };
    }
  }

  function sortedTransactionsAsc() {
    return [...state.transactions].sort((a, b) => {
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      return String(a.createdAt).localeCompare(String(b.createdAt));
    });
  }

  function computeBalances() {
    let shopCash = toNum(state.openingBalances.cash);
    let bankBal = toNum(state.openingBalances.bank);
    for (const tx of state.transactions) {
      const imp = getTxImpacts(tx);
      shopCash = toNum(shopCash + imp.cashDelta);
      bankBal = toNum(bankBal + imp.bankDelta);
    }
    return { shopCash, bankBal, total: toNum(shopCash + bankBal) };
  }

  function computeDailySummaries() {
    const byDate = new Map();
    const sorted = sortedTransactionsAsc();
    let runningCash = toNum(state.openingBalances.cash);
    let runningBank = toNum(state.openingBalances.bank);

    for (const tx of sorted) {
      if (!byDate.has(tx.date)) {
        byDate.set(tx.date, {
          date: tx.date,
          cashReceived: 0,
          bankReceived: 0,
          totalSale: 0,
          cashOut: 0,
          cashToBank: 0,
          bankOut: 0,
          closingCash: runningCash,
          closingBank: runningBank
        });
      }
      const row = byDate.get(tx.date);
      const imp = getTxImpacts(tx);
      row.cashReceived = toNum(row.cashReceived + imp.cashSale);
      row.bankReceived = toNum(row.bankReceived + imp.bankSale);
      row.totalSale = toNum(row.totalSale + imp.totalSale);
      row.cashOut = toNum(row.cashOut + imp.cashOut);
      row.cashToBank = toNum(row.cashToBank + imp.bankDeposit);
      row.bankOut = toNum(row.bankOut + imp.bankOut);

      runningCash = toNum(runningCash + imp.cashDelta);
      runningBank = toNum(runningBank + imp.bankDelta);
      row.closingCash = runningCash;
      row.closingBank = runningBank;
    }

    return Array.from(byDate.values()).sort((a, b) => b.date.localeCompare(a.date));
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showAuthFeedback(msg, isError = false) {
    const el = document.getElementById('authFeedback');
    el.textContent = msg;
    el.className = `form-feedback auth-feedback ${isError ? 'err' : 'ok'}`;
  }

  function showFeedback(id, msg, isError = false) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = msg;
    el.className = `form-feedback ${isError ? 'err' : 'ok'}`;
    clearTimeout(el._timer);
    el._timer = setTimeout(() => { el.textContent = ''; }, 3500);
  }

  function updateCurrencySymbols() {
    const sym = (CURRENCY_CONFIG[state.currency] || CURRENCY_CONFIG.INR).symbol;
    document.querySelectorAll('.currency-sym').forEach((el) => { el.textContent = sym; });
  }

  function renderAuthScreen() {
    document.getElementById('authScreen').classList.remove('hidden');
    document.getElementById('appShell').classList.add('hidden');
    document.getElementById('authFeedback').textContent = '';

    if (storageMode === 'supabase') {
      document.getElementById('adminSetupView').classList.add('hidden');
      document.getElementById('loginView').classList.remove('hidden');
      document.getElementById('requestAccessHelp').textContent =
        'Register with your email. manukt11@gmail.com automatically becomes Admin; all other emails wait for Admin approval (View Only).';
      document.getElementById('requestAccessBtn').textContent = 'Create Account / Request Access';
    } else if (!hasAdminAccount) {
      document.getElementById('setupUsername').value = presetAdminInfo.username || 'manukt11@gmail.com';
      document.getElementById('setupDisplayName').value = presetAdminInfo.displayName || 'manukt11@gmail.com';
      document.getElementById('adminSetupView').classList.remove('hidden');
      document.getElementById('loginView').classList.add('hidden');
    } else {
      document.getElementById('adminSetupView').classList.add('hidden');
      document.getElementById('loginView').classList.remove('hidden');
      document.getElementById('requestAccessHelp').textContent =
        'Staff & viewers must get Admin permission before logging in. Once approved, you can log in with view-only access.';
      document.getElementById('requestAccessBtn').textContent = 'Send Permission Request to Admin';
    }
  }

  async function enterAppAfterAuth() {
    const ok = await loadData();
    if (!ok) {
      renderAuthScreen();
      return;
    }
    document.getElementById('authScreen').classList.add('hidden');
    document.getElementById('appShell').classList.remove('hidden');
    applyRolePermissions();
    renderAll();
    void runAutomaticComputerBackup();
    if (isAdmin()) refreshPendingBadge();
  }

  function openComputerBackupDb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error('This browser cannot remember a backup folder.'));
        return;
      }
      const request = window.indexedDB.open(COMPUTER_BACKUP_DB, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(COMPUTER_BACKUP_STORE)) {
          request.result.createObjectStore(COMPUTER_BACKUP_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not open backup storage.'));
    });
  }

  async function getComputerBackupHandle() {
    const db = await openComputerBackupDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(COMPUTER_BACKUP_STORE, 'readonly');
      const request = tx.objectStore(COMPUTER_BACKUP_STORE).get(COMPUTER_BACKUP_HANDLE_KEY);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error('Could not read the backup folder.'));
      tx.oncomplete = () => db.close();
      tx.onerror = () => { db.close(); reject(tx.error || new Error('Could not read the backup folder.')); };
    });
  }

  async function saveComputerBackupHandle(handle) {
    const db = await openComputerBackupDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(COMPUTER_BACKUP_STORE, 'readwrite');
      tx.objectStore(COMPUTER_BACKUP_STORE).put(handle, COMPUTER_BACKUP_HANDLE_KEY);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error || new Error('Could not remember the backup folder.')); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error('Could not remember the backup folder.')); };
    });
  }

  function setComputerBackupStatus(message, isError = false) {
    const status = document.getElementById('computerBackupStatus');
    if (!status) return;
    status.textContent = message;
    status.classList.toggle('is-error', isError);
  }

  async function writeComputerBackup(handle) {
    const date = todayIso();
    const fileName = `Croustille-backup-${date}.json`;
    const fileHandle = await handle.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    const backup = {
      ...state,
      backupDate: date,
      backupCreatedAt: new Date().toISOString()
    };
    try {
      await writable.write(JSON.stringify(backup, null, 2));
      await writable.close();
    } catch (err) {
      try { await writable.abort(); } catch {}
      throw err;
    }
    setComputerBackupStatus(`Connected. Today's backup is saved as ${fileName}.`);
  }

  async function runAutomaticComputerBackup() {
    if (!isAdmin()) return;
    if (typeof window.showDirectoryPicker !== 'function') {
      setComputerBackupStatus('Automatic folder backups need Chrome or Edge on a computer. Use Download JSON in this browser.', true);
      return;
    }
    try {
      const handle = await getComputerBackupHandle();
      if (!handle) {
        setComputerBackupStatus('Choose a folder once. Croustille saves one dated backup on the first open each day. Reconnect if your browser asks for folder access again.');
        return;
      }
      document.getElementById('backupNowBtn').classList.remove('hidden');
      const permission = await handle.queryPermission({ mode: 'readwrite' });
      if (permission !== 'granted') {
        setComputerBackupStatus('Reconnect the backup folder to allow today’s automatic save.', true);
        return;
      }

      const fileName = `Croustille-backup-${todayIso()}.json`;
      let backupAlreadyExists = false;
      try {
        await handle.getFileHandle(fileName);
        backupAlreadyExists = true;
      } catch (err) {
        if (err.name !== 'NotFoundError') throw err;
      }
      if (backupAlreadyExists) {
        setComputerBackupStatus(`Connected. Today's backup is saved as ${fileName}.`);
        return;
      }
      await writeComputerBackup(handle);
    } catch (err) {
      setComputerBackupStatus(`Automatic backup could not run: ${err.message || 'folder access is unavailable.'}`, true);
    }
  }

  async function connectComputerBackupFolder() {
    if (typeof window.showDirectoryPicker !== 'function') {
      setComputerBackupStatus('Automatic folder backups need Chrome or Edge on a computer. Use Download JSON in this browser.', true);
      return;
    }
    try {
      const handle = await window.showDirectoryPicker({ id: 'croustille-backups', mode: 'readwrite' });
      const permission = await handle.requestPermission({ mode: 'readwrite' });
      if (permission !== 'granted') {
        setComputerBackupStatus('Folder access was not granted. Choose the backup folder again to enable automatic saves.', true);
        return;
      }
      await saveComputerBackupHandle(handle);
      document.getElementById('backupNowBtn').classList.remove('hidden');
      await writeComputerBackup(handle);
    } catch (err) {
      if (err.name === 'AbortError') return;
      setComputerBackupStatus(`Could not connect the backup folder: ${err.message || 'please try again.'}`, true);
    }
  }

  async function backUpToComputerNow() {
    try {
      const handle = await getComputerBackupHandle();
      if (!handle) {
        await connectComputerBackupFolder();
        return;
      }
      let permission = await handle.queryPermission({ mode: 'readwrite' });
      if (permission !== 'granted') permission = await handle.requestPermission({ mode: 'readwrite' });
      if (permission !== 'granted') {
        setComputerBackupStatus('Folder access was not granted. Choose the backup folder again to reconnect it.', true);
        return;
      }
      await writeComputerBackup(handle);
    } catch (err) {
      setComputerBackupStatus(`Could not save the backup: ${err.message || 'please reconnect the folder.'}`, true);
    }
  }

  function applyRolePermissions() {
    const admin = isAdmin();
    document.querySelectorAll('.admin-only').forEach((el) => {
      el.classList.toggle('hidden', !admin);
    });
    document.querySelectorAll('.local-only-auth').forEach((el) => {
      el.classList.toggle('hidden', storageMode === 'supabase');
    });

    document.getElementById('viewerBanner').classList.toggle('hidden', admin);
    document.getElementById('expensesLayout').classList.toggle('viewer-layout', !admin);
  }

  async function refreshPendingBadge() {
    if (!isAdmin()) return;
    try {
      const users = await fetchUsersList();
      const pending = users.filter((u) => u.status === 'pending').length;
      const badge = document.getElementById('pendingCountBadge');
      badge.textContent = String(pending);
      badge.classList.toggle('hidden', pending === 0);
    } catch {}
  }

  function renderAll() {
    document.getElementById('cafeTitle').textContent = state.cafeName;
    document.title = `${state.cafeName} — Daily Log, Cash & Account Balance`;
    updateCurrencySymbols();

    const isToday = activeDate === todayIso();
    const dateLabel = isToday ? 'Today' : formatDateNice(activeDate);
    document.querySelectorAll('.selected-date-label').forEach((el) => { el.textContent = dateLabel; });
    document.getElementById('activeDateInput').value = activeDate;

    const showBanner =
      isAdmin() &&
      state.transactions.length === 0 &&
      toNum(state.openingBalances.cash) === 0 &&
      toNum(state.openingBalances.bank) === 0 &&
      !sessionStorage.getItem('croustille_banner_dismissed');
    document.getElementById('setupBanner').classList.toggle('hidden', !showBanner);

    renderKpis();
    renderLedgerTable();
    renderExpensesTable();
    renderDailyTable();
  }

  function renderKpis() {
    const dayTxs = state.transactions.filter((t) => t.date === activeDate);
    let cashIn = 0;
    let bankIn = 0;
    let totalSale = 0;

    for (const tx of dayTxs) {
      const imp = getTxImpacts(tx);
      cashIn = toNum(cashIn + imp.cashSale);
      bankIn = toNum(bankIn + imp.bankSale);
      totalSale = toNum(totalSale + imp.totalSale);
    }

    const balances = computeBalances();

    document.getElementById('kpiShopBalance').textContent = formatMoney(balances.shopCash);
    document.getElementById('kpiShopBalanceSub').textContent = `Opening: ${formatMoney(state.openingBalances.cash)}`;

    document.getElementById('kpiBankBalance').textContent = formatMoney(balances.bankBal);
    document.getElementById('kpiCombinedSub').textContent = `Total (Cash + Account): ${formatMoney(balances.total)}`;

    document.getElementById('kpiDailySale').textContent = formatMoney(totalSale);
    document.getElementById('kpiDailySaleSub').textContent = `Cash: ${formatMoney(cashIn)} · Account: ${formatMoney(bankIn)}`;

    document.getElementById('kpiCashReceived').textContent = formatMoney(cashIn);
    document.getElementById('kpiBankReceivedSub').textContent = `Payment in Account: ${formatMoney(bankIn)}`;
  }

  function getFilteredLedgerTransactions() {
    const q = document.getElementById('ledgerSearch').value.trim().toLowerCase();
    const kind = document.getElementById('ledgerKindFilter').value;
    const from = document.getElementById('ledgerFromDate').value;
    const to = document.getElementById('ledgerToDate').value;

    return [...state.transactions]
      .filter((tx) => {
        if (kind !== 'all' && tx.kind !== kind) return false;
        if (from && tx.date < from) return false;
        if (to && tx.date > to) return false;
        if (q) {
          const hay = `${tx.category} ${tx.note} ${tx.bankMethod} ${KIND_LABELS[tx.kind]}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        return String(b.createdAt).localeCompare(String(a.createdAt));
      });
  }

  function renderLedgerTable() {
    const tbody = document.getElementById('ledgerTableBody');
    const txs = getFilteredLedgerTransactions();
    const admin = isAdmin();

    if (txs.length === 0) {
      tbody.innerHTML = `<tr><td colspan="${admin ? 7 : 6}" class="empty-state">No entries recorded yet.</td></tr>`;
      return;
    }

    tbody.innerHTML = txs.map((tx) => {
      const imp = getTxImpacts(tx);
      const cashStr = imp.cashDelta === 0 ? '—' : `${imp.cashDelta > 0 ? '+' : ''}${formatMoney(imp.cashDelta)}`;
      const bankStr = imp.bankDelta === 0 ? '—' : `${imp.bankDelta > 0 ? '+' : ''}${formatMoney(imp.bankDelta)}`;
      const saleStr = imp.totalSale === 0 ? '—' : formatMoney(imp.totalSale);

      return `
        <tr>
          <td>${formatDateNice(tx.date)}</td>
          <td><span class="type-badge badge-${tx.kind}">${escapeHtml(KIND_LABELS[tx.kind])}</span></td>
          <td>
            <strong>${escapeHtml(tx.category)}</strong>
            ${tx.bankMethod ? `<span class="muted"> (${escapeHtml(tx.bankMethod)})</span>` : ''}
            ${tx.note ? `<div class="muted">${escapeHtml(tx.note)}</div>` : ''}
          </td>
          <td class="num ${imp.cashDelta > 0 ? 'pos' : imp.cashDelta < 0 ? 'neg' : ''}">${cashStr}</td>
          <td class="num ${imp.bankDelta > 0 ? 'pos' : imp.bankDelta < 0 ? 'neg' : ''}">${bankStr}</td>
          <td class="num ${imp.totalSale > 0 ? 'pos' : ''}">${saleStr}</td>
          ${admin ? `<td class="actions-col"><button type="button" class="btn btn-outline btn-sm edit-tx-btn" data-id="${escapeHtml(tx.id)}">Edit</button></td>` : ''}
        </tr>
      `;
    }).join('');

    if (admin) {
      tbody.querySelectorAll('.edit-tx-btn').forEach((btn) => {
        btn.addEventListener('click', () => openEditTxModal(btn.dataset.id));
      });
    }
  }

  function renderExpensesTable() {
    const tbody = document.getElementById('expensesTableBody');
    const admin = isAdmin();

    let cashExpTotal = 0;
    let bankExpTotal = 0;
    const allExp = state.transactions.filter((t) => {
      if (t.kind === 'cash_expense') cashExpTotal = toNum(cashExpTotal + t.cashAmount);
      if (t.kind === 'bank_expense') bankExpTotal = toNum(bankExpTotal + t.bankAmount);
      return t.kind === 'cash_expense' || t.kind === 'bank_expense' || t.kind === 'cash_to_bank';
    });

    document.getElementById('expTotalsSub').textContent =
      `Cash Expenses: ${formatMoney(cashExpTotal)} · Account Expenses: ${formatMoney(bankExpTotal)}`;

    const list = getFilteredExpenses();

    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="${admin ? 5 : 4}" class="empty-state">No expenses or transfers recorded yet.</td></tr>`;
      return;
    }

    tbody.innerHTML = list.map((tx) => {
      const amt = tx.kind === 'bank_expense' ? tx.bankAmount : tx.cashAmount;
      const cls = tx.kind === 'cash_to_bank' ? '' : 'neg';
      const prefix = tx.kind === 'cash_to_bank' ? '' : '-';

      return `
        <tr>
          <td>${formatDateNice(tx.date)}</td>
          <td><span class="type-badge badge-${tx.kind}">${escapeHtml(KIND_LABELS[tx.kind])}</span></td>
          <td>
            <strong>${escapeHtml(tx.category)}</strong>
            ${tx.bankMethod ? `<span class="muted"> (${escapeHtml(tx.bankMethod)})</span>` : ''}
            ${tx.note ? `<div class="muted">${escapeHtml(tx.note)}</div>` : ''}
          </td>
          <td class="num ${cls}">${prefix}${formatMoney(amt)}</td>
          ${admin ? `<td class="actions-col"><button type="button" class="btn btn-outline btn-sm edit-tx-btn" data-id="${escapeHtml(tx.id)}">Edit</button></td>` : ''}
        </tr>
      `;
    }).join('');

    if (admin) {
      tbody.querySelectorAll('.edit-tx-btn').forEach((btn) => {
        btn.addEventListener('click', () => openEditTxModal(btn.dataset.id));
      });
    }
  }

  function getFilteredExpenses() {
    const filter = document.getElementById('expFilterKind').value;
    return state.transactions
      .filter((tx) => {
        const isExpense = tx.kind === 'cash_expense' || tx.kind === 'bank_expense' || tx.kind === 'cash_to_bank';
        return isExpense && (filter === 'all_expenses' || tx.kind === filter);
      })
      .sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        return String(b.createdAt).localeCompare(String(a.createdAt));
      });
  }

  function renderDailyTable() {
    const tbody = document.getElementById('dailyTableBody');
    const tfoot = document.getElementById('dailyTableFoot');
    const monthFilter = document.getElementById('dailyMonthFilter').value;

    let rows = computeDailySummaries();
    if (monthFilter) rows = rows.filter((r) => r.date.startsWith(monthFilter));

    if (rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="9" class="empty-state">No daily records match this filter yet.</td></tr>`;
      tfoot.innerHTML = '';
      return;
    }

    const totals = { cashReceived: 0, bankReceived: 0, totalSale: 0, cashOut: 0, cashToBank: 0, bankOut: 0 };

    tbody.innerHTML = rows.map((r) => {
      totals.cashReceived = toNum(totals.cashReceived + r.cashReceived);
      totals.bankReceived = toNum(totals.bankReceived + r.bankReceived);
      totals.totalSale = toNum(totals.totalSale + r.totalSale);
      totals.cashOut = toNum(totals.cashOut + r.cashOut);
      totals.cashToBank = toNum(totals.cashToBank + r.cashToBank);
      totals.bankOut = toNum(totals.bankOut + r.bankOut);

      return `
        <tr class="clickable-row" data-date="${r.date}" title="Click to view this date">
          <td><strong>${formatDateNice(r.date)}</strong></td>
          <td class="num">${formatMoney(r.cashReceived)}</td>
          <td class="num">${formatMoney(r.bankReceived)}</td>
          <td class="num pos">${formatMoney(r.totalSale)}</td>
          <td class="num ${r.cashOut > 0 ? 'neg' : ''}">${formatMoney(r.cashOut)}</td>
          <td class="num">${formatMoney(r.cashToBank)}</td>
          <td class="num ${r.bankOut > 0 ? 'neg' : ''}">${formatMoney(r.bankOut)}</td>
          <td class="num"><strong>${formatMoney(r.closingCash)}</strong></td>
          <td class="num"><strong>${formatMoney(r.closingBank)}</strong></td>
        </tr>
      `;
    }).join('');

    tfoot.innerHTML = `
      <tr>
        <td>Totals (${rows.length} days)</td>
        <td class="num">${formatMoney(totals.cashReceived)}</td>
        <td class="num">${formatMoney(totals.bankReceived)}</td>
        <td class="num pos">${formatMoney(totals.totalSale)}</td>
        <td class="num neg">${formatMoney(totals.cashOut)}</td>
        <td class="num">${formatMoney(totals.cashToBank)}</td>
        <td class="num neg">${formatMoney(totals.bankOut)}</td>
        <td class="num">—</td>
        <td class="num">—</td>
      </tr>
    `;

    tbody.querySelectorAll('tr.clickable-row').forEach((tr) => {
      tr.addEventListener('click', () => {
        setActiveDate(tr.dataset.date);
        switchTab('dailylog');
      });
    });
  }

  async function renderUsersModalList() {
    const container = document.getElementById('usersListContainer');
    container.innerHTML = '<div class="muted">Loading users...</div>';
    try {
      const users = await fetchUsersList();
      const sorted = [...users].sort((a, b) => {
        const order = { pending: 0, approved: 1, rejected: 2 };
        if (a.role === 'admin' && b.role !== 'admin') return -1;
        if (b.role === 'admin' && a.role !== 'admin') return 1;
        return (order[a.status] ?? 3) - (order[b.status] ?? 3);
      });

      const showResetPw = storageMode !== 'supabase';
      container.innerHTML = sorted.map((u) => {
        const isSelf = currentUser && u.id === currentUser.id;
        const isUsrAdmin = u.role === 'admin';
        return `
          <div class="user-row">
            <div>
              <strong>${escapeHtml(u.displayName)}</strong>
              <span class="muted"> (${escapeHtml(u.username)})</span>
              ${isUsrAdmin ? '<span class="status-badge status-approved">Admin</span>' : `<span class="status-badge status-${escapeHtml(u.status)}">${escapeHtml(u.status)} · View Only</span>`}
              ${u.note ? `<div class="muted">${escapeHtml(u.note)}</div>` : ''}
            </div>
            <div class="user-row-actions">
              ${!isSelf && u.status !== 'approved' ? `<button type="button" class="btn btn-primary btn-sm user-act-btn" data-act="approve" data-id="${escapeHtml(u.id)}">Approve</button>` : ''}
              ${!isSelf && !isUsrAdmin && u.status === 'approved' ? `<button type="button" class="btn btn-outline btn-sm user-role-btn" data-role="admin" data-id="${escapeHtml(u.id)}">Make Admin</button>` : ''}
              ${!isSelf && isUsrAdmin ? `<button type="button" class="btn btn-outline btn-sm user-role-btn" data-role="viewer" data-id="${escapeHtml(u.id)}">Make View Only</button>` : ''}
              ${!isSelf && u.status !== 'rejected' ? `<button type="button" class="btn btn-outline btn-sm user-act-btn" data-act="reject" data-id="${escapeHtml(u.id)}">Deny / Revoke</button>` : ''}
              ${!isSelf && showResetPw ? `<button type="button" class="btn btn-outline btn-sm user-pw-btn" data-id="${escapeHtml(u.id)}" data-name="${escapeHtml(u.displayName)}">Reset PW</button>` : ''}
              ${!isSelf ? `<button type="button" class="btn btn-danger-outline btn-sm user-act-btn" data-act="delete" data-id="${escapeHtml(u.id)}">Remove</button>` : ''}
            </div>
          </div>
        `;
      }).join('');

      container.querySelectorAll('.user-act-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const act = btn.dataset.act;
          if (act === 'delete' && !confirm('Remove this user account?')) return;
          try {
            await adminUserAction(act, { userId: btn.dataset.id });
            await renderUsersModalList();
            await refreshPendingBadge();
            showFeedback('usersFeedback', 'Updated user access.');
          } catch (err) {
            showFeedback('usersFeedback', err.message, true);
          }
        });
      });

      container.querySelectorAll('.user-role-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await adminUserAction('set-role', { userId: btn.dataset.id, role: btn.dataset.role });
            await renderUsersModalList();
            showFeedback('usersFeedback', 'Updated user role.');
          } catch (err) {
            showFeedback('usersFeedback', err.message, true);
          }
        });
      });

      container.querySelectorAll('.user-pw-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const newPw = prompt(`Enter new password (min 4 chars) for ${btn.dataset.name}:`);
          if (!newPw) return;
          if (newPw.length < 4) {
            showFeedback('usersFeedback', 'Password must be at least 4 characters.', true);
            return;
          }
          try {
            await adminUserAction('reset-password', { userId: btn.dataset.id, newPassword: newPw });
            showFeedback('usersFeedback', `Password reset for ${btn.dataset.name}.`);
          } catch (err) {
            showFeedback('usersFeedback', err.message, true);
          }
        });
      });
    } catch (err) {
      container.innerHTML = `<div class="form-feedback err">${escapeHtml(err.message)}</div>`;
    }
  }

  function setExpenseKind(kind) {
    document.getElementById('expKind').value = kind;
    document.querySelectorAll('[data-exp-kind]').forEach((b) => {
      b.classList.toggle('active', b.dataset.expKind === kind);
    });

    const datalist = document.getElementById('expCategorySuggestions');
    datalist.innerHTML = (EXPENSE_PRESETS[kind] || [])
      .map((c) => `<option value="${escapeHtml(c)}"></option>`)
      .join('');

    document.getElementById('expCategory').value = (EXPENSE_PRESETS[kind] && EXPENSE_PRESETS[kind][0]) || '';

    const sym = (CURRENCY_CONFIG[state.currency] || CURRENCY_CONFIG.INR).symbol;
    const label = document.getElementById('expAmountLabel');
    const hint = document.getElementById('expAmountHint');
    const methodWrap = document.getElementById('expMethodWrap');

    if (kind === 'cash_expense') {
      label.innerHTML = `Cash Expense Amount (<span class="currency-sym">${sym}</span>)`;
      hint.textContent = 'Deducts from Cash Balance (In Shop)';
      methodWrap.classList.add('hidden');
    } else if (kind === 'bank_expense') {
      label.innerHTML = `Account Expense Amount (<span class="currency-sym">${sym}</span>)`;
      hint.textContent = 'Deducts from Account Balance (Bank)';
      methodWrap.classList.remove('hidden');
      document.getElementById('expMethod').value = 'UPI / Bank Transfer';
    } else {
      label.innerHTML = `Cash Deposited to Account (<span class="currency-sym">${sym}</span>)`;
      hint.textContent = 'Moves money from Cash Balance → Account Balance';
      methodWrap.classList.remove('hidden');
      document.getElementById('expMethod').value = 'Cash Deposit';
    }
  }

  function updateSalePreview() {
    const cash = toNum(document.getElementById('saleCashAmount').value);
    const bank = toNum(document.getElementById('saleBankAmount').value);
    document.getElementById('saleTotalPreview').textContent = formatMoney(cash + bank);
  }

  function setActiveDate(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return;
    activeDate = iso;
    document.getElementById('saleDate').value = iso;
    document.getElementById('expDate').value = iso;
    renderAll();
  }

  function shiftActiveDate(deltaDays) {
    const [y, m, d] = activeDate.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + deltaDays);
    const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    setActiveDate(iso);
  }

  function switchTab(tabName) {
    document.querySelectorAll('.tab').forEach((t) => {
      const active = t.dataset.tab === tabName;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `tab-${tabName}`);
    });
  }

  function closeAppMenu() {
    document.getElementById('appMenu').classList.add('hidden');
    document.getElementById('menuToggle').setAttribute('aria-expanded', 'false');
  }

  function openQuickAdd(kind) {
    if (!isAdmin()) return;
    document.getElementById('quickAddMenu').classList.add('hidden');
    document.getElementById('quickAddToggle').setAttribute('aria-expanded', 'false');
    if (kind === 'sale') {
      switchTab('dailylog');
      const card = document.getElementById('saleEntryCard');
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      window.setTimeout(() => document.getElementById('saleCashAmount').focus(), 250);
      return;
    }
    switchTab('expenses');
    const card = document.getElementById('expenseEntryCard');
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    window.setTimeout(() => document.getElementById('expAmount').focus(), 250);
  }

  function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
  function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

  function openSettingsModal() {
    if (!isAdmin()) return;
    document.getElementById('settingCafeName').value = state.cafeName;
    document.getElementById('settingCurrency').value = state.currency;
    document.getElementById('settingOpenCash').value = state.openingBalances.cash;
    document.getElementById('settingOpenBank').value = state.openingBalances.bank;
    openModal('settingsModal');
  }

  function openReconcileModal() {
    if (!isAdmin()) return;
    const balances = computeBalances();
    document.getElementById('reconcileExpected').textContent = formatMoney(balances.shopCash);
    document.getElementById('reconcileActualInput').value = '';
    const diffBox = document.getElementById('reconcileDiffBox');
    diffBox.className = 'reconcile-diff';
    diffBox.textContent = 'Enter the physical cash you counted in the drawer to compare.';
    document.getElementById('applyReconcileBtn').classList.add('hidden');
    pendingReconcileDiff = 0;
    openModal('reconcileModal');
  }

  function openEditTxModal(id) {
    if (!isAdmin()) return;
    const tx = state.transactions.find((t) => t.id === id);
    if (!tx) return;

    document.getElementById('editTxId').value = tx.id;
    document.getElementById('editTxKind').value = tx.kind;
    document.getElementById('editTxDate').value = tx.date;
    document.getElementById('editTxCategory').value = tx.category;
    document.getElementById('editTxNote').value = tx.note;
    document.getElementById('editTxMethod').value = tx.bankMethod || '';

    const cashField = document.getElementById('editTxCash').closest('.field');
    const bankField = document.getElementById('editTxBank').closest('.field');
    const methodWrap = document.getElementById('editMethodWrap');

    cashField.classList.remove('hidden');
    bankField.classList.remove('hidden');
    methodWrap.classList.remove('hidden');

    if (tx.kind === 'sale') {
      document.getElementById('editCashLabel').textContent = 'Cash Received';
      document.getElementById('editBankLabel').textContent = 'Payment in Account';
      document.getElementById('editTxCash').value = tx.cashAmount;
      document.getElementById('editTxBank').value = tx.bankAmount;
    } else if (tx.kind === 'cash_expense') {
      document.getElementById('editCashLabel').textContent = 'Cash Expense Amount';
      document.getElementById('editTxCash').value = tx.cashAmount;
      bankField.classList.add('hidden');
      methodWrap.classList.add('hidden');
    } else if (tx.kind === 'cash_to_bank') {
      document.getElementById('editCashLabel').textContent = 'Cash Deposited to Account';
      document.getElementById('editTxCash').value = tx.cashAmount || tx.bankAmount;
      bankField.classList.add('hidden');
    } else if (tx.kind === 'bank_expense') {
      document.getElementById('editBankLabel').textContent = 'Account Expense Amount';
      document.getElementById('editTxBank').value = tx.bankAmount;
      cashField.classList.add('hidden');
    } else {
      document.getElementById('editCashLabel').textContent = 'Cash Adjustment';
      document.getElementById('editBankLabel').textContent = 'Account Adjustment';
      document.getElementById('editTxCash').value = tx.cashAmount;
      document.getElementById('editTxBank').value = tx.bankAmount;
    }

    openModal('editTxModal');
  }

  function downloadTextFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function csvCell(val) {
    const s = String(val ?? '');
    if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  }

  function exportDailyCsv() {
    const monthFilter = document.getElementById('dailyMonthFilter').value;
    let rows = computeDailySummaries();
    if (monthFilter) rows = rows.filter((r) => r.date.startsWith(monthFilter));

    const header = [
      'Date', 'Cash Received', 'In Account', 'Total Daily Sale',
      'Cash Expense', 'Cash Deposited to Account', 'Account Expense',
      'Cash Balance', 'Account Balance'
    ];
    const lines = [header.map(csvCell).join(',')];
    for (const r of rows) {
      lines.push([
        r.date, r.cashReceived.toFixed(2), r.bankReceived.toFixed(2), r.totalSale.toFixed(2),
        r.cashOut.toFixed(2), r.cashToBank.toFixed(2), r.bankOut.toFixed(2),
        r.closingCash.toFixed(2), r.closingBank.toFixed(2)
      ].map(csvCell).join(','));
    }
    downloadTextFile(`croustille-daily-summary-${todayIso()}.csv`, '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
  }

  function exportLedgerCsv() {
    const txs = getFilteredLedgerTransactions();
    const header = ['Date', 'Type', 'Category', 'Method', 'Cash Impact', 'Account Impact', 'Daily Sale', 'Notes'];
    const lines = [header.map(csvCell).join(',')];
    for (const tx of txs) {
      const imp = getTxImpacts(tx);
      lines.push([
        tx.date, KIND_LABELS[tx.kind], tx.category, tx.bankMethod,
        imp.cashDelta.toFixed(2), imp.bankDelta.toFixed(2), imp.totalSale.toFixed(2), tx.note
      ].map(csvCell).join(','));
    }
    downloadTextFile(`croustille-daily-log-${todayIso()}.csv`, '\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8');
  }

  function reportCell(value) {
    return escapeHtml(String(value ?? '')).replace(/\r?\n/g, '<br>');
  }

  function openPdfReport(reportType, action) {
    const isExpenses = reportType === 'expenses';
    const title = isExpenses ? 'Expenses and Transfers' : 'Sales and Transaction Log';
    const filename = `croustille-${isExpenses ? 'expenses' : 'sales-log'}-${todayIso()}`;
    let columns;
    let rows;
    let summary;

    if (isExpenses) {
      const txs = getFilteredExpenses();
      const filterLabel = document.getElementById('expFilterKind').selectedOptions[0]?.textContent || 'All Expenses & Transfers';
      const total = txs.reduce((sum, tx) => sum + (tx.kind === 'bank_expense' ? toNum(tx.bankAmount) : toNum(tx.cashAmount)), 0);
      columns = ['Date', 'Type', 'Category / Purpose', 'Method', 'Amount', 'Notes'];
      rows = txs.map((tx) => {
        const amount = tx.kind === 'bank_expense' ? tx.bankAmount : tx.cashAmount;
        const prefix = tx.kind === 'cash_to_bank' ? '' : '-';
        return [formatDateNice(tx.date), KIND_LABELS[tx.kind], tx.category, tx.bankMethod || '', `${prefix}${formatMoney(amount)}`, tx.note || ''];
      });
      summary = `${txs.length} entries · ${filterLabel} · Total: ${formatMoney(total)}`;
    } else {
      const txs = getFilteredLedgerTransactions();
      const kindLabel = document.getElementById('ledgerKindFilter').selectedOptions[0]?.textContent || 'All Entries';
      const from = document.getElementById('ledgerFromDate').value;
      const to = document.getElementById('ledgerToDate').value;
      const dateLabel = from || to ? `${from ? formatDateNice(from) : 'Any date'} to ${to ? formatDateNice(to) : 'Any date'}` : 'All dates';
      const saleTotal = txs.reduce((sum, tx) => sum + getTxImpacts(tx).totalSale, 0);
      columns = ['Date', 'Type', 'Category / Purpose', 'Method', 'Cash Impact', 'Account Impact', 'Sale', 'Notes'];
      rows = txs.map((tx) => {
        const impacts = getTxImpacts(tx);
        return [
          formatDateNice(tx.date), KIND_LABELS[tx.kind], tx.category, tx.bankMethod || '',
          impacts.cashDelta === 0 ? '—' : `${impacts.cashDelta > 0 ? '+' : ''}${formatMoney(impacts.cashDelta)}`,
          impacts.bankDelta === 0 ? '—' : `${impacts.bankDelta > 0 ? '+' : ''}${formatMoney(impacts.bankDelta)}`,
          impacts.totalSale === 0 ? '—' : formatMoney(impacts.totalSale), tx.note || ''
        ];
      });
      summary = `${txs.length} entries · ${kindLabel} · ${dateLabel} · Sales: ${formatMoney(saleTotal)}`;
    }

    const tableRows = rows.length
      ? rows.map((row) => `<tr>${row.map((cell) => `<td>${reportCell(cell)}</td>`).join('')}</tr>`).join('')
      : `<tr><td class="empty" colspan="${columns.length}">No entries match the current filter.</td></tr>`;
    const reportWindow = window.open('', '_blank');
    if (!reportWindow) {
      alert('Allow pop-ups for Croustille to open the PDF and print view.');
      return;
    }

    reportWindow.document.open();
    reportWindow.document.write(`<!doctype html>
      <html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <title>${escapeHtml(filename)}.pdf</title>
        <style>
          *{box-sizing:border-box}body{font:12px/1.45 Arial,sans-serif;color:#272321;margin:0;padding:24px;background:#fff}
          .toolbar{display:flex;align-items:center;gap:10px;margin:0 auto 18px;max-width:1100px;padding:12px 16px;background:#fff7f4;border:1px solid #ead8d2;border-radius:10px}
          .toolbar p{margin:0 auto 0 0;color:#625958}.toolbar button{border:0;border-radius:7px;padding:9px 14px;background:#690b11;color:#fff;font-weight:700;cursor:pointer}
          .report{max-width:1100px;margin:0 auto}.brand{color:#690b11;font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase}
          h1{font-size:23px;margin:5px 0 3px}.muted{color:#766d6a}.summary{margin:10px 0 16px;padding:10px 12px;border-left:3px solid #8c1820;background:#fff7f4}
          table{width:100%;border-collapse:collapse;table-layout:auto}th,td{border:1px solid #ded8d5;padding:7px 8px;text-align:left;vertical-align:top;overflow-wrap:anywhere}
          th{background:#690b11;color:#fff;font-weight:700}tbody tr:nth-child(even){background:#fff9f6}.empty{text-align:center;padding:22px;color:#766d6a}
          .footer{margin-top:14px;text-align:right;font-size:10px;color:#766d6a}
          @page{size:${isExpenses ? 'A4 portrait' : 'A4 landscape'};margin:12mm}
          @media print{body{padding:0;font-size:9.5pt}.toolbar{display:none!important}.report{max-width:none}h1{font-size:19pt}th,td{padding:5px 6px;break-inside:avoid}thead{display:table-header-group}tr{break-inside:avoid}}
        </style>
      </head><body><div class="toolbar"><p>${action === 'pdf' ? 'Choose Save as PDF in the print destination to download this report.' : 'Choose a printer or Save as PDF in the print destination.'}</p><button type="button" onclick="window.print()">${action === 'pdf' ? 'Save as PDF' : 'Print report'}</button></div>
        <main class="report"><div class="brand">Croustille</div><h1>${title}</h1><div class="muted">Generated ${formatDateNice(todayIso())}</div><div class="summary">${reportCell(summary)}</div>
          <table><thead><tr>${columns.map((column) => `<th>${reportCell(column)}</th>`).join('')}</tr></thead><tbody>${tableRows}</tbody></table>
          <div class="footer">Croustille · ${rows.length} ${rows.length === 1 ? 'entry' : 'entries'}</div>
        </main></body></html>`);
    reportWindow.document.close();
    reportWindow.focus();
    window.setTimeout(() => reportWindow.print(), 300);
  }

  function bindEvents() {
    document.querySelectorAll('.install-app-btn').forEach((button) => {
      button.addEventListener('click', () => installPwaApp(button));
    });
    refreshPwaInstallButtons();

    const menuToggle = document.getElementById('menuToggle');
    menuToggle.addEventListener('click', () => {
      const menu = document.getElementById('appMenu');
      const opening = menu.classList.contains('hidden');
      menu.classList.toggle('hidden', !opening);
      menuToggle.setAttribute('aria-expanded', String(opening));
    });
    document.addEventListener('click', (event) => {
      if (!event.target.closest('.menu-wrap')) closeAppMenu();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        closeAppMenu();
        document.getElementById('quickAddMenu').classList.add('hidden');
        document.getElementById('quickAddToggle').setAttribute('aria-expanded', 'false');
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && isAdmin()) void runAutomaticComputerBackup();
    });
    document.getElementById('menuSettingsBtn').addEventListener('click', () => {
      closeAppMenu();
      openSettingsModal();
    });
    document.getElementById('quickAddToggle').addEventListener('click', () => {
      const quickMenu = document.getElementById('quickAddMenu');
      const opening = quickMenu.classList.contains('hidden');
      quickMenu.classList.toggle('hidden', !opening);
      document.getElementById('quickAddToggle').setAttribute('aria-expanded', String(opening));
    });
    document.querySelectorAll('[data-quick-add]').forEach((button) => {
      button.addEventListener('click', () => openQuickAdd(button.dataset.quickAdd));
    });

    // Supabase Setup Modal
    document.getElementById('openSupabaseSetupBtn').addEventListener('click', () => {
      const cfg = getSupabaseConfig();
      document.getElementById('sbUrlInput').value = cfg.url || '';
      document.getElementById('sbKeyInput').value = cfg.anonKey || '';
      openModal('supabaseModal');
    });

    document.getElementById('supabaseConfigForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const url = document.getElementById('sbUrlInput').value.trim();
      const anonKey = document.getElementById('sbKeyInput').value.trim();
      if (!url || !anonKey) return;
      localStorage.setItem(SUPABASE_CONFIG_KEY, JSON.stringify({ url, anonKey }));
      closeModal('supabaseModal');
      currentUser = null;
      await detectStorageAndAuth();
      if (currentUser) await enterAppAfterAuth();
      else renderAuthScreen();
    });

    document.getElementById('clearSupabaseBtn').addEventListener('click', async () => {
      localStorage.removeItem(SUPABASE_CONFIG_KEY);
      if (sbClient) {
        try { await sbClient.auth.signOut(); } catch {}
      }
      closeModal('supabaseModal');
      currentUser = null;
      await detectStorageAndAuth();
      renderAuthScreen();
    });

    // Auth
    document.querySelectorAll('.auth-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.auth-tab').forEach((b) => b.classList.toggle('active', b === btn));
        const mode = btn.dataset.authTab;
        document.getElementById('loginForm').classList.toggle('hidden', mode !== 'signin');
        document.getElementById('requestAccessForm').classList.toggle('hidden', mode !== 'request');
        document.getElementById('authFeedback').textContent = '';
      });
    });

    document.getElementById('setupAdminForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pw = document.getElementById('setupPassword').value;
      const pw2 = document.getElementById('setupConfirmPassword').value;
      if (pw !== pw2) {
        showAuthFeedback('Passwords do not match.', true);
        return;
      }
      try {
        await authSetupAdmin(
          document.getElementById('setupUsername').value,
          document.getElementById('setupDisplayName').value,
          pw
        );
        await enterAppAfterAuth();
      } catch (err) {
        showAuthFeedback(err.message, true);
      }
    });

    document.getElementById('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await authLogin(document.getElementById('loginUsername').value, document.getElementById('loginPassword').value);
        document.getElementById('loginPassword').value = '';
        await enterAppAfterAuth();
      } catch (err) {
        showAuthFeedback(err.message, true);
      }
    });

    document.getElementById('requestAccessForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await authRequestAccess(
          document.getElementById('reqDisplayName').value,
          document.getElementById('reqUsername').value,
          document.getElementById('reqPassword').value,
          document.getElementById('reqNote').value
        );
        document.getElementById('requestAccessForm').reset();
        if (res.autoSignedIn) {
          await enterAppAfterAuth();
        } else {
          showAuthFeedback(res.message, false);
        }
      } catch (err) {
        showAuthFeedback(err.message, true);
      }
    });

    document.getElementById('logoutBtn').addEventListener('click', authLogout);

    // Users Modal
    document.getElementById('usersAccessBtn').addEventListener('click', async () => {
      if (!isAdmin()) return;
      closeAppMenu();
      openModal('usersModal');
      await renderUsersModalList();
    });

    document.getElementById('createViewerForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const role = document.getElementById('newUserRole').value;
        await adminUserAction('create', {
          displayName: document.getElementById('newViewerName').value,
          username: document.getElementById('newViewerUsername').value,
          role,
          password: document.getElementById('newViewerPassword').value,
          note: role === 'admin' ? 'Added as Admin' : 'Added by Admin'
        });
        document.getElementById('createViewerForm').reset();
        await renderUsersModalList();
        showFeedback('usersFeedback', role === 'admin' ? 'Admin account added.' : 'Approved viewer account created.');
      } catch (err) {
        showFeedback('usersFeedback', err.message, true);
      }
    });

    document.getElementById('changeAdminPwForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pw = document.getElementById('newAdminPassword').value;
      const pw2 = document.getElementById('confirmAdminPassword').value;
      if (pw !== pw2) {
        showFeedback('usersFeedback', 'New passwords do not match.', true);
        return;
      }
      try {
        await adminUserAction('reset-password', { userId: currentUser.id, newPassword: pw });
        document.getElementById('changeAdminPwForm').reset();
        showFeedback('usersFeedback', 'Admin password updated.');
      } catch (err) {
        showFeedback('usersFeedback', err.message, true);
      }
    });

    // Tabs & Dates
    document.querySelectorAll('.tab').forEach((tab) => {
      tab.addEventListener('click', () => switchTab(tab.dataset.tab));
    });

    document.getElementById('prevDayBtn').addEventListener('click', () => shiftActiveDate(-1));
    document.getElementById('nextDayBtn').addEventListener('click', () => shiftActiveDate(1));
    document.getElementById('todayBtn').addEventListener('click', () => setActiveDate(todayIso()));
    document.getElementById('activeDateInput').addEventListener('change', (e) => {
      if (e.target.value) setActiveDate(e.target.value);
    });

    // Page 1: Daily Sale / Payment Entry Form
    document.getElementById('saleCashAmount').addEventListener('input', updateSalePreview);
    document.getElementById('saleBankAmount').addEventListener('input', updateSalePreview);

    document.getElementById('saleForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!isAdmin()) return;

      const date = document.getElementById('saleDate').value || activeDate;
      const cashAmount = toNum(document.getElementById('saleCashAmount').value);
      const bankAmount = toNum(document.getElementById('saleBankAmount').value);
      const bankMethod = bankAmount > 0 ? document.getElementById('saleBankMethod').value : '';
      const note = document.getElementById('saleNote').value.trim();

      if (cashAmount <= 0 && bankAmount <= 0) {
        showFeedback('saleFeedback', 'Enter Cash Received and/or Payment in Account.', true);
        return;
      }

      const tx = {
        id: `tx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        date,
        createdAt: new Date().toISOString(),
        kind: 'sale',
        cashAmount,
        bankAmount,
        bankMethod,
        category: 'Daily Sale',
        note
      };

      try {
        const saved = await createTransaction(tx);
        if (!saved) return;
      } catch (err) {
        showFeedback('saleFeedback', err.message, true);
        return;
      }

      document.getElementById('saleCashAmount').value = '';
      document.getElementById('saleBankAmount').value = '';
      document.getElementById('saleNote').value = '';
      updateSalePreview();

      if (date !== activeDate) activeDate = date;
      renderAll();
      showFeedback('saleFeedback', 'Entry added to Daily Log.');
    });

    // Page 2: Expenses Form
    document.querySelectorAll('[data-exp-kind]').forEach((btn) => {
      btn.addEventListener('click', () => setExpenseKind(btn.dataset.expKind));
    });

    document.getElementById('clearExpBtn').addEventListener('click', () => {
      document.getElementById('expAmount').value = '';
      document.getElementById('expNote').value = '';
    });

    document.getElementById('expenseForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!isAdmin()) return;

      const kind = document.getElementById('expKind').value;
      const date = document.getElementById('expDate').value || activeDate;
      const category = document.getElementById('expCategory').value.trim() || KIND_LABELS[kind];
      const amt = toNum(document.getElementById('expAmount').value);
      const note = document.getElementById('expNote').value.trim();
      const method = document.getElementById('expMethod').value.trim();

      if (amt <= 0) {
        showFeedback('expFeedback', 'Enter an amount greater than 0.', true);
        return;
      }

      const tx = {
        id: `tx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        date,
        createdAt: new Date().toISOString(),
        kind,
        cashAmount: kind === 'bank_expense' ? 0 : amt,
        bankAmount: kind === 'cash_expense' ? 0 : amt,
        bankMethod: kind === 'cash_expense' ? '' : (method || (kind === 'cash_to_bank' ? 'Cash Deposit' : 'Bank Transfer')),
        category,
        note
      };

      try {
        const saved = await createTransaction(tx);
        if (!saved) return;
      } catch (err) {
        showFeedback('expFeedback', err.message, true);
        return;
      }

      document.getElementById('expAmount').value = '';
      document.getElementById('expNote').value = '';
      if (date !== activeDate) activeDate = date;
      renderAll();
      showFeedback('expFeedback', `Saved: ${category}`);
    });

    document.getElementById('expFilterKind').addEventListener('change', renderExpensesTable);

    // Settings & Cash Drawer
    document.getElementById('openBalancesBtn').addEventListener('click', () => {
      closeAppMenu();
      openSettingsModal();
    });
    document.getElementById('bannerSetupBtn').addEventListener('click', openSettingsModal);
    document.getElementById('dismissBannerBtn').addEventListener('click', () => {
      sessionStorage.setItem('croustille_banner_dismissed', '1');
      document.getElementById('setupBanner').classList.add('hidden');
    });

    document.getElementById('settingsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!isAdmin()) return;
      state.cafeName = document.getElementById('settingCafeName').value.trim() || 'Croustille';
      state.currency = document.getElementById('settingCurrency').value;
      state.openingBalances.cash = toNum(document.getElementById('settingOpenCash').value);
      state.openingBalances.bank = toNum(document.getElementById('settingOpenBank').value);
      try {
        await saveSettingsToBackend();
        closeModal('settingsModal');
        renderAll();
      } catch (err) {
        alert(err.message);
      }
    });

    document.getElementById('reconcileCashBtn').addEventListener('click', openReconcileModal);
    document.getElementById('reconcileActualInput').addEventListener('input', (e) => {
      const expected = computeBalances().shopCash;
      const raw = e.target.value;
      const diffBox = document.getElementById('reconcileDiffBox');
      const applyBtn = document.getElementById('applyReconcileBtn');

      if (raw === '') {
        diffBox.className = 'reconcile-diff';
        diffBox.textContent = 'Enter the physical cash you counted in the drawer to compare.';
        applyBtn.classList.add('hidden');
        return;
      }

      const actual = toNum(raw);
      pendingReconcileDiff = toNum(actual - expected);

      if (Math.abs(pendingReconcileDiff) < 0.01) {
        diffBox.className = 'reconcile-diff match';
        diffBox.textContent = 'Exact match! Physical cash matches the software Cash Balance.';
        applyBtn.classList.add('hidden');
      } else {
        diffBox.className = 'reconcile-diff warn';
        const label = pendingReconcileDiff > 0 ? 'Extra cash in drawer' : 'Shortfall in drawer';
        diffBox.textContent = `${label}: ${formatMoney(Math.abs(pendingReconcileDiff))}`;
        applyBtn.classList.remove('hidden');
      }
    });

    document.getElementById('applyReconcileBtn').addEventListener('click', async () => {
      if (!isAdmin() || Math.abs(pendingReconcileDiff) < 0.01) return;
      try {
        await createTransaction({
          id: `tx_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          date: activeDate,
          createdAt: new Date().toISOString(),
          kind: 'adjustment',
          cashAmount: pendingReconcileDiff,
          bankAmount: 0,
          bankMethod: '',
          category: 'Cash Drawer Check',
          note: 'Adjusted shop cash to physical count'
        });
        closeModal('reconcileModal');
        renderAll();
      } catch (err) {
        alert(err.message);
      }
    });

    // Edit Modal
    document.getElementById('editTxForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!isAdmin()) return;
      const id = document.getElementById('editTxId').value;
      const tx = state.transactions.find((t) => t.id === id);
      if (!tx) return;

      tx.date = document.getElementById('editTxDate').value || tx.date;
      tx.category = document.getElementById('editTxCategory').value.trim() || KIND_LABELS[tx.kind];
      tx.note = document.getElementById('editTxNote').value.trim();
      tx.bankMethod = document.getElementById('editTxMethod').value.trim();

      if (tx.kind === 'sale' || tx.kind === 'adjustment') {
        tx.cashAmount = toNum(document.getElementById('editTxCash').value);
        tx.bankAmount = toNum(document.getElementById('editTxBank').value);
      } else if (tx.kind === 'cash_expense') {
        tx.cashAmount = Math.abs(toNum(document.getElementById('editTxCash').value));
        tx.bankAmount = 0;
      } else if (tx.kind === 'cash_to_bank') {
        const amt = Math.abs(toNum(document.getElementById('editTxCash').value));
        tx.cashAmount = amt;
        tx.bankAmount = amt;
      } else if (tx.kind === 'bank_expense') {
        tx.cashAmount = 0;
        tx.bankAmount = Math.abs(toNum(document.getElementById('editTxBank').value));
      }

      try {
        await updateTransaction(tx);
        closeModal('editTxModal');
        renderAll();
      } catch (err) {
        alert(err.message);
      }
    });

    document.getElementById('deleteTxModalBtn').addEventListener('click', async () => {
      if (!isAdmin()) return;
      const id = document.getElementById('editTxId').value;
      if (!confirm('Delete this entry? This will update your balances.')) return;
      try {
        await deleteTransactionById(id);
        closeModal('editTxModal');
        renderAll();
      } catch (err) {
        alert(err.message);
      }
    });

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });

    // Filters & Backups
    ['ledgerSearch', 'ledgerKindFilter', 'ledgerFromDate', 'ledgerToDate'].forEach((id) => {
      document.getElementById(id).addEventListener('input', renderLedgerTable);
      document.getElementById(id).addEventListener('change', renderLedgerTable);
    });
    document.getElementById('ledgerResetBtn').addEventListener('click', () => {
      document.getElementById('ledgerSearch').value = '';
      document.getElementById('ledgerKindFilter').value = 'all';
      document.getElementById('ledgerFromDate').value = '';
      document.getElementById('ledgerToDate').value = '';
      renderLedgerTable();
    });
    document.getElementById('exportLedgerCsvBtn').addEventListener('click', exportLedgerCsv);
    document.getElementById('downloadLedgerPdfBtn').addEventListener('click', () => openPdfReport('ledger', 'pdf'));
    document.getElementById('printLedgerBtn').addEventListener('click', () => openPdfReport('ledger', 'print'));
    document.getElementById('downloadExpensesPdfBtn').addEventListener('click', () => openPdfReport('expenses', 'pdf'));
    document.getElementById('printExpensesBtn').addEventListener('click', () => openPdfReport('expenses', 'print'));

    document.getElementById('dailyMonthFilter').addEventListener('change', renderDailyTable);
    document.getElementById('dailyAllTimeBtn').addEventListener('click', () => {
      document.getElementById('dailyMonthFilter').value = '';
      renderDailyTable();
    });
    document.getElementById('exportDailyCsvBtn').addEventListener('click', exportDailyCsv);
    document.getElementById('printReportBtn').addEventListener('click', () => window.print());

    document.getElementById('downloadJsonBtn').addEventListener('click', () => {
      downloadTextFile(`croustille-backup-${todayIso()}.json`, JSON.stringify(state, null, 2), 'application/json');
    });
    document.getElementById('connectComputerBackupBtn').addEventListener('click', connectComputerBackupFolder);
    document.getElementById('backupNowBtn').addEventListener('click', backUpToComputerNow);

    document.getElementById('serverBackupBtn').addEventListener('click', async () => {
      if (!isAdmin() || storageMode !== 'server') return;
      try {
        const res = await apiFetch('/api/backup', { method: 'POST' });
        if (res.ok && res.data.ok) alert(`Snapshot saved:\n${res.data.file}`);
        else alert(res.data.error || 'Could not create snapshot.');
      } catch {
        alert('Could not create snapshot.');
      }
    });

    document.getElementById('restoreJsonInput').addEventListener('change', async (e) => {
      if (!isAdmin()) return;
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        if (!confirm(`Restore backup "${file.name}"? This replaces current data.`)) return;
        const normalized = normalizeState(parsed);

        if (storageMode === 'supabase') {
          state.cafeName = normalized.cafeName;
          state.currency = normalized.currency;
          state.openingBalances = normalized.openingBalances;
          await saveSettingsToBackend();
          await sbClient.from('transactions').delete().neq('id', '00000000-0000-0000-0000-000000000000');
          if (normalized.transactions.length > 0) {
            const rows = normalized.transactions.map((t) => ({
              tx_date: t.date,
              kind: t.kind,
              cash_amount: t.cashAmount,
              bank_amount: t.bankAmount,
              bank_method: t.bankMethod,
              category: t.category,
              note: t.note,
              created_by: currentUser.id
            }));
            const { error } = await sbClient.from('transactions').insert(rows);
            if (error) throw new Error(error.message);
          }
          await loadData();
        } else {
          state = normalized;
          await saveLocalOrServerData();
        }

        renderAll();
        alert('Backup restored successfully.');
      } catch (err) {
        alert(err.message || 'Invalid backup JSON file.');
      } finally {
        e.target.value = '';
      }
    });
  }

  async function init() {
    activeDate = todayIso();
    document.getElementById('saleDate').value = activeDate;
    document.getElementById('expDate').value = activeDate;
    document.getElementById('dailyMonthFilter').value = activeDate.slice(0, 7);
    setExpenseKind('cash_expense');
    updateSalePreview();
    bindEvents();

    await detectStorageAndAuth();
    if (currentUser) {
      await enterAppAfterAuth();
    } else {
      renderAuthScreen();
    }
  }

  init();
})();
