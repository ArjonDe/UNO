/* =====================================================================
   network.js – Stadtbaron Lüdenscheid: Multiplayer-Netzwerkschicht
   ---------------------------------------------------------------------
   • PeerJS (WebRTC) für direkte Browser-zu-Browser-Verbindungen.
   • Der Lobby-Ersteller ist der autoritative Host: Er verwaltet die
     Spielerliste, das Deck, die Zugreihenfolge und prüft alle Züge.
   • Lobby-IDs (6 Zeichen), Beitritt per Link oder ID, Heartbeat und
     Disconnect-Erkennung.
   • Zustandssynchronisation: Der Host schickt jedem Spieler eine eigene,
     gefilterte Sicht (fremde Handkarten werden nie übertragen).
   • Datenschutz: Es wird NICHTS persistent gespeichert – kein
     localStorage, kein sessionStorage, keine Cookies, keine Datenbank.
     Alle Daten leben nur im Arbeitsspeicher dieses Tabs.
   ===================================================================== */
'use strict';

const Net = (() => {
  /** Präfix der Peer-IDs auf dem öffentlichen PeerJS-Server (vermeidet Kollisionen mit fremden Apps). */
  const PEER_PREFIX = 'stadtbaron-luedenscheid-';
  /** Gut lesbares Alphabet ohne verwechselbare Zeichen (kein 0/O, 1/I). */
  const ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const MAX_PLAYERS = 6;
  const HEARTBEAT_MS = 3000;
  const TIMEOUT_MS = 20000;
  const JOIN_TIMEOUT_MS = 15000;
  const MAX_AVATAR_LENGTH = 150000;

  /**
   * WebRTC-Konfiguration. Öffentliche STUN-Server reichen für die meisten
   * Heimnetze. Für sehr strikte Firmen-/Mobilfunknetze kann hier zusätzlich
   * ein eigener TURN-Server eingetragen werden (siehe README).
   */
  function peerOptions() {
    return {
      debug: 0,
      config: {
        iceServers: [
          { urls: 'stun:stun.l.google.com:19302' },
          { urls: 'stun:stun1.l.google.com:19302' },
          { urls: 'stun:stun.cloudflare.com:3478' }
        ]
      }
    };
  }

  /** Gesamter Netzwerkzustand – ausschließlich im RAM. */
  const S = {
    peer: null,
    isHost: false,
    lobbyId: null,
    myId: null,
    players: [],          // [{ id, name, avatar, isHost }] – beim Host autoritativ, beim Client gespiegelt
    conns: new Map(),     // nur Host: peerId -> { conn, lastSeen, joined }
    hostConn: null,       // nur Client: Verbindung zum Host
    lastHostMsg: 0,
    inGame: false,
    rules: {},            // Hausregeln der Lobby (vom Host festgelegt, an alle verteilt)
    heartbeat: null,
    handlers: {},
    closing: false
  };

  /** Hausregeln: nur einfache Schlüssel mit Wahrheits- oder Zahlenwerten durchlassen. */
  function sanitizeRulesObject(r) {
    const out = {};
    if (!r || typeof r !== 'object') return out;
    Object.keys(r).slice(0, 12).forEach(k => {
      if (!/^[a-zA-Z0-9]{1,20}$/.test(k)) return;
      const v = r[k];
      if (typeof v === 'boolean') out[k] = v;
      else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    });
    return out;
  }

  /* ------------------------------------------------------------------
     Hilfsfunktionen
     ------------------------------------------------------------------ */

  function genLobbyId() {
    const a = new Uint32Array(6);
    crypto.getRandomValues(a);
    return Array.from(a, n => ID_ALPHABET[n % ID_ALPHABET.length]).join('');
  }

  function normalizeLobbyId(s) {
    return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  }

  function sanitizeName(n) {
    return String(n == null ? '' : n).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16);
  }

  /** Nur Bild-Data-URLs zulassen – keine fremden URLs, kein Tracking, keine Skripte. */
  function sanitizeAvatar(a) {
    if (typeof a === 'string' && a.length < MAX_AVATAR_LENGTH && /^data:image\/(png|jpeg|webp|gif|svg\+xml)[;,]/.test(a)) return a;
    return null;
  }

  function sanitizePlayers(list) {
    if (!Array.isArray(list)) return [];
    return list.slice(0, MAX_PLAYERS).map(p => ({
      id: String(p && p.id || ''),
      name: sanitizeName(p && p.name) || 'Spieler',
      avatar: sanitizeAvatar(p && p.avatar),
      isHost: !!(p && p.isHost)
    })).filter(p => p.id);
  }

  /** Doppelte Namen eindeutig machen („Alex“, „Alex 2“ …). */
  function uniqueName(name) {
    let candidate = name;
    let k = 2;
    while (S.players.some(p => p.name.toLowerCase() === candidate.toLowerCase())) {
      candidate = `${name.slice(0, 13)} ${k++}`;
    }
    return candidate;
  }

  function emit(name, ...args) {
    const fn = S.handlers[name];
    if (typeof fn === 'function') fn(...args);
  }

  function safeSend(conn, msg) {
    try {
      if (conn && conn.open) conn.send(msg);
    } catch (e) {
      /* Eine geschlossene Verbindung wird vom Heartbeat/close-Event aufgeräumt. */
    }
  }

  function describeError(err) {
    switch (err && err.type) {
      case 'peer-unavailable': return 'Lobby nicht gefunden. Bitte prüfe die Lobby-ID.';
      case 'network': return 'Netzwerkfehler – der Verbindungsserver ist nicht erreichbar.';
      case 'server-error': return 'Der PeerJS-Server antwortet nicht. Bitte später erneut versuchen.';
      case 'browser-incompatible': return 'Dein Browser unterstützt WebRTC nicht.';
      case 'unavailable-id': return 'Lobby-ID bereits vergeben. Bitte erneut versuchen.';
      case 'ssl-unavailable': return 'Sichere Verbindung nicht möglich.';
      case 'socket-error':
      case 'socket-closed': return 'Verbindung zum Signalisierungsserver unterbrochen.';
      default: return (err && err.message) ? String(err.message) : 'Unbekannter Verbindungsfehler.';
    }
  }

  function ensurePeerLib() {
    if (typeof Peer === 'undefined') {
      throw new Error('PeerJS konnte nicht geladen werden. Bitte Internetverbindung prüfen und die Seite neu laden.');
    }
  }

  /* ------------------------------------------------------------------
     Öffentliche Ereignis-Registrierung
     Handler: lobby, state, error, closed, status, hostAction, playerLeft
     ------------------------------------------------------------------ */
  function on(handlers) {
    S.handlers = handlers || {};
  }

  function lobbyInfo() {
    return { lobbyId: S.lobbyId, isHost: S.isHost, inGame: S.inGame, myId: S.myId, rules: { ...S.rules } };
  }

  function emitLobby() {
    emit('lobby', S.players.map(p => ({ ...p })), lobbyInfo());
  }

  /* ------------------------------------------------------------------
     HOST
     ------------------------------------------------------------------ */

  /** Erstellt eine neue Lobby. Liefert die Lobby-ID. */
  function createLobby(profile) {
    ensurePeerLib();
    teardown();
    S.closing = false;
    S.isHost = true;

    return new Promise((resolve, reject) => {
      let attempts = 0;

      const tryOpen = () => {
        attempts++;
        const id = genLobbyId();
        const peer = new Peer(PEER_PREFIX + id, peerOptions());
        let opened = false;

        peer.on('open', pid => {
          opened = true;
          S.peer = peer;
          S.lobbyId = id;
          S.myId = pid;
          S.inGame = false;
          S.players = [{ id: pid, name: sanitizeName(profile.name), avatar: sanitizeAvatar(profile.avatar), isHost: true }];
          setupHostPeer(peer);
          startHeartbeat();
          resolve(id);
          emitLobby();
        });

        peer.on('error', err => {
          if (!opened) {
            try { peer.destroy(); } catch (e) { /* bereits zerstört */ }
            if (err && err.type === 'unavailable-id' && attempts < 5) tryOpen();
            else reject(new Error(describeError(err)));
          } else {
            handlePeerError(err);
          }
        });
      };

      tryOpen();
    });
  }

  function setupHostPeer(peer) {
    peer.on('connection', conn => {
      conn.on('open', () => {
        if (S.inGame) {
          safeSend(conn, { t: 'reject', reason: 'Das Spiel läuft bereits. Bitte warte, bis der Host eine neue Lobby öffnet.' });
          setTimeout(() => conn.close(), 600);
          return;
        }
        if (S.players.length >= MAX_PLAYERS) {
          safeSend(conn, { t: 'reject', reason: 'Die Lobby ist voll (maximal 6 Spieler).' });
          setTimeout(() => conn.close(), 600);
          return;
        }
        S.conns.set(conn.peer, { conn, lastSeen: Date.now(), joined: false });
      });
      conn.on('data', data => hostReceive(conn, data));
      conn.on('close', () => hostDropPlayer(conn.peer));
      conn.on('error', () => hostDropPlayer(conn.peer));
    });

    // Verliert der Host die Verbindung zum Signalisierungsserver, bleiben
    // bestehende WebRTC-Verbindungen erhalten – wir verbinden uns neu,
    // damit weitere Spieler beitreten können.
    peer.on('disconnected', () => {
      if (!S.closing && !peer.destroyed) {
        setTimeout(() => {
          try { if (!peer.destroyed && peer.disconnected) peer.reconnect(); } catch (e) { /* nächster Versuch beim nächsten Event */ }
        }, 1500);
      }
    });
  }

  function hostReceive(conn, data) {
    const entry = S.conns.get(conn.peer);
    if (!entry || !data || typeof data !== 'object') return;
    entry.lastSeen = Date.now();

    switch (data.t) {
      case 'join': {
        if (entry.joined) return;
        const name = sanitizeName(data.name);
        if (!name) {
          safeSend(conn, { t: 'reject', reason: 'Bitte gib einen Namen ein.' });
          setTimeout(() => conn.close(), 600);
          return;
        }
        if (S.inGame || S.players.length >= MAX_PLAYERS) {
          safeSend(conn, { t: 'reject', reason: 'Beitritt gerade nicht möglich.' });
          setTimeout(() => conn.close(), 600);
          return;
        }
        entry.joined = true;
        S.players.push({ id: conn.peer, name: uniqueName(name), avatar: sanitizeAvatar(data.avatar), isHost: false });
        safeSend(conn, { t: 'welcome', id: conn.peer, lobbyId: S.lobbyId });
        broadcastLobby();
        emitLobby();
        break;
      }
      case 'action':
        if (entry.joined && data.a && typeof data.a === 'object') emit('hostAction', conn.peer, data.a);
        break;
      case 'leave':
        hostDropPlayer(conn.peer);
        break;
      case 'pong':
      default:
        break;
    }
  }

  /** Entfernt einen Spieler (Verlassen, Verbindungsabbruch oder Timeout). */
  function hostDropPlayer(pid) {
    const entry = S.conns.get(pid);
    if (entry) {
      S.conns.delete(pid);
      try { entry.conn.close(); } catch (e) { /* bereits geschlossen */ }
    }
    const idx = S.players.findIndex(p => p.id === pid);
    if (idx === -1 || S.players[idx].isHost) return;
    const [player] = S.players.splice(idx, 1);
    emit('playerLeft', { ...player });
    broadcastLobby();
    emitLobby();
  }

  function broadcastLobby() {
    if (!S.isHost) return;
    const msg = { t: 'lobby', players: S.players, inGame: S.inGame, lobbyId: S.lobbyId, rules: S.rules };
    for (const entry of S.conns.values()) {
      if (entry.joined) safeSend(entry.conn, msg);
    }
  }

  /** Host: Lobby für neue Spieler sperren/öffnen (während eines Spiels gesperrt). */
  function setInGame(value) {
    if (!S.isHost) return;
    S.inGame = !!value;
    broadcastLobby();
    emitLobby();
  }

  /** Host: Hausregeln festlegen und an alle Spieler im Warteraum verteilen. */
  function setRules(rules) {
    if (!S.isHost) return;
    S.rules = sanitizeRulesObject(rules);
    broadcastLobby();
    emitLobby();
  }

  /** Host: Sendet eine Nachricht an genau einen Spieler. */
  function sendTo(pid, msg) {
    if (pid === S.myId) return;
    const entry = S.conns.get(pid);
    if (entry && entry.joined) safeSend(entry.conn, msg);
  }

  /**
   * Host: Synchronisiert den Spielzustand. Jeder Spieler erhält seine eigene
   * Sicht (viewFor(id)), damit niemand fremde Handkarten sehen kann.
   */
  function syncState(playerIds, viewFor) {
    if (!S.isHost) return;
    for (const id of playerIds) {
      const view = viewFor(id);
      if (id === S.myId) emit('state', view);
      else sendTo(id, { t: 'state', v: view });
    }
  }

  /** Host: Meldet einem Spieler einen abgelehnten Zug. */
  function sendError(pid, msg) {
    if (pid === S.myId) emit('error', msg);
    else sendTo(pid, { t: 'error', msg });
  }

  /* ------------------------------------------------------------------
     CLIENT
     ------------------------------------------------------------------ */

  /** Tritt einer bestehenden Lobby bei. */
  function joinLobby(rawId, profile) {
    ensurePeerLib();
    const lobbyId = normalizeLobbyId(rawId);
    if (lobbyId.length !== 6) return Promise.reject(new Error('Die Lobby-ID muss aus 6 Zeichen bestehen.'));
    teardown();
    S.closing = false;
    S.isHost = false;
    S.lobbyId = lobbyId;

    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = msg => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        S.closing = true;
        teardown();
        reject(new Error(msg));
      };
      const timer = setTimeout(() => fail('Zeitüberschreitung: Die Lobby ist nicht erreichbar.'), JOIN_TIMEOUT_MS);

      const peer = new Peer(peerOptions());
      S.peer = peer;

      peer.on('open', myId => {
        S.myId = myId;
        const conn = peer.connect(PEER_PREFIX + lobbyId, { reliable: true });
        S.hostConn = conn;

        conn.on('open', () => {
          S.lastHostMsg = Date.now();
          safeSend(conn, { t: 'join', name: sanitizeName(profile.name), avatar: sanitizeAvatar(profile.avatar) });
        });

        conn.on('data', data => {
          if (!data || typeof data !== 'object') return;
          S.lastHostMsg = Date.now();
          if (!settled) {
            if (data.t === 'welcome') {
              settled = true;
              clearTimeout(timer);
              startHeartbeat();
              resolve(lobbyId);
            } else if (data.t === 'reject') {
              fail(String(data.reason || 'Der Beitritt wurde abgelehnt.').slice(0, 200));
              return;
            }
          }
          clientReceive(data);
        });

        const onLost = () => {
          if (settled) clientLost('Die Verbindung zum Host wurde beendet.');
          else fail('Verbindung zur Lobby fehlgeschlagen.');
        };
        conn.on('close', onLost);
        conn.on('error', onLost);
      });

      peer.on('error', err => {
        if (!settled) fail(describeError(err));
        else handlePeerError(err);
      });
    });
  }

  function clientReceive(data) {
    switch (data.t) {
      case 'ping':
        safeSend(S.hostConn, { t: 'pong' });
        break;
      case 'lobby':
        S.players = sanitizePlayers(data.players);
        S.inGame = !!data.inGame;
        S.rules = sanitizeRulesObject(data.rules);
        emitLobby();
        break;
      case 'state':
        if (data.v && typeof data.v === 'object') emit('state', data.v);
        break;
      case 'error':
        emit('error', String(data.msg || 'Ungültiger Zug.').slice(0, 200));
        break;
      case 'closed':
        clientLost(String(data.reason || 'Der Host hat die Lobby geschlossen.').slice(0, 200));
        break;
      default:
        break;
    }
  }

  function clientLost(reason) {
    if (S.closing) return;
    S.closing = true;
    teardown();
    emit('closed', reason);
  }

  /* ------------------------------------------------------------------
     Gemeinsam
     ------------------------------------------------------------------ */

  /** Sendet eine Spielaktion. Beim Host wird sie lokal direkt verarbeitet. */
  function sendAction(action) {
    if (S.isHost) emit('hostAction', S.myId, action);
    else safeSend(S.hostConn, { t: 'action', a: action });
  }

  /** Heartbeat: erkennt abgebrochene Verbindungen zuverlässig. */
  function startHeartbeat() {
    stopHeartbeat();
    S.heartbeat = setInterval(() => {
      const now = Date.now();
      if (S.isHost) {
        for (const [pid, entry] of S.conns) {
          if (now - entry.lastSeen > TIMEOUT_MS) hostDropPlayer(pid);
          else safeSend(entry.conn, { t: 'ping' });
        }
      } else if (S.hostConn && now - S.lastHostMsg > TIMEOUT_MS) {
        clientLost('Die Verbindung zum Host ist abgebrochen.');
      }
    }, HEARTBEAT_MS);
  }

  function stopHeartbeat() {
    if (S.heartbeat) clearInterval(S.heartbeat);
    S.heartbeat = null;
  }

  function handlePeerError(err) {
    if (S.closing) return;
    const type = err && err.type;
    if (type === 'network' || type === 'server-error' || type === 'socket-error' || type === 'socket-closed') {
      emit('status', 'Verbindung zum Signalisierungsserver gestört – laufende Verbindungen bleiben bestehen.');
    }
  }

  /** Räumt alle Verbindungen auf und löscht den Zustand aus dem Speicher. */
  function teardown() {
    stopHeartbeat();
    for (const entry of S.conns.values()) {
      try { entry.conn.close(); } catch (e) { /* bereits geschlossen */ }
    }
    S.conns.clear();
    if (S.hostConn) {
      try { S.hostConn.close(); } catch (e) { /* bereits geschlossen */ }
    }
    if (S.peer) {
      try { S.peer.destroy(); } catch (e) { /* bereits zerstört */ }
    }
    S.peer = null;
    S.hostConn = null;
    S.players = [];
    S.inGame = false;
    S.rules = {};
    S.myId = null;
    S.lobbyId = null;
    S.isHost = false;
  }

  /** Verlässt die Lobby bzw. schließt sie (Host). */
  function leave() {
    if (S.closing) return;
    if (S.isHost) {
      for (const entry of S.conns.values()) {
        if (entry.joined) safeSend(entry.conn, { t: 'closed', reason: 'Der Host hat die Lobby geschlossen.' });
      }
    } else {
      safeSend(S.hostConn, { t: 'leave' });
    }
    S.closing = true;
    stopHeartbeat();
    // Kurz warten, damit die Abschiedsnachricht noch zugestellt wird.
    setTimeout(teardown, 250);
  }

  /** Einladungslink zur aktuellen Lobby (funktioniert auch auf GitHub Pages in Unterpfaden). */
  function inviteLink(id = S.lobbyId) {
    const base = location.href.split(/[?#]/)[0];
    return `${base}?lobby=${encodeURIComponent(id || '')}`;
  }

  // Beim Schließen des Tabs die Mitspieler sofort informieren.
  window.addEventListener('pagehide', () => {
    if (S.peer && !S.closing) leave();
  });

  return {
    MAX_PLAYERS,
    on,
    createLobby,
    joinLobby,
    leave,
    sendAction,
    syncState,
    sendError,
    setInGame,
    setRules,
    inviteLink,
    normalizeLobbyId,
    sanitizeAvatar,
    get isHost() { return S.isHost; },
    get myId() { return S.myId; },
    get lobbyId() { return S.lobbyId; },
    get players() { return S.players.map(p => ({ ...p })); },
    get inGame() { return S.inGame; },
    get rules() { return { ...S.rules }; }
  };
})();
